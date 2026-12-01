const STAGES = ['prep', 'interpolation'];
const SAMPLE_INTERVAL_MS = 1000;
const MAX_SAMPLES = 8;

export function emptyGpuMetrics() {
  return { gpuLoad: null, gpuPrepMs: null, gpuInterpolationMs: null };
}

/** Sparse GPU timestamps estimate the time spent in Framegen's compute passes. */
export class GpuTiming {
  constructor(supported) {
    this.supported = supported;
    this.setEnabled(false);
  }

  setEnabled(enabled) {
    this.enabled = this.supported && enabled;
    this.enabledAt = performance.now();
    this.stages = Object.fromEntries(STAGES.map((stage) => [stage, {
      executions: [], samples: [], lastSampleAt: -Infinity, pending: false,
    }]));
  }

  measure(stage, run) {
    if (!this.enabled) {
      run(false);
      return;
    }
    const state = this.stages[stage];
    const now = performance.now();
    this.prune(state, now);
    state.executions.push(now);
    const measure = !state.pending && now - state.lastSampleAt >= SAMPLE_INTERVAL_MS;
    const timing = run(measure);
    if (!measure) return;
    state.lastSampleAt = now;
    if (!timing) return;
    state.pending = true;
    void timing.then((milliseconds) => {
      if (Number.isFinite(milliseconds) && milliseconds >= 0) {
        state.samples.push(milliseconds);
        if (state.samples.length > MAX_SAMPLES) state.samples.shift();
      }
    }, () => {
      state.samples.length = 0;
    }).finally(() => {
      state.pending = false;
    });
  }

  prune(state, now) {
    while (state.executions.length && state.executions[0] <= now - SAMPLE_INTERVAL_MS) {
      state.executions.shift();
    }
  }

  snapshot() {
    if (!this.enabled) return emptyGpuMetrics();
    const now = performance.now();
    const elapsed = Math.min(SAMPLE_INTERVAL_MS, now - this.enabledAt);
    let workMs = 0;
    let complete = true;
    const averages = STAGES.map((stage) => {
      const state = this.stages[stage];
      this.prune(state, now);
      if (state.samples.length === 0) {
        if (state.executions.length > 0) complete = false;
        return null;
      }
      const average = state.samples.reduce((sum, value) => sum + value, 0) / state.samples.length;
      workMs += average * state.executions.length;
      return average;
    });
    return {
      gpuLoad: elapsed >= 500 && complete && averages.some((value) => value !== null)
        ? Math.min(100, 100 * workMs / elapsed) : null,
      gpuPrepMs: averages[0],
      gpuInterpolationMs: averages[1],
    };
  }
}
