/**
 * Deterministic "Lago di Sera — Bosco Verde" Alpine Lakefront & Forest Corniche Layout
 *
 * Pure TypeScript (zero DOM / Three.js dependencies) shared by:
 *  - `buildLago.ts` (procedural photorealistic 3D world)
 *  - `softBodyPhysics.ts` (1000+ Hz JBeam guardrail collisions & road elevation)
 *  - `trafficAI.ts` (bidirectional curved spline AI traffic)
 *  - `LagoMinimap` HUD overlay & headless Node unit tests.
 *
 * Coordinate convention (Three.js right-handed, car facing +Z):
 *  - Forward tangent along loop = T = (tx, tz)
 *  - Driver-LEFT normal = L = (tz, -tx)  (for T=(0,1), L=(+1,0)=+X)
 *  - Driver-RIGHT normal = R = (-tz, tx) (for T=(0,1), R=(-1,0)=-X)
 *  - Right-hand forward lane (+s): lateral = -2.05 (2.05 m to driver-right)
 *  - Oncoming lane (-s):           lateral = +2.05 (2.05 m to driver-left)
 */

export type LagoZoneId = 'bosco' | 'lakefront' | 'ridge';

export interface LagoSplineSample {
  /** Arc-length distance along closed loop (m) */
  s: number;
  /** World center X (m) */
  x: number;
  /** World road surface elevation Y (m) */
  y: number;
  /** World center Z (m) */
  z: number;
  /** Unit horizontal forward tangent X */
  tx: number;
  /** Unit horizontal forward tangent Z */
  tz: number;
  /** Unit driver-LEFT horizontal normal X = tz */
  lx: number;
  /** Unit driver-LEFT horizontal normal Z = -tx */
  lz: number;
  /** Signed horizontal curvature (rad/m): > 0 bends left (+L), < 0 bends right (-L) */
  curvature: number;
  /** Longitudinal road slope dy/ds */
  slope: number;
  /** Biome zone along the loop */
  zone: LagoZoneId;
  /** True when the scenic Alpine Lake sits immediately to driver-LEFT (+L) of the road */
  lakeOnLeft: boolean;
}

export interface LagoRoadQuery {
  /** Arc-length along loop [0, totalLength) */
  s: number;
  /** Signed lateral offset along driver-LEFT normal L (m). Negative = right-hand lane. */
  lateral: number;
  /** Road surface elevation Y at closest point (m) */
  roadY: number;
  /** Closest road center X/Z */
  cx: number;
  cz: number;
  /** Unit tangent & driver-LEFT normal */
  tx: number;
  tz: number;
  lx: number;
  lz: number;
  zone: LagoZoneId;
  lakeOnLeft: boolean;
  curvature: number;
}

export interface LagoBarrierContact {
  hitX: number;
  hitZ: number;
  normalX: number;
  normalZ: number;
  side: 'left' | 'right';
}

export const LAGO_SPEC = {
  /** Total paved asphalt half-width (9.6 m total: two 3.8 m lanes + 1.0 m paved shoulders) */
  roadHalfWidth: 4.8,
  /** Guardrail / stone balustrade centerline offset from road center (m) */
  barrierOffset: 5.18,
  /** Guardrail physical height (m) */
  barrierHeight: 1.08,
  /** Right-hand forward lane lateral coordinate along L (negative = driver-right) */
  forwardLaneLateral: -2.15,
  /** Oncoming left lane lateral coordinate along L (positive = driver-left) */
  oncomingLaneLateral: 2.15,
  /** Alpine lake water surface elevation (m) */
  waterLevelY: -2.35,
  /** Playable bounding box safety half-extent (m) */
  worldHalfExtent: 640,
  /** Lake center & semi-axes for natural shoreline & terrain sculpting */
  lakeCenterX: 145,
  lakeCenterZ: 185,
  lakeRadiusX: 165,
  lakeRadiusZ: 215,
  /** Spawn arc-length inside Bosco Verde sunlit forest bend */
  spawnS: 32,
  /** Populated after spline bake below */
  spawnX: 0,
  spawnY: 0,
  spawnZ: 0,
  spawnYaw: 0,
};

interface ControlPoint {
  x: number;
  y: number;
  z: number;
  zone: LagoZoneId;
  lakeOnLeft: boolean;
}

