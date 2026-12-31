import * as THREE from 'three';
import type { ImpactType, StudioTheme, WeatherId } from './carConfig';
import type { ProceduralTextureSet } from './textures';
import type { MdbTrolleyState } from './softBodyPhysics';
import type { StudioRig } from './buildStudio';
import { createPineTreeGeometry } from './treeGeometry';
import {
  chunkInstancedMeshes,
  freezeStaticSubtree,
  mergeStaticMeshes,
} from './instancedChunks';
import {
  ATMOSPHERE_TRANSITION_SEC,
  AtmosphereBlender,
} from './atmosphereTransition';

/**
 * Downhill cliff map (Hugo, 2026-12-28; GIANT rebuild 2026-12-30:
 * « la downhill je veux un map géante et une ramp ultra grande avec
 * plusieur variante »).
 *
 * One 420 m mountain face, EIGHT parallel chutes side by side along
 * X (~494 m wide), 950 m descent along +Z (car forward convention),
 * shared flat summit plateau (drive sideways, pick your gate) and a
 * 450 m flat runout:
 *
 *   1. smooth      PENTE LISSE        steep clean asphalt chute
 *   2. cascade     SAUTS EN CASCADE   9 giant terraces, 9 launch edges
 *   3. switchbacks ÉPINGLES           S-bend dirt road cut into the face
 *   4. vertical    CHUTE VERTICALE    near-vertical drop, then runout slope
 *   5. rocky       DESCENTE ROCHEUSE  bumpy rock chute, ruts + boulders
 *   6. halfpipe    HALF-PIPE GÉANT    banked walls either side
 *   7. ice         PENTE DE GLACE     polished ice, grip x0.32
 *   8. launch      RAMPE ULTRA        ultra ski-jump lip, ground falls away
 *
 * Between chutes: rock gullies ~42 m deep. Outside: cliff flanks down
 * to the valley floor (y = 0). `groundHeightAt(x, z)` is the SINGLE
 * source of truth: the terrain mesh is sampled from it and physics
 * must sample the same function, so visual and collision never drift.
 * It is pure, allocation-free and cheap (linear scan of 6 sections).
 *
 * Perf budget (30 FPS target, by construction): one merged terrain
 * mesh (~94k tris GPU / ~19k software GL), instanced trees / boulders
 * / barriers / posts / lamps / chevrons / mountains, shared materials,
 * ONE shadow-casting directional light (texel-snapped, follows car),
 * hemi + rim fill, 2 recycled point lights for night lamps.
 * See `estimateDownhillBudget()` — ~35 draw calls, ~125k tris total.
 *
 * Weather: full day/dusk/night + rain/snow through the same
 * AtmosphereBlender mechanism as Highway/Lago (sky dome shader, fog,
 * exposure, env intensity, lamp glow, terrain rain-darkening and
 * snow whitening by surface normal). No no-op weather.
 */

// ---------------------------------------------------------------------------
// Spec (pure data — no THREE, no DOM; safe to import from physics/tests)
// ---------------------------------------------------------------------------

export type DownhillSectionType =
  | 'smooth'
  | 'cascade'
  | 'switchbacks'
  | 'vertical'
  | 'rocky'
  | 'halfpipe'
  | 'ice'
  | 'launch';

export interface DownhillSpawn {
  x: number;
  y: number;
  z: number;
  /** Facing +Z (downhill) = 0, same convention as Highway spawn. */
  yaw: number;
}

export interface DownhillSectionSpec {
  id: DownhillSectionType;
  /** Gate banner name (French, readable from the summit plateau). */
  name: string;
  subtitle: string;
  type: DownhillSectionType;
  centerX: number;
  width: number;
  minX: number;
  maxX: number;
  accentHex: string;
  difficulty: 1 | 2 | 3 | 4 | 5;
  /** Gate spawn on the summit plateau, aligned with this section. */
  spawn: DownhillSpawn;
}

export interface DownhillBarrierSegment {
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  height: number;
  /** Ground Y the barrier sits on (plateau top or valley floor). */
  baseY: number;
}

const TOP_Y = 420;
const BOTTOM_Y = 0;
const DESCENT_START_Z = 0;
const DESCENT_END_Z = 950;
const PLATEAU_MIN_Z = -170;
const RUNOUT_END_Z = 1400;
const GAP_WIDTH = 18;
const GATE_Z = -14;
const SPAWN_Z = -55;

const SECTION_DEFS: ReadonlyArray<{
  id: DownhillSectionType;
  name: string;
  subtitle: string;
  width: number;
  accentHex: string;
  difficulty: 1 | 2 | 3 | 4 | 5;
}> = [
  { id: 'smooth', name: 'PENTE LISSE', subtitle: 'Descente raide et propre', width: 44, accentHex: '#38bdf8', difficulty: 2 },
  { id: 'cascade', name: 'SAUTS EN CASCADE', subtitle: '9 terrasses géantes, 9 envols', width: 46, accentHex: '#f59e0b', difficulty: 3 },
  { id: 'switchbacks', name: 'ÉPINGLES', subtitle: 'Lacets géants — freine tôt', width: 56, accentHex: '#4ade80', difficulty: 3 },
  { id: 'vertical', name: 'CHUTE VERTICALE', subtitle: 'Quasi verticale, bonne chance', width: 40, accentHex: '#f87171', difficulty: 5 },
  { id: 'rocky', name: 'DESCENTE ROCHEUSE', subtitle: 'Pierres, ornières, secousses', width: 48, accentHex: '#c084fc', difficulty: 4 },
  { id: 'halfpipe', name: 'HALF-PIPE GÉANT', subtitle: 'Murs relevés des deux côtés', width: 48, accentHex: '#fb7185', difficulty: 3 },
  { id: 'ice', name: 'PENTE DE GLACE', subtitle: 'Glace polie — grip quasi nul', width: 42, accentHex: '#a5f3fc', difficulty: 4 },
  { id: 'launch', name: 'RAMPE ULTRA', subtitle: 'Rampe ultra grande, puis le vide', width: 44, accentHex: '#facc15', difficulty: 4 },
];

const TOTAL_WIDTH =
  SECTION_DEFS.reduce((s, d) => s + d.width, 0) +
  GAP_WIDTH * (SECTION_DEFS.length - 1);
const MIN_X = -TOTAL_WIDTH / 2;
const MAX_X = TOTAL_WIDTH / 2;

const SECTIONS: DownhillSectionSpec[] = (() => {
  const out: DownhillSectionSpec[] = [];
  let cursor = MIN_X;
  for (const def of SECTION_DEFS) {
    const minX = cursor;
    const maxX = cursor + def.width;
    const centerX = (minX + maxX) / 2;
    out.push({
      id: def.id,
      name: def.name,
      subtitle: def.subtitle,
      type: def.id,
      centerX,
      width: def.width,
      minX,
      maxX,
      accentHex: def.accentHex,
      difficulty: def.difficulty,
      spawn: { x: centerX, y: TOP_Y, z: SPAWN_Z, yaw: 0 },
    });
    cursor = maxX + GAP_WIDTH;
  }
  return out;
})();

/**
 * Visual barrier segments (concrete blocks in the mesh). Physics has
 * no colliders for these yet — the controller can turn each segment
 * into a push-out test like `testHighwayBarrierContact`, or leave
 * them visual-only (driving off the plateau edge then just falls).
 */
const BARRIERS: DownhillBarrierSegment[] = (() => {
  const segs: DownhillBarrierSegment[] = [];
  // Summit front edge across every gully mouth (gates stay open).
  for (let i = 0; i < SECTIONS.length - 1; i++) {
    segs.push({
      x1: SECTIONS[i].maxX, z1: -2.2,
      x2: SECTIONS[i + 1].minX, z2: -2.2,
      height: 0.85, baseY: TOP_Y,
    });
  }
  // Summit back + side edges.
  segs.push({ x1: MIN_X, z1: PLATEAU_MIN_Z + 2, x2: MAX_X, z2: PLATEAU_MIN_Z + 2, height: 0.85, baseY: TOP_Y });
  segs.push({ x1: MIN_X - 1, z1: PLATEAU_MIN_Z + 2, x2: MIN_X - 1, z2: -2, height: 0.85, baseY: TOP_Y });
  segs.push({ x1: MAX_X + 1, z1: PLATEAU_MIN_Z + 2, x2: MAX_X + 1, z2: -2, height: 0.85, baseY: TOP_Y });
  // Runout funnel sides (landing / braking zone).
  segs.push({ x1: -90, z1: DESCENT_END_Z + 4, x2: -90, z2: RUNOUT_END_Z - 8, height: 0.85, baseY: BOTTOM_Y });
  segs.push({ x1: 90, z1: DESCENT_END_Z + 4, x2: 90, z2: RUNOUT_END_Z - 8, height: 0.85, baseY: BOTTOM_Y });
  return segs;
})();

export const DOWNHILL_SPEC = {
  topY: TOP_Y,
  bottomY: BOTTOM_Y,
  /** Cliff height (m). */
  height: TOP_Y - BOTTOM_Y,
  descentStartZ: DESCENT_START_Z,
  descentEndZ: DESCENT_END_Z,
  /** Descent length along Z (m), summit edge to runout. */
  length: DESCENT_END_Z - DESCENT_START_Z,
  plateauMinZ: PLATEAU_MIN_Z,
  runoutEndZ: RUNOUT_END_Z,
  gateZ: GATE_Z,
  minX: MIN_X,
  maxX: MAX_X,
  totalWidth: TOTAL_WIDTH,
  gapWidth: GAP_WIDTH,
  /**
   * Default spawn: summit plateau aligned with PENTE LISSE (easiest
   * first run), facing +Z. The plateau is flat across all sections,
   * so the player can also drive sideways to any other gate, or the
   * menu can teleport to `sections[i].spawn`.
   */
  spawn: { ...SECTIONS[0].spawn } as DownhillSpawn,
  sections: SECTIONS as readonly DownhillSectionSpec[],
  barriers: BARRIERS as readonly DownhillBarrierSegment[],
} as const;

