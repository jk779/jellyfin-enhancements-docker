import { GpuTiming } from './gpu-timing.js';
import { inferenceSize } from './policy.js';

export const CAPTURE_POOL_SIZE = 4;

const CONV_TUNE = { coc: 8, slab: 12, sg: false, w4: true, v2: true };

const DISPLAY_SHADER = /* wgsl */ `
@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var linearSampler: sampler;

struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}

@vertex fn vs(@builtin(vertex_index) index: u32) -> Vertex {
  let positions = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
  let p = positions[index];
  return Vertex(vec4f(p, 0, 1), vec2f((p.x + 1) * 0.5, (1 - p.y) * 0.5));
}

@fragment fn fs(vertex: Vertex) -> @location(0) vec4f {
  return vec4f(textureSampleLevel(image, linearSampler, vertex.uv, 0.0).rgb, 1);
}
`;

async function fetchModelPart(url, signal, format) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('Could not load the Framerate-Boost model.');
  return response[format]();
}

export async function createRenderer(canvas, {
  width, height, quality, model,
}, signal, onError) {
  if (!model?.weightsUrl || !model?.manifestUrl) {
    throw new Error('Framerate-Boost model URLs are missing.');
  }
  const size = inferenceSize(width, height, quality);
  if (size.width < 16 || size.height < 16) {
    throw new Error('This video is too small for Framerate-Boost.');
  }
  const gpu = navigator.gpu;
  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  signal.throwIfAborted();
  if (!adapter) throw new Error('No WebGPU adapter is available for Framerate-Boost.');
  const dimension = Math.max(width, height);
  if (dimension > adapter.limits.maxTextureDimension2D) {
    throw new Error('This video exceeds the GPU texture size limit.');
  }

  const [{ createRT }, weightsBin, weightsManifest] = await Promise.all([
    import('./framegen/rt.js'),
    fetchModelPart(model.weightsUrl, signal, 'arrayBuffer'),
    fetchModelPart(model.manifestUrl, signal, 'json'),
  ]);
  signal.throwIfAborted();
  const half = adapter.features.has('shader-f16');
  const requiredFeatures = half ? ['shader-f16'] : [];
  if (adapter.features.has('timestamp-query')) requiredFeatures.push('timestamp-query');
  const device = await adapter.requestDevice({
    requiredFeatures,
    requiredLimits: { maxTextureDimension2D: dimension },
  });
  const timings = new GpuTiming(device.features.has('timestamp-query'));
  const textures = [];
  const displayBindings = new Map();
  let context;
  let runtime;
  let destroyed = false;

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    timings.setEnabled(false);
    runtime?.destroy();
    displayBindings.clear();
    for (const texture of textures) texture.destroy();
    context?.unconfigure();
    device.destroy();
    signal.removeEventListener('abort', destroy);
  }

  signal.addEventListener('abort', destroy, { once: true });
  void device.lost.then((info) => {
    if (!destroyed) onError(new Error(`Framerate-Boost lost the WebGPU device: ${info.message}`));
  });
  device.addEventListener('uncapturederror', (event) => {
    if (!destroyed) onError(new Error(event.error.message));
  });

  try {
    signal.throwIfAborted();
    runtime = await createRT(device, {
      weightsBin,
      weightsManifest,
      w: size.width,
      h: size.height,
      textureInput: true,
      textureOutput: true,
      staticGuard: true,
      convTune: half ? CONV_TUNE : undefined,
    });
    signal.throwIfAborted();
    const makeTexture = () => {
      const texture = device.createTexture({
        size: [width, height],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING
          | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      textures.push(texture);
      return texture;
    };
    const available = Array.from({ length: CAPTURE_POOL_SIZE }, makeTexture);
    const interpolated = makeTexture();
    canvas.width = width;
    canvas.height = height;
    context = canvas.getContext('webgpu');
    if (!context) throw new Error('A WebGPU canvas could not be created.');
    const format = gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'opaque' });
    const shader = device.createShaderModule({ code: DISPLAY_SHADER });
    const pipeline = await device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module: shader, entryPoint: 'vs' },
      fragment: { module: shader, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    signal.throwIfAborted();
    const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    let preparedBefore;
    let preparedAfter;

    return {
      inferenceSize: size,
      capture(video, time) {
        const texture = available.pop();
        device.queue.copyExternalImageToTexture({ source: video }, { texture }, [width, height]);
        return { texture, time };
      },
      release(frame) {
        available.push(frame.texture);
      },
      draw({ before, after, t }) {
        let output = t >= 0.999 ? after.texture : before.texture;
        if (t > 0.001 && t < 0.999) {
          if (preparedBefore !== before || preparedAfter !== after) {
            timings.measure('prep', (measure) => runtime.prepPair(before.texture, after.texture, { measure }));
            preparedBefore = before;
            preparedAfter = after;
          }
          timings.measure('interpolation', (measure) => runtime.runT(t, interpolated, { measure }));
          output = interpolated;
        }

        let binding = displayBindings.get(output);
        if (!binding) {
          binding = device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: output.createView() },
              { binding: 1, resource: sampler },
            ],
          });
          displayBindings.set(output, binding);
        }
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({
          colorAttachments: [{
            view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store',
          }],
        });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, binding);
        pass.draw(3);
        pass.end();
        device.queue.submit([encoder.finish()]);
        return device.queue.onSubmittedWorkDone();
      },
      setDiagnostics: (enabled) => timings.setEnabled(enabled),
      diagnostics: () => timings.snapshot(),
      destroy,
    };
  } catch (error) {
    // Initialization can finish allocating the runtime after the device was aborted.
    if (destroyed) runtime?.destroy();
    else destroy();
    throw error;
  }
}
