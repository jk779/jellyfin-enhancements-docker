# Framerate-Boost

This modules code uses the [GNU AGPL v3](LICENSE). The vendored Framegen runtime
and model files carry their own terms as described below.

This browser ES module adds Framegen interpolation to an existing
`HTMLVideoElement` and presents the result on a WebGPU canvas. Copy this
directory with its model assets or import it from your bundler.

```js
import { createFpsBoost } from './fps-boost/index.js';
import { framegenModel } from './fps-boost/framegen/model.js';

const boost = createFpsBoost(video, canvas, {
  quality: 480,
  model: framegenModel,
  onStatus({ active, performanceWarning }) {
    canvas.style.visibility = active ? 'visible' : 'hidden';
    warning.hidden = !performanceWarning;
  },
});

boost.setDiagnostics(true);
// Apply a new quality, or use 0 to turn the boost off.
boost.setQuality(720);
// Destroy the session when removing the player.
boost.destroy();
```

Position the canvas over the video with matching sizing and object fit, and
set `pointer-events: none` so the video keeps receiving input. The host owns
controls, styling, preferences, and playback. Use a secure context with
WebGPU and video frame callbacks, and video that the page can capture
(same-origin, local files, or media served with CORS).

The target is 60 fps. The quality values 288, 360, 480, 720, and 1080 limit
the short side of the inference input while the canvas keeps source resolution.
The module estimates source cadence from media timestamps and the count of
frames submitted for composition. The estimate follows variable frame rates
and can be affected by frames dropped before composition. Playback that
already reaches the target uses the native picture.

Interpolation buffers roughly one source frame plus one output tick. The
status reports the picture delay in wall-clock milliseconds as `delayMs`
and in media milliseconds as `mediaDelayMs`.
The module leaves the video's media clock and audio running, so callers
that synchronize audio or other playback to the interpolated picture should
account for this delay. The native picture also remains available during
seeks, stalls, and renderer failures. The warning follows a five-second
window of completed GPU output, activates below 50 fps, and clears above
55 fps. Enabling diagnostics adds queue latency and GPU timing samples
where supported.

Framegen's `rt.js` and `rt_v7s` model files are unchanged from
[Framegen revision 9641808](https://github.com/MONZikWasTaken/Framegen/tree/964180848e072163c2098b618a74ae037d5a82d2).
The runtime uses the [MIT license](framegen/LICENSE). Keep the
[separate model terms](framegen/WEIGHTS_LICENSE.md) with any redistribution
of the weights. To use another compatible model, pass its
`model: { weightsUrl, manifestUrl }` and omit the bundled model import and
weight files.