// ---------------------------------------------------------------------------
// Ground height (pure)
// ---------------------------------------------------------------------------

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const smootherstep = (t: number) => {
  const c = clamp01(t);
  return c * c * c * (c * (c * 6 - 15) + 10);
};

/** Monotone keyframe profile: smoothstep between (t, f) keys. */
function keyProfile(keys: ReadonlyArray<readonly [number, number]>, t: number): number {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (t <= keys[i][0]) {
      const [t0, f0] = keys[i - 1];
      const [t1, f1] = keys[i];
      const u = smoothstep(t0, t1, t);
      return f0 + (f1 - f0) * u;
    }
  }
  return keys[keys.length - 1][1];
}

const ICE_KEYS = [[0, 0], [0.1, 0.05], [0.5, 0.55], [0.85, 0.93], [1, 1]] as const;
const SWITCHBACK_KEYS = [[0, 0], [0.05, 0.035], [0.95, 0.965], [1, 1]] as const;
const GENTLE_KEYS = [[0, 0], [0.06, 0.02], [0.94, 0.98], [1, 1]] as const;
const VERTICAL_KEYS = [[0, 0], [0.18, 0.05], [0.3, 0.42], [0.42, 0.82], [0.58, 0.93], [0.8, 0.985], [1, 1]] as const;
const LAUNCH_KEYS = [[0, 0], [0.25, 0.2], [0.48, 0.44], [0.58, 0.535], [0.63, 0.565], [0.7, 0.85], [0.84, 0.96], [1, 1]] as const;
const CASCADE_STEPS = 9;

/**
 * Descent fraction f(t): 0 at summit edge, 1 at runout, monotone
 * non-decreasing for every section (no kicker lip rising against the
 * fall line — jumps come from edges / ground falling away, so the
 * heightfield stays single-valued and physics-friendly).
 */
function profileFraction(type: DownhillSectionType, t: number): number {
  switch (type) {
    case 'smooth':
      // Near-linear giant ramp, max slope ~26°: wheels stay loaded.
      return keyProfile(GENTLE_KEYS, t);
    case 'cascade': {
      const u = clamp01(t) * CASCADE_STEPS;
      const i = Math.min(CASCADE_STEPS - 1, Math.floor(u));
      const drop = smoothstep(0.52, 1, u - i);
      return Math.min(1, (i + drop) / CASCADE_STEPS);
    }
    case 'switchbacks':
      return keyProfile(SWITCHBACK_KEYS, t);
    case 'vertical':
      return keyProfile(VERTICAL_KEYS, t);
    case 'rocky':
      // Mostly linear so the bump derivative never beats the slope:
      // ground stays monotone downhill even over the rocks.
      return 0.85 * clamp01(t) + 0.15 * smootherstep(t);
    case 'halfpipe':
      return keyProfile(GENTLE_KEYS, t);
    case 'ice':
      return keyProfile(ICE_KEYS, t);
    case 'launch':
      return keyProfile(LAUNCH_KEYS, t);
  }
}

/** Switchback road centre X at a given Z (S-bends, period 52 m). */
export function downhillRoadCenterX(section: DownhillSectionSpec, z: number): number {
  if (section.type !== 'switchbacks') return section.centerX;
  return section.centerX + 10 * Math.sin((2 * Math.PI * z) / 190);
}

/** Surface grip multiplier at (x, z): polished ice chute only. */
export function downhillSurfaceGripAt(x: number, z: number): number {
  const s = downhillSectionAt(x, z);
  return s && s.type === 'ice' ? 0.32 : 1;
}

/** Base (centre-line, no walls/bumps) height of a section at z. */
function sectionBaseHeight(section: DownhillSectionSpec, z: number): number {
  const t = clamp01((z - DESCENT_START_Z) / (DESCENT_END_Z - DESCENT_START_Z));
  return TOP_Y - (TOP_Y - BOTTOM_Y) * profileFraction(section.type, t);
}

/** Full height inside a section (switchback walls, rocky bumps). */
function sectionHeight(section: DownhillSectionSpec, x: number, z: number): number {
  const t = clamp01((z - DESCENT_START_Z) / (DESCENT_END_Z - DESCENT_START_Z));
  const base = sectionBaseHeight(section, z);
  const envelope = Math.sin(Math.PI * t);
  if (section.type === 'switchbacks') {
    // Road ribbon ~26 m wide; hillside walls rise either side.
    // Centre-line x = centerX stays within |offset| <= 13, so
    // the straight fall line is wall-free and monotone.
    const d = Math.abs(x - downhillRoadCenterX(section, z));
    const wall = smoothstep(17, 27, d) * 16 * Math.pow(envelope, 0.7);
    return Math.min(TOP_Y, base + wall);
  }
  if (section.type === 'halfpipe') {
    // Banked walls: flat floor in the middle, rising quadratically
    // to ~15 m lips at the edges. Constant-offset lines stay
    // monotone (wall term only scales with the envelope).
    const half = section.width / 2;
    const u = Math.min(1, Math.abs(x - section.centerX) / half);
    const wall = Math.pow(smoothstep(0.35, 1, u), 1.6) * 15 * envelope;
    return Math.min(TOP_Y, base + wall);
  }
  if (section.type === 'rocky') {
    const bump =
      envelope *
      (1.1 * Math.sin(z * 0.16 + Math.sin(x * 0.3) * 1.7) +
        0.6 * Math.sin(z * 0.34 + x * 0.7) +
        0.35 * Math.sin((x - section.centerX) * 0.9));
    return base + bump;
  }
  return base;
}

/** Section containing x (descent band only), or null in a gully/flank. */
export function downhillSectionAt(x: number, z: number): DownhillSectionSpec | null {
  if (z < DESCENT_START_Z || z > DESCENT_END_Z) return null;
  for (const s of SECTIONS) {
    if (x >= s.minX && x <= s.maxX) return s;
  }
  return null;
}

/**
 * Ground height (m) at world (x, z). Pure and allocation-free.
 *
 * - z <= 0: summit plateau at topY across all sections (flanks fall
 *   away outside minX..maxX, back edge falls behind plateauMinZ).
 * - 0 < z < 950: section profile inside a section; rock gully
 *   (~42 m below the neighbouring chutes) between sections; cliff
 *   flank outside the outer sections, reaching valley floor.
 * - z >= 950: flat runout / valley floor at bottomY everywhere.
 *
 * Always >= bottomY, never NaN for finite input.
 */
export function groundHeightAt(x: number, z: number): number {
  if (z >= DESCENT_END_Z) return BOTTOM_Y;

  if (z <= DESCENT_START_Z) {
    let y = TOP_Y;
    const sideDist = x < MIN_X ? MIN_X - x : x > MAX_X ? x - MAX_X : 0;
    if (sideDist > 0) y = Math.min(y, TOP_Y - sideDist * 1.05 - sideDist * sideDist * 0.004);
    if (z < PLATEAU_MIN_Z) {
      const backDist = PLATEAU_MIN_Z - z;
      y = Math.min(y, TOP_Y - backDist * 1.2 - backDist * backDist * 0.004);
    }
    return Math.max(BOTTOM_Y, y);
  }

  const t = (z - DESCENT_START_Z) / (DESCENT_END_Z - DESCENT_START_Z);
  for (let i = 0; i < SECTIONS.length; i++) {
    const s = SECTIONS[i];
    if (x >= s.minX && x <= s.maxX) return sectionHeight(s, x, z);
    const next = SECTIONS[i + 1];
    if (next && x > s.maxX && x < next.minX) {
      // Rock gully between chutes: blend edge heights, dip in middle.
      const gapT = (x - s.maxX) / GAP_WIDTH;
      const hL = sectionBaseHeight(s, z);
      const hR = sectionBaseHeight(next, z);
      const blend = hL + (hR - hL) * smoothstep(0, 1, gapT);
      const dip = 42 * Math.sin(Math.PI * gapT) * Math.pow(Math.sin(Math.PI * t), 0.6);
      return Math.max(BOTTOM_Y, blend - dip);
    }
  }
  // Outer cliff flank.
  const edge = x < MIN_X ? SECTIONS[0] : SECTIONS[SECTIONS.length - 1];
  const dist = x < MIN_X ? MIN_X - x : x - MAX_X;
  const hEdge = sectionBaseHeight(edge, z);
  return Math.max(BOTTOM_Y, hEdge - dist * 1.05 - dist * dist * 0.004);
}

/** Finite-difference gradient (dh/dx, dh/dz); dh/dz < 0 downhill. */
export function downhillGradientAt(x: number, z: number): { x: number; z: number } {
  const e = 0.6;
  return {
    x: (groundHeightAt(x + e, z) - groundHeightAt(x - e, z)) / (2 * e),
    z: (groundHeightAt(x, z + e) - groundHeightAt(x, z - e)) / (2 * e),
  };
}

// ---------------------------------------------------------------------------
// Budget estimate (pure — mirrors the builder's constants below)
// ---------------------------------------------------------------------------

