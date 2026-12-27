import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import type { GraphicsQualityId } from './carConfig';

/**
 * Modular, self-contained 12-effect photorealistic rendering suite for Flexweb
 * (Three.js / WebGL, ZERO external textures downloaded).
 *
 * Stages:
 *  1. Surfaces : proceduralNoise, normalMapping, roughnessMaps
 *  2. Lumière  : softDirectionalShadows, ambientOcclusion, fresnelRimLight, subsurfaceScattering
 *  3. Eau      : planarReflection, waterCaustics
 *  4. Air/lens : volumetricFogSunShafts, emissiveBloom, acesToneMapping
 */
export type RealisticEffectId =
  | 'proceduralNoise'
  | 'normalMapping'
  | 'roughnessMaps'
  | 'softDirectionalShadows'
  | 'ambientOcclusion'
  | 'fresnelRimLight'
  | 'subsurfaceScattering'
  | 'planarReflection'
  | 'waterCaustics'
  | 'volumetricFogSunShafts'
  | 'emissiveBloom'
  | 'acesToneMapping';

export type RealisticEffectStage = 'surfaces' | 'lighting' | 'water' | 'atmosphere';

export type RealisticEffectCost = 'low' | 'medium' | 'high';

export type RealisticGraphicsConfig = Record<RealisticEffectId, boolean>;

export interface RealisticEffectMeta {
  id: RealisticEffectId;
  label: string;
  stage: RealisticEffectStage;
  cost: RealisticEffectCost;
  /** 1 = disable first on slow devices, 12 = keep enabled longest. */
  disablePriority: number;
}

export const REALISTIC_EFFECT_STAGES: ReadonlyArray<{
  id: RealisticEffectStage;
  label: string;
}> = [
  { id: 'surfaces', label: '1. Surfaces' },
  { id: 'lighting', label: '2. Lumière' },
  { id: 'water', label: '3. Eau' },
  { id: 'atmosphere', label: '4. Air & Objectif' },
];

export const REALISTIC_EFFECTS: readonly RealisticEffectMeta[] = [
  // 1. Surfaces
  {
    id: 'proceduralNoise',
    label: 'Procedural Noise',
    stage: 'surfaces',
    cost: 'low',
    disablePriority: 10,
  },
  {
    id: 'normalMapping',
    label: 'Normal Mapping',
    stage: 'surfaces',
    cost: 'low',
    disablePriority: 8,
  },
  {
    id: 'roughnessMaps',
    label: 'Roughness Maps',
    stage: 'surfaces',
    cost: 'low',
    disablePriority: 9,
  },
  // 2. Lumière
  {
    id: 'softDirectionalShadows',
    label: 'Soft Directional Shadows',
    stage: 'lighting',
    cost: 'high',
    disablePriority: 4,
  },
  {
    id: 'ambientOcclusion',
    label: 'Ambient Occlusion (AO)',
    stage: 'lighting',
    cost: 'medium',
    disablePriority: 5,
  },
  {
    id: 'fresnelRimLight',
    label: 'Fresnel Rim Light',
    stage: 'lighting',
    cost: 'low',
    disablePriority: 11,
  },
  {
    id: 'subsurfaceScattering',
    label: 'Subsurface Scattering (SSS)',
    stage: 'lighting',
    cost: 'medium',
    disablePriority: 7,
  },
  // 3. Eau
  {
    id: 'planarReflection',
    label: 'Planar Reflection',
    stage: 'water',
    cost: 'high',
    disablePriority: 1,
  },
  {
    id: 'waterCaustics',
    label: 'Water Caustics',
    stage: 'water',
    cost: 'medium',
    disablePriority: 6,
  },
  // 4. Air & Objectif
  {
    id: 'volumetricFogSunShafts',
    label: 'Volumetric Fog & Sun Shafts',
    stage: 'atmosphere',
    cost: 'high',
    disablePriority: 2,
  },
  {
    id: 'emissiveBloom',
    label: 'Emissive Bloom',
    stage: 'atmosphere',
    cost: 'high',
    disablePriority: 3,
  },
  {
    id: 'acesToneMapping',
    label: 'ACES Filmic Tone Mapping',
    stage: 'atmosphere',
    cost: 'low',
    disablePriority: 12,
  },
];

/** Ordered from heaviest (disable first on slow devices) to cheapest (keep last). */
export const PERFORMANCE_DISABLE_ORDER: readonly RealisticEffectId[] = [
  'planarReflection',
  'volumetricFogSunShafts',
  'emissiveBloom',
  'softDirectionalShadows',
  'ambientOcclusion',
  'waterCaustics',
  'subsurfaceScattering',
  'normalMapping',
  'roughnessMaps',
  'proceduralNoise',
  'fresnelRimLight',
  'acesToneMapping',
];

