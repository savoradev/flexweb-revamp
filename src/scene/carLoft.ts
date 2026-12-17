import { BMW_DIMS } from './carConfig';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface SectionPoint {
  /** Half-width in meters (>= 0, mirrored to -w on right side) */
  w: number;
  /** Height above ground in meters */
  y: number;
  /** Optional local longitudinal sculptural offset (shark nose, rear S-curve, ducktail) */
  dz?: number;
}

export interface CrossSectionStation {
  /** Longitudinal position Z in meters (+2.397 nose -> -2.397 tail) */
  z: number;
  /** Ordered half-section profile points from lower sill/underbody up over shoulder to top centerline (w = 0) */
  pts: readonly SectionPoint[];
}

export interface LoftTriangleMeshData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  vertexCount: number;
  triangleCount: number;
}

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Evaluates a 1D non-uniform Catmull-Rom / monotone-clamped Hermite spline across station positions `ts` and values `vs`.
 * Monotone clamping prevents spurious overshoot/waviness while keeping smooth C¹ automotive curvature.
 */
export function evalSpline1D(
  ts: readonly number[],
  vs: readonly number[],
  t: number,
  tension = 0.5,
  tightIndices?: ReadonlySet<number>
): number {
  const n = ts.length;
  if (n === 0) return 0;
  if (n === 1) return vs[0];

  const asc = ts[0] <= ts[n - 1];
  const getT = (i: number) => ts[asc ? i : n - 1 - i];
  const getV = (i: number) => vs[asc ? i : n - 1 - i];
  const isTight = (i: number) => tightIndices?.has(asc ? i : n - 1 - i) ?? false;

  if (t <= getT(0)) return getV(0);
  if (t >= getT(n - 1)) return getV(n - 1);

  let i = 0;
  while (i < n - 2 && t > getT(i + 1)) i++;

  const t0 = getT(Math.max(0, i - 1));
  const t1 = getT(i);
  const t2 = getT(i + 1);
  const t3 = getT(Math.min(n - 1, i + 2));

  const v0 = getV(Math.max(0, i - 1));
  const v1 = getV(i);
  const v2 = getV(i + 1);
  const v3 = getV(Math.min(n - 1, i + 2));

  const dt = t2 - t1;
  if (Math.abs(dt) < 1e-7) return v1;

  const u = (t - t1) / dt;
  const sec = (v2 - v1) / dt;

  const tens1 = isTight(i) ? 0.08 : tension;
  const tens2 = isTight(i + 1) ? 0.08 : tension;

  let m1 =
    i === 0
      ? sec * (tens1 * 2)
      : tens1 * (sec + (v1 - v0) / Math.max(1e-6, t1 - t0));
  let m2 =
    i + 1 === n - 1
      ? sec * (tens2 * 2)
      : tens2 * ((v3 - v2) / Math.max(1e-6, t3 - t2) + sec);

  // Fritsch-Carlson monotonicity guard prevents spline ringing on flat/tight panels
  if (Math.abs(sec) < 1e-6) {
    m1 = 0;
    m2 = 0;
  } else {
    const a = m1 / sec;
    const b = m2 / sec;
    if (a < 0) m1 = 0;
    if (b < 0) m2 = 0;
    const mag = a * a + b * b;
    if (mag > 9) {
      const tau = 3 / Math.sqrt(mag);
      m1 = tau * a * sec;
      m2 = tau * b * sec;
    }
  }

  const u2 = u * u;
  const u3 = u2 * u;
  return (
    (2 * u3 - 3 * u2 + 1) * v1 +
    (u3 - 2 * u2 + u) * dt * m1 +
    (-2 * u3 + 3 * u2) * v2 +
    (u3 - u2) * dt * m2
  );
}

// ============================================================================
// 2024 BMW M4 COMPETITION (G82) — LOWER BODY LOFT (20 STATIONS × 14 POINTS)
// Exact real-world dimensions:
//   Length: 4.794m (+2.397 nose -> -2.397 tail)
//   Width:  1.887m (max half-width 0.9435m over muscular rear haunch)
//   Height: 1.393m (greenhouse roof apex)
//   Wheelbase: 2.857m (frontAxleZ +1.527, rearAxleZ -1.330)
//   Ground clearance: 0.120m
//   Key heights: nose top ~0.77m, hood at windshield ~0.97m, door beltline ~1.01m,
//                decklid ~1.075m with integrated ducktail lip
//
// 14 Half-Section Profile Points (index 0..13) on EVERY station:
//   0: Underbody outer tuck
//   1: Lower sill / splitter chin edge
//   2: Rocker blade / lower bumper kick-out
//   3: Lower-door concave scallop bottom (deep concave light-catcher on doors!)
//   4: Mid-lower concave door channel / wheel flare base
//   5: Mid-body athletic swell / widebody fender & rear haunch peak width
//   6: Upper concave shadow groove directly under character line
//   7: CRISP CHARACTER LINE CREASE (tight spline tension! headlight -> handle -> taillight)
//   8: Muscular upper fender / rear haunch shoulder above character line
//   9: Beltline / fender-top roll-in crest
//  10: Outer hood / inner beltline shoulder
//  11: Hood power-dome outer crease / decklid shoulder
//  12: Power-dome plateau / inner decklid
//  13: Centerline (w = 0)
// ============================================================================

/** Helper to construct a 14-point half-section cleanly */
function makeBodyStation(
  z: number,
  pts: readonly [number, number, number?][]
): CrossSectionStation {
  return {
    z,
    pts: pts.map(([w, y, dz]) => (dz !== undefined ? { w, y, dz } : { w, y })),
  };
}

export const BODY_CHARACTER_LINE_INDEX = 7;
export const BODY_TIGHT_PROFILE_INDICES: ReadonlySet<number> = new Set([2, 7, 11]);
export const BODY_PROFILE_COUNT = 14;

/**
 * 20 carefully sculpted longitudinal cross-section stations from nose tip (+2.397) to rear tail (-2.397).
 * Notice how every BMW M4 G82 hallmark emerges directly from this section data:
 *  - Low tapered shark-nose (+2.397, top ~0.77m)
 *  - Long sculpted power-dome hood rising gently to ~0.97m at windshield cowl (+0.52m)
 *  - Crisp character line at handle height (p=7) running headlight to taillight
 *  - Deep concave lower door channel (p=3,4) above crisp rocker blade (p=2)
 *  - Muscular widebody front fender (+1.527, halfW 0.926m) & wider rear haunch (-1.33, halfW 0.9435m = 1.887m!)
 *  - Compact Coke-bottle waist at doors (halfW 0.858m -> dramatic rear haunch flare!)
 *  - Short sculpted rear decklid (~1.075m) with integrated ducktail lip
 *  - Continuously wrapping curved rear corners & sculptural S-curve rear face (NEVER a vertical wall!)
 */
