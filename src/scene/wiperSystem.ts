/**
 * Windshield wiper motion model (Hugo, 2026-12-26/27). Pure helpers,
 * unit-tested; the controller integrates phase and the rig/shader
 * consume angle01 (0 = parked along the cowl, 1 = full sweep).
 *
 * Layout: TANDEM (parallel), like the real G82/F82/X7 — both blades
 * park pointing at the passenger side (-X, driver is +X) and sweep
 * together toward the driver A-pillar. Hugo 2026-12-27: "vont pas
 * jusqu'au fond et bougent toujours pas de la bonne façon". Measured
 * against the 3 cars' glass bboxes, the old angles were the cause:
 * driver park 79deg put the tip 12.6 cm up the glass slope (11deg
 * above horizontal, floating diagonally instead of lying on the
 * cowl), and driver top -19deg stopped the tip ~20 cm short of the
 * driver glass edge. New geometry (rig pivots also dropped 35 mm
 * down-slope, under the glass bottom edge like the real cowl pivots):
 *   park: driver 85.5deg (4.5deg above horizontal, tip 1.7 cm above
 *         the glass bottom edge), passenger 89deg (tip right at the
 *         passenger bottom corner), stacked with a constant 3.5deg
 *         offset so the overlapping blades stay ~4 cm apart.
 *   top:  driver -29deg (tip 8.6-12.3 cm from the driver glass edge
 *         depending on car, hugging the A-pillar), passenger
 *         -25.5deg (tip past centre, passenger top corner left
 *         unswept like a real tandem system).
 *   arc 114.5deg both blades, offset constant through the sweep
 *   (parallel linkage: both shafts do exactly the same motion).
 *
 * Timing: real crank-rocker four-bar kinematics, not a cosine. The
 * motor crank turns at constant speed; the rocker (wiper shaft)
 * slows to a stop at both dead centres (park + reversal), is fastest
 * past mid-stroke, peaks late on the up stroke and early on the
 * return, and the return takes less crank rotation than the up
 * stroke (quick return, up = 51.9% of the cycle here). Link lengths
 * below are a textbook tandem set (ground 2.2, crank 0.35, rocker
 * 0.5, coupler 2.3 -> 97.3deg rocker swing, normalised to 0..1 and
 * mapped onto the 114.5deg blade arc). The sweep itself always runs
 * at a believable linkage speed (~1.05 s up+down in full rain,
 * ~1.45 s in drizzle); intermittent rain adds parked dwell BETWEEN
 * sweeps instead of slowing the sweep into slow motion. Snow sweeps
 * slower and shorter. Manual-on (Y) sweeps dry at normal speed.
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

/**
 * Per-blade sweep geometry, degrees from vertical in the glass plane.
 * Positive = tilted toward the passenger side (park), negative =
 * past vertical toward the driver A-pillar (top of sweep). Both
 * blades share the same sign convention and move together; the
 * constant 3.5deg offset between them is the stacked park / shorter
 * passenger reach. Single source for the 3D rig AND the shader
 * clearing sector so the wiped area matches the real blades.
 */
export const WIPER_BLADES = [
  { side: 'driver', parkDeg: 85.5, topDeg: -29 },
  { side: 'passenger', parkDeg: 89, topDeg: -25.5 },
] as const;

/** Blade angle (deg from vertical) for a blade at sweep angle01. */
export function wiperBladeDeg(bladeIndex: number, angle01: number): number {
  const b = WIPER_BLADES[Math.max(0, Math.min(WIPER_BLADES.length - 1, bladeIndex))];
  const a = Math.max(0, Math.min(1, angle01));
  return b.parkDeg + (b.topDeg - b.parkDeg) * a;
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
    // Sweep time (up+down) shrinks with density; dwell is the parked
    // pause between sweeps, gone in real rain. freq = (1-dwell)/sweep.
    const sweepSec = 1.45 - 0.4 * rain;
    const dwell = Math.max(0, Math.min(0.62, 0.78 - rain * 1.15));
    return { running: true, freqHz: (1 - dwell) / sweepSec, dwell, arcScale: 1 };
  }
  if (snow > 0.05) {
    // Slower, shorter arc, short pause: pushing snow, not slapping it.
    const sweepSec = 1.6;
    const dwell = 0.16;
    return { running: true, freqHz: (1 - dwell) / sweepSec, dwell, arcScale: 0.85 };
  }
  if (mode === 'on') return { running: true, freqHz: 1 / 1.35, dwell: 0, arcScale: 1 };
  return { running: false, freqHz: 0, dwell: 0, arcScale: 1 };
}

/**
 * Crank-rocker linkage (see header). Crank centre at origin, rocker
 * pivot at (LINK_D, 0); rocker angle solved by circle intersection
 * (upper branch). PHI_PARK / THETA_MIN / THETA_MAX are the dead
 * centres of this link set, precomputed to machine precision.
 */
const LINK_D = 2.2;
const LINK_R = 0.35;
const LINK_H = 0.5;
const LINK_L = 2.3;
const LINK_PHI_PARK = 2.9321495268578577;
const LINK_THETA_MIN = -2.195956639024571;
const LINK_THETA_MAX = -0.49827327153158063;

/** Fraction of the sweep cycle spent on the up stroke (quick return). */
export const WIPER_UP_FRAC = 0.5189631367447;

function rockerTheta(phi: number): number {
  const ax = LINK_R * Math.cos(phi);
  const ay = LINK_R * Math.sin(phi);
  const dx = ax - LINK_D;
  const dy = ay;
  const dist = Math.hypot(dx, dy);
  const a = (LINK_H * LINK_H - LINK_L * LINK_L + dist * dist) / (2 * dist);
  const hh = Math.sqrt(Math.max(0, LINK_H * LINK_H - a * a));
  const xm = LINK_D + (a * dx) / dist;
  const ym = (a * dy) / dist;
  return Math.atan2(ym + (hh * dx) / dist, xm - (hh * dy) / dist - LINK_D);
}

/**
 * Blade angle01 for a cycle phase (any real, wraps). Parked during
 * the dwell fraction, then one sweep driven by the crank-rocker
 * above: zero velocity at park and at the top reversal, fastest
 * past mid-stroke, return stroke quicker than the up stroke — the
 * blade never snaps, bounces, or moves at constant speed.
 */
export function wiperAngle01(phase: number, dwell: number, arcScale = 1): number {
  const t = phase - Math.floor(phase);
  const d = Math.max(0, Math.min(0.9, dwell));
  if (t < d) return 0;
  const u = (t - d) / (1 - d);
  const theta = rockerTheta(LINK_PHI_PARK + u * Math.PI * 2);
  const a = (theta - LINK_THETA_MIN) / (LINK_THETA_MAX - LINK_THETA_MIN);
  return Math.max(0, Math.min(1, a)) * arcScale;
}

/** Next mode for the Y key: auto -> on -> off -> auto. */
export function nextWiperMode(mode: WiperMode): WiperMode {
  return mode === 'auto' ? 'on' : mode === 'on' ? 'off' : 'auto';
}
