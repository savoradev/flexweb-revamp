/**
 * Windshield wiper motion model (Hugo, 2026-12-26). Pure helpers,
 * unit-tested; the controller integrates phase and the rig/shader
 * consume angle01 (0 = parked along the cowl, 1 = full sweep).
 *
 * Rain: frequency scales with density (~0.9 Hz full rain), low density
 * is intermittent (dwell parked for part of each cycle). Snow: slower
 * (0.45 Hz) and shorter arc. Manual-on (Y key) sweeps dry at 0.7 Hz.
 */

export type WiperMode = 'auto' | 'on' | 'off';

export interface WiperDrive {
  /** Whether the wipers should be cycling at all. */
  running: boolean;
  /** Cycles per second (one cycle = up + down + dwell). */
  freqHz: number;
  /** Fraction of the cycle spent parked (intermittent). */
  dwell: number;
  /** Sweep arc scale 0..1 (snow sweeps shorter). */
  arcScale: number;
}

export function wiperDrive(
  mode: WiperMode,
  rainDensity: number,
  snowDensity: number
): WiperDrive {
  const rain = Math.max(0, Math.min(1, rainDensity));
  const snow = Math.max(0, Math.min(1, snowDensity));
  if (mode === 'off') return { running: false, freqHz: 0, dwell: 0, arcScale: 1 };
  if (rain > 0.05) {
    return {
      running: true,
      freqHz: 0.32 + 0.58 * rain,
      // Intermittent below ~half density, continuous in real rain.
      dwell: Math.max(0, 0.55 - rain * 0.9),
      arcScale: 1,
    };
  }
  if (snow > 0.05) {
    return { running: true, freqHz: 0.45, dwell: 0.12, arcScale: 0.82 };
  }
  if (mode === 'on') return { running: true, freqHz: 0.7, dwell: 0, arcScale: 1 };
  return { running: false, freqHz: 0, dwell: 0, arcScale: 1 };
}

/**
 * Blade angle01 for a cycle phase (any real, wraps). Parked during the
 * dwell fraction, then one smooth up-down sweep (cosine ease both
 * ends, like a real linkage).
 */
export function wiperAngle01(phase: number, dwell: number, arcScale = 1): number {
  const t = phase - Math.floor(phase);
  const d = Math.max(0, Math.min(0.9, dwell));
  if (t < d) return 0;
  const u = (t - d) / (1 - d);
  return (0.5 - 0.5 * Math.cos(u * Math.PI * 2)) * arcScale;
}

/** Next mode for the Y key: auto -> on -> off -> auto. */
export function nextWiperMode(mode: WiperMode): WiperMode {
  return mode === 'auto' ? 'on' : mode === 'on' ? 'off' : 'auto';
}
