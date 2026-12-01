import { emptyGpuMetrics } from './gpu-timing.js';
import { PerformanceWarning } from './performance-warning.js';
import {
  createFrameCadence, framePair, interpolationDelay, needsInterpolation,
  normalizeFpsBoostQuality, FPS_BOOST_TARGET,
} from './policy.js';
import { CAPTURE_POOL_SIZE, createRenderer } from './renderer.js';

export { FPS_BOOST_QUALITIES, FPS_BOOST_TARGET, normalizeFpsBoostQuality } from './policy.js';

const OUTPUT_INTERVAL_MS = 1000 / FPS_BOOST_TARGET;
const MAX_IN_FLIGHT = 2;
const STALE_OUTPUT_MS = 250;

/** Attach frame interpolation to a video and a presentation canvas. */
export function createFpsBoost(video, canvas, {
  quality: initialQuality = 0, onStatus = () => {}, model,
} = {}) {
  const document = video.ownerDocument;
  const lifetime = new AbortController();
  const frameCallbacks = typeof video.requestVideoFrameCallback === 'function'
    && typeof video.cancelVideoFrameCallback === 'function';
  const supported = Boolean(navigator.gpu && frameCallbacks);
  const cadence = createFrameCadence();
  const warning = new PerformanceWarning();
  const frames = [];
  const pending = new Set();
  let quality = normalizeFpsBoostQuality(initialQuality);
  let diagnostics = false;
  let renderer;
  let preparation;
  let failure = '';
  let buffering = false;
  let sourceFps = 0;
  let nativeAtTarget = false;
  let outputFps = 0;
  let active = false;
  let skippedFrames = 0;
  let droppedAtStart = 0;
  let frameCallback = 0;
  let animation = 0;
  let monitor = 0;
  let generation = 0;
  let nextTick = 0;
  let awaitingCapture = false;
  let sampleStart = 0;
  let completed = 0;
  let lastOutputAt = 0;
  let lastSubmittedTime = -Infinity;
  let lastReportedMediaDelayMs = 0;
  let queueSamples = [];

  const droppedFrames = () => video.getVideoPlaybackQuality?.().droppedVideoFrames ?? 0;

  function playing() {
    return !video.paused && !video.ended && !video.seeking && !video.error && !buffering
      && video.readyState >= 3 && video.playbackRate > 0 && !document.hidden;
  }

  function interpolating() {
    return Boolean(supported && quality && sourceFps && !nativeAtTarget && !failure);
  }

  function phase() {
    if (!quality) return 'Off';
    if (!supported || failure) return 'Unavailable';
    if (nativeAtTarget) return 'Native';
    if (preparation && !renderer) return 'Preparing';
    if (!playing()) return 'Paused';
    if (!sourceFps) return 'Measuring source FPS';
    return active ? 'Active' : 'Buffering frames';
  }

  function pictureDelayMs() {
    return active ? interpolationDelay(sourceFps, video.playbackRate) : 0;
  }

  function publish() {
    const state = phase();
    const size = renderer?.inferenceSize;
    const delayMs = pictureDelayMs();
    lastReportedMediaDelayMs = Math.round(delayMs * video.playbackRate);
    onStatus({
      quality, supported, active, state, sourceFps, outputFps,
      targetFps: FPS_BOOST_TARGET,
      performanceWarning: warning.visible,
      skippedFrames,
      droppedFrames: Math.max(0, droppedFrames() - droppedAtStart),
      inferenceWidth: size?.width ?? 0,
      inferenceHeight: size?.height ?? 0,
      delayMs,
      mediaDelayMs: lastReportedMediaDelayMs,
      message: failure || (quality && !supported ? 'Framerate-Boost needs WebGPU and video frame callbacks.'
        : state === 'Preparing' ? 'Preparing Framerate-Boost…' : ''),
      ...emptyGpuMetrics(),
      ...(diagnostics ? renderer?.diagnostics() : undefined),
      gpuWaitMs: queueSamples.length
        ? queueSamples.reduce((sum, duration) => sum + duration, 0) / queueSamples.length : null,
    });
  }

  function stopObservation() {
    if (frameCallback) video.cancelVideoFrameCallback(frameCallback);
    frameCallback = 0;
    cadence.reset();
  }

  function stopOutput() {
    cancelAnimationFrame(animation);
    clearInterval(monitor);
    animation = monitor = 0;
    generation++;
    for (const frame of frames) renderer.release(frame);
    frames.length = 0;
    active = false;
    outputFps = completed = nextTick = 0;
    lastSubmittedTime = -Infinity;
    lastOutputAt = 0;
    awaitingCapture = false;
    queueSamples = [];
    warning.interrupt();
  }

  function releaseRenderer() {
    stopOutput();
    preparation?.abort();
    preparation = renderer = undefined;
    pending.clear();
  }

  function backpressured() {
    if (pending.size >= MAX_IN_FLIGHT) return true;
    for (const job of pending) if (job.generation !== generation) return true;
    return false;
  }

  function sampleOutput() {
    if (!playing()) {
      stopOutput();
      publish();
      return;
    }
    const now = performance.now();
    if (active && now - lastOutputAt > STALE_OUTPUT_MS) {
      active = false;
      queueSamples = [];
      publish();
    }
    const elapsed = now - sampleStart;
    if (elapsed < 500) return;
    const wasWarning = warning.visible;
    outputFps = completed * 1000 / elapsed;
    warning.sample(sampleStart, now, completed);
    sampleStart = now;
    completed = 0;
    const mediaDelayMs = Math.round(pictureDelayMs() * video.playbackRate);
    if (diagnostics || wasWarning !== warning.visible || mediaDelayMs !== lastReportedMediaDelayMs) publish();
  }

  function draw(now) {
    animation = 0;
    if (!playing() || !interpolating()) return;
    animation = requestAnimationFrame(draw);
    if (now + 0.5 < nextTick) return;
    const missed = nextTick ? Math.max(0, Math.floor((now - nextTick) / OUTPUT_INTERVAL_MS)) : 0;
    skippedFrames += missed;
    nextTick = (nextTick || now) + (missed + 1) * OUTPUT_INTERVAL_MS;

    const rate = video.playbackRate;
    const time = video.currentTime - interpolationDelay(sourceFps, rate) * rate / 1000;
    const pair = framePair(frames, time);
    // Large source gaps and exhausted capture slots leave the native picture available.
    if (backpressured() || awaitingCapture || !pair || time <= lastSubmittedTime
      || pair.after.time - pair.before.time > 3 / sourceFps) {
      skippedFrames++;
      return;
    }
    const controller = preparation;
    const job = { generation, started: performance.now() };
    const timingSamples = diagnostics ? queueSamples : null;
    try {
      const fence = renderer.draw(pair);
      lastSubmittedTime = time;
      pending.add(job);
      void fence.then(() => {
        pending.delete(job);
        if (controller.signal.aborted || job.generation !== generation || !playing()) return;
        const completedAt = performance.now();
        const duration = completedAt - job.started;
        completed++;
        if (timingSamples && timingSamples === queueSamples) {
          timingSamples.push(duration);
          if (timingSamples.length > 8) timingSamples.shift();
        }
        if (duration > STALE_OUTPUT_MS) return;
        lastOutputAt = completedAt;
        if (!active) {
          active = true;
          publish();
        }
      }, (error) => fail(controller, error));
    } catch (error) {
      fail(controller, error);
    }
  }

  function syncOutput() {
    if (!renderer || !playing() || !interpolating()) {
      if (monitor) stopOutput();
      return;
    }
    if (!animation) animation = requestAnimationFrame(draw);
    if (!monitor) {
      sampleStart = performance.now();
      monitor = setInterval(sampleOutput, 250);
    }
  }

  function fail(controller, error) {
    if (controller.signal.aborted) return;
    releaseRenderer();
    failure = error instanceof Error ? error.message : 'Framerate-Boost failed.';
    warning.reset();
    syncObservation();
    publish();
  }

  async function prepare() {
    if (preparation || !video.videoWidth || !video.videoHeight) return;
    const controller = new AbortController();
    preparation = controller;
    publish();
    try {
      const prepared = await createRenderer(canvas, {
        width: video.videoWidth, height: video.videoHeight, quality, model,
      }, controller.signal, (error) => fail(controller, error));
      if (controller.signal.aborted) {
        prepared.destroy();
        return;
      }
      renderer = prepared;
      renderer.setDiagnostics(diagnostics);
      syncOutput();
      publish();
    } catch (error) {
      fail(controller, error);
    }
  }

  function decoded(_now, metadata) {
    frameCallback = 0;
    syncObservation();
    if (!frameCallback) return;

    const estimate = cadence.observe(metadata);
    if (estimate) {
      const firstEstimate = !sourceFps;
      const wasNativeAtTarget = nativeAtTarget;
      sourceFps = estimate;
      nativeAtTarget = !needsInterpolation(sourceFps, video.playbackRate, nativeAtTarget);
      if (firstEstimate || wasNativeAtTarget !== nativeAtTarget) {
        if (nativeAtTarget) warning.reset();
        syncOutput();
        publish();
      }
    }
    if (!interpolating()) return;
    if (!renderer) {
      void prepare();
      return;
    }
    if (backpressured()) {
      awaitingCapture = true;
      skippedFrames++;
      return;
    }

    const last = frames.at(-1);
    if (last && metadata.mediaTime === last.time) return;
    try {
      if (last && metadata.mediaTime < last.time) {
        stopOutput();
        syncOutput();
        publish();
      }
      if (frames.length === CAPTURE_POOL_SIZE) renderer.release(frames.shift());
      frames.push(renderer.capture(video, metadata.mediaTime));
      awaitingCapture = false;
    } catch (error) {
      fail(preparation, error);
    }
  }

  function syncObservation() {
    if (frameCallbacks && playing() && (diagnostics || (quality && supported && !failure))) {
      if (!frameCallback) frameCallback = video.requestVideoFrameCallback(decoded);
    } else {
      stopObservation();
    }
  }

  function refresh() {
    syncObservation();
    syncOutput();
    publish();
  }

  function resetSource() {
    releaseRenderer();
    stopObservation();
    sourceFps = 0;
    nativeAtTarget = buffering = false;
    failure = '';
    droppedAtStart = droppedFrames();
    skippedFrames = 0;
    warning.reset();
    refresh();
  }

  function discontinuity() {
    stopObservation();
    stopOutput();
    sourceFps = 0;
    nativeAtTarget = false;
    refresh();
  }

  const events = {
    emptied: resetSource,
    error: resetSource,
    resize: resetSource,
    loadedmetadata: refresh,
    playing() { buffering = false; refresh(); },
    waiting() { buffering = true; refresh(); },
    pause: refresh,
    ended: refresh,
    seeking: discontinuity,
    seeked() { buffering = false; refresh(); },
    ratechange: discontinuity,
  };
  for (const [type, listen] of Object.entries(events)) {
    video.addEventListener(type, listen, { signal: lifetime.signal });
  }
  document.addEventListener('visibilitychange', refresh, { signal: lifetime.signal });
  resetSource();

  return {
    setQuality(value) {
      const next = normalizeFpsBoostQuality(value);
      if (lifetime.signal.aborted || (next === quality && !failure)) return;
      const startObserving = !quality && !diagnostics;
      quality = next;
      releaseRenderer();
      if (startObserving) {
        sourceFps = 0;
        nativeAtTarget = false;
      }
      failure = '';
      skippedFrames = 0;
      droppedAtStart = droppedFrames();
      warning.reset();
      refresh();
    },
    setDiagnostics(enabled) {
      if (lifetime.signal.aborted || Boolean(enabled) === diagnostics) return;
      diagnostics = Boolean(enabled);
      queueSamples = [];
      renderer?.setDiagnostics(diagnostics);
      refresh();
    },
    destroy() {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      stopObservation();
      releaseRenderer();
      warning.reset();
      publish();
    },
  };
}