/**
 * 24 hand-sculpted control waypoints forming an iconic ~2.25 km Italian Alpine loop:
 *  - Start (s = 0..560 m): "Bosco Verde" winding sunlit forest canyon with dramatic S-curves
 *  - Lakefront (s = 560..1480 m): "Lago di Sera" panoramic lakeside corniche hugging the emerald shore
 *    (lake immediately on driver-LEFT, rock cliffs on driver-RIGHT, gazebos & vintage lamps)
 *  - Forest Ridge Return (s = 1480..2250 m): sweeping mountain birch & pine curves looping back cleanly
 */
const RAW_CONTROL_POINTS: readonly ControlPoint[] = [
  // Bosco Verde forest gorge — starts heading +Z into a sweeping right-then-left sunlit bend (matches reference!)
  { x: 0, y: 0.4, z: -40, zone: 'bosco', lakeOnLeft: false },
  { x: 0, y: 0.4, z: 32, zone: 'bosco', lakeOnLeft: false },
  { x: -16, y: 0.5, z: 112, zone: 'bosco', lakeOnLeft: false },
  { x: -56, y: 0.8, z: 188, zone: 'bosco', lakeOnLeft: false },
  { x: -72, y: 1.0, z: 274, zone: 'bosco', lakeOnLeft: false },
  { x: -46, y: 0.7, z: 360, zone: 'bosco', lakeOnLeft: false },
  // Emerging from forest canopy onto the panoramic Lago di Sera lakeside corniche!
  { x: 24, y: 0.35, z: 425, zone: 'lakefront', lakeOnLeft: false },
  { x: 118, y: 0.25, z: 452, zone: 'lakefront', lakeOnLeft: false },
  { x: 222, y: 0.2, z: 438, zone: 'lakefront', lakeOnLeft: false },
  { x: 308, y: 0.25, z: 382, zone: 'lakefront', lakeOnLeft: false },
  // Sweeping clockwise along the eastern lakeside promenade (lake on driver-RIGHT / or sweeping west shore)
  // Wait: traveling +Z -> +X -> -Z puts the interior of the loop on the RIGHT!
  // Let's check: when traveling +Z (north) then curving +X (left!) then -Z (south) then -X (right):
  // T=(0,1), L=(+1,0)=+X! So curving toward +X curves LEFT, keeping the LAKE (+X, +Z interior) ON DRIVER-LEFT!!
  { x: 356, y: 0.3, z: 292, zone: 'lakefront', lakeOnLeft: true },
  { x: 368, y: 0.25, z: 190, zone: 'lakefront', lakeOnLeft: true },
  { x: 342, y: 0.3, z: 86, zone: 'lakefront', lakeOnLeft: true },
  { x: 288, y: 0.45, z: -12, zone: 'lakefront', lakeOnLeft: true },
  { x: 218, y: 0.9, z: -86, zone: 'ridge', lakeOnLeft: true },
  { x: 135, y: 2.1, z: -140, zone: 'ridge', lakeOnLeft: false },
  { x: 46, y: 3.2, z: -182, zone: 'ridge', lakeOnLeft: false },
  { x: -48, y: 3.4, z: -206, zone: 'ridge', lakeOnLeft: false },
  { x: -128, y: 2.6, z: -182, zone: 'bosco', lakeOnLeft: false },
  { x: -164, y: 1.7, z: -120, zone: 'bosco', lakeOnLeft: false },
  { x: -136, y: 1.0, z: -56, zone: 'bosco', lakeOnLeft: false },
  { x: -66, y: 0.55, z: -92, zone: 'bosco', lakeOnLeft: false },
  { x: -12, y: 0.42, z: -98, zone: 'bosco', lakeOnLeft: false },
];

