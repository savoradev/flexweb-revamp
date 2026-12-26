import { SUSPENSION_LANES_SPEC, SuspensionLaneSpec } from './carConfig';

/**
 * Analytic ground height for the BeamNG-style suspension lanes.
 * One function drives per-tire collision (softBodyPhysics
 * sampleWorldGroundHeight) and the whoops/twist geometry sampling
 * (buildStudio), so the surface the wheels feel is the surface drawn.
 *
 * Analytic profiles match the drawn geometry (buildStudio) to within
 * ~1 cm and sit a hair proud at sharp edges, never below the drawn
 * surface: the old softened edges sat up to 6 cm under the drawn slat
 * edge, so tires visibly sank into the elements. Solver stability at
 * 30-50 km/h comes from the multi-point contact-patch sampling in
 * vehicleFundamentals (effGround from the tire circle, mean patch
 * height for the sprung-body target, bump-stop + underbody
 * projection), not from shrinking the collision profile below the
 * mesh.
 */

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function smooth01(v: number): number {
  const t = clamp01(v);
  return t * t * (3 - 2 * t);
}

/** Rib trapezoid cross-section (visual: base half 0.44, top half 0.16). */
export const RIB_BASE_HALF = 0.44;
export const RIB_TOP_HALF = 0.16;
/** Tooth triangle cross-section half-base. */
export const TOOTH_BASE_HALF = 0.2;
/** Slat depth half (visual box depth 0.44). */
export const SLAT_HALF_DEPTH = 0.22;

function ribsHeight(lane: SuspensionLaneSpec, wz: number): number {
  const u = wz - lane.firstZ;
  const k = Math.round(u / lane.pitch);
  if (k < 0 || k >= lane.count) return 0;
  const signedDz = u - k * lane.pitch;
  const dz = Math.abs(signedDz);
  // Drawn trapezoid exactly, extended 1 cm at the base so the analytic
  // flank is never below the mesh (full height at the top edge).
  const rib =
    lane.height *
    clamp01((RIB_BASE_HALF + 0.01 - dz) / (RIB_BASE_HALF - RIB_TOP_HALF + 0.01));
  // Half-height triangular tooth midway between ribs (interior only:
  // flat entry before the first rib and flat exit after the last).
  // Drawn triangle exactly, 1 cm proud at the base.
  const towardInterior =
    (signedDz > 0 && k < lane.count - 1) || (signedDz < 0 && k > 0);
  const toothDz = Math.abs(dz - lane.pitch / 2);
  const tooth = towardInterior
    ? (lane.toothHeight ?? lane.height / 2) *
      clamp01((TOOTH_BASE_HALF + 0.01 - toothDz) / (TOOTH_BASE_HALF + 0.01))
    : 0;
  return Math.max(rib, tooth);
}

function slatsHeight(lane: SuspensionLaneSpec, wz: number): number {
  const u = wz - lane.firstZ;
  const k = Math.round(u / lane.pitch);
  if (k < 0 || k >= lane.count) return 0;
  const dz = Math.abs(u - k * lane.pitch);
  // Drawn box exactly: full height to the edge, then a near-sharp
  // 3 cm fall into the groove just outside the drawn footprint (the
  // old 16 cm softening sat 6 cm below the drawn edge).
  return lane.height * smooth01((SLAT_HALF_DEPTH + 0.03 - dz) / 0.03);
}

function logsHeight(lane: SuspensionLaneSpec, lx: number, wz: number): number {
  const u = wz - lane.firstZ;
  const k = Math.round(u / lane.pitch);
  if (k < 0 || k >= lane.count) return 0;
  const dz = u - k * lane.pitch;
  const r = lane.height;
  if (Math.abs(dz) >= r) return 0;
  // Staggered segments: even logs on the left, odd on the right.
  const segLen = lane.segmentLength ?? 1.55;
  const segOff = lane.segmentOffset ?? 0.82;
  const centre = (k % 2 === 0 ? -1 : 1) * segOff;
  const dx = Math.abs(lx - centre);
  // Drawn half-cylinder (full height to the segment end) plus the
  // flattened ellipsoid end caps buildStudio draws at each segment
  // end (x-radius 0.3*r, so the cap closes the log without bulging
  // a full ball into the neighbouring wheel track / lane centre).
  let h = 0;
  if (dx < segLen / 2) {
    h = Math.sqrt(r * r - dz * dz);
  }
  const capDx = dx - segLen / 2;
  if (capDx > 0 && capDx < 0.3 * r) {
    const capR2 = r * r - (capDx / 0.3) * (capDx / 0.3) - dz * dz;
    if (capR2 > 0) h = Math.max(h, Math.sqrt(capR2));
  }
  return h;
}