export const DEFAULT_REALISTIC_GRAPHICS: RealisticGraphicsConfig = {
  proceduralNoise: true,
  normalMapping: true,
  roughnessMaps: true,
  softDirectionalShadows: true,
  ambientOcclusion: true,
  fresnelRimLight: true,
  subsurfaceScattering: true,
  // Heaviest double-render / full-screen passes stay OFF by default to keep 60+ FPS.
  // Users on strong GPUs can toggle them ON individually in Settings.
  planarReflection: false,
  waterCaustics: true,
  volumetricFogSunShafts: false,
  emissiveBloom: true,
  acesToneMapping: true,
};

export function normalizeRealisticGraphics(
  partial?: Partial<RealisticGraphicsConfig> | null
): RealisticGraphicsConfig {
  const out: RealisticGraphicsConfig = { ...DEFAULT_REALISTIC_GRAPHICS };
  if (!partial || typeof partial !== 'object') return out;
  for (const fx of REALISTIC_EFFECTS) {
    const val = partial[fx.id];
    if (typeof val === 'boolean') {
      out[fx.id] = val;
    }
  }
  return out;
}

export function getPresetRealisticGraphics(
  quality: GraphicsQualityId,
  isSoftwareGl = false
): RealisticGraphicsConfig {
  const cfg: RealisticGraphicsConfig = { ...DEFAULT_REALISTIC_GRAPHICS };
  if (quality === 'ultra') {
    cfg.planarReflection = true;
    cfg.volumetricFogSunShafts = true;
  } else if (quality === 'low') {
    for (let i = 0; i < 6; i++) {
      cfg[PERFORMANCE_DISABLE_ORDER[i]] = false;
    }
  } else if (quality === 'medium') {
    for (let i = 0; i < 3; i++) {
      cfg[PERFORMANCE_DISABLE_ORDER[i]] = false;
    }
  }
  if (isSoftwareGl) {
    cfg.planarReflection = false;
    cfg.volumetricFogSunShafts = false;
    cfg.emissiveBloom = false;
    cfg.softDirectionalShadows = false;
  }
  return cfg;
}

// ---------------------------------------------------------------------------
// Deterministic periodic 2D noise (pure TypedArray, zero DOM/canvas needed)
// ---------------------------------------------------------------------------

function hash2Periodic(ix: number, iy: number, period: number, seed: number): number {
  const wx = ((ix % period) + period) % period;
  const wy = ((iy % period) + period) % period;
  let n = Math.imul(wx, 374761393) + Math.imul(wy, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function valueNoisePeriodic(
  u: number,
  v: number,
  period: number,
  seed: number
): number {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = fade(x - ix);
  const fy = fade(y - iy);
  const v00 = hash2Periodic(ix, iy, period, seed);
  const v10 = hash2Periodic(ix + 1, iy, period, seed);
  const v01 = hash2Periodic(ix, iy + 1, period, seed);
  const v11 = hash2Periodic(ix + 1, iy + 1, period, seed);
  const nx0 = v00 + (v10 - v00) * fx;
  const nx1 = v01 + (v11 - v01) * fx;
  return nx0 + (nx1 - nx0) * fy;
}

function fbmPeriodic(
  u: number,
  v: number,
  basePeriod: number,
  octaves: number,
  seed: number
): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let p = basePeriod;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoisePeriodic(u, v, p, seed + i * 31) * amp;
    norm += amp;
    amp *= 0.5;
    p *= 2;
  }
  return norm > 0 ? sum / norm : 0.5;
}

export interface RealisticTextureBundle {
  /** 256×256 RGBA: R=albedo fBm noise, G=cavity/crevice AO, B=micro-flake speckle, A=255. */
  noiseMap: THREE.DataTexture;
  /** 256×256 tangent-space Sobel normal map (NoColorSpace, seamless). */
  normalMap: THREE.DataTexture;
  /** 256×256 roughness breakup map (NoColorSpace, seamless, [55..238]). */
  roughnessMap: THREE.DataTexture;
  /** 1×1 neutral flat normal [128,128,255,255] for zero-recompile toggle OFF. */
  neutralNormalMap: THREE.DataTexture;
  /** 1×1 neutral white roughness [255,255,255,255] for zero-recompile toggle OFF. */
  neutralRoughnessMap: THREE.DataTexture;
  dispose: () => void;
}