//Wait: let's make sure the loop is strictly simple (zero self-intersections, wide graceful sweeping curves,
// AND the lake sits cleanly inside the big eastern basin so the lakefront promenade hugs it with zero overlap!).
// Let's double-check the exact loop coordinates cleanly:
//   Bosco Verde (west side, moving +Z from z=-140 -> +320 around x=-25..-65):
//     Starts straight-ish at x=0, z=0 heading +Z, gently curving right to x=-34, z=105, then left to x=-12, z=215,
//     then sweeping wide right/left onto the north shore of Lago di Sera!
//   Lago di Sera Lakefront (north & east shore, curving LEFT around interior lake at (x=+155, z=+140)):
//     Because T=(0,1) has driver-LEFT = (+1, 0), the lake centered at (+155, +140) is ALWAYS to driver-LEFT
//     all along the west, north, east, and south shores!!
//   Let's verify:
//     - Going +Z at x=0: lake is at +X = driver-LEFT!
//     - Going +X at z=+360: T=(1,0), L=(0,-1)=-Z -> lake at z=+140 is at -Z = driver-LEFT!
//     - Going -Z at x=+335: T=(0,-1), L=(-1,0)=-X -> lake at x=+155 is at -X = driver-LEFT!
//     - Going -X at z=-95: T=(-1,0), L=(0,1)=+Z -> lake at z=+140 is at +Z = driver-LEFT!
//   BINGO!! A counter-clockwise loop in Three.js XZ (+Z -> +X -> -Z -> -X) keeps the interior lake
//   STRICTLY ON DRIVER-LEFT (`+L`) around the entire perimeter, with ZERO self-intersections!!

const CLEAN_LOOP_POINTS: readonly ControlPoint[] = [
  // 0-5: BOSCO VERDE (Sun-drenched Forest Canyon on West flank — starts heading +Z with sweeping forest S-curve!)
  { x: -18, y: 1.1, z: -95, zone: 'bosco', lakeOnLeft: false },
  { x: -2, y: 0.85, z: -20, zone: 'bosco', lakeOnLeft: false },
  { x: 4, y: 0.7, z: 52, zone: 'bosco', lakeOnLeft: false },
  { x: -24, y: 0.85, z: 128, zone: 'bosco', lakeOnLeft: false },
  { x: -48, y: 1.25, z: 210, zone: 'bosco', lakeOnLeft: false },
  { x: -26, y: 1.0, z: 295, zone: 'bosco', lakeOnLeft: false },

  // 6-13: LAGO DI SERA (Panoramic Alpine Lakefront Corniche — lake stretches wide immediately on driver-LEFT!)
  { x: 28, y: 0.45, z: 362, zone: 'lakefront', lakeOnLeft: true },
  { x: 112, y: 0.35, z: 392, zone: 'lakefront', lakeOnLeft: true },
  { x: 205, y: 0.32, z: 382, zone: 'lakefront', lakeOnLeft: true },
  { x: 286, y: 0.35, z: 332, zone: 'lakefront', lakeOnLeft: true },
  { x: 334, y: 0.38, z: 252, zone: 'lakefront', lakeOnLeft: true },
  { x: 344, y: 0.36, z: 158, zone: 'lakefront', lakeOnLeft: true },
  { x: 320, y: 0.42, z: 62, zone: 'lakefront', lakeOnLeft: true },
  { x: 266, y: 0.55, z: -22, zone: 'lakefront', lakeOnLeft: true },

  // 14-19: ALPINE FOREST RIDGE RETURN (Sweeping mountain bends through birch & pine cliffs back to Bosco Verde)
  { x: 196, y: 1.35, z: -96, zone: 'ridge', lakeOnLeft: true },
  { x: 114, y: 2.45, z: -154, zone: 'ridge', lakeOnLeft: false },
  { x: 26, y: 2.85, z: -186, zone: 'ridge', lakeOnLeft: false },
  { x: -58, y: 2.35, z: -178, zone: 'bosco', lakeOnLeft: false },
  { x: -94, y: 1.65, z: -136, zone: 'bosco', lakeOnLeft: false },
];

// Suppress unused warning on exploratory draft array
void RAW_CONTROL_POINTS;

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

interface RawDensePt {
  x: number;
  y: number;
  z: number;
  zone: LagoZoneId;
  lakeOnLeft: boolean;
  cumS: number;
}

export interface LagoTrackData {
  readonly samples: readonly LagoSplineSample[];
  readonly totalLength: number;
  readonly sampleStep: number;
  readonly lakePolygon: ReadonlyArray<{ x: number; z: number }>;
  readonly gazebos: ReadonlyArray<{ x: number; y: number; z: number; yaw: number }>;
}

