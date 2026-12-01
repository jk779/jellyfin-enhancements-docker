export const FPS_BOOST_TARGET = 60;
export const FPS_BOOST_QUALITIES = Object.freeze({
  0: 'Off',
  288: 'Very low',
  360: 'Low',
  480: 'Medium',
  720: 'High',
  1080: 'Ultra',
});

const QUALITY_HEIGHTS = [1080, 720, 480, 360, 288];
const CADENCE_WINDOW = 7;

export function normalizeFpsBoostQuality(value) {
  return Object.prototype.hasOwnProperty.call(FPS_BOOST_QUALITIES, value) ? Number(value) : 0;
}

export function inferenceSize(width, height, quality) {
  const shortSide = Math.min(width, height);
  const limit = Math.min(shortSide, quality);
  const scale = (QUALITY_HEIGHTS.find((tier) => tier <= limit) ?? limit) / shortSide;
  return {
    width: Math.floor(width * scale / 16) * 16,
    height: Math.floor(height * scale / 16) * 16,
  };
}

/** Estimate the cadence of presented source frames from media timestamps. */
export function createFrameCadence() {
  let previous = null;
  const durations = [];
  return {
    observe(metadata) {
      const before = previous;
      previous = metadata;
      if (!before) return 0;
      const frames = metadata.presentedFrames - before.presentedFrames;
      const duration = (metadata.mediaTime - before.mediaTime) / frames;
      if (frames <= 0 || !Number.isFinite(duration) || duration <= 0) return 0;
      durations.push(duration);
      if (durations.length < CADENCE_WINDOW) return 0;
      if (durations.length > CADENCE_WINDOW) durations.shift();
      const ordered = durations.slice().sort((a, b) => a - b);
      return 1 / ordered[Math.floor(CADENCE_WINDOW / 2)];
    },
    reset() {
      previous = null;
      durations.length = 0;
    },
  };
}

export function needsInterpolation(sourceFps, rate, nativeAtTarget) {
  // Allow fractional 60 fps sources and avoid mode changes on small cadence fluctuations.
  const threshold = nativeAtTarget ? FPS_BOOST_TARGET - 2 : FPS_BOOST_TARGET - 0.5;
  return sourceFps > 0 && sourceFps * rate < threshold;
}

export function interpolationDelay(sourceFps, rate) {
  return 1000 / (sourceFps * rate) + 1000 / FPS_BOOST_TARGET;
}

export function framePair(frames, time) {
  if (frames.length < 2 || time < frames[0].time) return null;
  for (let index = 1; index < frames.length; index++) {
    const after = frames[index];
    if (time > after.time) continue;
    const before = frames[index - 1];
    return { before, after, t: (time - before.time) / (after.time - before.time) };
  }
  return null;
}
