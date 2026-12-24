/**
 * Adaptive resolution stepping (Hugo, 2026-12-24: graphics at 150%
 * without lag, physics untouched).
 *
 * Honest dynamic resolution: the selected scale is the TARGET. When
 * the frame-time EMA says the GPU cannot hold it, the effective pixel
 * ratio steps down by 0.125 (never below `floor`) until frames recover,
 * then steps back up to the target. At 150% the floor is 125%, so a
 * struggling GPU trades a little supersampling for a stable framerate
 * instead of lagging at a fixed 150%; a GPU that keeps up renders a
 * true 150% the whole time. Pure function, unit-tested.
 */
export function nextAdaptivePixelRatio(
  current: number,
  target: number,
  floor: number,
  emaFrameMs: number
): number {
  const lo = Math.min(floor, target);
  if (emaFrameMs > 19.5 && current > lo) {
    return Math.max(lo, current - 0.125);
  }
  if (emaFrameMs < 13.0 && current < target) {
    return Math.min(target, current + 0.125);
  }
  return current;
}

/**
 * MSAA samples for the composer targets, capped by effective pixel
 * ratio: supersampling already antialiases, so at 150% MSAA 2 reads
 * like MSAA 4-8 at 100% while costing a fraction of the sample
 * shading/bandwidth. This cap is what makes Ultra + 150% viable.
 */
export function msaaSamplesForQuality(
  quality: string,
  pixelRatio: number,
  isSoftwareGl: boolean
): number {
  if (isSoftwareGl) return 0;
  const base = quality === 'medium' ? 2 : quality === 'ultra' ? 8 : 4;
  if (pixelRatio >= 1.75) return Math.min(base, 2);
  if (pixelRatio >= 1.25) return Math.min(base, 2);
  return base;
}