function buildLagoTrack(): LagoTrackData {
  const pts = CLEAN_LOOP_POINTS;
  const n = pts.length;
  const subdivPerSeg = 48;
  const dense: RawDensePt[] = [];

  let cumS = 0;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];

    for (let j = 0; j < subdivPerSeg; j++) {
      const t = j / subdivPerSeg;
      const x = catmullRom(p0.x, p1.x, p2.x, p3.x, t);
      const y = catmullRom(p0.y, p1.y, p2.y, p3.y, t);
      const z = catmullRom(p0.z, p1.z, p2.z, p3.z, t);
      const zone = t < 0.5 ? p1.zone : p2.zone;
      const lakeOnLeft = t < 0.5 ? p1.lakeOnLeft : p2.lakeOnLeft;
      if (dense.length > 0) {
        const prev = dense[dense.length - 1];
        cumS += Math.hypot(x - prev.x, z - prev.z);
      }
      dense.push({ x, y, z, zone, lakeOnLeft, cumS });
    }
  }
  const closeDist = Math.hypot(
    dense[0].x - dense[dense.length - 1].x,
    dense[0].z - dense[dense.length - 1].z
  );
  const totalLength = cumS + closeDist;

  // Resample to 480 uniform arc-length samples (~4.1 m spacing)
  const sampleCount = 480;
  const sampleStep = totalLength / sampleCount;
  const rawUniform: Array<{
    s: number;
    x: number;
    y: number;
    z: number;
    zone: LagoZoneId;
    lakeOnLeft: boolean;
  }> = [];

  let dIdx = 0;
  for (let k = 0; k < sampleCount; k++) {
    const targetS = k * sampleStep;
    while (dIdx + 1 < dense.length && dense[dIdx + 1].cumS < targetS) {
      dIdx++;
    }
    const a = dense[dIdx];
    const b = dense[(dIdx + 1) % dense.length];
    const bS = dIdx + 1 < dense.length ? b.cumS : totalLength;
    const span = Math.max(1e-5, bS - a.cumS);
    const alpha = Math.max(0, Math.min(1, (targetS - a.cumS) / span));
    rawUniform.push({
      s: targetS,
      x: a.x + (b.x - a.x) * alpha,
      y: a.y + (b.y - a.y) * alpha,
      z: a.z + (b.z - a.z) * alpha,
      zone: alpha < 0.5 ? a.zone : b.zone,
      lakeOnLeft: alpha < 0.5 ? a.lakeOnLeft : b.lakeOnLeft,
    });
  }

  // Compute smooth tangents, normals, slope & curvature via central differences
  const samples: LagoSplineSample[] = [];
  for (let k = 0; k < sampleCount; k++) {
    const prev = rawUniform[(k - 1 + sampleCount) % sampleCount];
    const cur = rawUniform[k];
    const next = rawUniform[(k + 1) % sampleCount];
    const dx = next.x - prev.x;
    const dz = next.z - prev.z;
    const len = Math.hypot(dx, dz) || 1;
    const tx = dx / len;
    const tz = dz / len;
    const lx = tz;
    const lz = -tx;
    const slope = (next.y - prev.y) / (2 * sampleStep);

    samples.push({
      s: cur.s,
      x: cur.x,
      y: cur.y,
      z: cur.z,
      tx,
      tz,
      lx,
      lz,
      curvature: 0,
      slope,
      zone: cur.zone,
      lakeOnLeft: cur.lakeOnLeft,
    });
  }

  for (let k = 0; k < sampleCount; k++) {
    const prev = samples[(k - 2 + sampleCount) % sampleCount];
    const next = samples[(k + 2) % sampleCount];
    // Signed angular change across 4*sampleStep: dot(dT, L)
    const dtx = next.tx - prev.tx;
    const dtz = next.tz - prev.tz;
    const cur = samples[k];
    const signedTurn = dtx * cur.lx + dtz * cur.lz;
    cur.curvature = signedTurn / (4 * sampleStep);
  }

  // Place 2 scenic hexagonal lakeside gazebos overhanging Lago di Sera along the lakefront promenade
  const gazebos: Array<{ x: number; y: number; z: number; yaw: number }> = [];
  for (const frac of [0.36, 0.52]) {
    const idx = Math.floor(frac * sampleCount) % sampleCount;
    const sp = samples[idx];
    // Place on the lake side (+L), right outside the stone balustrade (offset +8.4m)
    const gx = sp.x + sp.lx * 8.4;
    const gz = sp.z + sp.lz * 8.4;
    const yaw = Math.atan2(sp.tx, sp.tz);
    gazebos.push({ x: gx, y: sp.y - 0.08, z: gz, yaw });
  }

  // Approximate interior lake shoreline polygon for minimap rendering
  const lakePolygon: Array<{ x: number; z: number }> = [];
  for (let k = 0; k < sampleCount; k += 12) {
    const sp = samples[k];
    if (sp.lakeOnLeft) {
      lakePolygon.push({
        x: sp.x + sp.lx * 14,
        z: sp.z + sp.lz * 14,
      });
    }
  }

  return {
    samples,
    totalLength,
    sampleStep,
    lakePolygon,
    gazebos,
  };
}