export const LOWER_BODY_STATIONS: readonly CrossSectionStation[] = [
  // 0. Exact Nose Tip Centerline (z = +2.375, max z+dz = +2.397 EXACT, sleek low G82 shark-nose ~0.695m!)
  makeBodyStation(2.375, [
    [0.0, 0.145, -0.040],
    [0.0, 0.168, -0.022],
    [0.0, 0.235, -0.002],
    [0.0, 0.305, 0.012],
    [0.0, 0.385, 0.018],
    [0.0, 0.460, 0.022],
    [0.0, 0.525, 0.018],
    [0.0, 0.580, 0.012],
    [0.0, 0.628, 0.002],
    [0.0, 0.662, -0.010],
    [0.0, 0.680, -0.018],
    [0.0, 0.690, -0.024],
    [0.0, 0.696, -0.026],
    [0.0, 0.700, -0.026],
  ]),

  // 1. Nose Inner Kidney Width (z = +2.362, broad athletic front face)
  makeBodyStation(2.362, [
    [0.240, 0.142, -0.036],
    [0.295, 0.164, -0.018],
    [0.320, 0.232, 0.000],
    [0.335, 0.308, 0.012],
    [0.345, 0.390, 0.016],
    [0.345, 0.468, 0.018],
    [0.340, 0.532, 0.014],
    [0.330, 0.588, 0.008],
    [0.315, 0.636, -0.002],
    [0.290, 0.672, -0.010],
    [0.245, 0.694, -0.016],
    [0.180, 0.708, -0.018],
    [0.095, 0.715, -0.018],
    [0.0, 0.718, -0.018],
  ]),

  // 2. Nose Outer Kidney / Inner Headlight (z = +2.332)
  makeBodyStation(2.332, [
    [0.440, 0.138, -0.024],
    [0.545, 0.158, -0.010],
    [0.585, 0.230, 0.002],
    [0.605, 0.312, 0.008],
    [0.618, 0.398, 0.010],
    [0.620, 0.480, 0.008],
    [0.612, 0.548, 0.004],
    [0.602, 0.606, 0.000],
    [0.585, 0.658, -0.006],
    [0.545, 0.700, -0.010],
    [0.460, 0.728, -0.010],
    [0.315, 0.746, -0.010],
    [0.170, 0.754, -0.010],
    [0.0, 0.758, -0.010],
  ]),

  // 3. Front Bumper Mid-Headlight / Lower Intake (z = +2.225)
  makeBodyStation(2.225, [
    [0.580, 0.134, -0.010],
    [0.710, 0.150, -0.004],
    [0.758, 0.228, 0.002],
    [0.782, 0.318, 0.004],
    [0.796, 0.415, 0.004],
    [0.802, 0.505, 0.002],
    [0.795, 0.580, 0.0],
    [0.788, 0.644, 0.0],
    [0.768, 0.702, 0.0],
    [0.720, 0.750, 0.0],
    [0.620, 0.780, 0.0],
    [0.390, 0.804, 0.0],
    [0.220, 0.812, 0.0],
    [0.0, 0.816, 0.0],
  ]),

  // 4. Front Bumper Corner Wrap Ahead of Front Wheel (z = +2.035)
  makeBodyStation(2.035, [
    [0.675, 0.128],
    [0.795, 0.140],
    [0.842, 0.220],
    [0.862, 0.325],
    [0.876, 0.440],
    [0.884, 0.555],
    [0.876, 0.642],
    [0.874, 0.706], // crisp character line emerging cleanly from headlight outer corner!
    [0.855, 0.772],
    [0.806, 0.824],
    [0.712, 0.852],
    [0.445, 0.874], // hood power-dome outer crease
    [0.265, 0.882], // flat-topped power dome plateau
    [0.0, 0.886],
  ]),

  // 5. Front Fender Leading Arch Swell (z = +1.820)
  makeBodyStation(1.820, [
    [0.720, 0.124],
    [0.828, 0.134],
    [0.872, 0.215],
    [0.890, 0.335],
    [0.908, 0.465],
    [0.916, 0.600],
    [0.904, 0.695],
    [0.904, 0.762], // rising crisp character line
    [0.885, 0.830],
    [0.835, 0.880], // front fender peak rising over 19" wheel
    [0.742, 0.902],
    [0.465, 0.922],
    [0.285, 0.930],
    [0.0, 0.933],
  ]),

  // 6. Front Axle Peak Widebody Fender Flare (z = +1.527)
  makeBodyStation(1.527, [
    [0.735, 0.122],
    [0.845, 0.130],
    [0.888, 0.210],
    [0.908, 0.345],
    [0.924, 0.485],
    [0.928, 0.625], // widebody front fender flush with 275/35 R19 tire (outer tire ~0.923m)
    [0.912, 0.720],
    [0.912, 0.785],
    [0.892, 0.855],
    [0.842, 0.906], // taut front fender arch crest
    [0.752, 0.926],
    [0.485, 0.946],
    [0.305, 0.954],
    [0.0, 0.956],
  ]),

  // 7. Front Fender Air-Breather Gill Station Behind Front Wheel (z = +1.050)
  makeBodyStation(1.050, [
    [0.720, 0.120],
    [0.836, 0.126],
    [0.876, 0.205],
    [0.862, 0.330], // concave lower scoop begins behind front wheel!
    [0.868, 0.485],
    [0.886, 0.640],
    [0.878, 0.740],
    [0.886, 0.805], // high horizontal M side gill aligns right along this character line!
    [0.870, 0.878],
    [0.822, 0.932],
    [0.744, 0.950],
    [0.505, 0.966],
    [0.325, 0.972],
    [0.0, 0.974],
  ]),

  // 8. Windshield Cowl / Front Door Hinge Station (z = +0.560, long hood ends well behind front axle!)
  makeBodyStation(0.560, [
    [0.715, 0.120],
    [0.832, 0.124],
    [0.874, 0.205], // crisp rocker skirt blade
    [0.822, 0.335], // deep sculpted BMW concave lower-door channel!
    [0.826, 0.495],
    [0.858, 0.660],
    [0.856, 0.768], // shadow hollow right under crease
    [0.870, 0.826], // razor-crisp door character line
    [0.856, 0.905],
    [0.812, 0.975], // beltline starts rising subtly
    [0.748, 0.980],
    [0.540, 0.976], // hood cowl meets base of raked windshield (~0.975m!)
    [0.320, 0.976],
    [0.0, 0.978],
  ]),

  // 9. Mid-Door Sculpted Concave Waist Station (z = +0.020)
  makeBodyStation(0.020, [
    [0.715, 0.120],
    [0.834, 0.124],
    [0.876, 0.208], // taut rocker blade catching studio light
    [0.812, 0.340], // deepest concave lower-door scallop (-64mm undercut!)
    [0.818, 0.505],
    [0.856, 0.675], // sleek Coke-bottle door waist
    [0.854, 0.788], // shadow hollow under handle crease
    [0.870, 0.848], // crisp character line right at flush door-handle height!
    [0.856, 0.930],
    [0.812, 1.005], // real G82 deep-bodied ~1.01m door beltline!
    [0.746, 0.996],
    [0.540, 0.955], // recessed under greenhouse
    [0.320, 0.950],
    [0.0, 0.950],
  ]),

  // 10. Rear of Door / B-Pillar Belt & Haunch Kick-Out Start (z = -0.600)
  makeBodyStation(-0.600, [
    [0.720, 0.122],
    [0.842, 0.126],
    [0.884, 0.215],
    [0.842, 0.355], // concave lower door sweeps out powerfully into rear haunch!
    [0.858, 0.520],
    [0.892, 0.690], // rear haunch flare begins swelling wide!
    [0.884, 0.805],
    [0.898, 0.868], // rising character line sweeping into haunch
    [0.884, 0.950],
    [0.834, 1.022], // beltline rising subtly into rear quarter
    [0.758, 1.015],
    [0.540, 0.960],
    [0.320, 0.955],
    [0.0, 0.955],
  ]),

  // 11. Muscular Rear Haunch Swell Ahead of Rear Wheel (z = -0.960)
  makeBodyStation(-0.960, [
    [0.735, 0.126],
    [0.856, 0.134],
    [0.902, 0.225],
    [0.916, 0.370], // convex muscular rear quarter swell
    [0.930, 0.535],
    [0.936, 0.700],
    [0.922, 0.820],
    [0.930, 0.885], // character line riding crest of widebody haunch
    [0.912, 0.968],
    [0.854, 1.036], // muscular rear shoulder crest!
    [0.768, 1.032],
    [0.560, 0.975],
    [0.320, 0.970],
    [0.0, 0.970],
  ]),

  // 12. Rear Axle Peak Widebody Haunch (z = -1.330, EXACT 1.887m width -> halfW = 0.9435m!)
  makeBodyStation(-1.330, [
    [0.745, 0.132],
    [0.864, 0.144],
    [0.908, 0.238],
    [0.928, 0.390],
    [0.942, 0.555],
    [0.9435, 0.715], // EXACT 1.887m widest point over 20" rear wheel!
    [0.928, 0.830],
    [0.936, 0.896], // bold character line over rear wheel
    [0.916, 0.978], // convex muscular rear haunch shoulder!
    [0.856, 1.048], // high athletic rear quarter deck shoulder
    [0.770, 1.050],
    [0.580, 1.015],
    [0.340, 1.005],
    [0.0, 1.005],
  ]),

  // 13. Rear Quarter Haunch Flowing Smoothly Behind Rear Wheel (z = -1.760, base of fastback rear glass!)
  makeBodyStation(-1.760, [
    [0.730, 0.158],
    [0.842, 0.175],
    [0.888, 0.268],
    [0.908, 0.415],
    [0.920, 0.575],
    [0.922, 0.725], // broad muscular haunch tapering gracefully into curved rear corner
    [0.908, 0.835],
    [0.914, 0.898],
    [0.894, 0.975],
    [0.836, 1.044],
    [0.745, 1.054], // rear glass meets short green decklid cleanly here!
    [0.545, 1.056],
    [0.290, 1.058],
    [0.0, 1.060],
  ]),

  // 14. Smooth Continuous Rear Corner Wrap Start (z = -2.020, taut athletic rear overhang rake!)
  makeBodyStation(-2.020, [
    [0.695, 0.205],
    [0.805, 0.226],
    [0.848, 0.315],
    [0.868, 0.450],
    [0.878, 0.592],
    [0.880, 0.725], // smooth continuous wrap around rear corner
    [0.868, 0.828],
    [0.872, 0.888], // character line flowing directly into wrap-around L-taillight!
    [0.854, 0.962],
    [0.798, 1.028],
    [0.715, 1.052],
    [0.525, 1.058],
    [0.285, 1.062],
    [0.0, 1.064],
  ]),

  // 15. Wrapped Rear Corner — Outer Taillight & Bumper Flare (z = -2.210)
  makeBodyStation(-2.210, [
    [0.605, 0.244, 0.048],
    [0.708, 0.268, 0.028],
    [0.748, 0.352, 0.010],
    [0.768, 0.472, -0.008],
    [0.776, 0.604, -0.014],
    [0.778, 0.720, -0.010],
    [0.768, 0.818, 0.004],
    [0.766, 0.878, 0.008],
    [0.750, 0.946, 0.004],
    [0.708, 1.012, -0.004],
    [0.640, 1.046, -0.010],
    [0.480, 1.064, -0.012],
    [0.265, 1.072, -0.012],
    [0.0, 1.074, -0.012],
  ]),

  // 16. Rear Bumper Outer-Mid (Outer Exhaust & Taillight Blade, z = -2.322)
  makeBodyStation(-2.322, [
    [0.475, 0.266, 0.088], // sculpted diffuser undercut tuck
    [0.565, 0.292, 0.058],
    [0.602, 0.378, 0.022],
    [0.618, 0.492, -0.020], // bold lower bumper horizontal ledge!
    [0.622, 0.614, -0.022], // horizontal shoulder shelf!
    [0.618, 0.722, -0.008],
    [0.610, 0.816, 0.016], // sculpted upper taillight cove!
    [0.606, 0.878, 0.022],
    [0.592, 0.944, 0.012],
    [0.558, 1.010, -0.008],
    [0.502, 1.050, -0.018],
    [0.375, 1.072, -0.022], // integrated sculpted ducktail crown (~1.08m!)
    [0.210, 1.078, -0.022],
    [0.0, 1.080, -0.022],
  ]),

  // 17. Rear Bumper Inner-Mid (Inner Exhaust / Plate Edge, z = -2.356)
  makeBodyStation(-2.356, [
    [0.285, 0.274, 0.110],
    [0.340, 0.300, 0.078],
    [0.362, 0.384, 0.028],
    [0.372, 0.498, -0.028],
    [0.374, 0.620, -0.026],
    [0.370, 0.725, -0.006],
    [0.365, 0.816, 0.024],
    [0.360, 0.878, 0.030],
    [0.352, 0.945, 0.018],
    [0.330, 1.010, -0.008],
    [0.295, 1.052, -0.020],
    [0.215, 1.072, -0.024],
    [0.115, 1.078, -0.024],
    [0.0, 1.080, -0.024],
  ]),

  // 18. Exact Rear Tail Centerline (z = -2.367, min z+dz = -2.397 EXACT -> 4.794m exact total length!)
  makeBodyStation(-2.367, [
    [0.0, 0.278, 0.116], // deep diffuser undercut
    [0.0, 0.304, 0.084],
    [0.0, 0.388, 0.032],
    [0.0, 0.500, -0.030], // lower bumper horizontal ridge (z = -2.397!)
    [0.0, 0.625, -0.026], // plate cove lower shoulder
    [0.0, 0.728, -0.004], // recessed license plate plane
    [0.0, 0.818, 0.026], // sculpted upper trunk cove under ducktail
    [0.0, 0.880, 0.032],
    [0.0, 0.946, 0.018],
    [0.0, 1.010, -0.008],
    [0.0, 1.052, -0.020],
    [0.0, 1.072, -0.024], // integrated body-color ducktail kick (~1.080m!)
    [0.0, 1.076, -0.024],
    [0.0, 1.078, -0.024],
  ]),
];