function whoopsHeight(lane: SuspensionLaneSpec, wz: number): number {
  const start = lane.firstZ - lane.pitch / 2;
  const end = lane.firstZ + (lane.count - 1) * lane.pitch + lane.pitch / 2;
  if (wz < start || wz > end) return 0;
  // Continuous cosine whoops: valley 0, crest height, C1 everywhere.
  return lane.height * 0.5 * (1 + Math.cos((2 * Math.PI * (wz - lane.firstZ)) / lane.pitch));
}

function twistHeight(lane: SuspensionLaneSpec, lx: number, wz: number): number {
  const base = lane.baseHeight ?? 0.32;
  const waveStart = lane.firstZ;
  const waveEnd = lane.firstZ + lane.count * lane.pitch;
  // Entry/exit ramps onto the platform (5 m each), amplitude fades in
  // over the first wavelength and out over the last.
  const liftEnv =
    smooth01((wz - (waveStart - 5)) / 5) * smooth01((waveEnd + 5 - wz) / 5);
  if (liftEnv <= 0) return 0;
  const ampEnv =
    smooth01((wz - waveStart) / lane.pitch) * smooth01((waveEnd - wz) / lane.pitch);
  // Left/right traces in anti-phase: lateral factor is odd in lx, ~0.59
  // at the wheel tracks (±0.79 m) so crest-to-trough at the tires is
  // ~0.39 m, saturating toward the edges (surface stays above floor).
  const s = Math.max(-2.2, Math.min(2.2, lx / 1.15));
  const lat = s / (1 + 0.35 * s * s);
  const sine = Math.sin((2 * Math.PI * (wz - waveStart)) / lane.pitch);
  return base * liftEnv + lane.height * sine * lat * ampEnv * liftEnv;
}

/** Speed-bump half-depth (visual prism follows the same cosine). */
export const SPEEDBUMP_HALF_DEPTH = 1.1;

function speedbumpsHeight(lane: SuspensionLaneSpec, wz: number): number {
  const u = wz - lane.firstZ;
  const k = Math.round(u / lane.pitch);
  if (k < 0 || k >= lane.count) return 0;
  const dz = Math.abs(u - k * lane.pitch);
  if (dz >= SPEEDBUMP_HALF_DEPTH) return 0;
  // Raised cosine: C1 at crest and at the flat entry/exit of each bump.
  return lane.height * 0.5 * (1 + Math.cos((Math.PI * dz) / SPEEDBUMP_HALF_DEPTH));
}

/** One-wheel dome radii (x across, z along); centres on the wheel tracks. */
export const ALTBUMP_RX = 0.58;
export const ALTBUMP_RZ = 0.85;
export const ALTBUMP_TRACK = 0.79;

function altbumpsHeight(lane: SuspensionLaneSpec, lx: number, wz: number): number {
  const u = wz - lane.firstZ;
  const k = Math.round(u / lane.pitch);
  if (k < 0 || k >= lane.count) return 0;
  const dz = (u - k * lane.pitch) / ALTBUMP_RZ;
  const centre = (k % 2 === 0 ? -1 : 1) * ALTBUMP_TRACK;
  const dx = (lx - centre) / ALTBUMP_RX;
  const r2 = dx * dx + dz * dz;
  if (r2 >= 1) return 0;
  // Drawn squashed-sphere dome exactly: height * sqrt(1 - r^2). The
  // old raised-cosine sat up to ~7 cm below the drawn flank.
  return lane.height * Math.sqrt(1 - r2);
}

/** Pothole dip radius; dips alternate between the two wheel tracks. */
export const POTHOLE_RADIUS = 0.62;

function potholesHeight(lane: SuspensionLaneSpec, lx: number, wz: number): number {
  const base = lane.baseHeight ?? 0.14;
  const start = lane.firstZ - 4;
  const end = lane.firstZ + (lane.count - 1) * lane.pitch + 4;
  // Entry/exit ramps onto the plateau (4 m each).
  const liftEnv = smooth01((wz - start) / 4) * smooth01((end - wz) / 4);
  if (liftEnv <= 0) return 0;
  // Lateral edge taper so the plateau sides are not a cliff.
  const edge = smooth01((lane.width / 2 - Math.abs(lx)) / 0.35);
  let h = base * liftEnv * edge;
  const u = wz - lane.firstZ;
  const k = Math.round(u / lane.pitch);
  if (k >= 0 && k < lane.count) {
    const centre = (k % 2 === 0 ? -1 : 1) * ALTBUMP_TRACK;
    const dx = lx - centre;
    const dz = u - k * lane.pitch;
    const r = Math.sqrt(dx * dx + dz * dz) / POTHOLE_RADIUS;
    if (r < 1) {
      // Smooth bowl dipping `height` below the plateau (never below 0.02).
      h -= lane.height * 0.5 * (1 + Math.cos(Math.PI * r)) * liftEnv;
    }
  }
  return Math.max(0, h);
}

