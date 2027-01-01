/**
 * Forest Highway — pure layout / heightfield (original code, 2026-12-30).
 *
 * Inspired by the inspected ForestHighway.html scene (one closed forest
 * road loop, rolling hills, guardrails, signs, poles; no car, no
 * collision there). Nothing here is copied from that file: the spline,
 * terrain noise and collision queries are written for FlexWeb and only
 * the (probable CC0 Poly Haven) extracted assets are reused, loaded at
 * runtime by buildForest.ts from /models/forest_v1/.
 *
 * Pure TypeScript (no DOM / Three.js), shared by:
 *  - buildForest.ts (terrain + road ribbon + vegetation placement)
 *  - softBodyPhysics.ts (ground height, guardrail contact, spawn)
 *  - forest.test.ts (headless spec)
 *
 * Scale choice: the source loop is ~4.22 km on a 2800x2800 m terrain.
 * FlexWeb physics bounds are symmetric in X (maxBoundX) and the other
 * open maps top out at Lago's 640 m half-extent; a full 4.2 km loop
 * would need a ~1.4 km half-extent, a far plane / fog rework and much
 * more vegetation to not look empty. This loop is ~3.2 km inside a
 * 700 m half-extent — same driving feel, honest playable scale.
 *
 * Conventions match lagoLayout.ts: tangent T=(tx,tz), driver-LEFT
 * normal L=(tz,-tx), right-hand forward lane at lateral -2.45.
 */

export type ForestVariant = 'golden' | 'mist';

export interface ForestSplineSample {
  s: number;
  x: number;
  y: number;
  z: number;
  tx: number;
  tz: number;
  lx: number;
  lz: number;
  /** Signed curvature rad/m (>0 bends left). */
  curvature: number;
  /** dy/ds longitudinal slope. */
  slope: number;
  /** Cross-slope (superelevation): roadY offset = -bankSlope * lateral. */
  bankSlope: number;
  barrierLeft: boolean;
  barrierRight: boolean;
}

export interface ForestRoadQuery {
  s: number;
  lateral: number;
  roadY: number;
  cx: number;
  cz: number;
  tx: number;
  tz: number;
  lx: number;
  lz: number;
  curvature: number;
  bankSlope: number;
  barrierLeft: boolean;
  barrierRight: boolean;
}

export interface ForestBarrierContact {
  hitX: number;
  hitZ: number;
  normalX: number;
  normalZ: number;
  side: 'left' | 'right';
}

export const FOREST_SPEC = {
  /** Paved half-width (9.8 m total, like the source road). */
  roadHalfWidth: 4.9,
  /** Paved shoulder beyond the edge line, included in the ribbon. */
  shoulderWidth: 0.8,
  barrierOffset: 5.45,
  barrierHeight: 0.78,
  forwardLaneLateral: -2.45,
  oncomingLaneLateral: 2.45,
  worldHalfExtent: 700,
  /** Populated after the spline bake below. */
  totalLength: 0,
  spawn: { x: 0, y: 0, z: 0, yaw: 0, s: 0 },
  /** Mist variant: same loop, opposite direction, oncoming lane. */
  spawnReverse: { x: 0, y: 0, z: 0, yaw: 0, s: 0 },
};

// Hand-placed control points (x, y, z): a closed, non-self-intersecting
// loop with long forest straights, sweeping bends and two tighter
// hairpin-ish corners, climbing ~20 m to the north ridge and back.
const CONTROL_POINTS: ReadonlyArray<{ x: number; y: number; z: number }> = [
  { x: -150, y: 2.5, z: -545 },
  { x: -215, y: 5.0, z: -455 },
  { x: -205, y: 8.0, z: -340 },
  { x: -208, y: 11.0, z: -269 },
  { x: -298, y: 15.0, z: -168 },
  { x: -320, y: 17.5, z: -45 },
  { x: -264, y: 14.0, z: 78 },
  { x: -309, y: 10.0, z: 202 },
  { x: -253, y: 6.5, z: 336 },
  { x: -141, y: 4.0, z: 437 },
  { x: 5, y: 2.0, z: 482 },
  { x: 162, y: 0.0, z: 448 },
  { x: 285, y: -2.0, z: 336 },
  { x: 341, y: -4.0, z: 179 },
  { x: 308, y: -2.0, z: 22 },
  { x: 352, y: 1.0, z: -146 },
  { x: 285, y: 4.5, z: -302 },
  { x: 151, y: 6.5, z: -426 },
  { x: 10, y: 4.0, z: -510 },
];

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

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------
// Seeded fractal value noise (own hash; deterministic across runs/machines)
// ---------------------------------------------------------------------------