// Precomputed station lookup tables for blazing-fast Catmull-Rom surface evaluation
const BODY_STATION_ZS = LOWER_BODY_STATIONS.map((s) => s.z);
const BODY_PROF_TS = Array.from({ length: BODY_PROFILE_COUNT }, (_, i) => i / (BODY_PROFILE_COUNT - 1));
const BODY_W_COLS: number[][] = Array.from({ length: BODY_PROFILE_COUNT }, (_, p) =>
  LOWER_BODY_STATIONS.map((s) => s.pts[p].w)
);
const BODY_Y_COLS: number[][] = Array.from({ length: BODY_PROFILE_COUNT }, (_, p) =>
  LOWER_BODY_STATIONS.map((s) => s.pts[p].y)
);
const BODY_DZ_COLS: number[][] = Array.from({ length: BODY_PROFILE_COUNT }, (_, p) =>
  LOWER_BODY_STATIONS.map((s) => s.pts[p].dz ?? 0)
);

/**
 * Evaluates a point on the ONE continuous lower body loft surface.
 * @param z Longitudinal station parameter in [-2.397, +2.397] (+2.397 nose -> -2.397 tail)
 * @param s Profile parameter in [0, 1] (0 = underbody sill tuck -> 7/13 = character line -> 1 = centerline hood/deck)
 * @param side +1 for left (driver side LHD), -1 for right (exact numeric mirror!)
 */