const TERRAIN_X_MIN = -360;
const TERRAIN_X_MAX = 360;
const TERRAIN_Z_MIN = -190;
const TERRAIN_Z_MAX = 1460;
const TREE_COUNT = 220;
const TREE_COUNT_SOFTWARE = 110;
const BOULDER_COUNT = 260;
const BOULDER_COUNT_SOFTWARE = 120;
/** Measured from treeGeometry.createPineTreeGeometry. */
const PINE_TRIS = { full: 181, software: 132 } as const;

const CELLS_ESTIMATE = 106;

export interface DownhillBudget {
  /** Meshes in the group (main pass, all visible worst case). */
  drawCalls: number;
  /** Extra shadow-pass draws (casters only; 0 on software GL). */
  shadowDrawCalls: number;
  /** Main-pass triangles, instancing expanded. */
  triangles: number;
  shadowTriangles: number;
}

export function estimateDownhillBudget(isSoftwareGl: boolean): DownhillBudget {
  const dx = isSoftwareGl ? 6 : 3;
  const dz = isSoftwareGl ? 12 : 6;
  const terrainTris =
    ((TERRAIN_X_MAX - TERRAIN_X_MIN) / dx) *
    ((TERRAIN_Z_MAX - TERRAIN_Z_MIN) / dz) *
    2;
  const trees = isSoftwareGl ? TREE_COUNT_SOFTWARE : TREE_COUNT;
  const treeTris = trees * (isSoftwareGl ? PINE_TRIS.software : PINE_TRIS.full);
  const boulders = isSoftwareGl ? BOULDER_COUNT_SOFTWARE : BOULDER_COUNT;
  const boulderTris = boulders * 36; // dodecahedron detail 0
  // sky, valley, mountains(inst), barriers(inst ~190 boxes),
  // gate posts(inst), 6 gate banners, finish banner, chevrons(inst),
  // lamp poles(inst), lamp heads(inst), contact shadows (6 blobs +
  // 4 wheel patches): generous flat allowance.
  const miscTris = 14000;
  const drawCalls =
    1 /* sky */ + 1 /* terrain */ + 1 /* valley */ + 1 /* mountains */ +
    1 /* trees */ + 1 /* boulders */ + 1 /* barriers */ + 1 /* posts */ +
    SECTIONS.length /* gate banners */ + 1 /* finish banner */ +
    1 /* chevrons */ + 1 /* lamp poles */ + 1 /* lamp heads */ +
    6 /* contact blobs */ + 4 /* wheel patches */ +
    // Iteration 4 spatial cells (80 m): instanced sets split for
    // frustum/shadow culling. Object count rises (~70 real) while
    // drawn cells per frame fall — most cells are off-frustum.
    CELLS_ESTIMATE /* culling cells */;
  const shadowDrawCalls = isSoftwareGl ? 0 : 60; // terrain + caster cells in frustum
  return {
    drawCalls,
    shadowDrawCalls,
    triangles: terrainTris + treeTris + boulderTris + miscTris,
    shadowTriangles: isSoftwareGl ? 0 : terrainTris + treeTris + boulderTris + 3000,
  };
}

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

const hash01 = (n: number) => {
  const h = Math.sin(n * 12.9898) * 43758.5453;
  return h - Math.floor(h);
};

/** Canvas texture with a headless fallback (node:test has no DOM). */
function makeCanvasTexture(
  w: number,
  h: number,
  aniso: number,
  draw: (g: CanvasRenderingContext2D) => void
): THREE.Texture {
  if (typeof document === 'undefined') {
    const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    tex.needsUpdate = true;
    return tex;
  }
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  draw(g);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, Math.max(1, aniso));
  tex.needsUpdate = true;
  return tex;
}

function gateBannerTexture(section: DownhillSectionSpec, aniso: number): THREE.Texture {
  return makeCanvasTexture(1024, 256, aniso, (g) => {
    g.fillStyle = '#10151d';
    g.fillRect(0, 0, 1024, 256);
    g.fillStyle = section.accentHex;
    g.fillRect(0, 0, 1024, 26);
    g.fillRect(0, 230, 1024, 26);
    g.strokeStyle = '#e5e7eb';
    g.lineWidth = 6;
    g.strokeRect(10, 36, 1004, 184);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#f8fafc';
    let size = 92;
    g.font = `bold ${size}px sans-serif`;
    while (size > 40 && g.measureText(section.name).width > 940) {
      size -= 4;
      g.font = `bold ${size}px sans-serif`;
    }
    g.fillText(section.name, 512, 108);
    g.fillStyle = section.accentHex;
    g.font = '600 44px sans-serif';
    g.fillText(`${section.subtitle}  ·  420 m ↓`, 512, 182);
  });
}

function finishBannerTexture(aniso: number): THREE.Texture {
  return makeCanvasTexture(2048, 256, aniso, (g) => {
    g.fillStyle = '#10151d';
    g.fillRect(0, 0, 2048, 256);
    for (let i = 0; i < 32; i++) {
      for (let j = 0; j < 2; j++) {
        g.fillStyle = (i + j) % 2 === 0 ? '#f8fafc' : '#111827';
        g.fillRect(i * 64, j * 32, 64, 32);
        g.fillRect(i * 64, 192 + j * 32, 64, 32);
      }
    }
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#f8fafc';
    g.font = 'bold 110px sans-serif';
    g.fillText('ARRIVÉE', 1024, 128);
  });
}

function chevronTexture(aniso: number): THREE.Texture {
  return makeCanvasTexture(256, 256, aniso, (g) => {
    g.fillStyle = '#14181e';
    g.fillRect(0, 0, 256, 256);
    g.strokeStyle = '#e5e7eb';
    g.lineWidth = 10;
    g.strokeRect(8, 8, 240, 240);
    g.fillStyle = '#facc15';
    g.beginPath();
    g.moveTo(58, 34);
    g.lineTo(122, 34);
    g.lineTo(198, 128);
    g.lineTo(122, 222);
    g.lineTo(58, 222);
    g.lineTo(134, 128);
    g.closePath();
    g.fill();
  });
}

/** Grayscale detail noise multiplied over terrain vertex colours. */
function detailNoiseTexture(aniso: number): THREE.Texture {
  const tex = makeCanvasTexture(256, 256, aniso, (g) => {
    g.fillStyle = '#c8c8c8';
    g.fillRect(0, 0, 256, 256);
    let seed = 1234567;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 5200; i++) {
      const v = 150 + Math.floor(rand() * 105);
      g.fillStyle = `rgb(${v},${v},${v})`;
      const s = 1 + rand() * 5;
      // Wrap-drawn so the tile repeats without seams.
      const px = rand() * 256;
      const py = rand() * 256;
      for (const ox of [-256, 0, 256]) {
        for (const oy of [-256, 0, 256]) {
          g.fillRect(px + ox, py + oy, s, s);
        }
      }
    }
  });
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

type RGB = [number, number, number];
const hexRgb = (hex: string): RGB => {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};
const mixRgb = (a: RGB, b: RGB, t: number): RGB => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

/** Terrain vertex colour by zone / slope / strata. */
function terrainColor(x: number, y: number, z: number, slope: number): RGB {
  const grass: RGB = hexRgb('#6f7a4a');
  const dryGrass: RGB = hexRgb('#8a8558');
  const rock: RGB = hexRgb('#6e6257');
  const darkRock: RGB = hexRgb('#4c453e');
  let col: RGB;

  const section = downhillSectionAt(x, z);
  if (z <= DESCENT_START_Z || z >= DESCENT_END_Z) {
    col = mixRgb(grass, dryGrass, hash01(Math.floor(x / 9) * 31 + Math.floor(z / 9) * 57));
    if (section === null && z <= DESCENT_START_Z && x >= MIN_X && x <= MAX_X) {
      col = hexRgb('#7c7f72'); // summit apron gravel
    }
    // Start checker band under the gates / finish checker on runout.
    const inStart = z >= -10 && z <= 0 && x >= MIN_X && x <= MAX_X;
    const inFinish = z >= DESCENT_END_Z + 64 && z <= DESCENT_END_Z + 76 && Math.abs(x) <= 80;
    if (inStart || inFinish) {
      const check = (Math.floor(x / 4) + Math.floor(z / 4)) % 2 === 0;
      col = check ? hexRgb('#e8eaed') : hexRgb('#23272e');
    }
  } else if (section) {
    const edgeDist = Math.min(x - section.minX, section.maxX - x);
    switch (section.type) {
      case 'smooth':
      case 'launch':
        col = hexRgb('#3c4046');
        if (edgeDist < 2.2) col = hexRgb('#d7dbe0'); // edge lines
        if (Math.abs(x - section.centerX) < 1.6 && z % 24 < 12) col = hexRgb('#cfd4da');
        if (section.type === 'launch' && z >= DESCENT_END_Z * 0.52 && z <= DESCENT_END_Z * 0.6 && edgeDist >= 2.2) {
          // Chevron bands on the lip approach.
          col = Math.floor(z / 8) % 2 === 0 ? hexRgb('#e8b91c') : hexRgb('#2b2f36');
        }
        if (section.type === 'launch' && z > DESCENT_END_Z * 0.68 && z < DESCENT_END_Z * 0.95 && Math.abs(x - section.centerX) < 11) {
          col = hexRgb('#454a52'); // landing strip
        }
        break;
      case 'halfpipe': {
        const u = Math.abs(x - section.centerX) / (section.width / 2);
        col = mixRgb(hexRgb('#4a5058'), hexRgb('#6b7280'), smoothstep(0.35, 1, u));
        if (edgeDist < 2.2) col = hexRgb('#fb7185'); // pink lips
        if (Math.abs(x - section.centerX) < 1.6 && z % 24 < 12) col = hexRgb('#d7dbe0');
        break;
      }
      case 'ice':
        col = mixRgb(hexRgb('#bfe6f2'), hexRgb('#e8f6fb'), hash01(Math.floor(x / 6) * 13 + Math.floor(z / 6) * 7));
        if (edgeDist < 2.2) col = hexRgb('#38bdf8');
        break;
      case 'cascade':
        col = hexRgb('#9a7b55');
        if (edgeDist < 2.2) col = hexRgb('#c9b18a');
        break;
      case 'switchbacks': {
        const d = Math.abs(x - downhillRoadCenterX(section, z));
        col = d <= 17.5 ? hexRgb('#8a6f4d') : mixRgb(grass, rock, smoothstep(17.5, 26, d));
        if (d > 15.5 && d <= 17.5) col = hexRgb('#d8cfb8'); // road edge stones
        break;
      }
      case 'vertical':
        col = hexRgb('#565a5e');
        if (edgeDist < 2.2) col = hexRgb('#e8b91c');
        break;
      case 'rocky':
        col = hexRgb('#7d7468');
        if (edgeDist < 2.2) col = hexRgb('#a89a86');
        break;
    }
  } else {
    col = rock; // gully / flank
  }

  // Steep = bare rock with strata banding, whatever the zone.
  const rockiness = smoothstep(0.85, 1.7, slope);
  if (rockiness > 0) {
    const strata = 0.5 + 0.5 * Math.sin(y * 0.38 + hash01(Math.floor(x / 14)) * 2.2);
    const rockCol = mixRgb(darkRock, hexRgb('#857668'), strata * 0.65);
    col = mixRgb(col, rockCol, rockiness);
  }
  const jitter = 0.94 + hash01(Math.floor(x * 2) * 131 + Math.floor(z * 2) * 17) * 0.12;
  return [col[0] * jitter, col[1] * jitter, col[2] * jitter];
}

