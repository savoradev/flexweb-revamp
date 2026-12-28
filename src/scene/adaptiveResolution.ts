/**
 * Adaptive resolution stepping (Hugo, 2026-12-24: graphics at 150%
 * without lag, physics untouched; 2026-12-28: optimise WITHOUT
 * breaking the graphics — no visible quality drop for FPS).
 *
 * Honest dynamic resolution: the selected scale is the TARGET and is
 * rendered truly while the GPU keeps up. Under sustained load the
 * effective pixel ratio steps down inside a narrow band only: at a
 * 150% target the floor stays 125% (never 100% — that blur is
 * perceptible and Hugo rejected it). The 2026-12-28 playtest showed
 * the old reaction was too slow to matter (500 ms between 0.125 steps,
 * EMA alpha 0.15, and frames >= 120 ms excluded from the EMA entirely,
 * so the worst lag never triggered a step-down at all). Reaction is
 * now faster inside the same 125-150% band:
 *   - EMA is asymmetric: alpha 0.35 while frames worsen, 0.08 while
 *     they recover (fast to protect, slow to climb back);
 *   - severe frames feed the EMA clamped to 100 ms instead of being
 *     dropped (the controller only feeds continuous animation frames,
 *     so an idle showroom gap cannot poison it);
 *   - step-downs may adjust every 250 ms, and a very long EMA
 *     (> 26 ms) steps 0.25 at once (150% -> 125% in one adjustment);
 *   - step-ups need 1000 ms between adjustments and only ever move
 *     0.125, with a 13.0-19.5 ms dead band — hysteresis against
 *     oscillation, progressive return to the promised target.
 * Pure functions, unit-tested.
 */
export function nextAdaptivePixelRatio(
  current: number,
  target: number,
  floor: number,
  emaFrameMs: number,
  // Frame budget the mode defends: manual >=125% defends ~50 FPS inside
  // its narrow band; Auto (Hugo 2026-12-28: "essaie auto") defends
  // 30 FPS (33 ms) over a wide band down to the floor.
  budgetMs = 19.5
): number {
  const lo = Math.min(floor, target);
  if (emaFrameMs > budgetMs && current > lo) {
    const step = emaFrameMs > budgetMs * 1.35 ? 0.25 : 0.125;
    return Math.max(lo, current - step);
  }
  if (emaFrameMs < budgetMs * 0.67 && current < target) {
    return Math.min(target, current + 0.125);
  }
  return current;
}

/**
 * Auto resolution floor (iteration 4, Hugo: no more 50% blur —
 * 600x322 was unreadable). 80% of the 100% Auto target: at a
 * 1200x644 canvas that is 960x515, soft but legible, and the
 * structural gains of this iteration (traffic near-merge, MSAA 2,
 * one less spot light, cheaper bloom chain) pay for the 2.56x
 * pixels vs the old 50% floor. The quality tiers below are the
 * second line of defence instead of more blur.
 */
export const AUTO_RESOLUTION_FLOOR = 0.8;

/**
 * Auto quality tier stepping (Auto mode only): 0 = full auto quality,
 * 1 = shadow 512 + MSAA 0, 2 = + anisotropy 4, clarity/speed-blur
 * off, shadow refresh every 3rd driving frame. Bloom (threshold
 * 1.35) and shadows are NEVER switched off by Auto (iteration 4:
 * the old tier 2 killed both, a visible quality cliff); resolution
 * stops at the 80% floor above. Tier 1 now engages at EMA > 34 ms
 * (was > 45: at the old 50% floor Grid/Snow sat at 29-32 ms EMA,
 * blurry forever and the tier never fired). Back up only with real
 * headroom (hysteresis, timers owned by the caller).
 */
export function nextAutoTier(tier: number, emaFrameMs: number): number {
  if (emaFrameMs > 42 && tier < 2) return tier + 1;
  if (emaFrameMs > 34 && tier < 1) return tier + 1;
  if (emaFrameMs < 18 && tier > 0) return tier - 1;
  return tier;
}

/**
 * Asymmetric frame-time EMA. Worsening frames move it fast (alpha
 * 0.35: ~3 bad frames dominate), recovering frames move it slowly
 * (alpha 0.08) so a brief lull mid-crash does not bounce the
 * resolution back up. Input is clamped to 100 ms: a 235 ms dilated
 * frame counts as severe without one tab-switch hitch (seconds)
 * pinning the EMA at the floor for half a minute.
 */
export function nextFrameEmaMs(emaFrameMs: number, rawFrameMs: number): number {
  const sample = Math.min(rawFrameMs, 100);
  const alpha = sample > emaFrameMs ? 0.35 : 0.08;
  return emaFrameMs + (sample - emaFrameMs) * alpha;
}

/**
 * Minimum delay between resolution adjustments. Down-steps (EMA over
 * the 19.5 ms threshold) may fire every 250 ms; up-steps and dead-band
 * checks wait 1000 ms from the last adjustment, so recovery is
 * progressive and cannot oscillate against the fast down path.
 */
export function adaptiveAdjustIntervalMs(emaFrameMs: number): number {
  return emaFrameMs > 19.5 ? 250 : 1000;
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
  // Auto runs MSAA 2 (iteration 4): at the 80-100% Auto band the
  // grade clarity pass carries edge definition, and MSAA 4's
  // sample shading + resolve bandwidth was pure cost on the
  // integrated GPUs Auto exists for. High keeps 4, Ultra 8.
  const base =
    quality === 'medium' || quality === 'auto' ? 2 : quality === 'ultra' ? 8 : 4;
  if (pixelRatio >= 1.75) return Math.min(base, 2);
  if (pixelRatio >= 1.25) return Math.min(base, 2);
  return base;
}