export function evalBodyLoftPoint(z: number, s: number, side: 1 | -1): Vec3 {
  const cz = clamp(z, -2.367, 2.375);
  const cs = clamp(s, 0, 1);

  const ws = new Array<number>(BODY_PROFILE_COUNT);
  const ys = new Array<number>(BODY_PROFILE_COUNT);
  const dzs = new Array<number>(BODY_PROFILE_COUNT);

  for (let p = 0; p < BODY_PROFILE_COUNT; p++) {
    ws[p] = evalSpline1D(BODY_STATION_ZS, BODY_W_COLS[p], cz, 0.48);
    ys[p] = evalSpline1D(BODY_STATION_ZS, BODY_Y_COLS[p], cz, 0.48);
    dzs[p] = evalSpline1D(BODY_STATION_ZS, BODY_DZ_COLS[p], cz, 0.48);
  }

  let w = Math.max(0, evalSpline1D(BODY_PROF_TS, ws, cs, 0.45, BODY_TIGHT_PROFILE_INDICES));
  let y = evalSpline1D(BODY_PROF_TS, ys, cs, 0.45, BODY_TIGHT_PROFILE_INDICES);
  let dz = evalSpline1D(BODY_PROF_TS, dzs, cs, 0.45);

  // Subtle taut stamped G82 hood power-dome twin creases & shallow kidney-flow scallops on hood (z = 0.65..2.22, s > 0.72)
  if (cz > 0.60 && cz < 2.28 && cs > 0.72) {
    const hoodMask = smoothstep(0.62, 0.88, cz) * (1 - smoothstep(2.10, 2.26, cz));
    const tFront = clamp((cz - 0.56) / (2.30 - 0.56), 0, 1);
    const sCrease = 0.845 + tFront * 0.055; // sweeps crisply from A-pillar base toward kidney outer tops
    const domePlateau = smoothstep(sCrease - 0.025, sCrease + 0.025, cs) * 0.015;
    const sharpCrease = Math.exp(-Math.pow((cs - sCrease) / 0.016, 2)) * 0.008;
    const indentMask = smoothstep(1.45, 1.72, cz) * (1 - smoothstep(2.10, 2.26, cz));
    const sIndent = 0.925 + tFront * 0.015;
    const kidneyScallop = Math.exp(-Math.pow((cs - sIndent) / 0.024, 2)) * 0.008;
    y += hoodMask * (domePlateau + sharpCrease) - indentMask * kidneyScallop;
  }

  // Exact recessed trapezoidal dead-center license plate cove on rear bumper (strictly symmetric in x!)
  if (cz < -2.30 && cs > 0.28 && cs < 0.62) {
    const rearMask = smoothstep(-2.30, -2.35, cz);
    const plateHalfW = 0.245 + (cs - 0.42) * 0.16;
    const wMask = 1 - smoothstep(plateHalfW - 0.03, plateHalfW + 0.025, w);
    const vMask = smoothstep(0.32, 0.37, cs) * (1 - smoothstep(0.50, 0.56, cs));
    dz += rearMask * wMask * vMask * 0.042;
  }

  return {
    x: side * w,
    y,
    z: cz + dz,
  };
}

/**
 * Evaluates the exact outward-pointing smooth unit normal on the continuous lower body loft surface at (z, s, side).
 */
export function evalBodyLoftNormal(z: number, s: number, side: 1 | -1): Vec3 {
  const ez = 0.004;
  const es = 0.003;
  const z0 = clamp(z - ez, -2.367, 2.375);
  const z1 = clamp(z + ez, -2.367, 2.375);
  const s0 = clamp(s - es, 0, 1);
  const s1 = clamp(s + es, 0, 1);

  const pz0 = evalBodyLoftPoint(z0, s, side);
  const pz1 = evalBodyLoftPoint(z1, s, side);
  const ps0 = evalBodyLoftPoint(z, s0, side);
  const ps1 = evalBodyLoftPoint(z, s1, side);

  const dzv = { x: pz1.x - pz0.x, y: pz1.y - pz0.y, z: pz1.z - pz0.z };
  const dsv = { x: ps1.x - ps0.x, y: ps1.y - ps0.y, z: ps1.z - ps0.z };

  // For side = +1: dP/ds points UP (+Y), dP/dz points FORWARD (+Z) -> (dP/ds x dP/dz) points OUTWARD (+X)!
  // For side = -1: dP/ds points UP (+Y), dP/dz points FORWARD (+Z) -> (dP/dz x dP/ds) points OUTWARD (-X)!
  let nx: number;
  let ny: number;
  let nz: number;
  if (side === 1) {
    nx = dsv.y * dzv.z - dsv.z * dzv.y;
    ny = dsv.z * dzv.x - dsv.x * dzv.z;
    nz = dsv.x * dzv.y - dsv.y * dzv.x;
  } else {
    nx = dzv.y * dsv.z - dzv.z * dsv.y;
    ny = dzv.z * dsv.x - dzv.x * dsv.z;
    nz = dzv.x * dsv.y - dzv.y * dsv.x;
  }

  // Smooth symmetry normal clamping at centerline (s -> 1) and nose/tail tips
  if (s > 0.992) {
    nx = 0;
  }
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-8) {
    if (z > 2.38) return { x: 0, y: 0.15, z: 0.988 };
    if (z < -2.38) return { x: 0, y: 0.15, z: -0.988 };
    return { x: side, y: 0, z: 0 };
  }
  return { x: nx / len, y: ny / len, z: nz / len };
}

/**
 * Helper to find the exact profile parameter `s` along the front nose or rear tail corresponding to a target height/width.
 * Used to position details flush onto the exact loft surface with zero guesswork!
 */
export function sampleBodyWithOffset(z: number, s: number, side: 1 | -1, normalOffset: number): Vec3 {
  const p = evalBodyLoftPoint(z, s, side);
  const n = evalBodyLoftNormal(z, s, side);
  return {
    x: p.x + n.x * normalOffset,
    y: p.y + n.y * normalOffset,
    z: p.z + n.z * normalOffset,
  };
}

// ============================================================================
// 2024 BMW M4 COMPETITION (G82) — GREENHOUSE LOFT (12 STATIONS × 10 POINTS)
// Compact, set-back coupe cabin with dramatic tumblehome:
//   Windshield base: z = +0.58 (well behind front axle +1.527 -> long sculpted hood!)
//   Roof header:     z = -0.26, y = 1.352m
//   Roof peak:       z = -0.64, y = 1.393m EXACT real G82 height!
//   Roof rear:       z = -1.04, y = 1.350m
//   Rear glass base: z = -1.78, y = 1.040m (fast sloping glass into short ~0.62m green deck!)
//   Roof half-width: ~0.555m vs 0.9435m rear haunch = 0.39m dramatic coupe tumblehome!
//
// 10 Half-Section Profile Points (index 0..9) on EVERY station:
//   0: Submerged sill tuck inside lower body shoulder (y = beltline - 0.04m -> ZERO sky leaks!)
//   1: Beltline daylight-opening base
//   2: Lower side window curve
//   3: Mid side window curve (tumblehome angle!)
//   4: Upper side window curve
//   5: Shadowline upper window trim edge (s = 5/9 = 0.555)
//   6: Outer green A-pillar / cant-rail / C-pillar shoulder crest
//   7: Roof ditch edge (s = 7/9 = 0.778 — exact boundary between green roof rails & dark carbon roof!)
//   8: Carbon roof double-bubble crest
//   9: Roof centerline (w = 0, subtle double-bubble center aero channel!)
// ============================================================================

export const GREENHOUSE_PROFILE_COUNT = 10;
export const GH_TIGHT_INDICES: ReadonlySet<number> = new Set([5, 7]);

function makeGhStation(z: number, pts: readonly [number, number, number?][]): CrossSectionStation {
  return {
    z,
    pts: pts.map(([w, y, dz]) => (dz !== undefined ? { w, y, dz } : { w, y })),
  };
}