function hashLattice(ix: number, iz: number): number {
  let h = (ix * 374761393 + iz * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function valueNoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const a = hashLattice(ix, iz);
  const b = hashLattice(ix + 1, iz);
  const c = hashLattice(ix, iz + 1);
  const d = hashLattice(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

/** Fractal noise in ~[0,1], 4 octaves. */
export function forestFbm(x: number, z: number): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let oct = 0; oct < 4; oct++) {
    sum += amp * valueNoise(x * freq + oct * 17.31, z * freq - oct * 9.17);
    norm += amp;
    freq *= 2.03;
    amp *= 0.5;
  }
  return sum / norm;
}

/**
 * Raw hill height before road flattening: rolling forest hills ±~38 m
 * plus a distant rise toward the world edge (mountain backdrop is
 * visual-only cones in the builder; this keeps the playable rim high).
 */
export function forestHillHeight(x: number, z: number): number {
  const broad = (forestFbm(x * 0.0016 + 3.7, z * 0.0016 - 1.2) - 0.5) * 56 + 5;
  const detail = (forestFbm(x * 0.008 - 5.1, z * 0.008 + 2.9) - 0.5) * 9;
  const r = Math.hypot(x, z);
  const rim = smoothstep(560, 980, r) * 120 * (0.55 + forestFbm(x * 0.0022, z * 0.0022) * 0.8);
  // Gentle valley bowl so the loop sits in a forested basin.
  const bowl = -smoothstep(700, 0, r) * 4;
  return broad + detail + rim + bowl;
}

// ---------------------------------------------------------------------------
// Spline bake
// ---------------------------------------------------------------------------

export interface ForestTrackData {
  readonly samples: readonly ForestSplineSample[];
  readonly totalLength: number;
  readonly sampleStep: number;
}

function buildForestTrack(): ForestTrackData {
  const pts = CONTROL_POINTS;
  const n = pts.length;
  const subdivPerSeg = 64;
  const dense: Array<{ x: number; y: number; z: number; cumS: number }> = [];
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
      if (dense.length > 0) {
        const prev = dense[dense.length - 1];
        cumS += Math.hypot(x - prev.x, z - prev.z);
      }
      dense.push({ x, y, z, cumS });
    }
  }
  const closeDist = Math.hypot(dense[0].x - dense[dense.length - 1].x, dense[0].z - dense[dense.length - 1].z);
  const totalLength = cumS + closeDist;

  const sampleCount = 820;
  const sampleStep = totalLength / sampleCount;
  const raw: Array<{ s: number; x: number; y: number; z: number }> = [];
  let dIdx = 0;
  for (let k = 0; k < sampleCount; k++) {
    const targetS = k * sampleStep;
    while (dIdx + 1 < dense.length && dense[dIdx + 1].cumS < targetS) dIdx++;
    const a = dense[dIdx];
    const b = dense[(dIdx + 1) % dense.length];
    const bS = dIdx + 1 < dense.length ? b.cumS : totalLength;
    const span = Math.max(1e-5, bS - a.cumS);
    const alpha = clamp((targetS - a.cumS) / span, 0, 1);
    raw.push({
      s: targetS,
      x: a.x + (b.x - a.x) * alpha,
      y: a.y + (b.y - a.y) * alpha,
      z: a.z + (b.z - a.z) * alpha,
    });
  }

  const samples: ForestSplineSample[] = [];
  for (let k = 0; k < sampleCount; k++) {
    const prev = raw[(k - 1 + sampleCount) % sampleCount];
    const cur = raw[k];
    const next = raw[(k + 1) % sampleCount];
    const dx = next.x - prev.x;
    const dz = next.z - prev.z;
    const len = Math.hypot(dx, dz) || 1;
    const tx = dx / len;
    const tz = dz / len;
    samples.push({
      s: cur.s,
      x: cur.x,
      y: cur.y,
      z: cur.z,
      tx,
      tz,
      lx: tz,
      lz: -tx,
      curvature: 0,
      slope: (next.y - prev.y) / (2 * sampleStep),
      bankSlope: 0,
      barrierLeft: false,
      barrierRight: false,
    });
  }
  for (let k = 0; k < sampleCount; k++) {
    const prev = samples[(k - 3 + sampleCount) % sampleCount];
    const next = samples[(k + 3) % sampleCount];
    const cur = samples[k];
    const signedTurn = (next.tx - prev.tx) * cur.lx + (next.tz - prev.tz) * cur.lz;
    cur.curvature = signedTurn / (6 * sampleStep);
    // Superelevation capped at ~3.4 degrees, only where the road bends.
    cur.bankSlope = clamp(cur.curvature * 16, -0.06, 0.06);
  }
  // Guardrails where the outside drops away or the bend is sharp.
  // The drop test uses the raw hills (before flattening) 16 m out.
  for (const sp of samples) {
    const dropL = sp.y - forestHillHeight(sp.x + sp.lx * 16, sp.z + sp.lz * 16);
    const dropR = sp.y - forestHillHeight(sp.x - sp.lx * 16, sp.z - sp.lz * 16);
    const sharp = Math.abs(sp.curvature) > 0.0042;
    sp.barrierLeft = dropL > 11 || (sharp && sp.curvature < 0);
    sp.barrierRight = dropR > 11 || (sharp && sp.curvature > 0);
  }
  // Fill short gaps (<= ~28 m) so rails read as continuous runs and the
  // physics contact never has a one-sample hole mid-run.
  for (const key of ['barrierLeft', 'barrierRight'] as const) {
    let gapStart = -1;
    for (let k = 0; k <= sampleCount; k++) {
      const on = samples[k % sampleCount][key];
      if (!on && gapStart < 0) gapStart = k;
      if (on && gapStart >= 0) {
        if (k - gapStart <= 7) {
          for (let g = gapStart; g < k; g++) samples[g % sampleCount][key] = true;
        }
        gapStart = -1;
      }
    }
  }
  return { samples, totalLength, sampleStep };
}