export function createRealisticTextureBundle(anisotropy = 4): RealisticTextureBundle {
  const size = 256;
  const count = size * size;
  const heightField = new Float32Array(count);
  const noiseData = new Uint8Array(count * 4);
  const roughData = new Uint8Array(count * 4);
  const normalData = new Uint8Array(count * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const off = idx * 4;

      const coarse = fbmPeriodic(u, v, 6, 4, 17);
      const mid = fbmPeriodic(u, v, 14, 3, 73);
      const pebble = valueNoisePeriodic(u, v, 48, 193);
      const micro = hash2Periodic(x, y, size, 401);

      const h = coarse * 0.48 + mid * 0.34 + pebble * 0.14 + micro * 0.04;
      heightField[idx] = h;

      // R: multi-octave albedo variation
      const albedoNoise = Math.max(0, Math.min(255, Math.round((coarse * 0.65 + mid * 0.35) * 255)));
      // G: cavity/crevice AO (low valleys darken slightly)
      const cavity = Math.max(0.45, Math.min(1.0, 0.55 + (h - 0.15) * 0.85));
      const cavityByte = Math.max(0, Math.min(255, Math.round(cavity * 255)));
      // B: micro-flake / mineral speckle
      const flakeByte = Math.max(0, Math.min(255, Math.round((pebble * 0.45 + micro * 0.55) * 255)));

      noiseData[off] = albedoNoise;
      noiseData[off + 1] = cavityByte;
      noiseData[off + 2] = flakeByte;
      noiseData[off + 3] = 255;

      // Roughness breakup in [55..238]
      const rNorm = Math.max(0, Math.min(1, 0.22 + (1.0 - coarse) * 0.42 + mid * 0.22 + pebble * 0.14));
      const rByte = Math.max(55, Math.min(238, Math.round(55 + rNorm * 183)));
      roughData[off] = rByte;
      roughData[off + 1] = rByte;
      roughData[off + 2] = rByte;
      roughData[off + 3] = 255;
    }
  }

  // Sobel gradient normal map (periodic wrapping)
  const strength = 3.2;
  const sampleH = (x: number, y: number): number => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return heightField[wy * size + wx];
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = sampleH(x - 1, y - 1);
      const t = sampleH(x, y - 1);
      const tr = sampleH(x + 1, y - 1);
      const l = sampleH(x - 1, y);
      const r = sampleH(x + 1, y);
      const bl = sampleH(x - 1, y + 1);
      const b = sampleH(x, y + 1);
      const br = sampleH(x + 1, y + 1);

      const dx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const dy = (bl + 2 * b + br) - (tl + 2 * t + tr);
      let nx = -dx * strength;
      let ny = -dy * strength;
      let nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const off = (y * size + x) * 4;
      normalData[off] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
      normalData[off + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
      normalData[off + 2] = Math.max(0, Math.min(255, Math.round((nz * 0.5 + 0.5) * 255)));
      normalData[off + 3] = 255;
    }
  }

  const configureTiled = (tex: THREE.DataTexture, isLinear: boolean): THREE.DataTexture => {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = Math.max(1, anisotropy);
    tex.colorSpace = isLinear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  const noiseMap = configureTiled(
    new THREE.DataTexture(noiseData, size, size, THREE.RGBAFormat),
    true
  );
  noiseMap.name = 'Realistic.noiseMap';

  const normalMap = configureTiled(
    new THREE.DataTexture(normalData, size, size, THREE.RGBAFormat),
    true
  );
  normalMap.name = 'Realistic.normalMap';

  const roughnessMap = configureTiled(
    new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat),
    true
  );
  roughnessMap.name = 'Realistic.roughnessMap';

  const neutralNormalMap = new THREE.DataTexture(
    new Uint8Array([128, 128, 255, 255]),
    1,
    1,
    THREE.RGBAFormat
  );
  neutralNormalMap.colorSpace = THREE.NoColorSpace;
  neutralNormalMap.magFilter = THREE.NearestFilter;
  neutralNormalMap.minFilter = THREE.NearestFilter;
  neutralNormalMap.needsUpdate = true;
  neutralNormalMap.name = 'Realistic.neutralNormalMap';

  const neutralRoughnessMap = new THREE.DataTexture(
    new Uint8Array([255, 255, 255, 255]),
    1,
    1,
    THREE.RGBAFormat
  );
  neutralRoughnessMap.colorSpace = THREE.NoColorSpace;
  neutralRoughnessMap.magFilter = THREE.NearestFilter;
  neutralRoughnessMap.minFilter = THREE.NearestFilter;
  neutralRoughnessMap.needsUpdate = true;
  neutralRoughnessMap.name = 'Realistic.neutralRoughnessMap';

  return {
    noiseMap,
    normalMap,
    roughnessMap,
    neutralNormalMap,
    neutralRoughnessMap,
    dispose: () => {
      noiseMap.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      neutralNormalMap.dispose();
      neutralRoughnessMap.dispose();
    },
  };
}

// ---------------------------------------------------------------------------
// Shared uniforms + live synchronization
// ---------------------------------------------------------------------------

