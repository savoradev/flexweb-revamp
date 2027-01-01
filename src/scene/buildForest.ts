import * as THREE from 'three';
import type { ImpactType, StudioTheme, WeatherId } from './carConfig';
import type { ProceduralTextureSet } from './textures';
import type { MdbTrolleyState, OffsetLowTrolleyState, OffsetLowWallState } from './softBodyPhysics';
import type { StudioRig } from './buildStudio';
import { createFernGeometry, createOakCanopyGeometry, createPineTreeGeometry } from './treeGeometry';
import { fetchBinaryAsset, loadBinaryTexture } from './b64Asset';
import { chunkInstancedMeshes, freezeStaticSubtree, updateCullRegistry, type CullChunk } from './instancedChunks';
import { ATMOSPHERE_TRANSITION_SEC, AtmosphereBlender } from './atmosphereTransition';
import {
  FOREST_SPEC,
  FOREST_TRACK,
  forestFbm,
  forestGroundHeightAt,
  forestSpawnFor,
  queryForestRoad,
  sampleForestSplineAtS,
  type ForestVariant,
} from './forestLayout';

/**
 * Forest Highway builder (original code, 2026-12-30).
 *
 * Two playable variants of the one source map:
 *  - 'golden': Forest Highway, forward direction, low warm sun
 *    (source "Golden" preset), dry road.
 *  - 'mist':   Forest Mist, opposite direction on the other lane,
 *    after-rain preset: wet road + puddles, low mist, closer fog.
 * Both keep the full FlexWeb day/dusk/night x clear/rain/snow cycle.
 *
 * Assets: probable CC0 Poly Haven textures/models extracted from
 * ForestHighway.html, served compressed from /models/forest_v1/ by
 * basename. Loading is async and failure-tolerant: the rig is playable
 * immediately with procedural vegetation, then CC0 trees/grass/rocks
 * and a sky PMREM swap in when (and if) the files arrive. The binary
 * model/twig formats are decoded by the small original loader below
 * (positions f32, normals i8x3+pad, uv f32, u16/u32 indices; twig
 * placements are pos+scale+quaternion records with card rects in JSON).
 *
 * Graphics recipe transposed from the source, within FlexWeb limits:
 * strong sun + contained exposure (ACES kept, bloom threshold 1.35
 * untouched in the grade pipeline), sky-equirect PMREM reflections,
 * linear fog + valley mist planes as the height-fog approximation,
 * wet-road puddle shader. No SSAO/light-shaft pass exists in FlexWeb,
 * so those two source effects are honestly absent.
 */

export const FOREST_ASSET_BASE = '/models/forest_v1/';

// Decoded forest assets are cached module-wide: switching Forest
// Highway <-> Forest Mist (or back to Forest) reuses them instantly
// instead of re-downloading ~18 MB of .b64 while low-poly fallback
// showed. Textures in the cache are NOT rig disposables.
const forestAssetCache = new Map<string, Promise<unknown>>();
function cachedForestAsset<T>(key: string, load: () => Promise<T>): Promise<T> {
  let hit = forestAssetCache.get(key) as Promise<T> | undefined;
  if (!hit) {
    hit = load();
    forestAssetCache.set(key, hit);
    hit.catch(() => forestAssetCache.delete(key));
  }
  return hit;
}

/** Basenames requested from forest_v1 (manifest for the push list). */
export const FOREST_ASSET_FILES = [
  'manifest.json', 'models.json', 'models.0.bin', 'models.1.bin',
  'twigs.json', 'twigs.bin',
  'fir_tree_01_bark_c.webp', 'fir_tree_01_bark_n.webp',
  'fir_tree_01_trunk_a_c.webp', 'fir_tree_01_trunk_a_n.webp',
  'pine_tree_01_bark_c.webp', 'pine_tree_01_bark_n.webp',
  'fir_tree_01_trunk_b_c.webp', 'fir_tree_01_trunk_b_n.webp', // pine trunk_b dedups to these
  'fir_c.webp', 'pine_c.webp',
  'grass_medium_01_c.webp', 'fern_02_c.webp', 'shrub_02_c.webp',
  'boulder_01_c.webp', 'boulder_01_n.webp',
  'g2_c.webp', 'g2_n.webp', 'g0_c.webp', 'g1_c.webp', 'g7_c.webp',
  'sky_evening_road_01_puresky.webp',
  'sky_kloofendal_48d_partly_cloudy_puresky.webp',
] as const;

// ---------------------------------------------------------------------------
// Budget (mirrors builder constants; chunked + fog-culled at runtime)
// ---------------------------------------------------------------------------

const NEAR_TREES = 320;
const FAR_TREES = 900;
const FAR_TREES_SOFTWARE = 450;
// Duplicated source trees only (Hugo, 2026-12-30): near = full fir/pine
// trunk segments + 320 sampled twig cards; far = same trees, trunk
// segment + 80 larger cards. No procedural pine survives the CC0 swap.
const NEAR_TWIG_CARDS = 320;
const FAR_TWIG_CARDS = 72;
const GRASS_COUNT = 700;
const FERN_COUNT = 260;
const SHRUB_COUNT = 140;
const ROCK_COUNT = 140;

export interface ForestBudget {
  drawCalls: number;
  shadowDrawCalls: number;
  triangles: number;
  shadowTriangles: number;
}

export function estimateForestBudget(isSoftwareGl: boolean, assetsLoaded: boolean): ForestBudget {
  const terrainChunks = isSoftwareGl ? 16 : 36;
  const terrainTris = isSoftwareGl ? 16 * 24 * 24 * 2 : 36 * 36 * 36 * 2;
  const roadTris = 820 * 6 * 2;
  const farTrees = isSoftwareGl ? FAR_TREES_SOFTWARE : FAR_TREES;
  // Far duplicated source tree: trunk segment ~350 tris + 80 twig
  // cards x 4 tris. Procedural fallback (assets absent): one pine.
  const farTreeTris = assetsLoaded
    ? farTrees * (350 + FAR_TWIG_CARDS * 4)
    : farTrees * (isSoftwareGl ? 132 : 181);
  // Near duplicated source tree: LOD1 trunk segments ~1350 tris +
  // 320 sampled twig cards x 4 tris.
  const nearTreeTris = assetsLoaded
    ? (isSoftwareGl ? NEAR_TREES / 2 : NEAR_TREES) * (1350 + NEAR_TWIG_CARDS * 4)
    : NEAR_TREES * 181;
  const groundCoverTris = assetsLoaded
    ? (GRASS_COUNT * 90 + FERN_COUNT * 150 + SHRUB_COUNT * 595 + ROCK_COUNT * 400) *
      (isSoftwareGl ? 0.5 : 1)
    : GRASS_COUNT * 12 + FERN_COUNT * 28 + SHRUB_COUNT * 320 + ROCK_COUNT * 36;
  const miscTris = 26000; // rails, posts, signs, poles, mountains, mist, shadows
  // Object count after 180 m chunking (most cells frustum/fog culled).
  const drawCalls = terrainChunks + 190 + (assetsLoaded ? 150 : 0);
  return {
    drawCalls,
    shadowDrawCalls: isSoftwareGl ? 0 : 70,
    triangles: terrainTris + roadTris + farTreeTris + nearTreeTris + groundCoverTris + miscTris,
    shadowTriangles: isSoftwareGl ? 0 : farTreeTris + nearTreeTris + 20000,
  };
}

// ---------------------------------------------------------------------------
// Original decoder for the extracted model/twig binaries
// ---------------------------------------------------------------------------

export interface ForestModelSegment {
  m: string;
  n: number;
  t: number;
  p: number;
  q: number;
  u: number;
  i: number;
  w: number;
  c: number;
}

export type ForestModelsJson = Record<string, ForestModelSegment[][]>;

export interface ForestTwigsJson {
  cards: Record<string, Array<Array<{ rect: number[]; uv: number[]; g: number[]; z: number[] }>>>;
  trees: Record<string, { sp: string; n: number; off: number; types: number[] }>;
}