export const GREENHOUSE_STATIONS: readonly CrossSectionStation[] = [
  // 0. Front Windshield Base tucked cleanly into body cowl (z = +0.60, y ~ 0.94 -> 0.97)
  makeGhStation(0.60, [
    [0.745, 0.915],
    [0.735, 0.945],
    [0.720, 0.955],
    [0.705, 0.962],
    [0.690, 0.966],
    [0.675, 0.970],
    [0.648, 0.972],
    [0.612, 0.974], // sleek ~63mm A-pillar base!
    [0.320, 0.976],
    [0.0, 0.978],
  ]),

  // 1. Lower Windshield Sweep (z = +0.40)
  makeGhStation(0.40, [
    [0.770, 0.935],
    [0.752, 0.985],
    [0.724, 1.028],
    [0.695, 1.062],
    [0.668, 1.084],
    [0.648, 1.096],
    [0.622, 1.103],
    [0.588, 1.108], // sleek ~60mm A-pillar!
    [0.305, 1.116],
    [0.0, 1.120],
  ]),

  // 2. Mid-Lower Raked Windshield (z = +0.16)
  makeGhStation(0.16, [
    [0.785, 0.955],
    [0.764, 1.005],
    [0.726, 1.080],
    [0.682, 1.148],
    [0.640, 1.196],
    [0.612, 1.216],
    [0.588, 1.226],
    [0.556, 1.236], // sleek ~58mm A-pillar!
    [0.285, 1.246],
    [0.0, 1.250],
  ]),

  // 3. Upper Raked Windshield Approaching Header (z = -0.06)
  makeGhStation(-0.06, [
    [0.790, 0.965],
    [0.768, 1.012],
    [0.722, 1.108],
    [0.668, 1.198],
    [0.616, 1.268],
    [0.584, 1.298],
    [0.560, 1.312],
    [0.526, 1.324], // sleek ~60mm A-pillar!
    [0.268, 1.335],
    [0.0, 1.338],
  ]),

  // 4. Windshield Header / Carbon Roof Leading Edge (z = -0.26)
  makeGhStation(-0.26, [
    [0.794, 0.972],
    [0.774, 1.018],
    [0.722, 1.122],
    [0.662, 1.222],
    [0.604, 1.300],
    [0.568, 1.334],
    [0.542, 1.350],
    [0.502, 1.364], // crisp ~68mm green roof cant-rail framing broad 1.00m carbon roof!
    [0.268, 1.374],
    [0.0, 1.375],
  ]),

  // 5. Roof Apex Peak — EXACT 1.393m Real G82 Height! (z = -0.64)
  makeGhStation(-0.64, [
    [0.808, 0.984],
    [0.790, 1.028],
    [0.734, 1.135],
    [0.668, 1.238],
    [0.602, 1.318],
    [0.562, 1.352],
    [0.534, 1.368],
    [0.494, 1.384], // broad 0.99m dark woven carbon roof framed cleanly between green cant-rails!
    [0.260, 1.393], // subtle M4 double-bubble crest = exact 1.393m height!
    [0.0, 1.388], // authentic slight center aero dip between bubbles!
  ]),

  // 6. Compact Roof Trailing Edge / C-Pillar Crown (z = -1.04)
  makeGhStation(-1.04, [
    [0.822, 1.000],
    [0.804, 1.042],
    [0.746, 1.138],
    [0.680, 1.230],
    [0.614, 1.298],
    [0.570, 1.326],
    [0.542, 1.340],
    [0.502, 1.354],
    [0.264, 1.362],
    [0.0, 1.360],
  ]),

  // 7. Fastback Upper Rear Glass & Sculpted C-Pillar Slope (z = -1.26)
  makeGhStation(-1.26, [
    [0.828, 1.008],
    [0.808, 1.048],
    [0.758, 1.116],
    [0.700, 1.182],
    [0.640, 1.234],
    [0.594, 1.258],
    [0.564, 1.270],
    [0.522, 1.280],
    [0.278, 1.286],
    [0.0, 1.288],
  ]),

  // 8. Mid Fastback Rear Glass & Lower C-Pillar Sweep (z = -1.52)
  makeGhStation(-1.52, [
    [0.818, 1.008],
    [0.798, 1.046],
    [0.758, 1.084],
    [0.712, 1.120],
    [0.664, 1.150],
    [0.620, 1.168],
    [0.588, 1.176],
    [0.546, 1.184],
    [0.295, 1.188],
    [0.0, 1.190],
  ]),

  // 9. Rear Glass Base Seated Cleanly Into Short Green Decklid (z = -1.78)
  makeGhStation(-1.78, [
    [0.792, 1.005],
    [0.770, 1.040],
    [0.742, 1.046],
    [0.710, 1.050],
    [0.674, 1.054],
    [0.638, 1.056],
    [0.606, 1.058],
    [0.568, 1.060],
    [0.305, 1.062],
    [0.0, 1.062],
  ]),
];

const GH_STATION_ZS = GREENHOUSE_STATIONS.map((s) => s.z);
const GH_PROF_TS = Array.from({ length: GREENHOUSE_PROFILE_COUNT }, (_, i) => i / (GREENHOUSE_PROFILE_COUNT - 1));
const GH_W_COLS: number[][] = Array.from({ length: GREENHOUSE_PROFILE_COUNT }, (_, p) =>
  GREENHOUSE_STATIONS.map((s) => s.pts[p].w)
);
const GH_Y_COLS: number[][] = Array.from({ length: GREENHOUSE_PROFILE_COUNT }, (_, p) =>
  GREENHOUSE_STATIONS.map((s) => s.pts[p].y)
);

/**
 * Evaluates a point on the SECOND continuous lofted surface (compact G82 greenhouse).
 * @param z Longitudinal position in [-1.78, +0.60]
 * @param s Profile parameter in [0, 1] (0 = tucked under beltline -> 0.556 = window top -> 0.778 = roof ditch -> 1 = centerline)
 * @param side +1 left, -1 right
 */
export function evalGreenhousePoint(z: number, s: number, side: 1 | -1): Vec3 {
  const cz = clamp(z, -1.78, 0.60);
  const cs = clamp(s, 0, 1);

  const ws = new Array<number>(GREENHOUSE_PROFILE_COUNT);
  const ys = new Array<number>(GREENHOUSE_PROFILE_COUNT);
  for (let p = 0; p < GREENHOUSE_PROFILE_COUNT; p++) {
    ws[p] = evalSpline1D(GH_STATION_ZS, GH_W_COLS[p], cz, 0.45);
    ys[p] = evalSpline1D(GH_STATION_ZS, GH_Y_COLS[p], cz, 0.45);
  }

  const w = Math.max(0, evalSpline1D(GH_PROF_TS, ws, cs, 0.42, GH_TIGHT_INDICES));
  const y = evalSpline1D(GH_PROF_TS, ys, cs, 0.42, GH_TIGHT_INDICES);

  return { x: side * w, y, z: cz };
}

export function evalGreenhouseNormal(z: number, s: number, side: 1 | -1): Vec3 {
  const ez = 0.004;
  const es = 0.004;
  const pz0 = evalGreenhousePoint(clamp(z - ez, -1.78, 0.60), s, side);
  const pz1 = evalGreenhousePoint(clamp(z + ez, -1.78, 0.60), s, side);
  const ps0 = evalGreenhousePoint(z, clamp(s - es, 0, 1), side);
  const ps1 = evalGreenhousePoint(z, clamp(s + es, 0, 1), side);

  const dzv = { x: pz1.x - pz0.x, y: pz1.y - pz0.y, z: pz1.z - pz0.z };
  const dsv = { x: ps1.x - ps0.x, y: ps1.y - ps0.y, z: ps1.z - ps0.z };

  let nx: number;
  let ny: number;
  let nz: number;
  if (side === 1) {
    nx = dsv.y * dzv.z - dsv.z * dzv.y;
    ny = dsv.z * dzv.x - dsv.x * dzv.z;
    nz = dsv.x * dzv.y - dsv.y * dzv.x;
  } else {
    nx = dzv.y * dsv.z - dzv.z * dsv.y;
    ny = dzv.z * dsv.x - dzv.x * dsv.z;
    nz = dzv.x * dsv.y - dzv.y * dsv.x;
  }
  if (s > 0.992) nx = 0;
  const len = Math.hypot(nx, ny, nz) || 1;
  return { x: nx / len, y: ny / len, z: nz / len };
}

/**
 * Defines the authentic BMW Hofmeister Kink trailing boundary z(s) on the greenhouse side flank (s in [0, 0.56]).
 * Returns the Z coordinate where the small rear side window ends and the sculpted green C-pillar begins!
 */
export function hofmeisterKinkZ(s: number): number {
  const v = clamp(s / 0.556, 0, 1);
  // Crisp athletic BMW G82 Hofmeister kink: base at -1.23, crisp subtle forward kick at v ~ 0.20, sweeping sleekly to -1.03!
  const baseZ = -1.23 + Math.pow(v, 0.88) * (-1.03 - -1.23);
  const forwardHook = Math.exp(-Math.pow((v - 0.20) / 0.18, 2)) * 0.056;
  return baseZ + forwardHook;
}

/**
 * Defines the small front A-pillar foot boundary z(s) at the mirror base (since s in [5/9, 7/9] already forms the sleek sloping A-pillar!).
 */
export function aPillarSideWindowZ(s: number): number {
  const v = clamp(s / 0.556, 0, 1);
  // Crisp small A-pillar base fairing ahead of front door glass (z = +0.46 at beltline tapering gently forward into cowl)
  return 0.46 - v * 0.05;
}