export const FOREST_TRACK: ForestTrackData = buildForestTrack();
FOREST_SPEC.totalLength = FOREST_TRACK.totalLength;

// Spatial hash for O(1)-ish closest-sample queries at physics rates.
const GRID_CELL = 32;
const spatialGrid = new Map<string, number[]>();
for (let i = 0; i < FOREST_TRACK.samples.length; i++) {
  const sp = FOREST_TRACK.samples[i];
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

export function sampleForestSplineAtS(sInput: number): ForestSplineSample {
  const L = FOREST_TRACK.totalLength;
  const s = ((sInput % L) + L) % L;
  const fIdx = s / FOREST_TRACK.sampleStep;
  const n = FOREST_TRACK.samples.length;
  const i0 = Math.floor(fIdx) % n;
  const i1 = (i0 + 1) % n;
  const t = fIdx - Math.floor(fIdx);
  const a = FOREST_TRACK.samples[i0];
  const b = FOREST_TRACK.samples[i1];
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
    bankSlope: a.bankSlope + (b.bankSlope - a.bankSlope) * t,
    barrierLeft: t < 0.5 ? a.barrierLeft : b.barrierLeft,
    barrierRight: t < 0.5 ? a.barrierRight : b.barrierRight,
  };
}

export function forestRoadToWorld(
  s: number,
  lateral: number
): { x: number; y: number; z: number; yaw: number; sample: ForestSplineSample } {
  const sample = sampleForestSplineAtS(s);
  return {
    x: sample.x + sample.lx * lateral,
    y: sample.y - sample.bankSlope * lateral,
    z: sample.z + sample.lz * lateral,
    yaw: Math.atan2(sample.tx, sample.tz),
    sample,
  };
}

// Spawn: the straightest sample in the southern sector, forward lane.
{
  let bestS = 0;
  let bestScore = Infinity;
  for (const sp of FOREST_TRACK.samples) {
    if (sp.z > -380 || sp.x > -60) continue;
    const score = Math.abs(sp.curvature) * 1000 + Math.abs(sp.slope);
    if (score < bestScore) {
      bestScore = score;
      bestS = sp.s;
    }
  }
  const fwd = forestRoadToWorld(bestS, FOREST_SPEC.forwardLaneLateral);
  FOREST_SPEC.spawn = { x: fwd.x, y: fwd.y, z: fwd.z, yaw: fwd.yaw, s: bestS };
  const rev = forestRoadToWorld(bestS, FOREST_SPEC.oncomingLaneLateral);
  FOREST_SPEC.spawnReverse = {
    x: rev.x,
    y: rev.y,
    z: rev.z,
    yaw: rev.yaw + Math.PI,
    s: bestS,
  };
}