export interface RealisticSharedUniforms {
  uProcNoiseStrength: { value: number };
  uNormalStrength: { value: number };
  uRoughnessMapStrength: { value: number };
  uAoStrength: { value: number };
  uFresnelRimStrength: { value: number };
  uSssStrength: { value: number };
  uCausticsStrength: { value: number };
  uPlanarReflectionStrength: { value: number };
  uTime: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uRimColor: { value: THREE.Color };
  uProcNoiseTex: { value: THREE.DataTexture };
}

export function createRealisticSharedUniforms(
  bundle: RealisticTextureBundle
): RealisticSharedUniforms {
  return {
    uProcNoiseStrength: { value: 1.0 },
    uNormalStrength: { value: 1.0 },
    uRoughnessMapStrength: { value: 1.0 },
    uAoStrength: { value: 1.0 },
    uFresnelRimStrength: { value: 1.0 },
    uSssStrength: { value: 1.0 },
    uCausticsStrength: { value: 1.0 },
    uPlanarReflectionStrength: { value: 1.0 },
    uTime: { value: 0.0 },
    uSunDir: { value: new THREE.Vector3(0.45, 0.55, -0.7).normalize() },
    uRimColor: { value: new THREE.Color('#dbeeff') },
    uProcNoiseTex: { value: bundle.noiseMap },
  };
}

export function syncRealisticUniforms(
  uniforms: RealisticSharedUniforms,
  config: RealisticGraphicsConfig
): void {
  uniforms.uProcNoiseStrength.value = config.proceduralNoise ? 1.0 : 0.0;
  uniforms.uNormalStrength.value = config.normalMapping ? 1.0 : 0.0;
  uniforms.uRoughnessMapStrength.value = config.roughnessMaps ? 1.0 : 0.0;
  uniforms.uAoStrength.value = config.ambientOcclusion ? 1.0 : 0.0;
  uniforms.uFresnelRimStrength.value = config.fresnelRimLight ? 1.0 : 0.0;
  uniforms.uSssStrength.value = config.subsurfaceScattering ? 1.0 : 0.0;
  uniforms.uCausticsStrength.value = config.waterCaustics ? 1.0 : 0.0;
  uniforms.uPlanarReflectionStrength.value = config.planarReflection ? 1.0 : 0.0;
}

// ---------------------------------------------------------------------------
// Composable GLSL patcher for MeshStandardMaterial / MeshPhysicalMaterial
// ---------------------------------------------------------------------------

export interface RealismPatchOptions {
  /** Cache key tag differentiating parameter presets. */
  key: string;
  /** World-space UV frequency for procedural noise sampling. */
  noiseScale?: number;
  /** Relative albedo variation amplitude (e.g. 0.05 car, 0.16 terrain). */
  noiseAmp?: number;
  /** Cavity & hemisphere AO strength multiplier. */
  cavityAmp?: number;
  /** Fresnel grazing rim light intensity. */
  rimAmp?: number;
  /** Fresnel exponent (higher = tighter edge rim). */
  rimPower?: number;
  /** Optional subsurface scattering backlit wrap amplitude. */
  sssAmp?: number;
  /** If defined, projects animated shoreline water caustics below this world Y. */
  causticsBelowY?: number;
}

const patchedMaterials = new WeakSet<THREE.Material>();