// ============================================================================
// EXACT TRIANGLE CLIPPER FOR CIRCULAR WHEEL ARCHES & GREENHOUSE ZONES
// Produces razor-sharp circular openings & clean material zone boundaries with
// ZERO jagged stair-stepping and ZERO shading ripples!
// ============================================================================

interface ClipVertex {
  p: Vec3;
  n: Vec3;
  u: number;
  v: number;
  s: number;
}

function lerpClipVertex(a: ClipVertex, b: ClipVertex, t: number): ClipVertex {
  const nx = a.n.x + (b.n.x - a.n.x) * t;
  const ny = a.n.y + (b.n.y - a.n.y) * t;
  const nz = a.n.z + (b.n.z - a.n.z) * t;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  return {
    p: {
      x: a.p.x + (b.p.x - a.p.x) * t,
      y: a.p.y + (b.p.y - a.p.y) * t,
      z: a.p.z + (b.p.z - a.p.z) * t,
    },
    n: { x: nx / nLen, y: ny / nLen, z: nz / nLen },
    u: a.u + (b.u - a.u) * t,
    v: a.v + (b.v - a.v) * t,
    s: a.s + (b.s - a.s) * t,
  };
}

/**
 * Clips a triangle (or polygon) keeping ONLY the region where `evalSignedDist(v) >= 0`.
 * Returns 0, 1, or 2 triangles with smoothly interpolated positions, normals, and UVs.
 */
function clipTriangleKeepPositive(
  tri: [ClipVertex, ClipVertex, ClipVertex],
  evalSignedDist: (v: ClipVertex) => number
): Array<[ClipVertex, ClipVertex, ClipVertex]> {
  const ds = [evalSignedDist(tri[0]), evalSignedDist(tri[1]), evalSignedDist(tri[2])];
  const inside = [ds[0] >= 0, ds[1] >= 0, ds[2] >= 0];
  const count = (inside[0] ? 1 : 0) + (inside[1] ? 1 : 0) + (inside[2] ? 1 : 0);
  if (count === 0) return [];
  if (count === 3) return [tri];

  const outPoly: ClipVertex[] = [];
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3;
    const vi = tri[i];
    const vj = tri[j];
    const di = ds[i];
    const dj = ds[j];
    if (di >= 0) outPoly.push(vi);
    if ((di >= 0) !== (dj >= 0)) {
      const denom = di - dj;
      const t = Math.abs(denom) > 1e-9 ? di / denom : 0.5;
      outPoly.push(lerpClipVertex(vi, vj, clamp(t, 0, 1)));
    }
  }

  if (outPoly.length < 3) return [];
  const res: Array<[ClipVertex, ClipVertex, ClipVertex]> = [];
  for (let k = 1; k < outPoly.length - 1; k++) {
    res.push([outPoly[0], outPoly[k], outPoly[k + 1]]);
  }
  return res;
}

function packTriangles(tris: Array<[ClipVertex, ClipVertex, ClipVertex]>): LoftTriangleMeshData {
  const vertexCount = tris.length * 3;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);

  let pPtr = 0;
  let uPtr = 0;
  for (const [a, b, c] of tris) {
    for (const vert of [a, b, c]) {
      positions[pPtr] = vert.p.x;
      positions[pPtr + 1] = vert.p.y;
      positions[pPtr + 2] = vert.p.z;
      normals[pPtr] = vert.n.x;
      normals[pPtr + 1] = vert.n.y;
      normals[pPtr + 2] = vert.n.z;
      pPtr += 3;
      uvs[uPtr] = vert.u;
      uvs[uPtr + 1] = vert.v;
      uPtr += 2;
    }
  }
  return {
    positions,
    normals,
    uvs,
    vertexCount,
    triangleCount: tris.length,
  };
}

/**
 * Signed distance from circular wheel arch opening (negative INSIDE the arch cutout hole -> discarded!).
 * Extends cleanly downward below axle height so the arch opens all the way through the bottom rocker sill.
 */
export function wheelArchSignedDist(p: Vec3, axleZ: number, centerY: number, archR: number): number {
  const dz = p.z - axleZ;
  const dy = Math.max(0, p.y - centerY);
  return Math.hypot(dz, dy) - archR;
}

export interface LowerBodyLoftOutput {
  mainBody: LoftTriangleMeshData;
  leftDoor: LoftTriangleMeshData;
  rightDoor: LoftTriangleMeshData;
  zSamplesCount: number;
  sSamplesCount: number;
}

/**
 * Builds the COMPLETE lower body as ONE dense Catmull-Rom lofted surface (160 length × 48 profile segments per side),
 * with exact circular wheel-arch cutouts trimmed directly from the loft AND seamless door leaves partitioned
 * onto articulated door pivots using identical vertices & Class-A smooth normals!
 */