export function forestSpawnFor(variant: ForestVariant): { x: number; y: number; z: number; yaw: number; s: number } {
  return variant === 'mist' ? FOREST_SPEC.spawnReverse : FOREST_SPEC.spawn;
}

/** Closest-point projection of (x,z) onto the road spline. */
export function queryForestRoad(x: number, z: number): ForestRoadQuery {
  const cx = Math.floor(x / GRID_CELL);
  const cz = Math.floor(z / GRID_CELL);
  const bucket = spatialGrid.get(`${cx},${cz}`);
  const samples = FOREST_TRACK.samples;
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
  const base = samples[bestIdx];
  const along = (x - base.x) * base.tx + (z - base.z) * base.tz;
  const refined = sampleForestSplineAtS(base.s + along);
  const lateral = (x - refined.x) * refined.lx + (z - refined.z) * refined.lz;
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
    curvature: refined.curvature,
    bankSlope: refined.bankSlope,
    barrierLeft: refined.barrierLeft,
    barrierRight: refined.barrierRight,
  };
}

/**
 * Analytic ground height, single source of truth for mesh + physics.
 * On the road corridor: exact spline height with superelevation.
 * Off road: hills flattened toward the road over a ~55 m apron so the
 * road sits in a cut/embankment instead of floating over raw noise.
 */
export function forestGroundHeightAt(x: number, z: number): number {
  const q = queryForestRoad(x, z);
  const absLat = Math.abs(q.lateral);
  const corridor = FOREST_SPEC.roadHalfWidth + FOREST_SPEC.shoulderWidth;
  if (absLat <= corridor) {
    return q.roadY - q.bankSlope * q.lateral;
  }
  const hills = forestHillHeight(x, z);
  const edgeY = q.roadY - q.bankSlope * Math.sign(q.lateral) * corridor;
  // Apron: continuous blend from exact road-edge height (k=0 at the
  // corridor edge, so no cliff step) out to the full hills. The first
  // term is the grass verge, the second releases the embankment/cut.
  const k =
    0.12 * smoothstep(corridor, corridor + 14, absLat) +
    0.88 * smoothstep(corridor + 10, corridor + 68, absLat);
  return edgeY + (hills - edgeY) * k;
}

/** Grip factor by surface: tarmac 1, shoulder .92, grass verge .74, hills .62. */
export function forestSurfaceGripAt(x: number, z: number): number {
  const q = queryForestRoad(x, z);
  const absLat = Math.abs(q.lateral);
  if (absLat <= FOREST_SPEC.roadHalfWidth) return 1;
  if (absLat <= FOREST_SPEC.roadHalfWidth + FOREST_SPEC.shoulderWidth) return 0.92;
  if (absLat <= 16) return 0.74;
  return 0.62;
}

/**
 * Guardrail contact: only where a rail actually exists (drop/sharp
 * bend runs baked into the samples), so open stretches let the car
 * leave the road onto the grass like a real forest highway.
 */
export function testForestBarrierContact(
  x: number,
  y: number,
  z: number
): ForestBarrierContact | null {
  const q = queryForestRoad(x, z);
  const limit = FOREST_SPEC.barrierOffset - 0.14;
  if (Math.abs(q.lateral) < limit) return null;
  const isLeft = q.lateral > 0;
  if (isLeft ? !q.barrierLeft : !q.barrierRight) return null;
  // Vaulting clean over the rail is allowed when well above it.
  if (y > q.roadY + FOREST_SPEC.barrierHeight + 0.55) return null;
  const clampedLat = isLeft ? limit : -limit;
  return {
    hitX: q.cx + q.lx * clampedLat,
    hitZ: q.cz + q.lz * clampedLat,
    normalX: isLeft ? -q.lx : q.lx,
    normalZ: isLeft ? -q.lz : q.lz,
    side: isLeft ? 'left' : 'right',
  };
}

/** Fraction of the loop with a rail on each side (tests / report). */
export function forestBarrierCoverage(): { left: number; right: number } {
  let l = 0;
  let r = 0;
  for (const sp of FOREST_TRACK.samples) {
    if (sp.barrierLeft) l++;
    if (sp.barrierRight) r++;
  }
  const n = FOREST_TRACK.samples.length;
  return { left: l / n, right: r / n };
}