export function patchMaterialForRealism(
  mat: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial,
  uniforms: RealisticSharedUniforms,
  options: RealismPatchOptions
): void {
  if (patchedMaterials.has(mat)) return;
  patchedMaterials.add(mat);

  const noiseScale = (options.noiseScale ?? 0.35).toFixed(4);
  const noiseAmp = (options.noiseAmp ?? 0.08).toFixed(4);
  const cavityAmp = (options.cavityAmp ?? 0.22).toFixed(4);
  const rimAmp = (options.rimAmp ?? 0.14).toFixed(4);
  const rimPower = (options.rimPower ?? 3.8).toFixed(3);
  const sssAmp = (options.sssAmp ?? 0.0).toFixed(4);
  const hasCaustics = options.causticsBelowY !== undefined;
  const causticsY = (options.causticsBelowY ?? 0).toFixed(3);

  const prevCompile = mat.onBeforeCompile;
  const prevCacheKey = mat.customProgramCacheKey?.bind(mat);

  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile.call(mat, shader, renderer);

    shader.uniforms.uRealProcNoiseStrength = uniforms.uProcNoiseStrength;
    shader.uniforms.uRealAoStrength = uniforms.uAoStrength;
    shader.uniforms.uRealFresnelRimStrength = uniforms.uFresnelRimStrength;
    shader.uniforms.uRealSssStrength = uniforms.uSssStrength;
    shader.uniforms.uRealCausticsStrength = uniforms.uCausticsStrength;
    shader.uniforms.uRealTime = uniforms.uTime;
    shader.uniforms.uRealSunDir = uniforms.uSunDir;
    shader.uniforms.uRealRimColor = uniforms.uRimColor;
    shader.uniforms.uRealProcNoiseTex = uniforms.uProcNoiseTex;

    // Vertex: pass world position & world normal safely for standard, instanced & JBeam meshes
    if (!shader.vertexShader.includes('varying vec3 vRealWorldPos;')) {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <common>',
        `#include <common>
        varying vec3 vRealWorldPos;
        varying vec3 vRealWorldNormal;`
      );
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec4 realLocalPos = vec4( transformed, 1.0 );
        vec3 realLocalNrm = objectNormal;
        #ifdef USE_INSTANCING
          realLocalPos = instanceMatrix * realLocalPos;
          realLocalNrm = mat3( instanceMatrix ) * realLocalNrm;
        #endif
        vRealWorldPos = ( modelMatrix * realLocalPos ).xyz;
        vRealWorldNormal = normalize( mat3( modelMatrix ) * realLocalNrm );`
      );
    }

    // Fragment declarations
    if (!shader.fragmentShader.includes('uniform sampler2D uRealProcNoiseTex;')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uRealProcNoiseTex;
        uniform float uRealProcNoiseStrength;
        uniform float uRealAoStrength;
        uniform float uRealFresnelRimStrength;
        uniform float uRealSssStrength;
        uniform float uRealCausticsStrength;
        uniform float uRealTime;
        uniform vec3 uRealSunDir;
        uniform vec3 uRealRimColor;
        varying vec3 vRealWorldPos;
        varying vec3 vRealWorldNormal;

        float realCausticWeb( vec2 p, float t ) {
          float a = sin( p.x * 1.9 + t * 1.1 + cos( p.y * 1.7 - t * 0.85 ) );
          float b = cos( p.y * 2.3 - t * 1.35 + sin( p.x * 1.5 + t * 0.72 ) );
          float w = abs( a + b );
          return pow( clamp( 1.0 - w * 0.55, 0.0, 1.0 ), 4.0 );
        }`
      );
    }

    // 1. Procedural Noise + Crevice & Hemisphere AO
    if (shader.fragmentShader.includes('#include <color_fragment>')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec2 realNoiseUv = vRealWorldPos.xz * ${noiseScale} + vRealWorldPos.y * (${noiseScale} * 0.5);
          vec3 realNoiseS = texture2D( uRealProcNoiseTex, realNoiseUv ).rgb;
          float realVar = 1.0 + ( realNoiseS.r - 0.5 ) * ${noiseAmp} * uRealProcNoiseStrength;
          float realHemiAo = clamp( 0.78 + 0.22 * vRealWorldNormal.y, 0.65, 1.0 );
          float realCavity = mix( 1.0, realNoiseS.g * realHemiAo, uRealAoStrength * ${cavityAmp} );
          diffuseColor.rgb *= realVar * realCavity;
        }`
      );
    }

    // 2. Fresnel Rim Light + SSS + Shoreline Water Caustics (in linear HDR)
    if (shader.fragmentShader.includes('#include <opaque_fragment>')) {
      const causticsBlock = hasCaustics
        ? `
          if ( uRealCausticsStrength > 0.01 && vRealWorldPos.y < ${causticsY} ) {
            float realDepth = ${causticsY} - vRealWorldPos.y;
            float realDepthFade = smoothstep( 0.0, 0.22, realDepth ) * ( 1.0 - smoothstep( 0.8, 3.8, realDepth ) );
            float realUp = smoothstep( 0.15, 0.75, vRealWorldNormal.y );
            float c1 = realCausticWeb( vRealWorldPos.xz * 0.85, uRealTime );
            float c2 = realCausticWeb( vRealWorldPos.xz * 1.25 + vec2( 3.1, -1.7 ), -uRealTime * 0.8 );
            float realCaustic = ( c1 * 0.6 + c2 * 0.4 ) * realDepthFade * realUp;
            outgoingLight += vec3( 0.55, 0.88, 0.92 ) * realCaustic * 0.85 * uRealCausticsStrength;
          }`
        : '';

      const sssBlock =
        Number(sssAmp) > 0
          ? `
          if ( uRealSssStrength > 0.01 ) {
            float realWrap = pow( clamp( dot( realV, -realSunV + realN * 0.4 ), 0.0, 1.0 ), 3.0 );
            outgoingLight += diffuseColor.rgb * vec3( 1.0, 0.72, 0.42 ) * realWrap * ${sssAmp} * uRealSssStrength;
          }`
          : '';

      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `{
          vec3 realN = normalize( normal );
          vec3 realV = normalize( vViewPosition );
          vec3 realSunV = normalize( ( viewMatrix * vec4( uRealSunDir, 0.0 ) ).xyz );
          float realNdv = abs( dot( realN, realV ) );
          float realRim = pow( 1.0 - clamp( realNdv, 0.0, 1.0 ), ${rimPower} );
          float realSunGrazing = 0.35 + 0.65 * clamp( dot( realV, -realSunV ) * 0.5 + 0.5, 0.0, 1.0 );
          float realUpBoost = 0.55 + 0.45 * clamp( vRealWorldNormal.y * 0.5 + 0.5, 0.0, 1.0 );
          outgoingLight += uRealRimColor * realRim * realSunGrazing * realUpBoost * ${rimAmp} * uRealFresnelRimStrength;
          ${sssBlock}
          ${causticsBlock}
        }
        #include <opaque_fragment>`
      );
    }
  };

  mat.customProgramCacheKey = () =>
    `${prevCacheKey ? prevCacheKey() : 'std'}-real-${options.key}`;
  mat.needsUpdate = true;
}