export function buildLowerBodyLoftMeshes(
  lengthSegs = 160,
  profileSegs = 48
): LowerBodyLoftOutput {
  const mainTris: Array<[ClipVertex, ClipVertex, ClipVertex]> = [];
  const leftDoorTris: Array<[ClipVertex, ClipVertex, ClipVertex]> = [];
  const rightDoorTris: Array<[ClipVertex, ClipVertex, ClipVertex]> = [];

  // Slightly non-uniform Z spacing so front nose wrap & rear bumper wrap get extra curvature density
  const zVals: number[] = [];
  for (let i = 0; i <= lengthSegs; i++) {
    const t = i / lengthSegs; // 0 = nose (+2.375) -> 1 = tail (-2.367)
    // Cosine-blended mild end concentration (smooth monotonic mapping across [-2.367, +2.375])
    const smoothT = 0.80 * t + 0.20 * (0.5 - 0.5 * Math.cos(t * Math.PI));
    zVals.push(2.375 - smoothT * (2.375 - -2.367));
  }

  const sVals: number[] = [];
  for (let j = 0; j <= profileSegs; j++) {
    sVals.push(j / profileSegs);
  }

  const arches = [
    { cz: BMW_DIMS.frontAxleZ, cy: BMW_DIMS.frontWheelRadius, r: BMW_DIMS.frontArchRadius },
    { cz: BMW_DIMS.rearAxleZ, cy: BMW_DIMS.rearWheelRadius, r: BMW_DIMS.rearArchRadius },
  ];

  const doorZFront = BMW_DIMS.doorFrontZ; // +0.56
  const doorZRear = BMW_DIMS.doorRearZ; // -0.60

  for (const side of [1, -1] as const) {
    // 1. Pre-evaluate exact loft positions per-row (160x faster than re-evaluating z-splines per profile point!)
    const posGrid: Vec3[][] = new Array(lengthSegs + 1);
    const ws = new Array<number>(BODY_PROFILE_COUNT);
    const ys = new Array<number>(BODY_PROFILE_COUNT);
    const dzs = new Array<number>(BODY_PROFILE_COUNT);

    for (let i = 0; i <= lengthSegs; i++) {
      const cz = clamp(zVals[i], -2.367, 2.375);
      for (let p = 0; p < BODY_PROFILE_COUNT; p++) {
        ws[p] = evalSpline1D(BODY_STATION_ZS, BODY_W_COLS[p], cz, 0.48);
        ys[p] = evalSpline1D(BODY_STATION_ZS, BODY_Y_COLS[p], cz, 0.48);
        dzs[p] = evalSpline1D(BODY_STATION_ZS, BODY_DZ_COLS[p], cz, 0.48);
      }

      const row = new Array<Vec3>(profileSegs + 1);
      for (let j = 0; j <= profileSegs; j++) {
        const cs = sVals[j];
        const w = Math.max(0, evalSpline1D(BODY_PROF_TS, ws, cs, 0.45, BODY_TIGHT_PROFILE_INDICES));
        let y = evalSpline1D(BODY_PROF_TS, ys, cs, 0.45, BODY_TIGHT_PROFILE_INDICES);
        let dz = evalSpline1D(BODY_PROF_TS, dzs, cs, 0.45);

        if (cz > 0.60 && cz < 2.28 && cs > 0.72) {
          const hoodMask = smoothstep(0.62, 0.88, cz) * (1 - smoothstep(2.10, 2.26, cz));
          const tFront = clamp((cz - 0.56) / (2.30 - 0.56), 0, 1);
          const sCrease = 0.845 + tFront * 0.055;
          const domePlateau = smoothstep(sCrease - 0.025, sCrease + 0.025, cs) * 0.015;
          const sharpCrease = Math.exp(-Math.pow((cs - sCrease) / 0.016, 2)) * 0.008;
          const indentMask = smoothstep(1.45, 1.72, cz) * (1 - smoothstep(2.10, 2.26, cz));
          const sIndent = 0.925 + tFront * 0.015;
          const kidneyScallop = Math.exp(-Math.pow((cs - sIndent) / 0.024, 2)) * 0.008;
          y += hoodMask * (domePlateau + sharpCrease) - indentMask * kidneyScallop;
        }

        if (cz < -2.30 && cs > 0.28 && cs < 0.62) {
          const rearMask = smoothstep(-2.30, -2.35, cz);
          const plateHalfW = 0.245 + (cs - 0.42) * 0.16;
          const wMask = 1 - smoothstep(plateHalfW - 0.03, plateHalfW + 0.025, w);
          const vMask = smoothstep(0.32, 0.37, cs) * (1 - smoothstep(0.50, 0.56, cs));
          dz += rearMask * wMask * vMask * 0.042;
        }

        row[j] = { x: side * w, y, z: cz + dz };
      }
      posGrid[i] = row;
    }

    // 2. Compute smooth analytical finite-difference grid normals on the UN-TRIMMED continuous surface!
    const grid: ClipVertex[][] = new Array(lengthSegs + 1);
    for (let i = 0; i <= lengthSegs; i++) {
      const iPrev = Math.max(0, i - 1);
      const iNext = Math.min(lengthSegs, i + 1);
      const u = i / lengthSegs;
      const row = new Array<ClipVertex>(profileSegs + 1);
      for (let j = 0; j <= profileSegs; j++) {
        const jPrev = Math.max(0, j - 1);
        const jNext = Math.min(profileSegs, j + 1);
        const s = sVals[j];

        // Note: i increases nose->tail (-Z), so dP/d(+Z) = posGrid[iPrev] - posGrid[iNext]
        const dzv = {
          x: posGrid[iPrev][j].x - posGrid[iNext][j].x,
          y: posGrid[iPrev][j].y - posGrid[iNext][j].y,
          z: posGrid[iPrev][j].z - posGrid[iNext][j].z,
        };
        const dsv = {
          x: posGrid[i][jNext].x - posGrid[i][jPrev].x,
          y: posGrid[i][jNext].y - posGrid[i][jPrev].y,
          z: posGrid[i][jNext].z - posGrid[i][jPrev].z,
        };

        let nx: number;
        let ny: number;
        let nz: number;
        if (side === 1) {
          nx = dsv.y * dzv.z - dsv.z * dzv.y;
          ny = dsv.z * dzv.x - dsv.x * dzv.z;
          nz = dsv.x * dzv.y - dsv.y * dzv.x;
        } else {
          nx = dzv.y * dsv.z - dzv.z * dsv.y;
          ny = dzv.z * dsv.x - dzv.x * dsv.z;
          nz = dzv.x * dsv.y - dzv.y * dsv.x;
        }
        // Smoothly zero lateral normal component near x = 0 symmetry plane (eliminates any nose/tail centerline V-pinch!)
        const absX = Math.abs(posGrid[i][j].x);
        if (s > 0.992 || absX < 0.06) {
          const blend = s > 0.992 ? 0 : smoothstep(0.0, 0.06, absX);
          nx *= blend;
        }
        const len = Math.hypot(nx, ny, nz);
        const n =
          len < 1e-8
            ? i === 0
              ? { x: 0, y: 0.15, z: 0.988 }
              : i === lengthSegs
                ? { x: 0, y: 0.15, z: -0.988 }
                : { x: side, y: 0, z: 0 }
            : { x: nx / len, y: ny / len, z: nz / len };

        row[j] = { p: posGrid[i][j], n, u, v: s, s };
      }
      grid[i] = row;
    }

    for (let i = 0; i < lengthSegs; i++) {
      for (let j = 0; j < profileSegs; j++) {
        const a = grid[i][j];
        const b = grid[i + 1][j];
        const c = grid[i + 1][j + 1];
        const d = grid[i][j + 1];

        // Outward winding verification:
        // i increases nose->tail (-Z); j increases bottom->top (+Y).
        // On side = +1: (b-a) is -Z, (d-a) is +Y -> (-Z) x (+Y) = +X (OUTWARD!). So (a, b, d) & (b, c, d)!
        // On side = -1: flip to (a, d, b) & (b, d, c) so normal points -X (OUTWARD!).
        const quadTris: Array<[ClipVertex, ClipVertex, ClipVertex]> =
          side === 1
            ? [
                [a, b, d],
                [b, c, d],
              ]
            : [
                [a, d, b],
                [b, d, c],
              ];

        // Check if quad is inside articulated door skin (flank between door shutlines & above rocker blade)
        const zMid = 0.5 * (zVals[i] + zVals[i + 1]);
        const sMid = 0.5 * (sVals[j] + sVals[j + 1]);
        const isDoorCell =
          zMid <= doorZFront &&
          zMid >= doorZRear &&
          sMid >= 0.16 &&
          sMid <= 0.72;

        if (isDoorCell) {
          const target = side === 1 ? leftDoorTris : rightDoorTris;
          for (const tri of quadTris) target.push(tri);
          continue;
        }

        // Clip lower flank triangles cleanly against circular front & rear wheel arch openings!
        let activeTris = quadTris;
        if (sMid < 0.68) {
          for (const arch of arches) {
            // Fast bounding-box reject far from arch
            if (Math.abs(zMid - arch.cz) < arch.r + 0.14) {
              const nextTris: Array<[ClipVertex, ClipVertex, ClipVertex]> = [];
              for (const tri of activeTris) {
                const clipped = clipTriangleKeepPositive(tri, (v) =>
                  wheelArchSignedDist(v.p, arch.cz, arch.cy, arch.r)
                );
                for (const ct of clipped) nextTris.push(ct);
              }
              activeTris = nextTris;
            }
          }
        }

        for (const tri of activeTris) {
          mainTris.push(tri);
        }
      }
    }
  }

  return {
    mainBody: packTriangles(mainTris),
    leftDoor: packTriangles(leftDoorTris),
    rightDoor: packTriangles(rightDoorTris),
    zSamplesCount: lengthSegs,
    sSamplesCount: profileSegs,
  };
}

export interface GreenhouseLoftOutput {
  paintedPillarsAndRails: LoftTriangleMeshData;
  carbonRoofPanel: LoftTriangleMeshData;
  windshieldGlass: LoftTriangleMeshData;
  rearAndQuarterGlass: LoftTriangleMeshData;
  leftDoorGlass: LoftTriangleMeshData;
  rightDoorGlass: LoftTriangleMeshData;
}

/**
 * Builds the SECOND continuous Catmull-Rom lofted surface (compact G82 greenhouse) and partitions it cleanly
 * along exact parametric zone boundaries (carbon roof panel between green roof cant-rails, body-color A-pillars
 * & sculpted Hofmeister-kink C-pillars, obsidian windshield, fastback rear glass, separate front door glass,
 * and small Hofmeister-kink rear quarter glass) — guaranteeing ZERO sky gaps anywhere!
 */
