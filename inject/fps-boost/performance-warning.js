const WINDOW_MS = 5000;

/** Compare a continuous window of completed GPU presentations with the 60 fps target. */
export class PerformanceWarning {
  visible = false;
  samples = [];

  sample(start, end, frames) {
    const previous = this.samples.at(-1);
    if (previous && previous.end !== start) this.interrupt();
    this.samples.push({ start, end, fps: 1000 * frames / (end - start) });

    const cutoff = end - WINDOW_MS;
    while (this.samples[0].end <= cutoff) this.samples.shift();
    if (this.samples[0].start > cutoff) return;
    const average = this.samples.reduce(
      (sum, entry) => sum + (entry.end - Math.max(entry.start, cutoff)) * entry.fps,
      0,
    ) / WINDOW_MS;
    if (average < 50) this.visible = true;
    else if (average > 55) this.visible = false;
  }

  interrupt() {
    this.samples.length = 0;
  }

  reset() {
    this.interrupt();
    this.visible = false;
  }
}