// ---------------------------------------------------------------------------
// Volumetric Fog + Screen-Space Sun Shafts (God Rays)
// ---------------------------------------------------------------------------

export interface SunScreenProjection {
  x: number;
  y: number;
  visibility: number;
}

const _projSunPos = new THREE.Vector3();
const _projCamFwd = new THREE.Vector3();

/**
 * Pure helper projecting a distant sun direction into screen UV [0..1]
 * with smooth visibility attenuation when behind camera, off-screen, or at night.
 */
export function computeSunScreenProjection(
  sunDir: THREE.Vector3,
  camera: THREE.Camera,
  daylightFactor: number
): SunScreenProjection {
  if (daylightFactor <= 0.02) {
    return { x: 0.5, y: 0.5, visibility: 0 };
  }
  const len = sunDir.length();
  if (len < 1e-5) {
    return { x: 0.5, y: 0.5, visibility: 0 };
  }
  const nx = sunDir.x / len;
  const ny = sunDir.y / len;
  const nz = sunDir.z / len;

  camera.getWorldDirection(_projCamFwd);
  const facingDot = _projCamFwd.x * nx + _projCamFwd.y * ny + _projCamFwd.z * nz;
  if (facingDot <= 0.05) {
    return { x: 0.5, y: 0.5, visibility: 0 };
  }

  _projSunPos.set(
    camera.position.x + nx * 500,
    camera.position.y + ny * 500,
    camera.position.z + nz * 500
  );
  _projSunPos.project(camera);

  const uvX = _projSunPos.x * 0.5 + 0.5;
  const uvY = _projSunPos.y * 0.5 + 0.5;
  const offDist = Math.max(0, Math.hypot(uvX - 0.5, uvY - 0.5) - 0.45);
  const screenFade = Math.max(0, 1 - offDist * 1.15);
  const facingFade = Math.max(0, Math.min(1, (facingDot - 0.05) / 0.55));
  const visibility = Math.max(0, Math.min(1, facingFade * screenFade * daylightFactor));

  return { x: uvX, y: uvY, visibility };
}

/**
 * Post-processing shader running in linear HDR BEFORE OutputPass:
 *  - 12-tap radial sun shafts (god rays) with hash jitter (zero banding)
 *  - Height-aware horizon volumetric haze
 */