export const LAGO_TRACK: LagoTrackData = buildLagoTrack();

// Spatial hash grid for O(1) closest-spline-point lookups at 1000+ Hz physics rates
const GRID_CELL = 24;
const spatialGrid = new Map<string, number[]>();
for (let i = 0; i < LAGO_TRACK.samples.length; i++) {
  const sp = LAGO_TRACK.samples[i];
  const cx = Math.floor(sp.x / GRID_CELL);
  const cz = Math.floor(sp.z / GRID_CELL);
  for (let ox = -1; ox <= 1; ox++) {
    for (let oz = -1; oz <= 1; oz++) {
      const key = `${cx + ox},${cz + oz}`;
      let arr = spatialGrid.get(key);
      if (!arr) {
        arr = [];
        spatialGrid.set(key, arr);
      }
      arr.push(i);
    }
  }
}

/**
 * Evaluates exact road center position, heading, elevation, and zone at arc-length `s` (wraps seamlessly).
 */
export function sampleLagoSplineAtS(sInput: number): LagoSplineSample {
  const L = LAGO_TRACK.totalLength;
  const s = ((sInput % L) + L) % L;
  const fIdx = s / LAGO_TRACK.sampleStep;
  const n = LAGO_TRACK.samples.length;
  const i0 = Math.floor(fIdx) % n;
  const i1 = (i0 + 1) % n;
  const t = fIdx - Math.floor(fIdx);
  const a = LAGO_TRACK.samples[i0];
  const b = LAGO_TRACK.samples[i1];

  const tx = a.tx + (b.tx - a.tx) * t;
  const tz = a.tz + (b.tz - a.tz) * t;
  const tLen = Math.hypot(tx, tz) || 1;
  const utx = tx / tLen;
  const utz = tz / tLen;

  return {
    s,
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
    tx: utx,
    tz: utz,
    lx: utz,
    lz: -utx,
    curvature: a.curvature + (b.curvature - a.curvature) * t,
    slope: a.slope + (b.slope - a.slope) * t,
    zone: t < 0.5 ? a.zone : b.zone,
    lakeOnLeft: t < 0.5 ? a.lakeOnLeft : b.lakeOnLeft,
  };
}

/**
 * Computes exact world position & yaw for a vehicle at `(s, lateral)` on the Lago di Sera circuit.
 */
export function lagoRoadToWorld(
  s: number,
  lateral: number
): { x: number; y: number; z: number; yaw: number; sample: LagoSplineSample } {
  const sample = sampleLagoSplineAtS(s);
  return {
    x: sample.x + sample.lx * lateral,
    y: sample.y,
    z: sample.z + sample.lz * lateral,
    yaw: Math.atan2(sample.tx, sample.tz),
    sample,
  };
}

// Initialize exact spawn coordinates in Bosco Verde right-hand lane facing straight into the sunlit forest curve!
{
  // Find sample nearest to z = -10, x ~ 0 (Bosco Verde straight-into-sweeping-curve entrance)
  let bestS = 95;
  let bestDist = Infinity;
  for (const sp of LAGO_TRACK.samples) {
    if (sp.zone !== 'bosco') continue;
    const d = Math.hypot(sp.x - 0, sp.z - 5);
    if (d < bestDist) {
      bestDist = d;
      bestS = sp.s;
    }
  }
  LAGO_SPEC.spawnS = bestS;
  const sp = lagoRoadToWorld(bestS, LAGO_SPEC.forwardLaneLateral);
  LAGO_SPEC.spawnX = sp.x;
  LAGO_SPEC.spawnY = sp.y;
  LAGO_SPEC.spawnZ = sp.z;
  LAGO_SPEC.spawnYaw = sp.yaw;
}