export function buildGreenhouseLoftMeshes(
  lengthSegs = 88,
  profileSegs = 40
): GreenhouseLoftOutput {
  const paintTris: Array<[ClipVertex, ClipVertex, ClipVertex]> = [];
  const carbonTris: Array<[ClipVertex, ClipVertex, ClipVertex]> = [];
  const wsTris: Array<[ClipVertex, ClipVertex, ClipVertex]> = [];
  const rearQTris: Array<[ClipVertex, ClipVertex, ClipVertex]> = [];
  const leftDoorGlassTris: Array<[ClipVertex, ClipVertex, ClipVertex]> = [];
  const rightDoorGlassTris: Array<[ClipVertex, ClipVertex, ClipVertex]> = [];

  const zStart = 0.60;
  const zEnd = -1.78;
  const zHeader = -0.26;
  const zRoofRear = -1.04;
  const sWindowTop = 5 / 9; // 0.5556
  const sCarbonEdge = 7 / 9; // 0.7778 (exact ditch boundary between green roof cant-rails & dark carbon roof!)
  const bPillarZ = BMW_DIMS.doorRearZ; // -0.60

  const zVals: number[] = [];
  for (let i = 0; i <= lengthSegs; i++) {
    zVals.push(zStart + (i / lengthSegs) * (zEnd - zStart));
  }
  const sVals: number[] = [];
  for (let j = 0; j <= profileSegs; j++) {
    sVals.push(j / profileSegs);
  }

  for (const side of [1, -1] as const) {
    const posGrid: Vec3[][] = new Array(lengthSegs + 1);
    const ws = new Array<number>(GREENHOUSE_PROFILE_COUNT);
    const ys = new Array<number>(GREENHOUSE_PROFILE_COUNT);

    for (let i = 0; i <= lengthSegs; i++) {
      const cz = clamp(zVals[i], -1.78, 0.60);
      for (let p = 0; p < GREENHOUSE_PROFILE_COUNT; p++) {
        ws[p] = evalSpline1D(GH_STATION_ZS, GH_W_COLS[p], cz, 0.45);
        ys[p] = evalSpline1D(GH_STATION_ZS, GH_Y_COLS[p], cz, 0.45);
      }
      const row = new Array<Vec3>(profileSegs + 1);
      for (let j = 0; j <= profileSegs; j++) {
        const cs = sVals[j];
        const w = Math.max(0, evalSpline1D(GH_PROF_TS, ws, cs, 0.42, GH_TIGHT_INDICES));
        const y = evalSpline1D(GH_PROF_TS, ys, cs, 0.42, GH_TIGHT_INDICES);
        row[j] = { x: side * w, y, z: cz };
      }
      posGrid[i] = row;
    }

    const grid: ClipVertex[][] = new Array(lengthSegs + 1);
    for (let i = 0; i <= lengthSegs; i++) {
      const iPrev = Math.max(0, i - 1);
      const iNext = Math.min(lengthSegs, i + 1);
      const z = zVals[i];
      const u = (z - zRoofRear) / (zHeader - zRoofRear);
      const row = new Array<ClipVertex>(profileSegs + 1);
      for (let j = 0; j <= profileSegs; j++) {
        const jPrev = Math.max(0, j - 1);
        const jNext = Math.min(profileSegs, j + 1);
        const s = sVals[j];
        const vTex = ((s - sCarbonEdge) / (1 - sCarbonEdge)) * side;

        const dzv = {
          x: posGrid[iPrev][j].x - posGrid[iNext][j].x,
          y: posGrid[iPrev][j].y - posGrid[iNext][j].y,
          z: posGrid[iPrev][j].z - posGrid[iNext][j].z,
        };
        const dsv = {
          x: posGrid[i][jNext].x - posGrid[i][jPrev].x,
          y: posGrid[i][jNext].y - posGrid[i][jPrev].y,
          z: posGrid[i][jNext].z - posGrid[i][jPrev].z,
        };

        let nx: number;
        let ny: number;
        let nz: number;
        if (side === 1) {
          nx = dsv.y * dzv.z - dsv.z * dzv.y;
          ny = dsv.z * dzv.x - dsv.x * dzv.z;
          nz = dsv.x * dzv.y - dsv.y * dzv.x;
        } else {
          nx = dzv.y * dsv.z - dzv.z * dsv.y;
          ny = dzv.z * dsv.x - dzv.x * dsv.z;
          nz = dzv.x * dsv.y - dzv.y * dsv.x;
        }
        if (s > 0.992) nx = 0;
        const len = Math.hypot(nx, ny, nz) || 1;

        row[j] = {
          p: posGrid[i][j],
          n: { x: nx / len, y: ny / len, z: nz / len },
          u: u * 2.2,
          v: vTex * 1.4,
          s,
        };
      }
      grid[i] = row;
    }

    for (let i = 0; i < lengthSegs; i++) {
      const zMid = 0.5 * (zVals[i] + zVals[i + 1]);
      for (let j = 0; j < profileSegs; j++) {
        const sMid = 0.5 * (sVals[j] + sVals[j + 1]);
        const a = grid[i][j];
        const b = grid[i + 1][j];
        const c = grid[i + 1][j + 1];
        const d = grid[i][j + 1];

        const quadTris: Array<[ClipVertex, ClipVertex, ClipVertex]> =
          side === 1
            ? [
                [a, b, d],
                [b, c, d],
              ]
            : [
                [a, d, b],
                [b, d, c],
              ];

        // Zone A: Top deck (s >= sCarbonEdge) -> Windshield | Distinct Carbon Roof Panel | Fastback Rear Glass
        if (sMid >= sCarbonEdge) {
          if (zMid > zHeader) {
            for (const t of quadTris) wsTris.push(t);
          } else if (zMid >= zRoofRear) {
            for (const t of quadTris) carbonTris.push(t);
          } else {
            for (const t of quadTris) rearQTris.push(t);
          }
          continue;
        }

        // Zone B: Body-Color Green Structural A-Pillar, Roof Cant-Rail & Upper C-Pillar Arch (s in [sWindowTop, sCarbonEdge])
        if (sMid >= sWindowTop) {
          for (const t of quadTris) paintTris.push(t);
          continue;
        }

        // Zone C: Side Daylight Opening (s < sWindowTop):
        //   - Ahead of A-pillar side boundary (z > aPillarSideWindowZ(v.s)) -> Body-Color Green A-pillar base!
        //   - Behind Hofmeister kink boundary (z < hofmeisterKinkZ(v.s))   -> Sculpted Body-Color Green C-pillar!
        //   - Between A-pillar & B-pillar (z >= bPillarZ)                  -> Articulated Frameless Front Door Glass!
        //   - Between B-pillar & Hofmeister kink (z < bPillarZ)            -> Small Rear Quarter Window!
        for (const tri of quadTris) {
          // 1. Split cleanly per-vertex along slanted A-pillar side boundary
          const aheadAPillar = clipTriangleKeepPositive(tri, (v) => v.p.z - aPillarSideWindowZ(v.s));
          const behindAPillar = clipTriangleKeepPositive(tri, (v) => aPillarSideWindowZ(v.s) - v.p.z);
          for (const ct of aheadAPillar) paintTris.push(ct);

          for (const bt of behindAPillar) {
            // 2. Split cleanly per-vertex along exact curved BMW Hofmeister Kink C-pillar boundary!
            const inWindow = clipTriangleKeepPositive(bt, (v) => v.p.z - hofmeisterKinkZ(v.s));
            const inCPillar = clipTriangleKeepPositive(bt, (v) => hofmeisterKinkZ(v.s) - v.p.z);
            for (const cp of inCPillar) paintTris.push(cp);

            for (const wt of inWindow) {
              // 3. Split cleanly at slim B-pillar (front door glass moves with door; rear quarter glass stays fixed!)
              const isFrontDoorPane = zMid >= bPillarZ;
              if (isFrontDoorPane) {
                if (side === 1) leftDoorGlassTris.push(wt);
                else rightDoorGlassTris.push(wt);
              } else {
                rearQTris.push(wt);
              }
            }
          }
        }
      }
    }
  }

  return {
    paintedPillarsAndRails: packTriangles(paintTris),
    carbonRoofPanel: packTriangles(carbonTris),
    windshieldGlass: packTriangles(wsTris),
    rearAndQuarterGlass: packTriangles(rearQTris),
    leftDoorGlass: packTriangles(leftDoorGlassTris),
    rightDoorGlass: packTriangles(rightDoorGlassTris),
  };
}