export const VolumetricSunShaftsShader = {
  name: 'VolumetricSunShaftsShader',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uSunScreenPos: { value: new THREE.Vector2(0.5, 0.7) },
    uSunVisibility: { value: 0.0 },
    uSunColor: { value: new THREE.Color('#ffe0a8') },
    uFogColor: { value: new THREE.Color('#bfd0dc') },
    uHazeStrength: { value: 0.065 },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uTime: { value: 0.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uSunScreenPos;
    uniform float uSunVisibility;
    uniform vec3 uSunColor;
    uniform vec3 uFogColor;
    uniform float uHazeStrength;
    uniform vec2 uResolution;
    uniform float uTime;
    varying vec2 vUv;

    float shaftHash( vec2 p ) {
      vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
      p3 += dot( p3, p3.yzx + 33.33 );
      return fract( ( p3.x + p3.y ) * p3.z );
    }

    void main() {
      vec4 baseTex = texture2D( tDiffuse, vUv );
      vec3 col = baseTex.rgb;

      // NaN/Inf guard (ES2-safe)
      if ( !( col.r >= 0.0 ) ) col.r = 0.0;
      if ( !( col.g >= 0.0 ) ) col.g = 0.0;
      if ( !( col.b >= 0.0 ) ) col.b = 0.0;
      col = min( col, vec3( 64.0 ) );

      // Height-aware horizon volumetric haze (subtle atmospheric depth even facing away)
      float hazeBand = smoothstep( 0.72, 0.28, vUv.y ) * smoothstep( 0.0, 0.34, vUv.y );
      float hazeDrift = 0.88 + 0.12 * sin( vUv.x * 5.0 + uTime * 0.18 );
      col += uFogColor * ( hazeBand * hazeDrift * uHazeStrength );

      // 6-tap radially-marched screen-space god rays toward projected sun (2x faster)
      if ( uSunVisibility > 0.01 ) {
        vec2 deltaUv = ( vUv - uSunScreenPos ) * ( 0.85 / 6.0 );
        float jitter = shaftHash( vUv * uResolution + fract( uTime ) * 19.3 );
        vec2 curUv = vUv - deltaUv * jitter;
        float illumDecay = 1.0;
        vec3 shaftAccum = vec3( 0.0 );

        for ( int i = 0; i < 6; i++ ) {
          curUv -= deltaUv;
          vec2 clamped = clamp( curUv, vec2( 0.001 ), vec2( 0.999 ) );
          vec3 s = texture2D( tDiffuse, clamped ).rgb;
          if ( !( s.r >= 0.0 ) ) s.r = 0.0;
          if ( !( s.g >= 0.0 ) ) s.g = 0.0;
          if ( !( s.b >= 0.0 ) ) s.b = 0.0;
          s = min( s, vec3( 12.0 ) );
          float lum = dot( s, vec3( 0.2126, 0.7152, 0.0722 ) );
          float bright = max( lum - 0.80, 0.0 );
          shaftAccum += s * ( bright * 0.52 ) * illumDecay;
          illumDecay *= 0.84;
        }

        // Mie forward-scattering phase boost near sun disc
        float aspect = uResolution.x / max( 1.0, uResolution.y );
        vec2 dSun = ( vUv - uSunScreenPos ) * vec2( aspect, 1.0 );
        float mie = exp( -dot( dSun, dSun ) * 5.0 );
        float rayIntensity = ( 0.055 + 0.095 * mie ) * uSunVisibility;
        col += shaftAccum * uSunColor * rayIntensity;
      }

      gl_FragColor = vec4( col, baseTex.a );
    }
  `,
};

// ---------------------------------------------------------------------------
// Planar Reflective Water (Three.js Reflector + Caustics + Fresnel + Waves)
// ---------------------------------------------------------------------------

export interface PlanarWaterInitialUniforms {
  sunDir: THREE.Vector3;
  sunColor: THREE.Color;
  deepColor: THREE.Color;
  shallowColor: THREE.Color;
  skyColor: THREE.Color;
  fogColor: THREE.Color;
  fogDensity: number;
}

export interface PlanarWaterResult {
  mesh: Reflector;
  uniforms: Record<string, THREE.IUniform>;
  dispose: () => void;
}

export function createPlanarReflectiveWater(
  width: number,
  depth: number,
  initial: PlanarWaterInitialUniforms,
  isSoftwareGl: boolean
): PlanarWaterResult {
  // IMPORTANT: Do NOT call geometry.rotateX(-PI/2) for Reflector!
  // Reflector computes world normal from local +Z, so rotate the mesh itself.
  const geometry = new THREE.PlaneGeometry(width, depth, 1, 1);

  const waterShader = {
    name: 'FlexwebPlanarReflectiveWater',
    uniforms: {
      color: { value: new THREE.Color('#ffffff') },
      tDiffuse: { value: null },
      textureMatrix: { value: new THREE.Matrix4() },
      uTime: { value: 0 },
      uSunDir: { value: initial.sunDir.clone() },
      uSunColor: { value: initial.sunColor.clone() },
      uDeepColor: { value: initial.deepColor.clone() },
      uShallowColor: { value: initial.shallowColor.clone() },
      uSkyColor: { value: initial.skyColor.clone() },
      uFogColor: { value: initial.fogColor.clone() },
      uFogDensity: { value: initial.fogDensity },
      uPlanarReflectionStrength: { value: isSoftwareGl ? 0.0 : 1.0 },
      uCausticsStrength: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      uniform mat4 textureMatrix;
      varying vec4 vReflUv;
      varying vec3 vWorldPos;
      void main() {
        vReflUv = textureMatrix * vec4( position, 1.0 );
        vec4 wp = modelMatrix * vec4( position, 1.0 );
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform float uTime;
      uniform float uFogDensity;
      uniform float uPlanarReflectionStrength;
      uniform float uCausticsStrength;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uDeepColor;
      uniform vec3 uShallowColor;
      uniform vec3 uSkyColor;
      uniform vec3 uFogColor;
      varying vec4 vReflUv;
      varying vec3 vWorldPos;

      float waterCaustic( vec2 p, float t ) {
        float a = sin( p.x * 1.45 + t * 1.05 + cos( p.y * 1.3 - t * 0.78 ) );
        float b = cos( p.y * 1.75 - t * 1.25 + sin( p.x * 1.25 + t * 0.66 ) );
        return pow( clamp( 1.0 - abs( a + b ) * 0.55, 0.0, 1.0 ), 3.8 );
      }

      void main() {
        vec2 p = vWorldPos.xz;
        float w1 = sin( p.x * 0.24 + uTime * 1.15 ) * cos( p.y * 0.21 - uTime * 0.85 );
        float w2 = sin( p.x * 0.58 - p.y * 0.44 + uTime * 1.85 );
        float w3 = cos( p.x * 0.13 + p.y * 0.33 - uTime * 0.60 );
        vec3 N = normalize( vec3( ( w1 + w2 * 0.45 ) * 0.065, 1.0, ( w2 * 0.5 + w3 ) * 0.065 ) );
        vec3 V = normalize( cameraPosition - vWorldPos );
        float fres = pow( 1.0 - max( dot( N, V ), 0.0 ), 3.4 );

        // Base depth blend + animated dual-layer water caustics
        vec3 baseCol = mix( uDeepColor, uShallowColor, clamp( 0.42 + w3 * 0.25, 0.0, 1.0 ) );
        if ( uCausticsStrength > 0.01 ) {
          float c1 = waterCaustic( p * 0.28, uTime );
          float c2 = waterCaustic( p * 0.41 + vec2( 2.4, -1.3 ), -uTime * 0.85 );
          float cWeb = c1 * 0.58 + c2 * 0.42;
          baseCol += uShallowColor * cWeb * 0.55 * uCausticsStrength;
          baseCol += uSunColor * cWeb * 0.10 * uCausticsStrength;
        }

        // True planar mirror reflection distorted by wave normals, blended with sky fallback
        vec3 reflCol = uSkyColor;
        if ( uPlanarReflectionStrength > 0.01 && vReflUv.w > 0.001 ) {
          vec4 dUv = vReflUv;
          dUv.xy += N.xz * ( 0.45 * vReflUv.w );
          vec3 planar = texture2DProj( tDiffuse, dUv ).rgb;
          if ( !( planar.r >= 0.0 ) ) planar.r = 0.0;
          if ( !( planar.g >= 0.0 ) ) planar.g = 0.0;
          if ( !( planar.b >= 0.0 ) ) planar.b = 0.0;
          planar = min( planar, vec3( 10.0 ) );
          reflCol = mix( uSkyColor, planar, uPlanarReflectionStrength * 0.85 );
        }

        vec3 col = mix( baseCol, reflCol, clamp( 0.18 + fres * 0.74, 0.0, 0.90 ) );

        // Crisp sun glitter path on wave facets
        vec3 H = normalize( uSunDir + V );
        float spec = pow( max( dot( N, H ), 0.0 ), 96.0 );
        col += uSunColor * spec * 1.15;

        // Exponential fog match with alpine scene
        float dist = length( cameraPosition - vWorldPos );
        float fogF = 1.0 - exp( -uFogDensity * uFogDensity * dist * dist );
        col = mix( col, uFogColor, clamp( fogF, 0.0, 1.0 ) );

        gl_FragColor = vec4( col, 1.0 );
      }
    `,
  };

  const reflector = new Reflector(geometry, {
    textureWidth: 256,
    textureHeight: 256,
    clipBias: 0.004,
    multisample: 0,
    color: 0xffffff,
    shader: waterShader,
  });
  reflector.rotation.x = -Math.PI / 2;

  // Reflector clones shader.uniforms internally — always expose live uniforms!
  const mat = reflector.material as THREE.ShaderMaterial;
  const liveUniforms = mat.uniforms;

  // Skip the extra mirror render pass completely when software GL or toggled OFF,
  // and update every 2nd frame when ON to keep frame pacing smooth.
  const origOnBeforeRender = reflector.onBeforeRender;
  let reflFrameCount = 0;
  reflector.onBeforeRender = function (
    renderer,
    scene,
    camera,
    geo,
    material,
    group
  ) {
    if (isSoftwareGl || (liveUniforms.uPlanarReflectionStrength?.value ?? 0) < 0.5) {
      return;
    }
    reflFrameCount++;
    if ((reflFrameCount & 1) === 1 && reflFrameCount > 1) {
      return;
    }
    origOnBeforeRender.call(this, renderer, scene, camera, geo, material, group);
  };

  return {
    mesh: reflector,
    uniforms: liveUniforms,
    dispose: () => {
      reflector.dispose();
      geometry.dispose();
      mat.dispose();
    },
  };
}