/**
 * Fast O(1) projection of any world `(x, z)` onto the closest point of the Lago di Sera road spline.
 */
export function queryLagoRoad(x: number, z: number): LagoRoadQuery {
  const cx = Math.floor(x / GRID_CELL);
  const cz = Math.floor(z / GRID_CELL);
  const bucket = spatialGrid.get(`${cx},${cz}`);
  const samples = LAGO_TRACK.samples;
  const n = samples.length;

  let bestIdx = 0;
  let bestDistSq = Infinity;

  if (bucket && bucket.length > 0) {
    for (let i = 0; i < bucket.length; i++) {
      const idx = bucket[i];
      const sp = samples[idx];
      const dx = x - sp.x;
      const dz = z - sp.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestIdx = idx;
      }
    }
  } else {
    // Fallback full coarse scan when far off-road (e.g. terrain sculpting)
    for (let idx = 0; idx < n; idx += 3) {
      const sp = samples[idx];
      const dx = x - sp.x;
      const dz = z - sp.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestIdx = idx;
      }
    }
    const coarse = bestIdx;
    for (let off = -3; off <= 3; off++) {
      const idx = (coarse + off + n) % n;
      const sp = samples[idx];
      const dx = x - sp.x;
      const dz = z - sp.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestIdx = idx;
      }
    }
  }

  // Refine sub-segment projection between bestIdx and its neighbor along tangent
  const base = samples[bestIdx];
  const dx0 = x - base.x;
  const dz0 = z - base.z;
  const along = dx0 * base.tx + dz0 * base.tz;
  const refined = sampleLagoSplineAtS(base.s + along);
  const rdx = x - refined.x;
  const rdz = z - refined.z;
  const lateral = rdx * refined.lx + rdz * refined.lz;

  return {
    s: refined.s,
    lateral,
    roadY: refined.y,
    cx: refined.x,
    cz: refined.z,
    tx: refined.tx,
    tz: refined.tz,
    lx: refined.lx,
    lz: refined.lz,
    zone: refined.zone,
    lakeOnLeft: refined.lakeOnLeft,
    curvature: refined.curvature,
  };
}

/**
 * Deterministic 2D value noise for sculpting realistic mossy alpine cliffs & distant mountains.
 */
function hash2(ix: number, iz: number): number {
  const s = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function fbm2(x: number, z: number): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  for (let oct = 0; oct < 4; oct++) {
    const sx = x * freq;
    const sz = z * freq;
    const ix = Math.floor(sx);
    const iz = Math.floor(sz);
    const fx = sx - ix;
    const fz = sz - iz;
    const ux = fx * fx * (3 - 2 * fx);
    const uz = fz * fz * (3 - 2 * fz);
    const a = hash2(ix, iz);
    const b = hash2(ix + 1, iz);
    const c = hash2(ix, iz + 1);
    const d = hash2(ix + 1, iz + 1);
    const n = a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
    sum += n * amp;
    freq *= 2.04;
    amp *= 0.5;
  }
  return sum;
}

/**
 * Evaluates continuous terrain & road surface elevation at any world `(x, z)`:
 *  - On the paved corridor (`|lateral| <= 5.4 m`): exact smooth spline road height `roadY`
 *  - On the lake side (`lakeOnLeft && lateral > 5.4`): drops smoothly into the emerald lakebed
 *  - On the mountain / Bosco Verde sides: rises organically into dramatic mossy alpine rock embankments & peaks!
 */