export function buildDownhillMap(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  isSoftwareGl: boolean,
  maxAniso: number,
  cloudTexture: THREE.Texture
): StudioRig {
  const group = new THREE.Group();
  group.name = 'Downhill_Cliff_World';
  scene.add(group);
  const disposables: Array<{ dispose: () => void }> = [];
  const dummy = new THREE.Object3D();

  // --- Sky dome (same shader family as Highway/Lago) ---
  const skyUniforms = {
    uZenith: { value: new THREE.Color('#2e5a80') },
    uMidSky: { value: new THREE.Color('#6d97b5') },
    uHorizon: { value: new THREE.Color('#dfe9ea') },
    uGround: { value: new THREE.Color('#7b8590') },
    uCloudLit: { value: new THREE.Color('#fffdf8') },
    uCloudShade: { value: new THREE.Color('#7c93b2') },
    uSunColor: { value: new THREE.Color('#ffe8be') },
    uSunDir: { value: new THREE.Vector3(0.42, 0.38, -0.72).normalize() },
    uSunStrength: { value: 0.78 },
    uCloudCoverage: { value: 0.5 },
    uStarStrength: { value: 0 },
    uCloudMap: { value: cloudTexture },
    uTime: { value: 0 },
  };
  const skyGeo = new THREE.SphereGeometry(1800, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: skyUniforms,
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uZenith, uMidSky, uHorizon, uGround, uCloudLit, uCloudShade, uSunColor, uSunDir;
      uniform float uSunStrength, uCloudCoverage, uStarStrength, uTime;
      uniform sampler2D uCloudMap;
      varying vec3 vWorldDir;
      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }
      void main() {
        vec3 d = normalize(vWorldDir);
        float y = d.y;
        vec3 sky = y < 0.0
          ? mix(uHorizon, uGround, smoothstep(0.0, -0.26, y))
          : mix(uHorizon, mix(uMidSky, uZenith, smoothstep(0.14, 0.85, y)), smoothstep(0.0, 0.42, y));
        float sunDot = max(dot(d, uSunDir), 0.0);
        float cloudAlpha = 0.0;
        if (y > 0.02) {
          vec2 uv = d.xz / (y + 0.16) * 0.22 + vec2(uTime * 0.0022, -uTime * 0.0008);
          vec4 cTex = texture2D(uCloudMap, uv);
          float cov = smoothstep(0.92 - uCloudCoverage * 0.58, 0.96, cTex.r);
          float horizonFade = smoothstep(0.02, 0.22, y);
          vec3 cloudCol = mix(uCloudShade, uCloudLit, clamp(cTex.g * 0.72 + sunDot * 0.36, 0.0, 1.0));
          cloudAlpha = cov * horizonFade * mix(0.86, 0.97, smoothstep(0.60, 0.95, uCloudCoverage));
          sky = mix(sky, cloudCol, cloudAlpha);
        }
        float sunDisc = smoothstep(0.99930, 0.99972, sunDot);
        sky += uSunColor * (sunDisc * 2.6 + pow(sunDot, 90.0) * 0.55 + pow(sunDot, 10.0) * 0.24)
          * uSunStrength * (1.0 - cloudAlpha * 0.88);
        if (uStarStrength > 0.01 && y > 0.08) {
          vec2 sg = floor(d.xz / (y + 0.22) * 190.0);
          float h = hash21(sg);
          if (h > 0.992) {
            sky += vec3(0.82, 0.88, 1.0) * ((h - 0.992) / 0.008) * uStarStrength * smoothstep(0.08, 0.35, y);
          }
        }
        gl_FragColor = vec4(sky, 1.0);
      }
    `,
  });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.frustumCulled = false;
  skyDome.renderOrder = -10;
  skyDome.position.set(DOWNHILL_SPEC.spawn.x, TOP_Y, DOWNHILL_SPEC.spawn.z);
  group.add(skyDome);
  disposables.push(skyGeo, skyMat);

  // --- Terrain: ONE merged heightfield sampled from groundHeightAt ---
  const weatherUniforms = {
    uRainAmount: { value: 0 },
    uSnowAmount: { value: 0 },
  };
  const detailTex = detailNoiseTexture(maxAniso);
  disposables.push(detailTex);
  const terrainMat = new THREE.MeshStandardMaterial({
    map: detailTex,
    vertexColors: true,
    roughness: 0.96,
    metalness: 0,
    envMapIntensity: 0.35,
  });
  terrainMat.onBeforeCompile = (shader) => {
    shader.uniforms.uRainAmount = weatherUniforms.uRainAmount;
    shader.uniforms.uSnowAmount = weatherUniforms.uSnowAmount;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vDhWN;')
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
         vDhWN = normalize(mat3(modelMatrix) * objectNormal);`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         varying vec3 vDhWN;
         uniform float uRainAmount;
         uniform float uSnowAmount;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
         float dhSnow = uSnowAmount * smoothstep(0.25, 0.75, normalize(vDhWN).y);
         diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.80, 0.84, 0.90), dhSnow * 0.92);
         diffuseColor.rgb *= 1.0 - uRainAmount * 0.28 * (1.0 - dhSnow);`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
         roughnessFactor = mix(roughnessFactor, 0.55, uRainAmount * 0.7);
         roughnessFactor = mix(roughnessFactor, 0.92, dhSnow);`
      );
  };
  terrainMat.customProgramCacheKey = () => 'downhill-terrain-weather-v1';
  disposables.push(terrainMat);

  {
    const dx = isSoftwareGl ? 6 : 3;
    const dz = isSoftwareGl ? 12 : 6;
    const cols = Math.round((TERRAIN_X_MAX - TERRAIN_X_MIN) / dx) + 1;
    const rows = Math.round((TERRAIN_Z_MAX - TERRAIN_Z_MIN) / dz) + 1;
    const positions = new Float32Array(cols * rows * 3);
    const colors = new Float32Array(cols * rows * 3);
    const uvs = new Float32Array(cols * rows * 2);
    for (let r = 0; r < rows; r++) {
      const z = TERRAIN_Z_MIN + r * dz;
      for (let c = 0; c < cols; c++) {
        const x = TERRAIN_X_MIN + c * dx;
        const y = groundHeightAt(x, z);
        const grad = downhillGradientAt(x, z);
        const slope = Math.hypot(grad.x, grad.z);
        const i = r * cols + c;
        positions[i * 3] = x;
        positions[i * 3 + 1] = y;
        positions[i * 3 + 2] = z;
        const col = terrainColor(x, y, z, slope);
        colors[i * 3] = col[0];
        colors[i * 3 + 1] = col[1];
        colors[i * 3 + 2] = col[2];
        uvs[i * 2] = x / 14;
        uvs[i * 2 + 1] = z / 14;
      }
    }
    const indices = new Uint32Array((cols - 1) * (rows - 1) * 6);
    let k = 0;
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const a = r * cols + c;
        const b = a + 1;
        const d = a + cols;
        const e = d + 1;
        indices[k++] = a; indices[k++] = d; indices[k++] = b;
        indices[k++] = b; indices[k++] = d; indices[k++] = e;
      }
    }
    const terrainGeo = new THREE.BufferGeometry();
    terrainGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    terrainGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    terrainGeo.setIndex(new THREE.BufferAttribute(indices, 1));
    terrainGeo.computeVertexNormals();
    terrainGeo.computeBoundingSphere();
    const terrain = new THREE.Mesh(terrainGeo, terrainMat);
    terrain.name = 'Downhill_Terrain';
    terrain.receiveShadow = !isSoftwareGl;
    terrain.castShadow = !isSoftwareGl; // cliff self-shadowing
    group.add(terrain);
    disposables.push(terrainGeo);
  }

  // Valley floor far plane (fog swallows the edge).
  const valleyGeo = new THREE.PlaneGeometry(4200, 4200);
  valleyGeo.rotateX(-Math.PI / 2);
  const valleyMat = new THREE.MeshStandardMaterial({
    color: '#66704c',
    roughness: 1,
    metalness: 0,
    envMapIntensity: 0.25,
  });
  const valley = new THREE.Mesh(valleyGeo, valleyMat);
  valley.position.set(0, -0.08, 600);
  group.add(valley);
  disposables.push(valleyGeo, valleyMat);

  // Distant mountain ring (instanced displaced cones, flat shaded).
  const mountainGeo = new THREE.ConeGeometry(1, 1, 8, 2);
  {
    const p = mountainGeo.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const ang = Math.atan2(p.getZ(i), p.getX(i));
      const n = 1 + Math.sin(ang * 3 + p.getY(i) * 4) * 0.16;
      p.setX(i, p.getX(i) * n);
      p.setZ(i, p.getZ(i) * n);
    }
    mountainGeo.computeVertexNormals();
  }
  const mountainMat = new THREE.MeshStandardMaterial({
    color: '#5d6a63',
    roughness: 1,
    metalness: 0,
    flatShading: true,
    envMapIntensity: 0.2,
  });
  const MOUNTAINS = 16;
  const mountains = new THREE.InstancedMesh(mountainGeo, mountainMat, MOUNTAINS);
  for (let i = 0; i < MOUNTAINS; i++) {
    const ang = (i / MOUNTAINS) * Math.PI * 2 + hash01(i * 7) * 0.3;
    const radius = 1150 + hash01(i * 13) * 400;
    const h = 280 + hash01(i * 19) * 260;
    dummy.position.set(Math.sin(ang) * radius, h / 2 - 4, 500 + Math.cos(ang) * radius);
    dummy.rotation.set(0, hash01(i * 23) * Math.PI, 0);
    dummy.scale.set(320 + hash01(i * 29) * 240, h, 320 + hash01(i * 31) * 240);
    dummy.updateMatrix();
    mountains.setMatrixAt(i, dummy.matrix);
  }
  mountains.instanceMatrix.needsUpdate = true;
  group.add(mountains);
  disposables.push(mountainGeo, mountainMat, mountains);

  // --- Shared prop materials ---
  const concreteMat = new THREE.MeshStandardMaterial({
    color: '#b9b7b0', roughness: 0.88, metalness: 0.02, envMapIntensity: 0.35,
  });
  const postMat = new THREE.MeshStandardMaterial({
    color: '#3f4750', roughness: 0.5, metalness: 0.65, envMapIntensity: 0.5,
  });
  const rockMat = new THREE.MeshStandardMaterial({
    color: '#ffffff', roughness: 0.97, metalness: 0, flatShading: true, envMapIntensity: 0.25,
  });
  const pineMat = new THREE.MeshStandardMaterial({
    color: '#ffffff', roughness: 0.88, metalness: 0, vertexColors: true, envMapIntensity: 0.3,
  });
  const lampHeadMat = new THREE.MeshStandardMaterial({
    color: '#fff4dc', emissive: '#ffd28a', emissiveIntensity: 0.15, roughness: 0.2,
  });
  disposables.push(concreteMat, postMat, rockMat, pineMat, lampHeadMat);

  // --- Concrete barriers along DOWNHILL_SPEC.barriers (instanced) ---
  {
    const blockGeo = new THREE.BoxGeometry(2.2, 0.85, 0.55);
    const placements: Array<{ x: number; z: number; yaw: number; baseY: number }> = [];
    for (const seg of BARRIERS) {
      const len = Math.hypot(seg.x2 - seg.x1, seg.z2 - seg.z1);
      const n = Math.max(1, Math.floor(len / 2.3));
      const yaw = Math.atan2(seg.x2 - seg.x1, seg.z2 - seg.z1) + Math.PI / 2;
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n;
        placements.push({
          x: seg.x1 + (seg.x2 - seg.x1) * t,
          z: seg.z1 + (seg.z2 - seg.z1) * t,
          yaw,
          baseY: seg.baseY,
        });
      }
    }
    const barriers = new THREE.InstancedMesh(blockGeo, concreteMat, placements.length);
    placements.forEach((p, i) => {
      dummy.position.set(p.x, p.baseY + 0.42, p.z);
      dummy.rotation.set(0, p.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      barriers.setMatrixAt(i, dummy.matrix);
    });
    barriers.instanceMatrix.needsUpdate = true;
    barriers.castShadow = !isSoftwareGl;
    barriers.receiveShadow = !isSoftwareGl;
    group.add(barriers);
    disposables.push(blockGeo, barriers);
  }

  // --- Gate posts + banners (one banner draw per section) ---
  const bannerMats: THREE.MeshStandardMaterial[] = [];
  {
    const postGeo = new THREE.CylinderGeometry(0.45, 0.55, 17, 8);
    const postPositions: Array<{ x: number; y: number; z: number }> = [];
    for (const s of SECTIONS) {
      postPositions.push({ x: s.minX + 0.4, y: TOP_Y, z: GATE_Z });
      postPositions.push({ x: s.maxX - 0.4, y: TOP_Y, z: GATE_Z });
      const tex = gateBannerTexture(s, maxAniso);
      const mat = new THREE.MeshStandardMaterial({
        map: tex, emissiveMap: tex, emissive: '#ffffff', emissiveIntensity: 0.06,
        roughness: 0.6, metalness: 0, envMapIntensity: 0.25, side: THREE.DoubleSide,
      });
      bannerMats.push(mat);
      const geo = new THREE.PlaneGeometry(s.width - 2, 6.2);
      const banner = new THREE.Mesh(geo, mat);
      banner.position.set(s.centerX, TOP_Y + 13.5, GATE_Z);
      banner.rotation.y = Math.PI; // readable from the summit plateau
      group.add(banner);
      disposables.push(tex, mat, geo);
    }
    // Finish arch on the runout.
    postPositions.push({ x: -80, y: BOTTOM_Y, z: DESCENT_END_Z + 70 });
    postPositions.push({ x: 80, y: BOTTOM_Y, z: DESCENT_END_Z + 70 });
    const fTex = finishBannerTexture(maxAniso);
    const fMat = new THREE.MeshStandardMaterial({
      map: fTex, emissiveMap: fTex, emissive: '#ffffff', emissiveIntensity: 0.06,
      roughness: 0.6, metalness: 0, envMapIntensity: 0.25, side: THREE.DoubleSide,
    });
    bannerMats.push(fMat);
    const fGeo = new THREE.PlaneGeometry(160, 9);
    const finish = new THREE.Mesh(fGeo, fMat);
    finish.position.set(0, BOTTOM_Y + 15.5, DESCENT_END_Z + 70);
    finish.rotation.y = Math.PI; // readable approaching downhill (+Z travel)
    group.add(finish);
    disposables.push(fTex, fMat, fGeo);

    const posts = new THREE.InstancedMesh(postGeo, postMat, postPositions.length);
    postPositions.forEach((p, i) => {
      dummy.position.set(p.x, p.y + 8.5, p.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      posts.setMatrixAt(i, dummy.matrix);
    });
    posts.instanceMatrix.needsUpdate = true;
    posts.castShadow = !isSoftwareGl;
    group.add(posts);
    disposables.push(postGeo, posts);
  }

  // --- Chevron signs: switchback apexes + cascade terrace edges ---
  {
    const signGeo = new THREE.PlaneGeometry(4.2, 4.2);
    const signTex = chevronTexture(maxAniso);
    const signMat = new THREE.MeshStandardMaterial({
      map: signTex, emissiveMap: signTex, emissive: '#ffffff', emissiveIntensity: 0.08,
      roughness: 0.55, metalness: 0, side: THREE.DoubleSide, envMapIntensity: 0.25,
    });
    bannerMats.push(signMat);
    const spots: Array<{ x: number; z: number; flip: boolean }> = [];
    const sw = SECTIONS[2];
    for (let k = 0; k < 13; k++) {
      const z = 40 + k * 75;
      const offset = downhillRoadCenterX(sw, z) - sw.centerX;
      spots.push({ x: sw.centerX + Math.sign(offset || 1) * 24, z, flip: offset < 0 });
    }
    const casc = SECTIONS[1];
    for (let k = 1; k < CASCADE_STEPS; k++) {
      spots.push({ x: casc.maxX - 3, z: (k / CASCADE_STEPS) * DESCENT_END_Z - 10, flip: false });
    }
    const signs = new THREE.InstancedMesh(signGeo, signMat, spots.length);
    spots.forEach((p, i) => {
      dummy.position.set(p.x, groundHeightAt(p.x, p.z) + 3.4, p.z);
      dummy.rotation.set(-0.12, Math.PI + (p.flip ? 0.35 : -0.35), 0);
      dummy.scale.set(p.flip ? -1 : 1, 1, 1);
      dummy.updateMatrix();
      signs.setMatrixAt(i, dummy.matrix);
    });
    signs.instanceMatrix.needsUpdate = true;
    group.add(signs);
    disposables.push(signGeo, signTex, signMat, signs);
  }

  // --- Boulders (instanced; edges/gullies/flanks, off the driving line) ---
  {
    const count = isSoftwareGl ? BOULDER_COUNT_SOFTWARE : BOULDER_COUNT;
    const boulderGeo = new THREE.DodecahedronGeometry(1, 0);
    const boulders = new THREE.InstancedMesh(boulderGeo, rockMat, count);
    const rocky = SECTIONS[4];
    const tint = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const zone = i % 4;
      let x: number;
      let z: number;
      let scale: number;
      if (zone === 0) {
        // Rocky chute edges.
        x = rocky.centerX + (hash01(i * 3) < 0.5 ? -1 : 1) * (17 + hash01(i * 5) * 5);
        z = 30 + hash01(i * 7) * 880;
        scale = 1.2 + hash01(i * 11) * 2.4;
      } else if (zone === 1) {
        // Gullies between sections.
        const gap = Math.floor(hash01(i * 3) * (SECTIONS.length - 1));
        x = SECTIONS[gap].maxX + GAP_WIDTH * (0.25 + hash01(i * 5) * 0.5);
        z = 40 + hash01(i * 7) * 860;
        scale = 1.8 + hash01(i * 11) * 3.6;
      } else if (zone === 2) {
        // Outer flanks.
        x = (hash01(i * 3) < 0.5 ? -1 : 1) * (MAX_X + 10 + hash01(i * 5) * 80);
        z = -60 + hash01(i * 7) * 1000;
        scale = 2 + hash01(i * 11) * 4;
      } else {
        // Runout sides.
        x = (hash01(i * 3) < 0.5 ? -1 : 1) * (100 + hash01(i * 5) * 130);
        z = DESCENT_END_Z + 20 + hash01(i * 7) * 420;
        scale = 1.4 + hash01(i * 11) * 3;
      }
      dummy.position.set(x, groundHeightAt(x, z) + scale * 0.3, z);
      dummy.rotation.set(hash01(i * 13) * 3, hash01(i * 17) * 3, hash01(i * 19) * 3);
      dummy.scale.set(scale, scale * (0.7 + hash01(i * 23) * 0.5), scale);
      dummy.updateMatrix();
      boulders.setMatrixAt(i, dummy.matrix);
      const v = 0.42 + hash01(i * 29) * 0.25;
      tint.setRGB(v * 1.08, v, v * 0.9);
      boulders.setColorAt(i, tint);
    }
    boulders.instanceMatrix.needsUpdate = true;
    if (boulders.instanceColor) boulders.instanceColor.needsUpdate = true;
    boulders.castShadow = !isSoftwareGl;
    boulders.receiveShadow = !isSoftwareGl;
    group.add(boulders);
    disposables.push(boulderGeo, boulders);
  }

  // --- Pine trees (instanced; summit back/sides, valley, flanks) ---
  const lampPositions: Array<{ x: number; y: number; z: number }> = [];
  {
    const count = isSoftwareGl ? TREE_COUNT_SOFTWARE : TREE_COUNT;
    const pineGeo = createPineTreeGeometry(isSoftwareGl ? 0 : 1);
    const trees = new THREE.InstancedMesh(pineGeo, pineMat, count);
    const tint = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const zone = i % 4;
      let x: number;
      let z: number;
      if (zone === 0) {
        x = -300 + hash01(i * 3) * 600;
        z = -165 + hash01(i * 5) * 55; // behind the spawn
      } else if (zone === 1) {
        x = (hash01(i * 3) < 0.5 ? -1 : 1) * (258 + hash01(i * 5) * 80);
        z = -160 + hash01(i * 7) * 170; // summit sides
      } else if (zone === 2) {
        x = (hash01(i * 3) < 0.5 ? -1 : 1) * (105 + hash01(i * 5) * 200);
        z = DESCENT_END_Z + 30 + hash01(i * 7) * 420; // valley / runout sides
      } else {
        x = (hash01(i * 3) < 0.5 ? -1 : 1) * (258 + hash01(i * 5) * 85);
        z = 40 + hash01(i * 7) * 880; // cliff flanks
      }
      const scale = 1.5 + hash01(i * 11) * 1.3;
      dummy.position.set(x, groundHeightAt(x, z) - 0.35, z);
      dummy.rotation.set((hash01(i * 13) - 0.5) * 0.05, hash01(i * 17) * Math.PI * 2, 0);
      dummy.scale.set(scale, scale * (0.9 + hash01(i * 19) * 0.3), scale);
      dummy.updateMatrix();
      trees.setMatrixAt(i, dummy.matrix);
      tint.setRGB(0.85 + hash01(i * 23) * 0.25, 0.92 + hash01(i * 29) * 0.18, 0.85 + hash01(i * 31) * 0.2);
      trees.setColorAt(i, tint);
    }
    trees.instanceMatrix.needsUpdate = true;
    if (trees.instanceColor) trees.instanceColor.needsUpdate = true;
    trees.castShadow = !isSoftwareGl;
    group.add(trees);
    disposables.push(pineGeo, trees);
  }

  // --- Lamps: summit + runout (instanced poles/heads, 2 point lights) ---
  {
    for (let x = -240; x <= 240; x += 60) lampPositions.push({ x, y: TOP_Y, z: -85 });
    for (const z of [DESCENT_END_Z + 60, DESCENT_END_Z + 190, DESCENT_END_Z + 320, DESCENT_END_Z + 430]) {
      lampPositions.push({ x: -84, y: BOTTOM_Y, z });
      lampPositions.push({ x: 84, y: BOTTOM_Y, z });
    }
    const poleGeo = new THREE.CylinderGeometry(0.09, 0.14, 7, 8);
    const headGeo = new THREE.BoxGeometry(0.9, 0.16, 0.36);
    const poles = new THREE.InstancedMesh(poleGeo, postMat, lampPositions.length);
    const heads = new THREE.InstancedMesh(headGeo, lampHeadMat, lampPositions.length);
    lampPositions.forEach((p, i) => {
      dummy.position.set(p.x, p.y + 3.5, p.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      poles.setMatrixAt(i, dummy.matrix);
      dummy.position.set(p.x, p.y + 7.05, p.z);
      dummy.updateMatrix();
      heads.setMatrixAt(i, dummy.matrix);
    });
    poles.instanceMatrix.needsUpdate = true;
    heads.instanceMatrix.needsUpdate = true;
    group.add(poles, heads);
    disposables.push(poleGeo, headGeo, poles, heads);
  }

  // --- Contact shadows (blob + wheel patches, slope-aligned) ---
  const makeContactShadow = () => {
    const g = new THREE.Group();
    g.name = 'ContactShadow';
    g.rotation.order = 'YXZ';
    const sGeo = new THREE.PlaneGeometry(3.4, 6.2);
    sGeo.rotateX(-Math.PI / 2);
    const sMat = new THREE.MeshBasicMaterial({
      map: textures.contactShadow,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const m = new THREE.Mesh(sGeo, sMat);
    m.position.y = 0.05;
    g.add(m);
    group.add(g);
    disposables.push(sGeo, sMat);
    return { g, m, sMat };
  };
  const primaryShadow = makeContactShadow();
  const wheelPatchGeo = new THREE.PlaneGeometry(0.66, 1.04);
  wheelPatchGeo.rotateX(-Math.PI / 2);
  const wheelPatchMat = new THREE.MeshBasicMaterial({
    map: textures.wheelShadow,
    transparent: true,
    opacity: 0.62,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
  });
  const wheelPatchMeshes: THREE.Mesh[] = [];
  for (let i = 0; i < 4; i++) {
    const wm = new THREE.Mesh(wheelPatchGeo, wheelPatchMat);
    wm.position.y = 0.07;
    wm.visible = false;
    primaryShadow.g.add(wm);
    wheelPatchMeshes.push(wm);
  }
  disposables.push(wheelPatchGeo, wheelPatchMat);
  const secondShadow = makeContactShadow();
  secondShadow.g.visible = false;
  const extraShadows = [makeContactShadow(), makeContactShadow(), makeContactShadow(), makeContactShadow()];
  for (const s of extraShadows) s.g.visible = false;

  const placeShadow = (
    slot: ReturnType<typeof makeContactShadow>,
    visible: boolean,
    x: number,
    z: number,
    crushScaleZ: number,
    liftRatio: number,
    yawRad: number
  ) => {
    slot.g.visible = visible;
    if (!visible) return;
    const grad = downhillGradientAt(x, z);
    slot.g.position.set(x, groundHeightAt(x, z) + 0.04, z);
    slot.g.rotation.y = yawRad;
    // Tilt the blob onto the slope so it neither clips nor floats
    // on a 40° chute (YXZ: yaw first, then pitch/roll in car space
    // approximated in world space — exact when facing ±Z).
    slot.g.rotation.x = Math.atan(-grad.z);
    slot.g.rotation.z = Math.atan(grad.x);
    slot.m.scale.set(1 + liftRatio * 0.12, 1, Math.max(0.55, crushScaleZ));
    slot.sMat.opacity = Math.max(0.2, 0.72 * (1 - liftRatio * 0.55));
  };

  // --- Lights: 1 shadow sun + hemi + rim + 2 recycled lamp points ---
  const keyLightOffset = new THREE.Vector3(34, 31, -58);
  const keyLight = new THREE.DirectionalLight('#ffeed4', 2.45);
  keyLight.position.set(
    DOWNHILL_SPEC.spawn.x + keyLightOffset.x,
    TOP_Y + keyLightOffset.y,
    DOWNHILL_SPEC.spawn.z + keyLightOffset.z
  );
  keyLight.target.position.set(DOWNHILL_SPEC.spawn.x, TOP_Y + 0.5, DOWNHILL_SPEC.spawn.z);
  keyLight.castShadow = !isSoftwareGl;
  keyLight.shadow.mapSize.set(1536, 1536);
  keyLight.shadow.camera.near = 10;
  keyLight.shadow.camera.far = 180;
  keyLight.shadow.camera.left = -30;
  keyLight.shadow.camera.right = 30;
  keyLight.shadow.camera.top = 30;
  keyLight.shadow.camera.bottom = -30;
  keyLight.shadow.bias = -0.0005;
  keyLight.shadow.normalBias = 0.03;
  scene.add(keyLight, keyLight.target);

  const hemiLight = new THREE.HemisphereLight('#a6cdf8', '#4a4c40', 0.62);
  scene.add(hemiLight);
  // Iteration 5: no rim DirectionalLight (see buildLago.ts): maps are
  // built once, weather/theme only blend intensities, so the faint
  // rim is folded permanently into the hemisphere fill (+55% of the
  // old rim intensity per theme); env map keeps the specular edge.
  // One fewer directional BRDF on every lit fragment, all modes.

  // Always visible=true (intensity 0 by day) so NUM_POINT_LIGHTS
  // never changes -> zero shader-recompile freeze, like Highway.
  const lampPointLights: THREE.PointLight[] = [];
  for (let i = 0; i < 2; i++) {
    const pl = new THREE.PointLight('#ffcf86', 0, 90, 1.5);
    pl.position.set(0, TOP_Y + 7, -85);
    scene.add(pl);
    lampPointLights.push(pl);
  }

  // --- Atmosphere (day/dusk/night × clear/rain/snow, blended) ---
  let currentTheme: StudioTheme | null = null;
  let lastRenderer: THREE.WebGLRenderer | null = null;
  let currentThemeId: StudioTheme['id'] = 'daylight';
  let currentWeather: WeatherId = 'clear';
  let shadowsAllowed = true;
  let lampPointIntensity = 0;
  let lastCarX = DOWNHILL_SPEC.spawn.x;
  let lastCarZ = DOWNHILL_SPEC.spawn.z;
  let lastSnapX = Number.NaN;
  let lastSnapZ = Number.NaN;
  let lastSnapY = Number.NaN;

  const updateNearestLamps = (carX: number, carZ: number) => {
    let best1 = 0;
    let best2 = 1;
    let d1 = Infinity;
    let d2 = Infinity;
    for (let i = 0; i < lampPositions.length; i++) {
      const dx = lampPositions[i].x - carX;
      const dz = lampPositions[i].z - carZ;
      const dist = dx * dx + dz * dz;
      if (dist < d1) {
        d2 = d1; best2 = best1; d1 = dist; best1 = i;
      } else if (dist < d2) {
        d2 = dist; best2 = i;
      }
    }
    const picks = [lampPositions[best1], lampPositions[best2]];
    for (let i = 0; i < lampPointLights.length; i++) {
      const p = picks[i];
      if (p) lampPointLights[i].position.set(p.x, p.y + 6.8, p.z);
      lampPointLights[i].intensity = lampPointIntensity;
    }
  };

  const bgColor = new THREE.Color('#dfe9ea');
  const fogObj = new THREE.Fog('#dfe9ea', 500, 2400);
  const atmosphere = new AtmosphereBlender();
  let displayedExposure = 1.0;
  let displayedEnvBase = 1.3;
  let envQualityFactor = 1;
  const setDisplayedExposure = (v: number) => {
    displayedExposure = v;
    if (lastRenderer) lastRenderer.toneMappingExposure = v;
  };
  const setDisplayedEnvBase = (v: number) => {
    displayedEnvBase = v;
    scene.environmentIntensity = v * envQualityFactor;
  };
  atmosphere.registerColor(bgColor);
  atmosphere.registerColor(fogObj.color);
  atmosphere.registerNumber(() => fogObj.near, (v) => { fogObj.near = v; });
  atmosphere.registerNumber(() => fogObj.far, (v) => { fogObj.far = v; });
  for (const c of [
    skyUniforms.uZenith.value, skyUniforms.uMidSky.value, skyUniforms.uHorizon.value,
    skyUniforms.uGround.value, skyUniforms.uCloudLit.value, skyUniforms.uCloudShade.value,
    skyUniforms.uSunColor.value, keyLight.color, hemiLight.color,
    hemiLight.groundColor, valleyMat.color, mountainMat.color,
  ]) atmosphere.registerColor(c);
  const regNum = (get: () => number, set: (v: number) => void) =>
    atmosphere.registerNumber(get, set);
  regNum(() => skyUniforms.uSunStrength.value, (v) => { skyUniforms.uSunStrength.value = v; });
  regNum(() => skyUniforms.uCloudCoverage.value, (v) => { skyUniforms.uCloudCoverage.value = v; });
  regNum(() => skyUniforms.uStarStrength.value, (v) => { skyUniforms.uStarStrength.value = v; });
  regNum(() => lampHeadMat.emissiveIntensity, (v) => { lampHeadMat.emissiveIntensity = v; });
  regNum(() => lampPointIntensity, (v) => { lampPointIntensity = v; });
  regNum(() => weatherUniforms.uRainAmount.value, (v) => { weatherUniforms.uRainAmount.value = v; });
  regNum(() => keyLight.intensity, (v) => { keyLight.intensity = v; });
  regNum(() => hemiLight.intensity, (v) => { hemiLight.intensity = v; });
  regNum(() => displayedExposure, setDisplayedExposure);
  regNum(() => displayedEnvBase, setDisplayedEnvBase);
  for (const m of bannerMats) {
    regNum(() => m.emissiveIntensity, (v) => { m.emissiveIntensity = v; });
  }
  atmosphere.registerTwilightWarm(skyUniforms.uSunColor.value, { r: 1, g: 0.3, b: 0.06 }, 0.45);
  atmosphere.registerTwilightWarm(keyLight.color, { r: 1, g: 0.34, b: 0.08 }, 0.4);
  let atmosphereReady = false;
  let transitionWarm = false;

  const syncAtmosphere = (targetScene: THREE.Scene, renderer?: THREE.WebGLRenderer) => {
    const isNight = currentThemeId === 'midnight';
    const isSunset = currentThemeId === 'dark';
    const isRain = currentWeather === 'rain';
    const isSnow = currentWeather === 'snow';

    if (currentTheme) {
      const fogCol = isSnow
        ? isNight ? '#141d29' : isSunset ? '#3d4756' : '#c3ccd4'
        : isRain
          ? isNight ? '#090f1c' : isSunset ? '#494e5a' : '#8d99a6'
          : currentTheme.fogHex;
      bgColor.set(isRain || isSnow ? fogCol : currentTheme.bgHex);
      targetScene.background = bgColor;
      fogObj.color.set(fogCol);
      fogObj.near = isSnow ? 140 : isRain ? 180 : currentThemeId === 'daylight' ? 500 : 300;
      fogObj.far = isSnow ? 800 : isRain ? 1000 : currentThemeId === 'daylight' ? 2400 : 1500;
      targetScene.fog = fogObj;
    }

    if (currentThemeId === 'daylight') {
      skyUniforms.uZenith.value.set(isSnow ? '#71808f' : isRain ? '#3d4a58' : '#2e5a80');
      skyUniforms.uMidSky.value.set(isSnow ? '#9fb0bd' : isRain ? '#5f6c79' : '#6d97b5');
      skyUniforms.uHorizon.value.set(isSnow ? '#dde4e8' : isRain ? '#939ea9' : '#dfe9ea');
      skyUniforms.uGround.value.set(isSnow ? '#c9d2d9' : isRain ? '#555d66' : '#7b8590');
      skyUniforms.uCloudLit.value.set(isSnow ? '#eef1f3' : isRain ? '#9fa9b3' : '#fffdf8');
      skyUniforms.uCloudShade.value.set(isSnow ? '#8494a3' : isRain ? '#49535e' : '#7c93b2');
      skyUniforms.uSunColor.value.set(isSnow ? '#dfe9f2' : '#ffe8be');
      skyUniforms.uSunStrength.value = isSnow ? 0.04 : isRain ? 0.05 : 0.78;
      skyUniforms.uCloudCoverage.value = isSnow ? 0.97 : isRain ? 0.96 : 0.5;
      skyUniforms.uStarStrength.value = 0;
    } else if (isSunset) {
      skyUniforms.uZenith.value.set(isSnow ? '#232f42' : isRain ? '#1e2532' : '#142442');
      skyUniforms.uMidSky.value.set(isSnow ? '#3c4c61' : isRain ? '#384152' : '#465b80');
      skyUniforms.uHorizon.value.set(isSnow ? '#7d8b9a' : isRain ? '#696468' : '#d98d59');
      skyUniforms.uGround.value.set(isSnow ? '#39434e' : '#2c3038');
      skyUniforms.uCloudLit.value.set(isSnow ? '#8b9aab' : isRain ? '#78747c' : '#ffc285');
      skyUniforms.uCloudShade.value.set(isSnow ? '#2a3647' : '#2a2f3e');
      skyUniforms.uSunColor.value.set(isSnow ? '#c8d6e4' : '#ff9944');
      skyUniforms.uSunStrength.value = isSnow ? 0.05 : isRain ? 0.22 : 0.92;
      skyUniforms.uCloudCoverage.value = isSnow ? 0.95 : isRain ? 0.9 : 0.5;
      skyUniforms.uStarStrength.value = isRain || isSnow ? 0 : 0.08;
    } else {
      skyUniforms.uZenith.value.set(isSnow ? '#070d17' : isRain ? '#060a14' : '#050914');
      skyUniforms.uMidSky.value.set(isSnow ? '#111c2a' : isRain ? '#0e1624' : '#0c1528');
      skyUniforms.uHorizon.value.set(isSnow ? '#27384c' : isRain ? '#182336' : '#1a253b');
      skyUniforms.uGround.value.set(isSnow ? '#1b2632' : '#0a0e16');
      skyUniforms.uCloudLit.value.set(isSnow ? '#2c405a' : isRain ? '#202b3e' : '#2b3b57');
      skyUniforms.uCloudShade.value.set(isSnow ? '#0d1622' : '#080d18');
      skyUniforms.uSunColor.value.set('#6888b8');
      skyUniforms.uSunStrength.value = isSnow ? 0 : isRain ? 0.05 : 0.16;
      skyUniforms.uCloudCoverage.value = isSnow ? 0.95 : isRain ? 0.88 : 0.44;
      skyUniforms.uStarStrength.value = isRain || isSnow ? 0 : 0.85;
    }

    lampHeadMat.emissiveIntensity = isNight ? 4.8 : isSunset ? 2.0 : isSnow ? 1.6 : isRain ? 0.9 : 0.15;
    lampPointIntensity = isNight ? 65 : isSunset ? 22 : isSnow ? 12 : isRain ? 7 : 0;
    for (const m of bannerMats) {
      m.emissiveIntensity = isNight ? 0.3 : isSunset ? 0.16 : 0.06;
    }
    weatherUniforms.uRainAmount.value = isRain ? 1 : 0;
    valleyMat.color.set(isSnow ? '#c9d2d9' : isNight ? '#2c3324' : '#66704c');
    mountainMat.color.set(isSnow ? '#8b99a6' : isNight ? '#232d33' : '#5d6a63');

    if (currentTheme) {
      keyLight.color.set(
        isNight ? '#8aa8d8' : isSnow ? '#d9e6f2' : isRain ? '#c8d6e6' : currentTheme.keyColor
      );
      keyLight.intensity = isNight
        ? Math.max(0.45, currentTheme.keyIntensity * 0.72)
        : currentTheme.keyIntensity * (isSnow ? 0.55 : isRain ? 0.42 : 1.0);
      hemiLight.color.set(
        isNight ? '#3d587e' : isSnow ? '#b4c6d4' : isRain ? '#788a9e' : currentTheme.fillColor
      );
      hemiLight.groundColor.set(
        isSnow ? (isNight ? '#333e49' : '#e2e8ec') : isNight ? '#262422' : '#4a4c40'
      );
      hemiLight.intensity = isSnow ? (isNight ? 0.66 : 0.88) : isNight ? 0.58 : isSunset ? 0.54 : isRain ? 0.52 : 0.6;
      // Folded rim (iteration 5): +55% of old rim into hemi fill.
      hemiLight.intensity +=
        (isNight ? 0.3 : currentTheme.rimIntensity * (isRain ? 0.5 : isSnow ? 0.55 : 0.68)) * 0.55;
      if (renderer) {
        lastRenderer = renderer;
        setDisplayedExposure(
          currentTheme.exposure *
            (isNight ? (isSnow ? 1.16 : 1.1) : isSnow ? 0.92 : isRain ? 0.86 : 1.0)
        );
      }
      setDisplayedEnvBase(
        currentThemeId === 'daylight'
          ? isRain ? 0.55 : isSnow ? 0.85 : 1.3
          : currentTheme.envIntensity * (isRain ? 0.7 : isSnow ? 1.25 : 1.0)
      );
    }
    // Never flip castShadow day<->night: zero shader-recompile freeze.
    keyLight.castShadow = !isSoftwareGl && shadowsAllowed;
    updateNearestLamps(lastCarX, lastCarZ);
  };

  // Structural perf (iteration 4): Downhill was the only map with
  // no chunking/merge/freeze — whole-map instanced trees/boulders
  // defeated frustum culling in main + shadow passes. Same recipe
  // as Lago/Highway, identical image.
  mergeStaticMeshes(group, 160, disposables);
  for (const entry of chunkInstancedMeshes(group, 160, 24)) {
    disposables.push(entry.object as THREE.InstancedMesh);
  }
  freezeStaticSubtree(group);

  return {
    group,
    applyTheme(theme: StudioTheme, targetScene: THREE.Scene, renderer: THREE.WebGLRenderer) {
      const wasDaylight = currentThemeId === 'daylight';
      currentTheme = theme;
      currentThemeId = theme.id;
      lastRenderer = renderer;
      if (!atmosphereReady) {
        atmosphereReady = true;
        syncAtmosphere(targetScene, renderer);
        return;
      }
      const warm =
        wasDaylight !== (theme.id === 'daylight') ||
        (atmosphere.active && transitionWarm);
      transitionWarm = warm;
      atmosphere.begin(
        () => syncAtmosphere(targetScene, renderer),
        ATMOSPHERE_TRANSITION_SEC,
        { twilightWarm: warm }
      );
      updateNearestLamps(lastCarX, lastCarZ);
    },
    atmosphereActive: () => atmosphere.active,
    setEnvironmentQualityFactor: (factor: number) => {
      envQualityFactor = factor;
      scene.environmentIntensity = displayedEnvBase * factor;
    },
    environmentIntensityBase: (theme: StudioTheme) =>
      theme.id === 'daylight'
        ? currentWeather === 'rain' ? 0.55 : currentWeather === 'snow' ? 0.85 : 1.3
        : theme.envIntensity *
          (currentWeather === 'rain' ? 0.7 : currentWeather === 'snow' ? 1.25 : 1.0),
    setSnowAmount(amount: number) {
      weatherUniforms.uSnowAmount.value = Math.max(0, Math.min(1, amount));
    },
    setWeather(weather: WeatherId) {
      currentWeather = weather;
      if (!atmosphereReady) {
        syncAtmosphere(scene, lastRenderer ?? undefined);
        return;
      }
      const warm = atmosphere.active && transitionWarm;
      transitionWarm = warm;
      atmosphere.begin(
        () => syncAtmosphere(scene, lastRenderer ?? undefined),
        ATMOSPHERE_TRANSITION_SEC,
        { twilightWarm: warm }
      );
      updateNearestLamps(lastCarX, lastCarZ);
    },
    setShadowQuality(enabled: boolean, mapSize: number) {
      shadowsAllowed = enabled;
      keyLight.castShadow = !isSoftwareGl && shadowsAllowed;
      if (keyLight.shadow.mapSize.width !== mapSize) {
        keyLight.shadow.mapSize.set(mapSize, mapSize);
        lastSnapX = Number.NaN;
        lastSnapZ = Number.NaN;
        lastSnapY = Number.NaN;
        if (keyLight.shadow.map) {
          keyLight.shadow.map.dispose();
          keyLight.shadow.map = null;
        }
      }
    },
    setImpactType(_type: ImpactType) {},
    updateFloorRotation(_deltaAngle: number) {},
    updateSky(dt: number) {
      if (atmosphere.step(dt)) updateNearestLamps(lastCarX, lastCarZ);
      skyUniforms.uTime.value += dt;
    },
    updateCarShadow(x: number, z: number, crushScaleZ: number, liftRatio: number, yawRad = 0) {
      lastCarX = x;
      lastCarZ = z;
      placeShadow(primaryShadow, true, x, z, crushScaleZ, liftRatio, yawRad);
      const groundY = groundHeightAt(x, z);
      skyDome.position.set(x, groundY, z);
      // Texel-snapped shadow frustum following the car (60 m box).
      const texelWorld = 60 / Math.max(512, keyLight.shadow.mapSize.width);
      const snapX = Math.round(x / texelWorld) * texelWorld;
      const snapZ = Math.round(z / texelWorld) * texelWorld;
      if (snapX !== lastSnapX || snapZ !== lastSnapZ || Math.abs(groundY - lastSnapY) > 0.75) {
        lastSnapX = snapX;
        lastSnapZ = snapZ;
        lastSnapY = groundY;
        keyLight.target.position.set(snapX, groundY + 0.5, snapZ);
        keyLight.position.set(
          snapX + keyLightOffset.x,
          groundY + keyLightOffset.y,
          snapZ + keyLightOffset.z
        );
        keyLight.target.updateMatrixWorld();
      }
      updateNearestLamps(x, z);
    },
    updateCarWheelShadows(wheels, scaleX = 1.0, scaleZ = 1.0) {
      for (let i = 0; i < wheelPatchMeshes.length; i++) {
        const wm = wheelPatchMeshes[i];
        const w = wheels[i];
        if (!w || !w.grounded) {
          wm.visible = false;
          continue;
        }
        wm.visible = true;
        wm.position.set(w.x * scaleX, 0.07, w.z * scaleZ);
        wm.rotation.y = w.yaw;
        const rScale = Math.max(0.85, Math.min(1.38, w.radius / 0.34));
        wm.scale.set(rScale, 1, rScale);
      }
    },
    updateSecondCarShadow(visible, x, z, crushScaleZ, liftRatio, yawRad = 0) {
      placeShadow(secondShadow, visible, x, z, crushScaleZ, liftRatio, yawRad);
    },
    updateExtraVehicleShadow(slotIdx, visible, x, z, crushScaleZ, liftRatio, yawRad = 0) {
      const slot = extraShadows[slotIdx];
      if (!slot) return;
      placeShadow(slot, visible, x, z, crushScaleZ, liftRatio, yawRad);
    },
    updateMdbTrolley(_mdb: MdbTrolleyState | null) {},
    dispose() {
      scene.remove(group);
      scene.remove(keyLight, keyLight.target, hemiLight, ...lampPointLights);
      for (const d of disposables) d.dispose();
    },
  };
}