function cobblesHeight(lane: SuspensionLaneSpec, lx: number, wz: number): number {
  const start = lane.firstZ;
  const end = lane.firstZ + (lane.count - 1) * lane.pitch;
  // Fade the pavé in/out over 2 m so entry and exit stay flat.
  const env = smooth01((wz - start) / 2) * smooth01((end - wz) / 2);
  if (env <= 0) return 0;
  const edge = smooth01((lane.width / 2 - Math.abs(lx)) / 0.3);
  // Offset dome grid: each cobble is a rounded stone, grooves between.
  // Phase puts cobble crests near both wheel tracks (±0.79 m).
  const px = Math.abs(Math.sin((Math.PI * (lx + 0.035)) / lane.pitch));
  const pz = Math.abs(Math.sin((Math.PI * (wz - start)) / lane.pitch));
  return lane.height * Math.pow(px * pz, 0.7) * env * edge;
}

/** Rumble strip half-depth (visual box depth 0.16). */
export const RUMBLE_HALF_DEPTH = 0.08;

function rumbleHeight(lane: SuspensionLaneSpec, wz: number): number {
  const u = wz - lane.firstZ;
  const k = Math.round(u / lane.pitch);
  if (k < 0 || k >= lane.count) return 0;
  const dz = Math.abs(u - k * lane.pitch);
  // Drawn box exactly: full height to the edge, 2 cm fall outside it
  // (the old 10 cm softening sat 2 cm below the drawn edge).
  return lane.height * smooth01((RUMBLE_HALF_DEPTH + 0.02 - dz) / 0.02);
}

function dropHeight(lane: SuspensionLaneSpec, wz: number): number {
  // Ramp up (firstZ..+10), plateau, then three smoothed step-downs
  // (+25, +35, +45) back to flat. Steps are softened over 0.9 m so the
  // drop works the suspension instead of clipping the floor.
  const u = wz - lane.firstZ;
  if (u < 0 || u > 50) return 0;
  const h = lane.height;
  let y = h * smooth01(u / 10);
  y -= h * 0.34 * smooth01((u - 25) / 0.9);
  y -= h * 0.33 * smooth01((u - 35) / 0.9);
  y -= h * 0.33 * smooth01((u - 45) / 0.9);
  return Math.max(0, y);
}

/** Height of one lane at world (wx, wz); 0 outside its bounds. */
export function sampleSuspensionLaneHeight(
  lane: SuspensionLaneSpec,
  wx: number,
  wz: number
): number {
  const lx = wx - lane.laneX;
  if (Math.abs(lx) > lane.width / 2 + 0.05) return 0;
  if (wz < lane.zMin || wz > lane.zMax) return 0;
  switch (lane.kind) {
    case 'ribs':
      return Math.abs(lx) <= lane.width / 2 ? ribsHeight(lane, wz) : 0;
    case 'slats':
      return Math.abs(lx) <= lane.width / 2 ? slatsHeight(lane, wz) : 0;
    case 'logs':
      return logsHeight(lane, lx, wz);
    case 'whoops':
      return Math.abs(lx) <= lane.width / 2 ? whoopsHeight(lane, wz) : 0;
    case 'twist':
      return twistHeight(lane, lx, wz);
    case 'speedbumps':
      return Math.abs(lx) <= lane.width / 2 ? speedbumpsHeight(lane, wz) : 0;
    case 'altbumps':
      return altbumpsHeight(lane, lx, wz);
    case 'potholes':
      return potholesHeight(lane, lx, wz);
    case 'cobbles':
      return cobblesHeight(lane, lx, wz);
    case 'rumble':
      return Math.abs(lx) <= lane.width / 2 ? rumbleHeight(lane, wz) : 0;
    case 'drop':
      return Math.abs(lx) <= lane.width / 2 ? dropHeight(lane, wz) : 0;
  }
}

/**
 * Height over all suspension lanes. Bounds test per lane first (11 cheap
 * rectangle checks), profile math only inside a lane — negligible next
 * to the per-tire solver work, and open tarmac returns exact 0.
 */
export function sampleSuspensionLanesHeight(wx: number, wz: number): number {
  let maxH = 0;
  for (let i = 0; i < SUSPENSION_LANES_SPEC.length; i++) {
    const lane = SUSPENSION_LANES_SPEC[i];
    if (wz < lane.zMin || wz > lane.zMax) continue;
    const lx = wx - lane.laneX;
    if (Math.abs(lx) > lane.width / 2 + 0.05) continue;
    const h = sampleSuspensionLaneHeight(lane, wx, wz);
    if (h > maxH) maxH = h;
  }
  return maxH;
}