/** Decode one segment into a BufferGeometry. Throws on truncated data. */
export function decodeForestModelSegment(
  bin: ArrayBuffer,
  seg: ForestModelSegment
): THREE.BufferGeometry {
  const need = Math.max(seg.p + seg.n * 12, seg.q + seg.n * 4, seg.u + seg.n * 8, seg.i + seg.c * seg.w);
  if (need > bin.byteLength) throw new Error(`segment ${seg.m} truncated`);
  const positions = new Float32Array(bin.slice(seg.p, seg.p + seg.n * 12));
  const packedNormals = new Int8Array(bin, seg.q, seg.n * 4);
  const normals = new Float32Array(seg.n * 3);
  for (let v = 0; v < seg.n; v++) {
    normals[v * 3] = packedNormals[v * 4] / 127;
    normals[v * 3 + 1] = packedNormals[v * 4 + 1] / 127;
    normals[v * 3 + 2] = packedNormals[v * 4 + 2] / 127;
  }
  const uvs = new Float32Array(bin.slice(seg.u, seg.u + seg.n * 8));
  const index = seg.w === 4
    ? new Uint32Array(bin.slice(seg.i, seg.i + seg.c * 4))
    : new Uint16Array(bin.slice(seg.i, seg.i + seg.c * 2));
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Build one merged twig-card geometry for a tree species from a sampled
 * subset of its placements (full sets are 400-3600 cards/tree, far over
 * a playable budget; ~150 sampled cards read the same at road distance).
 * Each placement record is 8 f32: pos xyz, scale, quaternion xyzw.
 * Each card type has 2 sub-cards (rect in local XY, uv rect into the
 * species atlas). The grid/z bend data is approximated by a single quad
 * per sub-card, slightly cupped along its normal.
 */
export function buildForestTwigGeometry(
  twigsBin: ArrayBuffer,
  twigs: ForestTwigsJson,
  treeKey: string,
  maxCards: number,
  cardScale = 1.35
): THREE.BufferGeometry | null {
  const tree = twigs.trees[treeKey];
  if (!tree) return null;
  const cards = twigs.cards[tree.sp];
  if (!cards) return null;
  const stride = Math.max(1, Math.floor(tree.n / maxCards));
  const placements: number[] = [];
  for (let i = 0; i < tree.n; i += stride) placements.push(i);
  const floats = new Float32Array(twigsBin);
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const corner = new THREE.Vector3();
  const nrm = new THREE.Vector3();
  let vOff = 0;
  for (const pi of placements) {
    const base = tree.off / 4 + pi * 8;
    if (base + 8 > floats.length) break;
    pos.set(floats[base], floats[base + 1], floats[base + 2]);
    const scale = floats[base + 3] || 1;
    quat.set(floats[base + 4], floats[base + 5], floats[base + 6], floats[base + 7]).normalize();
    const card = cards[tree.types[pi] % cards.length];
    for (const sub of card) {
      const [rx, ry, rw, rh] = sub.rect;
      const [uu, vv, uw, vh] = sub.uv;
      // Quad corners in card-local space (x right, y up, z cup).
      const local: Array<[number, number, number, number, number]> = [
        [rx, ry, 0, uu, vv + vh],
        [rx + rw, ry, 0, uu + uw, vv + vh],
        [rx + rw, ry + rh, rw * 0.06, uu + uw, vv],
        [rx, ry + rh, rw * 0.06, uu, vv],
      ];
      nrm.set(0, 0, 1).applyQuaternion(quat);
      for (const [lx, ly, lz, u, v] of local) {
        corner.set(lx * scale * cardScale, ly * scale * cardScale, lz * scale * cardScale).applyQuaternion(quat).add(pos);
        positions.push(corner.x, corner.y, corner.z);
        normals.push(nrm.x, nrm.y, nrm.z);
        uvs.push(u, v);
      }
      indices.push(vOff, vOff + 1, vOff + 2, vOff, vOff + 2, vOff + 3);
      vOff += 4;
    }
  }
  if (vOff === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Deterministic RNG so placement is identical every load. */
function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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

interface Placement {
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  tint: number;
  yScale?: number;
}

function slopeAt(x: number, z: number): number {
  const e = 2.5;
  const gx = (forestGroundHeightAt(x + e, z) - forestGroundHeightAt(x - e, z)) / (2 * e);
  const gz = (forestGroundHeightAt(x, z + e) - forestGroundHeightAt(x, z - e)) / (2 * e);
  return Math.hypot(gx, gz);
}

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

export function buildForestMap(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  isSoftwareGl: boolean,
  maxAniso: number,
  cloudTexture: THREE.Texture,
  variant: ForestVariant = 'golden'
): StudioRig {
  const isMist = variant === 'mist';
  const spawn = forestSpawnFor(variant);
  const group = new THREE.Group();
  group.name = isMist ? 'Forest_Mist_World' : 'Forest_Highway_World';
  scene.add(group);
  const disposables: Array<{ dispose: () => void }> = [];
  const dummy = new THREE.Object3D();
  const rand = mulberry(isMist ? 0x5eed1234 : 0x5eed9876);
  let disposed = false;
  let assetsLoading = typeof window !== 'undefined';
  const abort = new AbortController();

  // Shared weather uniforms (async materials reuse the same objects, so
  // weather set before assets arrive is automatically re-applied).
  const weatherUniforms = {
    uRainAmount: { value: 0 },
    uSnowAmount: { value: 0 },
    uWetAmount: { value: isMist ? 1 : 0 },
  };

  // --- Placements (deterministic; shared by fallback + CC0 swap) ---
  const nearTrees: Placement[] = [];
  {
    // Along-road hero trees, both sides, clear of rails and sightlines.
    const step = FOREST_SPEC.totalLength / 300;
    for (let i = 0; i < 300; i++) {
      const s = i * step + rand() * step * 0.7;
      const side = rand() < 0.5 ? -1 : 1;
      const lat = side * (10 + rand() * 24);
      const sp = sampleForestSplineAtS(s);
      const x = sp.x + sp.lx * lat;
      const z = sp.z + sp.lz * lat;
      if (slopeAt(x, z) > 0.85) continue;
      nearTrees.push({ x, y: forestGroundHeightAt(x, z) - 0.3, z, yaw: rand() * Math.PI * 2, scale: 0.85 + rand() * 0.5, tint: 0.85 + rand() * 0.3, yScale: 0.9 + rand() * 0.28 });
    }
    // Interior clusters so the basin inside the loop is forested too.
    let guard = 0;
    while (nearTrees.length < NEAR_TREES && guard++ < 4000) {
      const x = (rand() * 2 - 1) * 520;
      const z = (rand() * 2 - 1) * 560;
      const q = queryForestRoad(x, z);
      if (Math.abs(q.lateral) < 13 || Math.abs(q.lateral) > 190) continue;
      if (slopeAt(x, z) > 0.8) continue;
      nearTrees.push({ x, y: forestGroundHeightAt(x, z) - 0.3, z, yaw: rand() * Math.PI * 2, scale: 0.8 + rand() * 0.55, tint: 0.85 + rand() * 0.3, yScale: 0.9 + rand() * 0.28 });
    }
  }
  const farTrees: Placement[] = [];
  {
    const target = isSoftwareGl ? FAR_TREES_SOFTWARE : FAR_TREES;
    let guard = 0;
    while (farTrees.length < target && guard++ < 30000) {
      const x = (rand() * 2 - 1) * 680;
      const z = (rand() * 2 - 1) * 680;
      const q = queryForestRoad(x, z);
      if (Math.abs(q.lateral) < 24) continue;
      // Denser near the road, thinning with distance from it.
      if (rand() > clamp(1.25 - Math.abs(q.lateral) / 170, 0.03, 1)) continue;
      if (slopeAt(x, z) > 1.0) continue;
      farTrees.push({ x, y: forestGroundHeightAt(x, z) - 0.35, z, yaw: rand() * Math.PI * 2, scale: 0.85 + rand() * 0.55, tint: 0.8 + rand() * 0.35, yScale: 0.88 + rand() * 0.32 });
    }
  }
  const scatterNearRoad = (count: number, latMin: number, latMax: number, sMin: number, sMax: number): Placement[] => {
    const out: Placement[] = [];
    let guard = 0;
    while (out.length < count && guard++ < count * 30) {
      const s = rand() * FOREST_SPEC.totalLength;
      const side = rand() < 0.5 ? -1 : 1;
      const lat = side * (latMin + rand() * (latMax - latMin));
      const sp = sampleForestSplineAtS(s);
      const x = sp.x + sp.lx * lat;
      const z = sp.z + sp.lz * lat;
      if (slopeAt(x, z) > 0.9) continue;
      out.push({ x, y: forestGroundHeightAt(x, z) - 0.05, z, yaw: rand() * Math.PI * 2, scale: sMin + rand() * (sMax - sMin), tint: 0.85 + rand() * 0.3 });
    }
    return out;
  };
  const grassSpots = scatterNearRoad(isSoftwareGl ? 300 : GRASS_COUNT, 6.4, 22, 0.8, 1.5);
  const fernSpots = scatterNearRoad(isSoftwareGl ? 120 : FERN_COUNT, 7, 30, 0.8, 1.6);
  const shrubSpots = scatterNearRoad(isSoftwareGl ? 80 : SHRUB_COUNT, 8, 38, 0.8, 1.5);
  const rockSpots = scatterNearRoad(isSoftwareGl ? 70 : ROCK_COUNT, 7.5, 55, 0.7, 2.4);

  const fillInstanced = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    spots: Placement[],
    opts: { cast?: boolean; receive?: boolean; yScale?: number } = {}
  ): THREE.InstancedMesh => {
    const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, spots.length));
    const tint = new THREE.Color();
    spots.forEach((p, i) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, p.yaw, 0);
      dummy.scale.set(p.scale, p.scale * (p.yScale ?? opts.yScale ?? 1), p.scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      tint.setRGB(p.tint, p.tint * (0.96 + (i % 5) * 0.015), p.tint * 0.94);
      mesh.setColorAt(i, tint);
    });
    mesh.count = spots.length;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = !isSoftwareGl && (opts.cast ?? false);
    mesh.receiveShadow = !isSoftwareGl && (opts.receive ?? false);
    return mesh;
  };

  // --- Sky dome ---
  const sunDir = isMist
    ? new THREE.Vector3(0.55, 0.62, 0.38).normalize()
    : new THREE.Vector3(-0.72, 0.30, 0.42).normalize();
  const skyUniforms = {
    uZenith: { value: new THREE.Color('#2e5a80') },
    uMidSky: { value: new THREE.Color('#6d97b5') },
    uHorizon: { value: new THREE.Color('#dfe9ea') },
    uGround: { value: new THREE.Color('#5d6a58') },
    uCloudLit: { value: new THREE.Color('#fffdf8') },
    uCloudShade: { value: new THREE.Color('#7c93b2') },
    uSunColor: { value: new THREE.Color('#ffd9a0') },
    uSunDir: { value: sunDir },
    uSunStrength: { value: isMist ? 0.35 : 0.95 },
    uCloudCoverage: { value: isMist ? 0.72 : 0.42 },
    uStarStrength: { value: 0 },
    uCloudMap: { value: cloudTexture },
    uTime: { value: 0 },
  };
  const skyGeo = new THREE.SphereGeometry(1900, 32, 20);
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
        sky += uSunColor * (sunDisc * 2.8 + pow(sunDot, 90.0) * 0.6 + pow(sunDot, 8.0) * 0.28)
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
  skyDome.name = 'Forest_Sky';
  skyDome.frustumCulled = false;
  skyDome.renderOrder = -10;
  skyDome.position.set(spawn.x, spawn.y, spawn.z);
  group.add(skyDome);
  disposables.push(skyGeo, skyMat);

  // --- Terrain chunks (heightfield = forestGroundHeightAt) ---
  const detailTex = makeCanvasTexture(256, 256, maxAniso, (g) => {
    g.fillStyle = '#c8c8c8';
    g.fillRect(0, 0, 256, 256);
    const r = mulberry(1234567);
    for (let i = 0; i < 5200; i++) {
      const v = 172 + Math.floor(r() * 64);
      g.fillStyle = `rgb(${v},${v},${v})`;
      const s = 1 + r() * 5;
      const px = r() * 256;
      const py = r() * 256;
      for (const ox of [-256, 0, 256]) for (const oy of [-256, 0, 256]) g.fillRect(px + ox, py + oy, s, s);
    }
  });
  detailTex.wrapS = THREE.RepeatWrapping;
  detailTex.wrapT = THREE.RepeatWrapping;
  disposables.push(detailTex);
  // Ground: real CC0 soil/grass textures blended per-vertex
  // (aGround = grass g2 / pine litter g0 / moss g1 / dirt g7),
  // two scales + rotation against visible tiling. Until the async
  // assets land, uGroundMix=0 keeps the vertex-colour fallback.
  const groundUniforms = {
    uGroundMix: { value: 0 },
    uTexGrass: { value: detailTex as THREE.Texture },
    uTexLitter: { value: detailTex as THREE.Texture },
    uTexMoss: { value: detailTex as THREE.Texture },
    uTexDirt: { value: detailTex as THREE.Texture },
  };
  const terrainMat = new THREE.MeshStandardMaterial({
    map: detailTex,
    vertexColors: true,
    roughness: 0.97,
    metalness: 0,
    envMapIntensity: 0.32,
  });
  terrainMat.onBeforeCompile = (shader) => {
    shader.uniforms.uRainAmount = weatherUniforms.uRainAmount;
    shader.uniforms.uSnowAmount = weatherUniforms.uSnowAmount;
    Object.assign(shader.uniforms, groundUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aGround;\nvarying vec4 vGround;\nvarying vec3 vForestWN;\nvarying vec3 vForestWorld;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvForestWN = normalize(mat3(modelMatrix) * objectNormal);\nvForestWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvGround = aGround;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vForestWN;
        varying vec3 vForestWorld;
        varying vec4 vGround;
        uniform float uRainAmount;
        uniform float uSnowAmount;
        uniform float uGroundMix;
        uniform sampler2D uTexGrass;
        uniform sampler2D uTexLitter;
        uniform sampler2D uTexMoss;
        uniform sampler2D uTexDirt;
        vec3 forestGroundTex(sampler2D tex, vec2 xz) {
          vec2 uvA = xz / 6.5;
          vec2 rot = mat2(0.80, -0.60, 0.60, 0.80) * xz;
          vec3 a = texture2D(tex, uvA).rgb;
          vec3 b = texture2D(tex, rot / 13.0 + 0.37).rgb;
          return mix(a, b, 0.5);
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
         if (uGroundMix > 0.5) {
           vec2 gxz = vForestWorld.xz;
           vec4 gw = vGround / max(dot(vGround, vec4(1.0)), 0.001);
           vec3 ground = forestGroundTex(uTexGrass, gxz) * gw.x
             + forestGroundTex(uTexLitter, gxz) * gw.y
             + forestGroundTex(uTexMoss, gxz) * gw.z
             + forestGroundTex(uTexDirt, gxz) * gw.w;
           // Vertex colour becomes a gentle macro tint only.
           ground *= vec3(0.82, 1.08, 0.68); // living green under strong sun
           diffuseColor.rgb = ground * (0.90 + diffuseColor.rgb * 0.45);
         }
         float fSnow = uSnowAmount * smoothstep(0.25, 0.75, normalize(vForestWN).y);
         diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.80, 0.84, 0.90), fSnow * 0.92);
         diffuseColor.rgb *= 1.0 - uRainAmount * 0.30 * (1.0 - fSnow);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
         roughnessFactor = mix(roughnessFactor, 0.6, uRainAmount * 0.6);
         roughnessFactor = mix(roughnessFactor, 0.92, fSnow);`);
  };
  terrainMat.customProgramCacheKey = () => 'forest-terrain-ground-v2';
  disposables.push(terrainMat);

  const hexRgb = (hex: string): [number, number, number] => {
    const n = parseInt(hex.slice(1), 16);
    const lin = (v: number) => Math.pow(v / 255, 2.2);
    return [lin((n >> 16) & 255), lin((n >> 8) & 255), lin(n & 255)];
  };
  // Per-vertex ground blend weights: grass / litter / moss / dirt.
  const groundWeights = (x: number, z: number, absLat: number, slope: number, y: number): [number, number, number, number] => {
    const patch = forestFbm(x * 0.008 + 31, z * 0.008);
    const patch2 = forestFbm(x * 0.02 + 7, z * 0.02);
    let grass = 1.15 + patch2 * 0.9;
    let litter = clamp((patch - 0.5) * 1.6, 0, 0.45);
    let moss = clamp((forestFbm(x * 0.005 + 53, z * 0.005) - 0.52) * 1.4, 0, 0.4);
    let dirt = clamp((slope - 0.35) * 1.5, 0, 0.9) + clamp((y - 110) / 160, 0, 0.6);
    // Verge: worn dirt right at the asphalt edge, clean grass beyond.
    dirt += clamp(1 - Math.abs(absLat - 6.2) / 1.6, 0, 1) * 0.55;
    grass += clamp((absLat - 6.5) / 6, 0, 1) * 0.5;
    litter *= clamp((absLat - 9) / 14, 0.15, 1);
    return [grass, litter, moss, dirt];
  };
  const mixRgb = (a: [number, number, number], b: [number, number, number], t: number): [number, number, number] =>
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

  {
    const SIZE = 1500;
    const chunksPerSide = isSoftwareGl ? 4 : 6;
    const seg = isSoftwareGl ? 24 : 36;
    const chunkSize = SIZE / chunksPerSide;
    for (let cz = 0; cz < chunksPerSide; cz++) {
      for (let cx = 0; cx < chunksPerSide; cx++) {
        const x0 = -SIZE / 2 + cx * chunkSize;
        const z0 = -SIZE / 2 + cz * chunkSize;
        const verts = (seg + 1) * (seg + 1);
        const positions = new Float32Array(verts * 3);
        const colors = new Float32Array(verts * 3);
        const blends = new Float32Array(verts * 4);
        const uvs = new Float32Array(verts * 2);
        for (let r = 0; r <= seg; r++) {
          for (let c = 0; c <= seg; c++) {
            const x = x0 + (c / seg) * chunkSize;
            const z = z0 + (r / seg) * chunkSize;
            const i = r * (seg + 1) + c;
            const q = queryForestRoad(x, z);
            const absLat = Math.abs(q.lateral);
            // Dip the corridor so the road ribbon never z-fights terrain.
            const dip = absLat < 8 ? 0.14 * (1 - absLat / 8) : 0;
            let y = forestGroundHeightAt(x, z) - dip;
            if (absLat < 30) {
              const roadCap =
                q.roadY - q.bankSlope * clamp(q.lateral, -5.7, 5.7) + 0.16 +
                Math.max(0, absLat - 7) * 0.35;
              y = Math.min(y, roadCap);
            }
            positions[i * 3] = x;
            positions[i * 3 + 1] = y;
            positions[i * 3 + 2] = z;
            const slope = slopeAt(x, z);
            const n = forestFbm(x * 0.02, z * 0.02);
            let col = mixRgb(hexRgb('#42582c'), hexRgb('#5f7038'), n);
            col = mixRgb(col, hexRgb('#4c3f2c'), clamp((forestFbm(x * 0.006 + 9, z * 0.006) - 0.45) * 1.6, 0, 0.65));
            if (absLat < 9) col = mixRgb(hexRgb('#5c6e3a'), col, clamp((absLat - 5.7) / 3.3, 0, 1));
            col = mixRgb(col, hexRgb('#6e6257'), clamp((slope - 0.55) * 1.1, 0, 0.9));
            col = mixRgb(col, hexRgb('#8b9296'), clamp((y - 90) / 160, 0, 0.7));
            colors[i * 3] = col[0];
            colors[i * 3 + 1] = col[1];
            colors[i * 3 + 2] = col[2];
            const gw = groundWeights(x, z, absLat, slope, y);
            blends.set(gw, i * 4);
            uvs[i * 2] = x / 6.5;
            uvs[i * 2 + 1] = z / 6.5;
          }
        }
        const indexList: number[] = [];
        for (let r = 0; r < seg; r++) {
          for (let c = 0; c < seg; c++) {
            const a = r * (seg + 1) + c;
            const b = a + 1;
            const d = a + seg + 1;
            const e = d + 1;
            for (const tri of [[a, d, b], [b, d, e]] as const) {
              const mx = (positions[tri[0] * 3] + positions[tri[1] * 3] + positions[tri[2] * 3]) / 3;
              const mz = (positions[tri[0] * 3 + 2] + positions[tri[1] * 3 + 2] + positions[tri[2] * 3 + 2]) / 3;
              if (Math.abs(queryForestRoad(mx, mz).lateral) < 13) continue;
              indexList.push(tri[0], tri[1], tri[2]);
            }
          }
        }
        const indices = new Uint32Array(indexList);
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        geo.setAttribute('aGround', new THREE.BufferAttribute(blends, 4));
        geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
        geo.setIndex(new THREE.BufferAttribute(indices, 1));
        geo.computeVertexNormals();
        geo.computeBoundingSphere();
        const mesh = new THREE.Mesh(geo, terrainMat);
        mesh.name = 'Forest_Terrain';
        mesh.receiveShadow = !isSoftwareGl;
        group.add(mesh);
        disposables.push(geo);
      }
    }
  }

  // Corridor strip: coarse terrain-chunk triangles can interpolate
  // above the road where no chunk vertex falls inside the corridor
  // (road diagonal to the grid). This spline-following grass strip
  // (lat +-15 m, exact ground height) guarantees the verge profile
  // and that the ribbon is never buried.
  {
    const lats = [-21, -16, -12, -8, -5, 0, 5, 8, 12, 16, 21];
    const rows = FOREST_TRACK.samples.length;
    const positions = new Float32Array(rows * lats.length * 3);
    const colors = new Float32Array(rows * lats.length * 3);
    const blends = new Float32Array(rows * lats.length * 4);
    const uvs = new Float32Array(rows * lats.length * 2);
    for (let r = 0; r < rows; r++) {
      const sp = FOREST_TRACK.samples[r];
      for (let c = 0; c < lats.length; c++) {
        const lat = lats[c];
        const x = sp.x + sp.lx * lat;
        const z = sp.z + sp.lz * lat;
        const i = r * lats.length + c;
        positions[i * 3] = x;
        positions[i * 3 + 1] = forestGroundHeightAt(x, z) - (Math.abs(lat) > 16 ? 2.4 : 0.07);
        positions[i * 3 + 2] = z;
        const n = forestFbm(x * 0.02, z * 0.02);
        const col = mixRgb(hexRgb('#4a5f30'), hexRgb('#63763e'), n);
        colors[i * 3] = col[0];
        colors[i * 3 + 1] = col[1];
        colors[i * 3 + 2] = col[2];
        blends.set(groundWeights(x, z, Math.abs(lat), slopeAt(x, z), positions[i * 3 + 1]), i * 4);
        uvs[i * 2] = x / 6.5;
        uvs[i * 2 + 1] = z / 6.5;
      }
    }
    const indices: number[] = [];
    for (let r = 0; r < rows; r++) {
      const r2 = (r + 1) % rows;
      for (let c = 0; c < lats.length - 1; c++) {
        const a = r * lats.length + c;
        const b = a + 1;
        const d = r2 * lats.length + c;
        const e = d + 1;
        indices.push(a, d, b, b, d, e);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aGround', new THREE.BufferAttribute(blends, 4));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const strip = new THREE.Mesh(geo, terrainMat);
    strip.name = 'Forest_Corridor';
    strip.receiveShadow = !isSoftwareGl;
    group.add(strip);
    disposables.push(geo);
  }

  // --- Road ribbon with shader markings + wet puddles ---
  const roadMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.94,
    metalness: 0,
    envMapIntensity: 0.55,
  });
  roadMat.onBeforeCompile = (shader) => {
    shader.uniforms.uWetAmount = weatherUniforms.uWetAmount;
    shader.uniforms.uSnowAmount = weatherUniforms.uSnowAmount;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vRoadUv;\nvarying vec3 vRoadWorld;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvRoadUv = uv;\nvRoadWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vRoadUv;
        varying vec3 vRoadWorld;
        uniform float uWetAmount;
        uniform float uSnowAmount;
        float roadHash(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        float roadNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(mix(roadHash(i), roadHash(i + vec2(1, 0)), u.x),
                     mix(roadHash(i + vec2(0, 1)), roadHash(i + vec2(1, 1)), u.x), u.y);
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float lat = vRoadUv.x * 5.7;
        float along = vRoadUv.y * 12.0;
        float grain = roadNoise(vRoadWorld.xz * 2.6) * 0.16 + roadNoise(vRoadWorld.xz * 14.0) * 0.10;
        vec3 asphalt = vec3(0.145, 0.15, 0.16) * (0.82 + grain);
        // Wheel-track polishing + centre wear.
        float track = exp(-pow((abs(lat) - 2.45) / 0.85, 2.0));
        asphalt *= 1.0 - track * 0.16;
        // Edge lines and dashed centre line (worn paint).
        float paintWear = 0.72 + roadNoise(vRoadWorld.xz * 5.0) * 0.28;
        float edgeLine = smoothstep(0.10, 0.05, abs(abs(lat) - 4.55));
        float dash = step(fract(along / 12.0), 0.42);
        float centreLine = smoothstep(0.09, 0.045, abs(lat)) * dash;
        float shoulder = smoothstep(4.9, 5.7, abs(lat));
        vec3 col = mix(asphalt, vec3(0.32, 0.30, 0.27) * (0.8 + grain), shoulder * 0.85);
        col = mix(col, vec3(0.82, 0.83, 0.80) * paintWear, max(edgeLine, centreLine) * 0.9);
        // Puddles: noise pools in the wheel tracks when wet.
        float puddleNoise = roadNoise(vec2(lat * 0.55, along * 0.16)) * 0.65
          + roadNoise(vRoadWorld.xz * 0.22) * 0.35;
        float puddle = uWetAmount * smoothstep(0.58, 0.78, puddleNoise) * (0.35 + track * 0.65);
        col = mix(col, col * 0.42, uWetAmount * 0.55);
        col = mix(col, vec3(0.05, 0.065, 0.08), puddle * 0.8);
        float fSnow = uSnowAmount * 0.92;
        col = mix(col, vec3(0.80, 0.84, 0.90), fSnow * (1.0 - track * 0.45));
        diffuseColor.rgb = col;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.38, uWetAmount * 0.75);
        roughnessFactor = mix(roughnessFactor, 0.08, puddle);
        roughnessFactor = mix(roughnessFactor, 0.92, fSnow);`);
  };
  roadMat.customProgramCacheKey = () => 'forest-road-v1';
  disposables.push(roadMat);
  {
    const lats = [-5.7, -4.9, -2.45, 0, 2.45, 4.9, 5.7];
    const rows = FOREST_TRACK.samples.length;
    const positions = new Float32Array(rows * lats.length * 3);
    const uvs = new Float32Array(rows * lats.length * 2);
    for (let r = 0; r < rows; r++) {
      const sp = FOREST_TRACK.samples[r];
      for (let c = 0; c < lats.length; c++) {
        const lat = lats[c];
        const i = r * lats.length + c;
        positions[i * 3] = sp.x + sp.lx * lat;
        positions[i * 3 + 1] = sp.y - sp.bankSlope * lat + 0.03;
        positions[i * 3 + 2] = sp.z + sp.lz * lat;
        uvs[i * 2] = lat / 5.7;
        uvs[i * 2 + 1] = sp.s / 12;
      }
    }
    const indices: number[] = [];
    for (let r = 0; r < rows; r++) {
      const r2 = (r + 1) % rows;
      for (let c = 0; c < lats.length - 1; c++) {
        const a = r * lats.length + c;
        const b = a + 1;
        const d = r2 * lats.length + c;
        const e = d + 1;
        indices.push(a, d, b, b, d, e);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const road = new THREE.Mesh(geo, roadMat);
    road.name = 'Forest_Road';
    road.receiveShadow = !isSoftwareGl;
    group.add(road);
    disposables.push(geo);
  }

  // --- Shared prop materials ---
  const steelMat = new THREE.MeshStandardMaterial({ color: '#9aa4ab', roughness: 0.42, metalness: 0.72, envMapIntensity: 0.7 });
  const postMat = new THREE.MeshStandardMaterial({ color: '#4a4238', roughness: 0.9, metalness: 0.05, envMapIntensity: 0.3 });
  const delineatorMat = new THREE.MeshStandardMaterial({ color: '#e8e8e2', emissive: '#ff3b30', emissiveIntensity: 0.08, roughness: 0.5 });
  const pineMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9, metalness: 0, vertexColors: true, envMapIntensity: 0.3 });
  const rockMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.97, metalness: 0, flatShading: true, envMapIntensity: 0.25 });
  const fernMat = new THREE.MeshStandardMaterial({ color: '#4d6b35', roughness: 0.92, metalness: 0, vertexColors: true, side: THREE.DoubleSide, envMapIntensity: 0.25 });
  const shrubMat = new THREE.MeshStandardMaterial({ color: '#54683a', roughness: 0.92, metalness: 0, vertexColors: true, envMapIntensity: 0.25 });
  const grassMat = new THREE.MeshStandardMaterial({ color: '#5f743c', roughness: 0.95, metalness: 0, side: THREE.DoubleSide, envMapIntensity: 0.2 });
  disposables.push(steelMat, postMat, delineatorMat, pineMat, rockMat, fernMat, shrubMat, grassMat);

  // --- Guardrails where the layout baked them (drop / sharp bend) ---
  {
    const railSpots: Placement[] = [];
    const postSpots: Placement[] = [];
    const samples = FOREST_TRACK.samples;
    for (let i = 0; i < samples.length; i += 2) {
      const sp = samples[i];
      for (const side of [1, -1] as const) {
        if (side > 0 ? !sp.barrierLeft : !sp.barrierRight) continue;
        const lat = side * (FOREST_SPEC.barrierOffset + 0.18);
        const x = sp.x + sp.lx * lat;
        const z = sp.z + sp.lz * lat;
        const yaw = Math.atan2(sp.tx, sp.tz);
        railSpots.push({ x, y: sp.y + 0.58, z, yaw, scale: 1, tint: 1 });
        if (i % 4 === 0) postSpots.push({ x, y: sp.y + 0.32, z, yaw, scale: 1, tint: 1 });
      }
    }
    const railGeo = new THREE.BoxGeometry(0.07, 0.34, FOREST_TRACK.sampleStep * 2 + 0.25);
    const rails = fillInstanced(railGeo, steelMat, railSpots, { cast: true });
    rails.name = 'Forest_Guardrails';
    group.add(rails);
    const railPostGeo = new THREE.BoxGeometry(0.14, 0.72, 0.14);
    const railPosts = fillInstanced(railPostGeo, postMat, postSpots, {});
    group.add(railPosts);
    disposables.push(railGeo, rails, railPostGeo, railPosts);
  }

  // --- Delineator posts on open stretches + chevron signs on bends ---
  {
    const spots: Placement[] = [];
    const samples = FOREST_TRACK.samples;
    for (let i = 0; i < samples.length; i += 14) {
      const sp = samples[i];
      for (const side of [1, -1] as const) {
        if (side > 0 ? sp.barrierLeft : sp.barrierRight) continue;
        const lat = side * 6.3;
        spots.push({ x: sp.x + sp.lx * lat, y: sp.y + 0.45, z: sp.z + sp.lz * lat, yaw: Math.atan2(sp.tx, sp.tz), scale: 1, tint: 1 });
      }
    }
    const geo = new THREE.BoxGeometry(0.12, 0.9, 0.12);
    const mesh = fillInstanced(geo, delineatorMat, spots, {});
    group.add(mesh);
    disposables.push(geo, mesh);
  }
  {
    const chevronTex = makeCanvasTexture(256, 256, maxAniso, (g) => {
      g.fillStyle = '#14181e';
      g.fillRect(0, 0, 256, 256);
      g.strokeStyle = '#e5e7eb';
      g.lineWidth = 10;
      g.strokeRect(8, 8, 240, 240);
      g.fillStyle = '#facc15';
      g.beginPath();
      g.moveTo(58, 34); g.lineTo(122, 34); g.lineTo(198, 128); g.lineTo(122, 222);
      g.lineTo(58, 222); g.lineTo(134, 128); g.closePath();
      g.fill();
    });
    const signMat = new THREE.MeshStandardMaterial({
      map: chevronTex, emissiveMap: chevronTex, emissive: '#ffffff', emissiveIntensity: 0.1,
      roughness: 0.55, side: THREE.DoubleSide, envMapIntensity: 0.3,
    });
    const spots: Placement[] = [];
    let lastS = -100;
    for (const sp of FOREST_TRACK.samples) {
      if (Math.abs(sp.curvature) < 0.0095 || sp.s - lastS < 85) continue;
      lastS = sp.s;
      // Outside of the bend, facing oncoming traffic.
      const side = sp.curvature > 0 ? -1 : 1;
      const lat = side * 7.4;
      spots.push({
        x: sp.x + sp.lx * lat,
        y: forestGroundHeightAt(sp.x + sp.lx * lat, sp.z + sp.lz * lat) + 1.5,
        z: sp.z + sp.lz * lat,
        yaw: Math.atan2(-sp.tx, -sp.tz) + (side > 0 ? 0.3 : -0.3),
        scale: side > 0 ? 1 : -1,
        tint: 1,
      });
    }
    const signGeo = new THREE.PlaneGeometry(1.7, 1.7);
    const signs = new THREE.InstancedMesh(signGeo, signMat, Math.max(1, spots.length));
    spots.forEach((p, i) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, p.yaw, 0);
      dummy.scale.set(p.scale, 1, 1);
      dummy.updateMatrix();
      signs.setMatrixAt(i, dummy.matrix);
    });
    signs.count = spots.length;
    signs.instanceMatrix.needsUpdate = true;
    group.add(signs);
    const poleSpots = spots.map((p) => ({ ...p, y: p.y - 0.85, scale: 1 }));
    const poleGeo = new THREE.CylinderGeometry(0.05, 0.05, 1.8, 6);
    const poles = fillInstanced(poleGeo, postMat, poleSpots, {});
    group.add(poles);
    disposables.push(chevronTex, signMat, signGeo, signs, poleGeo, poles);
  }

  // --- Utility poles + sagging wires along the right verge ---
  {
    const poleSpots: Placement[] = [];
    const armSpots: Placement[] = [];
    const wirePts: number[] = [];
    const tops: Array<{ x: number; y: number; z: number; lx: number; lz: number }> = [];
    const count = Math.floor(FOREST_SPEC.totalLength / 58);
    for (let i = 0; i < count; i++) {
      const sp = sampleForestSplineAtS(i * 58 + 20);
      const lat = -10.5;
      const x = sp.x + sp.lx * lat;
      const z = sp.z + sp.lz * lat;
      const y = forestGroundHeightAt(x, z);
      if (slopeAt(x, z) > 0.9) continue;
      poleSpots.push({ x, y: y + 4.2, z, yaw: Math.atan2(sp.tx, sp.tz), scale: 1, tint: 1 });
      armSpots.push({ x, y: y + 7.9, z, yaw: Math.atan2(sp.tx, sp.tz), scale: 1, tint: 1 });
      tops.push({ x, y: y + 8.05, z, lx: sp.lx, lz: sp.lz });
    }
    const poleGeo = new THREE.CylinderGeometry(0.11, 0.16, 8.4, 7);
    const poles = fillInstanced(poleGeo, postMat, poleSpots, { cast: true });
    group.add(poles);
    const armGeo = new THREE.BoxGeometry(2.3, 0.12, 0.12);
    const arms = fillInstanced(armGeo, postMat, armSpots, {});
    group.add(arms);
    disposables.push(poleGeo, poles, armGeo, arms);
    for (let i = 0; i < tops.length; i++) {
      const a = tops[i];
      const b = tops[(i + 1) % tops.length];
      if (Math.hypot(b.x - a.x, b.z - a.z) > 95) continue;
      for (const off of [-1.05, 1.05]) {
        const ax = a.x + a.lx * off, az = a.z + a.lz * off;
        const bx = b.x + b.lx * off, bz = b.z + b.lz * off;
        let px = ax, py = a.y, pz = az;
        for (let k = 1; k <= 6; k++) {
          const t = k / 6;
          const x = ax + (bx - ax) * t;
          const z = az + (bz - az) * t;
          const y = a.y + (b.y - a.y) * t - Math.sin(t * Math.PI) * 1.15;
          wirePts.push(px, py, pz, x, y, z);
          px = x; py = y; pz = z;
        }
      }
    }
    const wireGeo = new THREE.BufferGeometry();
    wireGeo.setAttribute('position', new THREE.Float32BufferAttribute(wirePts, 3));
    const wireMat = new THREE.LineBasicMaterial({ color: '#22262b', transparent: true, opacity: 0.75 });
    const wires = new THREE.LineSegments(wireGeo, wireMat);
    wires.frustumCulled = false;
    group.add(wires);
    disposables.push(wireGeo, wireMat);
  }

  // --- Distant mountain ring ---
  const mountainMat = new THREE.MeshStandardMaterial({ color: '#8fa3a8', roughness: 1, flatShading: true, envMapIntensity: 0.2, fog: false });
  disposables.push(mountainMat);
  {
    const geo = new THREE.ConeGeometry(1, 1, 8, 2);
    const p = geo.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const ang = Math.atan2(p.getZ(i), p.getX(i));
      const n = 1 + Math.sin(ang * 3 + p.getY(i) * 4) * 0.18;
      p.setX(i, p.getX(i) * n);
      p.setZ(i, p.getZ(i) * n);
    }
    geo.computeVertexNormals();
    const count = 18;
    const mountains = new THREE.InstancedMesh(geo, mountainMat, count);
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + rand() * 0.25;
      const radius = 920 + rand() * 240;
      const h = 240 + rand() * 260;
      dummy.position.set(Math.sin(ang) * radius, h / 2 - 10, Math.cos(ang) * radius);
      dummy.rotation.set(0, rand() * Math.PI, 0);
      dummy.scale.set(340 + rand() * 260, h, 340 + rand() * 260);
      dummy.updateMatrix();
      mountains.setMatrixAt(i, dummy.matrix);
    }
    mountains.instanceMatrix.needsUpdate = true;
    group.add(mountains);
    disposables.push(geo, mountains);
  }

  // --- Valley mist planes (height-fog approximation) ---
  const mistTex = makeCanvasTexture(128, 128, maxAniso, (g) => {
    const grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
    grad.addColorStop(0, 'rgba(255,255,255,0.85)');
    grad.addColorStop(0.55, 'rgba(255,255,255,0.38)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
  });
  const mistMat = new THREE.MeshBasicMaterial({
    color: '#e8eef0', map: mistTex, transparent: true, opacity: isMist ? 0.5 : 0.16,
    depthWrite: false, fog: true,
  });
  disposables.push(mistTex, mistMat);
  {
    const spots: Placement[] = [];
    let guard = 0;
    while (spots.length < 56 && guard++ < 3000) {
      const s = rand() * FOREST_SPEC.totalLength;
      const side = rand() < 0.5 ? -1 : 1;
      const lat = side * (22 + rand() * 70);
      const sp = sampleForestSplineAtS(s);
      const x = sp.x + sp.lx * lat;
      const z = sp.z + sp.lz * lat;
      const y = forestGroundHeightAt(x, z);
      if (y > sp.y + 4) continue; // mist pools in dips, not on ridges
      spots.push({ x, y: y + 2.2 + rand() * 2.5, z, yaw: rand() * Math.PI, scale: 26 + rand() * 44, tint: 1 });
    }
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    const mist = new THREE.InstancedMesh(geo, mistMat, Math.max(1, spots.length));
    spots.forEach((p, i) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, p.yaw, 0);
      dummy.scale.set(p.scale, 1, p.scale * 0.55);
      dummy.updateMatrix();
      mist.setMatrixAt(i, dummy.matrix);
    });
    mist.count = spots.length;
    mist.instanceMatrix.needsUpdate = true;
    mist.renderOrder = 4;
    mist.name = 'Forest_Mist';
    group.add(mist);
    disposables.push(geo, mist);
  }

  // --- Procedural vegetation (immediate; CC0 swap replaces near set) ---
  const fallbackGroup = new THREE.Group();
  fallbackGroup.name = 'Forest_Fallback_Vegetation';
  group.add(fallbackGroup);
  {
    const pineGeo = createPineTreeGeometry(isSoftwareGl ? 0 : 1);
    const nearPines = fillInstanced(pineGeo, pineMat, nearTrees.map((p) => ({ ...p, scale: p.scale * 1.9 })), { cast: true });
    // Hugo 2026-12-31: low-poly procedural pines must NEVER be
    // visible in game (he only saw those while playing; the real
    // duplicated source trees appeared during map-change loading).
    // Keep the instanced mesh only as a placement/budget placeholder,
    // permanently hidden; real trees swap in from the async load.
    nearPines.visible = false;
    nearPines.name = 'Forest_Near_Trees_LowPoly_Hidden';
    fallbackGroup.add(nearPines);
    disposables.push(pineGeo, nearPines);

    const grassGeo = (() => {
      // Two crossed tapered quads.
      const pos: number[] = [];
      const nor: number[] = [];
      const uv: number[] = [];
      const idx: number[] = [];
      for (let k = 0; k < 2; k++) {
        const a = (k * Math.PI) / 2 + 0.4;
        const dx = Math.cos(a) * 0.55;
        const dz = Math.sin(a) * 0.55;
        const base = k * 4;
        pos.push(-dx, 0, -dz, dx, 0, dz, dx * 0.4, 0.85, dz * 0.4, -dx * 0.4, 0.85, -dz * 0.4);
        for (let v = 0; v < 4; v++) nor.push(0, 1, 0);
        uv.push(0, 0, 1, 0, 1, 1, 0, 1);
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx);
      g.computeBoundingSphere();
      return g;
    })();
    const grass = fillInstanced(grassGeo, grassMat, grassSpots, {});
    fallbackGroup.add(grass);
    disposables.push(grassGeo, grass);

    const fernGeo = createFernGeometry(0.85);
    const ferns = fillInstanced(fernGeo, fernMat, fernSpots, {});
    fallbackGroup.add(ferns);
    disposables.push(fernGeo, ferns);

    const shrubGeo = createOakCanopyGeometry(0);
    const shrubs = fillInstanced(shrubGeo, shrubMat, shrubSpots.map((p) => ({ ...p, y: p.y + 0.7, scale: p.scale * 0.32 })), { cast: true });
    fallbackGroup.add(shrubs);
    disposables.push(shrubGeo, shrubs);

    const rockGeo = new THREE.DodecahedronGeometry(1, 0);
    const rocks = fillInstanced(rockGeo, rockMat, rockSpots.map((p) => ({ ...p, y: p.y + p.scale * 0.3 })), { cast: true, receive: true });
    fallbackGroup.add(rocks);
    disposables.push(rockGeo, rocks);
  }
  {
    // Fallback only: hidden by the CC0 swap, which replaces these
    // placements with duplicated source fir/pine trees (see below).
    const farGeo = createPineTreeGeometry(isSoftwareGl ? 0 : 1);
    const far = fillInstanced(farGeo, pineMat, farTrees, { cast: true });
    far.visible = false;
    far.name = 'Forest_Far_Trees_LowPoly_Hidden';
    fallbackGroup.add(far);
    disposables.push(farGeo, far);
  }

  // --- Contact shadows ---
  const makeContactShadow = () => {
    const g = new THREE.Group();
    g.name = 'ContactShadow';
    g.rotation.order = 'YXZ';
    const sGeo = new THREE.PlaneGeometry(3.4, 6.2);
    sGeo.rotateX(-Math.PI / 2);
    const sMat = new THREE.MeshBasicMaterial({
      map: textures.contactShadow, transparent: true, opacity: 0.7,
      depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1,
    });
    const m = new THREE.Mesh(sGeo, sMat);
    m.position.y = 0.06;
    g.add(m);
    group.add(g);
    disposables.push(sGeo, sMat);
    return { g, m, sMat };
  };
  const primaryShadow = makeContactShadow();
  const wheelPatchGeo = new THREE.PlaneGeometry(0.66, 1.04);
  wheelPatchGeo.rotateX(-Math.PI / 2);
  const wheelPatchMat = new THREE.MeshBasicMaterial({
    map: textures.wheelShadow, transparent: true, opacity: 0.62,
    depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3,
  });
  const wheelPatchMeshes: THREE.Mesh[] = [];
  for (let i = 0; i < 4; i++) {
    const wm = new THREE.Mesh(wheelPatchGeo, wheelPatchMat);
    wm.position.y = 0.08;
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
    visible: boolean, x: number, z: number,
    crushScaleZ: number, liftRatio: number, yawRad: number
  ) => {
    slot.g.visible = visible;
    if (!visible) return;
    const e = 1.2;
    const gx = (forestGroundHeightAt(x + e, z) - forestGroundHeightAt(x - e, z)) / (2 * e);
    const gz = (forestGroundHeightAt(x, z + e) - forestGroundHeightAt(x, z - e)) / (2 * e);
    slot.g.position.set(x, forestGroundHeightAt(x, z) + 0.05, z);
    slot.g.rotation.y = yawRad;
    slot.g.rotation.x = Math.atan(-gz);
    slot.g.rotation.z = Math.atan(gx);
    slot.m.scale.set(1 + liftRatio * 0.12, 1, Math.max(0.55, crushScaleZ));
    slot.sMat.opacity = Math.max(0.2, 0.7 * (1 - liftRatio * 0.55));
  };

  // --- Lights: strong sun (source recipe) + hemisphere fill ---
  const keyLightOffset = sunDir.clone().multiplyScalar(95);
  const keyLight = new THREE.DirectionalLight('#ffe3b8', 3.2);
  keyLight.position.set(spawn.x + keyLightOffset.x, spawn.y + keyLightOffset.y, spawn.z + keyLightOffset.z);
  keyLight.target.position.set(spawn.x, spawn.y + 0.5, spawn.z);
  keyLight.castShadow = !isSoftwareGl;
  keyLight.shadow.mapSize.set(1536, 1536);
  keyLight.shadow.camera.near = 10;
  keyLight.shadow.camera.far = 260;
  keyLight.shadow.camera.left = -34;
  keyLight.shadow.camera.right = 34;
  keyLight.shadow.camera.top = 34;
  keyLight.shadow.camera.bottom = -34;
  keyLight.shadow.bias = -0.0005;
  keyLight.shadow.normalBias = 0.03;
  scene.add(keyLight, keyLight.target);
  const hemiLight = new THREE.HemisphereLight('#a6cdf8', '#44503c', 0.62);
  scene.add(hemiLight);

  // --- Atmosphere (day/dusk/night x clear/rain/snow, blended) ---
  let currentTheme: StudioTheme | null = null;
  let lastRenderer: THREE.WebGLRenderer | null = null;
  let currentThemeId: StudioTheme['id'] = 'daylight';
  let currentWeather: WeatherId = 'clear';
  let shadowsAllowed = true;
  let lastSnapX = Number.NaN;
  let lastSnapZ = Number.NaN;
  let lastSnapY = Number.NaN;
  let cullRegistry: CullChunk[] = [];
  let lastCullX = Number.NaN;
  let lastCullZ = Number.NaN;

  const bgColor = new THREE.Color('#dfe9ea');
  const fogObj = new THREE.Fog('#dfe9ea', isMist ? 90 : 260, isMist ? 720 : 1500);
  const atmosphere = new AtmosphereBlender();
  let displayedExposure = 0.86;
  let displayedEnvBase = 1.15;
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
    hemiLight.groundColor, mountainMat.color, mistMat.color,
  ]) atmosphere.registerColor(c);
  const regNum = (get: () => number, set: (v: number) => void) => atmosphere.registerNumber(get, set);
  regNum(() => skyUniforms.uSunStrength.value, (v) => { skyUniforms.uSunStrength.value = v; });
  regNum(() => skyUniforms.uCloudCoverage.value, (v) => { skyUniforms.uCloudCoverage.value = v; });
  regNum(() => skyUniforms.uStarStrength.value, (v) => { skyUniforms.uStarStrength.value = v; });
  regNum(() => mistMat.opacity, (v) => { mistMat.opacity = v; });
  regNum(() => delineatorMat.emissiveIntensity, (v) => { delineatorMat.emissiveIntensity = v; });
  regNum(() => weatherUniforms.uRainAmount.value, (v) => { weatherUniforms.uRainAmount.value = v; });
  regNum(() => weatherUniforms.uWetAmount.value, (v) => { weatherUniforms.uWetAmount.value = v; });
  regNum(() => keyLight.intensity, (v) => { keyLight.intensity = v; });
  regNum(() => hemiLight.intensity, (v) => { hemiLight.intensity = v; });
  regNum(() => displayedExposure, setDisplayedExposure);
  regNum(() => displayedEnvBase, setDisplayedEnvBase);
  atmosphere.registerTwilightWarm(skyUniforms.uSunColor.value, { r: 1, g: 0.3, b: 0.06 }, 0.45);
  atmosphere.registerTwilightWarm(keyLight.color, { r: 1, g: 0.34, b: 0.08 }, 0.4);
  let atmosphereReady = false;
  let transitionWarm = false;

  const envBaseFor = (theme: StudioTheme): number =>
    theme.id === 'daylight'
      ? currentWeather === 'rain' ? 0.6 : currentWeather === 'snow' ? 0.9 : isMist ? 0.95 : 1.18
      : theme.envIntensity * (currentWeather === 'rain' ? 0.7 : currentWeather === 'snow' ? 1.25 : 1.0);

  const syncAtmosphere = (targetScene: THREE.Scene, renderer?: THREE.WebGLRenderer) => {
    const isNight = currentThemeId === 'midnight';
    const isSunset = currentThemeId === 'dark';
    const isRain = currentWeather === 'rain';
    const isSnow = currentWeather === 'snow';
    if (currentTheme) {
      const fogCol = isSnow
        ? isNight ? '#141d29' : isSunset ? '#3d4756' : '#c3ccd4'
        : isRain || isMist
          ? isNight ? '#0a1018' : isSunset ? '#4a4a52' : isMist ? '#b9c4c2' : '#8d99a6'
          : currentTheme.fogHex;
      bgColor.set(isRain || isSnow || isMist ? fogCol : currentTheme.bgHex);
      targetScene.background = bgColor;
      fogObj.color.set(fogCol);
      fogObj.near = isSnow ? 130 : isRain ? 150 : isMist && !isNight ? 80 : currentThemeId === 'daylight' ? 260 : 220;
      fogObj.far = isSnow ? 750 : isRain ? 900 : isMist && !isNight ? 700 : currentThemeId === 'daylight' ? 1500 : 1200;
      targetScene.fog = fogObj;
    }
    if (currentThemeId === 'daylight') {
      skyUniforms.uZenith.value.set(isSnow ? '#71808f' : isRain ? '#3d4a58' : isMist ? '#5d7d99' : '#2a5680');
      skyUniforms.uMidSky.value.set(isSnow ? '#9fb0bd' : isRain ? '#5f6c79' : isMist ? '#93a9b8' : '#7ba3c4');
      skyUniforms.uHorizon.value.set(isSnow ? '#dde4e8' : isRain ? '#939ea9' : isMist ? '#c8d2cc' : '#f2dfba');
      skyUniforms.uGround.value.set(isSnow ? '#c9d2d9' : '#4d5a48');
      skyUniforms.uCloudLit.value.set(isSnow ? '#eef1f3' : isRain ? '#9fa9b3' : '#fff6e6');
      skyUniforms.uCloudShade.value.set(isSnow ? '#8494a3' : isRain ? '#49535e' : '#7c93b2');
      skyUniforms.uSunColor.value.set(isSnow ? '#dfe9f2' : isMist ? '#e8e2d2' : '#ffcf8f');
      skyUniforms.uSunStrength.value = isSnow ? 0.04 : isRain ? 0.05 : isMist ? 0.32 : 0.98;
      skyUniforms.uCloudCoverage.value = isSnow ? 0.97 : isRain ? 0.96 : isMist ? 0.74 : 0.42;
      skyUniforms.uStarStrength.value = 0;
    } else if (isSunset) {
      skyUniforms.uZenith.value.set(isSnow ? '#232f42' : isRain ? '#1e2532' : '#142442');
      skyUniforms.uMidSky.value.set(isSnow ? '#3c4c61' : isRain ? '#384152' : '#465b80');
      skyUniforms.uHorizon.value.set(isSnow ? '#7d8b9a' : isRain ? '#696468' : '#d98d59');
      skyUniforms.uGround.value.set(isSnow ? '#39434e' : '#2c332a');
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
      skyUniforms.uGround.value.set(isSnow ? '#1b2632' : '#0a0f0c');
      skyUniforms.uCloudLit.value.set(isSnow ? '#2c405a' : isRain ? '#202b3e' : '#2b3b57');
      skyUniforms.uCloudShade.value.set(isSnow ? '#0d1622' : '#080d18');
      skyUniforms.uSunColor.value.set('#6888b8');
      skyUniforms.uSunStrength.value = isSnow ? 0 : isRain ? 0.05 : 0.16;
      skyUniforms.uCloudCoverage.value = isSnow ? 0.95 : isRain ? 0.88 : 0.44;
      skyUniforms.uStarStrength.value = isRain || isSnow ? 0 : 0.85;
    }
    mistMat.opacity = isNight ? (isMist ? 0.24 : 0.08) : isRain ? 0.42 : isSnow ? 0.3 : isMist ? 0.5 : 0.16;
    mistMat.color.set(isNight ? '#5a6a78' : isSunset ? '#c9a98e' : '#e8eef0');
    delineatorMat.emissiveIntensity = isNight ? 2.4 : isSunset ? 1.1 : 0.08;
    weatherUniforms.uRainAmount.value = isRain ? 1 : 0;
    weatherUniforms.uWetAmount.value = isRain ? 1 : isMist ? 0.85 : 0;
    mountainMat.color.set(isSnow ? '#aebac2' : isNight ? '#141e26' : isSunset ? '#7a7f8c' : isMist ? '#9db3b5' : '#8fa3a8');
    if (currentTheme) {
      keyLight.color.set(isNight ? '#8aa8d8' : isSnow ? '#d9e6f2' : isRain ? '#c8d6e6' : isMist ? '#e6e0cc' : '#ffd9a0');
      // Source recipe: sun far stronger than the Grid theme, exposure
      // contained below it so highlights roll off instead of clipping.
      keyLight.intensity = isNight
        ? Math.max(0.45, currentTheme.keyIntensity * 0.72)
        : currentTheme.keyIntensity * (isSnow ? 0.6 : isRain ? 0.45 : isMist ? 0.95 : 1.38);
      hemiLight.color.set(isNight ? '#3d587e' : isSnow ? '#b4c6d4' : isRain ? '#788a9e' : currentTheme.fillColor);
      hemiLight.groundColor.set(isSnow ? (isNight ? '#333e49' : '#e2e8ec') : isNight ? '#22261f' : '#44503c');
      hemiLight.intensity = isSnow ? (isNight ? 0.66 : 0.88) : isNight ? 0.58 : isSunset ? 0.54 : isRain ? 0.52 : 0.62;
      hemiLight.intensity += (isNight ? 0.3 : currentTheme.rimIntensity * (isRain ? 0.5 : isSnow ? 0.55 : 0.68)) * 0.55;
      if (renderer) {
        lastRenderer = renderer;
        setDisplayedExposure(
          currentTheme.exposure *
            (isNight ? (isSnow ? 1.16 : 1.1) : isSnow ? 0.92 : isRain ? 0.88 : isMist ? 0.94 : 0.86)
        );
      }
      setDisplayedEnvBase(envBaseFor(currentTheme));
    }
    keyLight.castShadow = !isSoftwareGl && shadowsAllowed;
  };

  // --- Chunking / culling for the immediate set ---
  const chunkAndRegister = (root: THREE.Object3D, cellSizeM = 220) => {
    const registry = chunkInstancedMeshes(root, cellSizeM, 24);
    for (const entry of registry) {
      disposables.push(entry.object as THREE.InstancedMesh);
      cullRegistry.push(entry);
    }
  };
  chunkAndRegister(group);
  freezeStaticSubtree(group);

  // --- Async CC0 asset swap (failure-tolerant) ---
  let envRenderTarget: THREE.WebGLRenderTarget | null = null;
  let skyTexture: THREE.Texture | null = null;
  const applySkyEnv = () => {
    if (disposed || !skyTexture || !lastRenderer) return;
    try {
      const pmrem = new THREE.PMREMGenerator(lastRenderer);
      const rt = pmrem.fromEquirectangular(skyTexture);
      pmrem.dispose();
      if (envRenderTarget) envRenderTarget.dispose();
      envRenderTarget = rt;
      scene.environment = rt.texture;
      scene.environmentIntensity = displayedEnvBase * envQualityFactor;
    } catch {
      // PMREM failure keeps the controller's Lago env — never fatal.
    }
  };

  let treesSwapped = false;
  let loadAttempt = 0;
  const loadAssets = async (): Promise<void> => {
    const fetchJson = async <T,>(name: string): Promise<T> =>
      cachedForestAsset(`json:${name}`, async () => {
        const res = await fetch(FOREST_ASSET_BASE + name);
        if (!res.ok) throw new Error(`${name} ${res.status}`);
        return (await res.json()) as T;
      });
    const fetchBin = async (name: string): Promise<ArrayBuffer> =>
      cachedForestAsset(`bin:${name}`, () =>
        fetchBinaryAsset(FOREST_ASSET_BASE + name)
      );
    let resolveName = (name: string) => name;
    const loadTex = async (name: string, srgb: boolean): Promise<THREE.Texture> => {
      const tex = await cachedForestAsset(
        `tex:${resolveName(name)}`,
        () => loadBinaryTexture(FOREST_ASSET_BASE + resolveName(name))
      );
      // Model/twig UVs follow the glTF convention (origin top-left).
      tex.flipY = false;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = Math.min(8, Math.max(1, maxAniso));
      tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      // Cached module-wide: not a rig disposable (see cache above).
      return tex;
    };
    try {
      // manifest.json (when present) tells us the models.bin split parts
      // and texture dedup aliases; without it we fall back to plain
      // basenames so a partial asset drop still loads.
      interface ForestManifest {
        dedup?: Record<string, string>;
        models_bin?: { parts?: string[] };
      }
      const manifest = await fetchJson<ForestManifest>('manifest.json').catch(() => null);
      if (disposed) return;
      const dedup = manifest?.dedup ?? {};
      resolveName = (name: string) => dedup[name] ?? name;
      const parts = manifest?.models_bin?.parts?.length
        ? manifest.models_bin.parts
        : ['models.bin'];
      const [models, twigs, partBuffers, twigsBin] = await Promise.all([
        fetchJson<ForestModelsJson>('models.json'),
        fetchJson<ForestTwigsJson>('twigs.json'),
        Promise.all(parts.map((part) => fetchBin(part))),
        fetchBin('twigs.bin'),
      ]);
      const modelsBin = (() => {
        const total = partBuffers.reduce((sum, b) => sum + b.byteLength, 0);
        const joined = new Uint8Array(total);
        let offset = 0;
        for (const buf of partBuffers) {
          joined.set(new Uint8Array(buf), offset);
          offset += buf.byteLength;
        }
        return joined.buffer;
      })();
      if (disposed) return;
      // Phase 1 (trees only): the duplicated source fir/pine swap in
      // as soon as THESE arrive; ground/sky/cover textures load in
      // phase 2 and can never delay or block the real trees.
      const texNames: Array<[string, boolean]> = [
        ['fir_tree_01_bark_c.webp', true], ['fir_tree_01_bark_n.webp', false],
        ['fir_tree_01_trunk_a_c.webp', true], ['fir_tree_01_trunk_a_n.webp', false],
        ['pine_tree_01_bark_c.webp', true], ['pine_tree_01_bark_n.webp', false],
        ['pine_tree_01_trunk_b_c.webp', true], ['pine_tree_01_trunk_b_n.webp', false],
        ['fir_c.webp', true], ['pine_c.webp', true],
      ];
      const restTexNames: Array<[string, boolean]> = [
        ['grass_medium_01_c.webp', true], ['fern_02_c.webp', true],
        ['shrub_02_c.webp', true], ['boulder_01_c.webp', true],
        ['boulder_01_n.webp', false], ['g2_c.webp', true], ['g2_n.webp', false],
        ['g0_c.webp', true], ['g1_c.webp', true], ['g7_c.webp', true],
        [isMist ? 'sky_kloofendal_48d_partly_cloudy_puresky.webp' : 'sky_evening_road_01_puresky.webp', true],
      ];
      const texMap = new Map<string, THREE.Texture>();
      await Promise.all(texNames.map(async ([name, srgb]) => {
        texMap.set(name, await loadTex(name, srgb));
      }));
      if (disposed) return;

      const cc0 = new THREE.Group();
      cc0.name = 'Forest_CC0_Vegetation';
      const segMaterial = (segName: string): THREE.MeshStandardMaterial => {
        const table: Record<string, [string, string | null]> = {
          fir_tree_01_bark: ['fir_tree_01_bark_c.webp', 'fir_tree_01_bark_n.webp'],
          fir_tree_01_trunk_a: ['fir_tree_01_trunk_a_c.webp', 'fir_tree_01_trunk_a_n.webp'],
          fir_tree_01_dead_branches: ['fir_tree_01_bark_c.webp', 'fir_tree_01_bark_n.webp'],
          pine_tree_01_bark: ['pine_tree_01_bark_c.webp', 'pine_tree_01_bark_n.webp'],
          pine_tree_01_trunk_b: ['pine_tree_01_trunk_b_c.webp', 'pine_tree_01_trunk_b_n.webp'],
          pine_tree_01_trunk_a: ['pine_tree_01_bark_c.webp', 'pine_tree_01_bark_n.webp'],
          pine_tree_01_dead_branches: ['pine_tree_01_bark_c.webp', 'pine_tree_01_bark_n.webp'],
          grass_medium_01: ['grass_medium_01_c.webp', null],
          fern_02: ['fern_02_c.webp', null],
          shrub_02: ['shrub_02_c.webp', null],
          boulder_01: ['boulder_01_c.webp', 'boulder_01_n.webp'],
        };
        const [mapName, normalName] = table[segName] ?? ['boulder_01_c.webp', null];
        const alpha = segName === 'grass_medium_01' || segName === 'fern_02' || segName === 'shrub_02';
        const mat = new THREE.MeshStandardMaterial({
          map: texMap.get(mapName) ?? null,
          normalMap: normalName ? texMap.get(normalName) ?? null : null,
          roughness: 0.92,
          metalness: 0,
          envMapIntensity: 0.32,
          alphaTest: alpha ? 0.42 : 0,
          side: alpha ? THREE.DoubleSide : THREE.FrontSide,
        });
        disposables.push(mat);
        return mat;
      };
      const addModelInstances = (
        modelKey: string,
        spotsIn: Placement[],
        opts: { cast?: boolean; receive?: boolean; scaleMul?: number; trunkOnly?: boolean } = {}
      ) => {
        const spots = opts.scaleMul
          ? spotsIn.map((p) => ({ ...p, scale: p.scale * opts.scaleMul! }))
          : spotsIn;
        const lods = models[modelKey];
        if (!lods || spots.length === 0) return;
        const lod = lods[Math.min(1, lods.length - 1)]; // LOD1: playable tris
        for (const seg of lod) {
          // Far LOD keeps the real trunk segment; bark/dead-branch
          // wood is hidden under the twig cards at that distance.
          if (opts.trunkOnly && !/_trunk_[ab]$/.test(seg.m)) continue;
          const geo = decodeForestModelSegment(modelsBin, seg);
          const mesh = fillInstanced(geo, segMaterial(seg.m), spots, opts);
          cc0.add(mesh);
          disposables.push(geo, mesh);
        }
      };

      // Duplicated source trees only: four fir/pine variants split
      // across near (full trunk + dense cards) and far (same trees,
      // trunk + fewer, larger cards) placements. Per-instance yaw /
      // scale / yScale / tint variation hides the cloning. Software
      // GL keeps every other instance (same look, half vertex load).
      const thin = (spots: Placement[]) =>
        isSoftwareGl ? spots.filter((_, i) => i % 2 === 0) : spots;
      const variantKeys = ['fir_tree_01_a', 'pine_tree_01_b', 'fir_tree_01_b', 'pine_tree_01_a'];
      const twigTexFor = (key: string) => (key.startsWith('fir') ? 'fir_c.webp' : 'pine_c.webp');
      const addDuplicatedTrees = (
        spotsAll: Placement[],
        cards: number,
        cardScale: number,
        opts: { cast?: boolean; trunkOnly?: boolean }
      ) => {
        variantKeys.forEach((key, vi) => {
          const spots = thin(spotsAll.filter((_, i) => i % variantKeys.length === vi));
          if (spots.length === 0) return;
          addModelInstances(key, spots, opts);
          const geo = buildForestTwigGeometry(twigsBin, twigs, key, cards, cardScale);
          if (!geo) return;
          const mat = new THREE.MeshStandardMaterial({
            map: texMap.get(twigTexFor(key)) ?? null,
            roughness: 0.9, metalness: 0, envMapIntensity: 0.3,
            alphaTest: 0.38, side: THREE.DoubleSide,
          });
          disposables.push(mat);
          const mesh = fillInstanced(geo, mat, spots, { cast: opts.cast });
          mesh.name = `Forest_SourceTree_${key}_${cards}`;
          cc0.add(mesh);
          disposables.push(geo, mesh);
        });
      };
      addDuplicatedTrees(nearTrees, NEAR_TWIG_CARDS, 1.8, { cast: true });
      addDuplicatedTrees(farTrees, FAR_TWIG_CARDS, 2.35, { trunkOnly: true });

      if (disposed) return;
      // Swap: procedural set out, real duplicated source trees in
      // (same placements), at first load — no map change needed.
      fallbackGroup.visible = false;
      group.add(cc0);
      chunkAndRegister(cc0, 220);
      freezeStaticSubtree(cc0);
      treesSwapped = true;
      // Phase 2: ground-cover models + ground/sky textures.
      await Promise.all(restTexNames.map(async ([name, srgb]) => {
        texMap.set(name, await loadTex(name, srgb));
      }));
      if (disposed) return;
      addModelInstances('grass_medium_01_tall_a', thin(grassSpots), { scaleMul: 2.4 });
      addModelInstances('fern_02_a', thin(fernSpots), { scaleMul: 2.6 });
      addModelInstances('shrub_02_a', thin(shrubSpots), { cast: true });
      addModelInstances('boulder_01', thin(rockSpots), { cast: true, receive: true, scaleMul: 1.5 });
      // Real ground textures, blended in the terrain shader
      // (grass/litter/moss/dirt, two scales anti-tiling).
      const groundNormal = texMap.get('g2_n.webp');
      if (groundNormal) {
        terrainMat.normalMap = groundNormal;
        terrainMat.normalScale.set(0.3, 0.3);
      }
      const gt = (name: string) => texMap.get(name);
      if (gt('g2_c.webp') && gt('g0_c.webp') && gt('g1_c.webp') && gt('g7_c.webp')) {
        groundUniforms.uTexGrass.value = gt('g2_c.webp')!;
        groundUniforms.uTexLitter.value = gt('g0_c.webp')!;
        groundUniforms.uTexMoss.value = gt('g1_c.webp')!;
        groundUniforms.uTexDirt.value = gt('g7_c.webp')!;
        groundUniforms.uGroundMix.value = 1;
      }
      terrainMat.needsUpdate = true;
      // Sky equirect -> PMREM reflections (car paint picks up the sky).
      const skyName = isMist
        ? 'sky_kloofendal_48d_partly_cloudy_puresky.webp'
        : 'sky_evening_road_01_puresky.webp';
      skyTexture = texMap.get(skyName) ?? null;
      if (skyTexture) {
        skyTexture.mapping = THREE.EquirectangularReflectionMapping;
        applySkyEnv();
      }
      // Re-apply memorized weather/theme targets to the new materials
      // (shared uniforms already carry them; this refreshes env base).
      if (currentTheme) setDisplayedEnvBase(envBaseFor(currentTheme));
    } catch (err) {
      // Never silent (Hugo saw only low-poly trees with no clue why):
      // log, and retry the tree swap a few times with backoff. The
      // low-poly pines stay hidden either way.
      console.warn('[forest] asset load failed', err);
      if (!treesSwapped && !disposed && loadAttempt < 3) {
        loadAttempt++;
        assetsLoading = true;
        setTimeout(() => {
          if (!disposed) void loadAssets();
        }, 700 * loadAttempt);
        return;
      }
    } finally {
      if (treesSwapped || loadAttempt >= 3 || disposed) assetsLoading = false;
    }
  };
  if (assetsLoading) void loadAssets();

  return {
    group,
    applyTheme(theme: StudioTheme, targetScene: THREE.Scene, renderer: THREE.WebGLRenderer) {
      const wasDaylight = currentThemeId === 'daylight';
      currentTheme = theme;
      currentThemeId = theme.id;
      lastRenderer = renderer;
      // Controller swaps scene.environment before applyTheme; restore
      // the forest sky PMREM when it has loaded.
      if (envRenderTarget) targetScene.environment = envRenderTarget.texture;
      else if (skyTexture) applySkyEnv();
      if (!atmosphereReady) {
        atmosphereReady = true;
        syncAtmosphere(targetScene, renderer);
        return;
      }
      const warm = wasDaylight !== (theme.id === 'daylight') || (atmosphere.active && transitionWarm);
      transitionWarm = warm;
      atmosphere.begin(() => syncAtmosphere(targetScene, renderer), ATMOSPHERE_TRANSITION_SEC, { twilightWarm: warm });
    },
    // Loading keeps the render loop alive so the CC0 swap appears
    // without waiting for the next input.
    atmosphereActive: () => atmosphere.active || assetsLoading,
    setEnvironmentQualityFactor: (factor: number) => {
      envQualityFactor = factor;
      scene.environmentIntensity = displayedEnvBase * factor;
    },
    environmentIntensityBase: (theme: StudioTheme) => envBaseFor(theme),
    setSnowAmount(amount: number) {
      weatherUniforms.uSnowAmount.value = clamp(amount, 0, 1);
    },
    setWeather(weather: WeatherId) {
      currentWeather = weather;
      if (!atmosphereReady) {
        syncAtmosphere(scene, lastRenderer ?? undefined);
        return;
      }
      const warm = atmosphere.active && transitionWarm;
      transitionWarm = warm;
      atmosphere.begin(() => syncAtmosphere(scene, lastRenderer ?? undefined), ATMOSPHERE_TRANSITION_SEC, { twilightWarm: warm });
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
      atmosphere.step(dt);
      skyUniforms.uTime.value += dt;
    },
    updateCarShadow(x: number, z: number, crushScaleZ: number, liftRatio: number, yawRad = 0) {
      placeShadow(primaryShadow, true, x, z, crushScaleZ, liftRatio, yawRad);
      const groundY = forestGroundHeightAt(x, z);
      skyDome.position.set(x, groundY, z);
      const texelWorld = 68 / Math.max(512, keyLight.shadow.mapSize.width);
      const snapX = Math.round(x / texelWorld) * texelWorld;
      const snapZ = Math.round(z / texelWorld) * texelWorld;
      if (snapX !== lastSnapX || snapZ !== lastSnapZ || Math.abs(groundY - lastSnapY) > 0.75) {
        lastSnapX = snapX;
        lastSnapZ = snapZ;
        lastSnapY = groundY;
        keyLight.target.position.set(snapX, groundY + 0.5, snapZ);
        keyLight.position.set(snapX + keyLightOffset.x, groundY + keyLightOffset.y, snapZ + keyLightOffset.z);
        keyLight.target.updateMatrixWorld();
      }
      // Fog-distance culling for chunked vegetation (checked on move).
      if (Math.hypot(x - lastCullX, z - lastCullZ) > 24) {
        lastCullX = x;
        lastCullZ = z;
        updateCullRegistry(cullRegistry, x, z, isMist ? 560 : 780);
      }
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
        wm.position.set(w.x * scaleX, 0.08, w.z * scaleZ);
        wm.rotation.y = w.yaw;
        const rScale = clamp(w.radius / 0.34, 0.85, 1.38);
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
    updateOffsetLowTrolley(_trolley: OffsetLowTrolleyState | null) {},
    updateSideLowTrolley(_trolley: MdbTrolleyState | null) {},
    updateOffsetLowWall(_wall: OffsetLowWallState | null) {},
    dispose() {
      disposed = true;
      abort.abort();
      scene.remove(group);
      scene.remove(keyLight, keyLight.target, hemiLight);
      if (envRenderTarget) envRenderTarget.dispose();
      for (const d of disposables) d.dispose();
    },
  };
}