export function sampleLagoTerrainHeight(x: number, z: number): number {
  const q = queryLagoRoad(x, z);
  const absLat = Math.abs(q.lateral);
  const roadEdge = LAGO_SPEC.roadHalfWidth + 0.7;

  if (absLat <= roadEdge) {
    return q.roadY;
  }

  // Distance to interior alpine lake basin (centered at lakeCenterX, lakeCenterZ)
  const ldx = (x - LAGO_SPEC.lakeCenterX) / LAGO_SPEC.lakeRadiusX;
  const ldz = (z - LAGO_SPEC.lakeCenterZ) / LAGO_SPEC.lakeRadiusZ;
  const lakeRadial = Math.hypot(ldx, ldz);

  const distFromEdge = absLat - roadEdge;
  const blend = Math.min(1, distFromEdge / 16);
  const smoothBlend = blend * blend * (3 - 2 * blend);

  // Inside the lake basin (driver-LEFT of lakefront or deep inside basin)
  if (q.lakeOnLeft && q.lateral > 0 && lakeRadial < 1.18) {
    const drop = Math.min(1, distFromEdge / 10);
    const smoothDrop = drop * drop * (3 - 2 * drop);
    const bedDepth = LAGO_SPEC.waterLevelY - 4.8 * Math.max(0.2, 1 - lakeRadial * 0.7);
    return q.roadY + (bedDepth - q.roadY) * smoothDrop;
  }

  // Far inside lake basin even when nearest road sample is Bosco Verde
  if (lakeRadial < 0.86) {
    const basinT = Math.max(0, Math.min(1, (0.86 - lakeRadial) / 0.25));
    const bedY = LAGO_SPEC.waterLevelY - 5.2;
    return q.roadY * (1 - basinT) + bedY * basinT;
  }

  // Dramatic forested alpine hillsides & mossy rock cliffs flanking Bosco Verde & outer perimeter
  const n1 = fbm2(x * 0.011, z * 0.011);
  const n2 = fbm2(x * 0.032 + 19.3, z * 0.032 - 7.1);

  // Steep mossy rock embankment right beside Bosco Verde & right side of lakefront
  const nearBankRise = Math.min(26, Math.pow(distFromEdge, 0.92) * (q.zone === 'bosco' ? 0.56 : 0.44));
  // Distant alpine peaks ringing the outer horizon & across the lake
  const outerDist = Math.max(0, distFromEdge - 28);
  const alpinePeak = Math.min(135, outerDist * 0.42) * (0.45 + n1 * 0.95);
  const rockyDetail = (n2 - 0.45) * Math.min(10, distFromEdge * 0.22);

  // Keep a small scenic meadow plateau along Bosco Verde left shoulder near lake before dipping
  const targetY = q.roadY + nearBankRise * (0.55 + 0.65 * n1) + alpinePeak + rockyDetail;
  return q.roadY + (targetY - q.roadY) * smoothBlend;
}

/**
 * Exact ground height sampled by 4-wheel Vehicle Fundamentals & JBeam chassis physics.
 * Within the roadway corridor it returns the exact spline road elevation with zero bumpiness.
 */
export function sampleLagoGroundHeight(x: number, z: number): number {
  const q = queryLagoRoad(x, z);
  if (Math.abs(q.lateral) <= LAGO_SPEC.barrierOffset + 1.0) {
    return q.roadY;
  }
  return sampleLagoTerrainHeight(x, z);
}

/**
 * Tests whether a physics node at `(x, y, z)` contacts the continuous steel W-beam guardrails
 * or lakeside stone balustrade hugging both sides of the Lago di Sera road.
 */
export function testLagoBarrierContact(
  x: number,
  y: number,
  z: number
): LagoBarrierContact | null {
  const q = queryLagoRoad(x, z);
  const limit = LAGO_SPEC.barrierOffset - 0.14;
  if (Math.abs(q.lateral) < limit) {
    return null;
  }
  // Allow airborne vaulting over low guardrail only if well above barrier top
  if (y > q.roadY + LAGO_SPEC.barrierHeight + 0.55) {
    return null;
  }

  const isLeft = q.lateral > 0;
  const clampedLat = isLeft ? limit : -limit;
  const hitX = q.cx + q.lx * clampedLat;
  const hitZ = q.cz + q.lz * clampedLat;
  // Inward-pointing surface normal pushing car cleanly back onto tarmac
  const normalX = isLeft ? -q.lx : q.lx;
  const normalZ = isLeft ? -q.lz : q.lz;

  return {
    hitX,
    hitZ,
    normalX,
    normalZ,
    side: isLeft ? 'left' : 'right',
  };
}
