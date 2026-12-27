import * as THREE from 'three';

/**
 * Shared GLSL noise & road-wear helpers used across Grid, Highway, and Lago di Sera.
 * All variation is procedural in world/local space — ZERO new geometry and ZERO
 * external texture downloads. Values are intentionally restrained ("notice when
 * it is gone, not that it is there").
 */
export const SURFACE_VARIATION_GLSL = /* glsl */ `
float svHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float svNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(svHash21(i), svHash21(i + vec2(1.0, 0.0)), u.x),
    mix(svHash21(i + vec2(0.0, 1.0)), svHash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float svFbm2(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += a * svNoise2(p);
    p = rot * p * 2.03 + vec2(7.1, 3.7);
    a *= 0.5;
  }
  return v;
}

/**
 * Subtle hairline / tar-sealed road crack mask (0..1).
 * Uses domain-warped ridge noise attenuated with camera distance so cracks
 * never alias or shimmer into noisy moire in the distance.
 */
float svRoadCracks(vec2 xz, float camDist) {
  float distFade = 1.0 - smoothstep(22.0, 88.0, camDist);
  if (distFade <= 0.005) return 0.0;
  vec2 warp = vec2(
    svNoise2(xz * 0.21 + vec2(1.7, 9.2)),
    svNoise2(xz * 0.19 + vec2(8.3, 2.8))
  ) - 0.5;
  // Sparse macro patch gate so cracks cluster naturally instead of covering every meter
  float patchGate = smoothstep(0.46, 0.72, svFbm2(xz * 0.048 + vec2(4.2, -3.1)));
  vec2 p1 = xz * 0.36 + warp * 1.15;
  float r1 = 1.0 - abs(svNoise2(p1) * 2.0 - 1.0);
  float c1 = smoothstep(0.955, 0.992, r1);
  vec2 p2 = xz * 0.82 - warp * 0.65 + vec2(12.4, 5.1);
  float r2 = 1.0 - abs(svNoise2(p2) * 2.0 - 1.0);
  float c2 = smoothstep(0.962, 0.995, r2) * 0.55;
  return clamp((c1 + c2) * patchGate * distFade, 0.0, 1.0);
}

/**
 * Soft tyre-track pair centered around a lane centerline with wheel offset \`halfTrack\`.
 * Returns 0..1 intensity modulated subtly along the road direction so tracks
 * breathe organically instead of looking like crisp printed rails.
 */
float svLaneTyrePair(float lat, float laneCenter, float halfTrack, float along) {
  float dL = abs(lat - (laneCenter - halfTrack));
  float dR = abs(lat - (laneCenter + halfTrack));
  float w = 0.28;
  float pair = exp(-(dL * dL) / (2.0 * w * w)) + exp(-(dR * dR) / (2.0 * w * w));
  float alongMod = 0.55 + 0.45 * svNoise2(vec2(laneCenter * 0.73, along * 0.022));
  return clamp(pair * alongMod, 0.0, 1.0);
}

/**
 * Subtle curved braking / scuff marks (0..1) scattered sparsely along a road.
 */
float svRoadScuffs(vec2 xz) {
  float patch = smoothstep(0.62, 0.84, svNoise2(xz * 0.055 + vec2(-6.4, 11.2)));
  float streak = svNoise2(vec2(xz.x * 2.4 + sin(xz.y * 0.14) * 1.1, xz.y * 0.085));
  return smoothstep(0.66, 0.92, streak) * patch;
}
`;

export interface SurfaceWeatheringOptions {
  /** Unique cache-key suffix for this material preset. */
  key: string;
  /** Large-scale world noise frequency (cycles per meter). Default 0.065 (~15m patches). */
  macroScale?: number;
  /** Albedo shift amplitude from large-scale noise (e.g. 0.09 = ~±4.5%). */
  macroColorAmp?: number;
  /** Roughness shift amplitude from large-scale noise (e.g. 0.12 = ~±0.06). */
  macroRoughAmp?: number;
  /** Ground-contact dirt/splash darkening strength (0..0.5). Default 0.24. */
  groundDirtStrength?: number;
  /** Height above ground where dirt fades out (meters). Default 1.35. */
  groundDirtHeight?: number;
  /** Base ground height in world Y (or local Y when \`useLocalGround\` is true). Default 0. */
  groundY?: number;
  /** Use object-local Y instead of world Y for ground dirt (good for sloped terrain props). */
  useLocalGround?: boolean;
  /** Under-ledge / downward-facing grime strength (0..0.5). Default 0.28. */
  ledgeDirtStrength?: number;
  /** Optional vertical rain-drip streak strength (0..0.25). Default 0.09. */
  streakStrength?: number;
  /** Optional tint for dirt/grime in linear sRGB hex. Default '#2b2822'. */
  dirtColorHex?: string;
}

export interface WornLanePaintOptions {
  key: string;
  /** Overall wear/chipping amplitude (0..0.6). Default 0.30 (subtle). */
  wearStrength?: number;
  /** Exposed asphalt/concrete color under chipped paint. Default '#2e3136'. */
  baseSurfaceHex?: string;
}

export interface SurfaceVariationSummary {
  macroColorDelta: number;
  macroRoughDelta: number;
  groundDirt: number;
  ledgeDirt: number;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Pure reference evaluator matching the GLSL weathering curves (exported for unit tests).
 */
export function evaluateSurfaceWeathering(
  heightAboveGround: number,
  worldNormalY: number,
  macroNoise01: number,
  opts: Pick<
    SurfaceWeatheringOptions,
    'macroColorAmp' | 'macroRoughAmp' | 'groundDirtStrength' | 'groundDirtHeight' | 'ledgeDirtStrength'
  > = {}
): SurfaceVariationSummary {
  const macroColorAmp = opts.macroColorAmp ?? 0.09;
  const macroRoughAmp = opts.macroRoughAmp ?? 0.12;
  const groundDirtStrength = opts.groundDirtStrength ?? 0.24;
  const groundDirtHeight = Math.max(0.1, opts.groundDirtHeight ?? 1.35);
  const ledgeDirtStrength = opts.ledgeDirtStrength ?? 0.28;

  const centered = clamp01(macroNoise01) - 0.5;
  const groundDirt =
    (1 - smoothstep(0.0, groundDirtHeight, Math.max(0, heightAboveGround))) *
    groundDirtStrength;
  // Surfaces tilted downward or nearly horizontal under ledges collect soot/grime
  const ledgeDirt =
    smoothstep(0.22, -0.58, worldNormalY) * ledgeDirtStrength;

  return {
    macroColorDelta: centered * macroColorAmp || 0,
    macroRoughDelta: -centered * macroRoughAmp || 0,
    groundDirt,
    ledgeDirt,
  };
}

/**
 * Pure reference evaluator for worn lane paint factor (0 = pristine, 1 = chipped/faded).
 */
export function evaluateLanePaintWear(noise01: number, wearStrength = 0.30): number {
  const n = clamp01(noise01);
  return smoothstep(0.46, 0.86, n) * clamp01(wearStrength);
}

const weatheredMaterials = new WeakSet<THREE.Material>();

/**
 * Injects subtle large-scale color/roughness noise, ground-splash dirt,
 * under-ledge grime, and faint rain-runoff streaks into any standard/physical
 * material. Safely chains existing \`onBeforeCompile\` and \`customProgramCacheKey\`.
 */
export function patchSurfaceWeathering(
  mat: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial,
  options: SurfaceWeatheringOptions
): void {
  if (weatheredMaterials.has(mat)) return;
  weatheredMaterials.add(mat);

  const macroScale = (options.macroScale ?? 0.065).toFixed(4);
  const macroColorAmp = (options.macroColorAmp ?? 0.09).toFixed(4);
  const macroRoughAmp = (options.macroRoughAmp ?? 0.12).toFixed(4);
  const groundDirtStrength = (options.groundDirtStrength ?? 0.24).toFixed(4);
  const groundDirtHeight = Math.max(0.1, options.groundDirtHeight ?? 1.35).toFixed(3);
  const groundY = (options.groundY ?? 0).toFixed(3);
  const ledgeDirtStrength = (options.ledgeDirtStrength ?? 0.28).toFixed(4);
  const streakStrength = (options.streakStrength ?? 0.09).toFixed(4);
  const dirtColor = new THREE.Color(options.dirtColorHex ?? '#2b2822');
  const dR = dirtColor.r.toFixed(4);
  const dG = dirtColor.g.toFixed(4);
  const dB = dirtColor.b.toFixed(4);

  const prevCompile = mat.onBeforeCompile;
  const prevCacheKey = mat.customProgramCacheKey?.bind(mat);

  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile.call(mat, shader, renderer);

    if (!shader.vertexShader.includes('varying vec3 vSwWorldPos;')) {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <common>',
        `#include <common>
         varying vec3 vSwWorldPos;
         varying vec3 vSwWorldNormal;
         varying float vSwLocalY;`
      );
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
         vec4 swPos = vec4(transformed, 1.0);
         vec3 swNrm = objectNormal;
         #ifdef USE_INSTANCING
           swPos = instanceMatrix * swPos;
           swNrm = mat3(instanceMatrix) * swNrm;
         #endif
         vSwWorldPos = (modelMatrix * swPos).xyz;
         vSwWorldNormal = normalize(mat3(modelMatrix) * swNrm);
         vSwLocalY = transformed.y;`
      );
    }

    if (!shader.fragmentShader.includes('svFbm2(')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <common>',
        `#include <common>
         varying vec3 vSwWorldPos;
         varying vec3 vSwWorldNormal;
         varying float vSwLocalY;
         ${SURFACE_VARIATION_GLSL}`
      );
    }

    if (shader.fragmentShader.includes('#include <color_fragment>')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
         float swDirtMask = 0.0;
         float swMacroNoise = 0.5;
         {
           vec2 swCoord = vSwWorldPos.xz + vec2(vSwWorldPos.y * 0.42, -vSwWorldPos.y * 0.27);
           swMacroNoise = svFbm2(swCoord * ${macroScale});
           float swMidNoise = svNoise2(swCoord * (${macroScale} * 3.4) + vec2(5.3, 1.9));
           float swCentered = swMacroNoise - 0.5;
           // Gentle warm/cool hue drift paired with subtle luminance variation
           vec3 swTint = mix(vec3(0.96, 0.98, 1.02), vec3(1.03, 1.00, 0.96), swMidNoise);
           diffuseColor.rgb *= (1.0 + swCentered * ${macroColorAmp}) * swTint;

           // Dirt collecting near the ground (wobbly organic height, not a straight line)
           float swH = ${options.useLocalGround ? 'vSwLocalY' : 'vSwWorldPos.y'} - ${groundY};
           float swHNoise = (svNoise2(vSwWorldPos.xz * 0.55 + vec2(2.1, 7.4)) - 0.5) * 0.52;
           float swGroundMask = (1.0 - smoothstep(0.0, ${groundDirtHeight}, max(0.0, swH + swHNoise))) * ${groundDirtStrength};

           // Under-ledge / downward-facing soot and overhang grime
           float swLedgeMask = smoothstep(0.22, -0.58, vSwWorldNormal.y) * ${ledgeDirtStrength};

           // Subtle vertical rain-runoff streaks on vertical faces
           float swVert = 1.0 - abs(vSwWorldNormal.y);
           float swStreakCoord = (vSwWorldPos.x + vSwWorldPos.z) * 1.15;
           float swStreak = smoothstep(0.45, 0.88, svNoise2(vec2(swStreakCoord, vSwWorldPos.y * 0.09)));
           float swStreakMask = swStreak * swVert * ${streakStrength} * (0.45 + 0.55 * swMidNoise);

           swDirtMask = clamp(swGroundMask + swLedgeMask + swStreakMask, 0.0, 0.55);
           diffuseColor.rgb = mix(diffuseColor.rgb, vec3(${dR}, ${dG}, ${dB}), swDirtMask);
         }`
      );
    }

    if (shader.fragmentShader.includes('#include <roughnessmap_fragment>')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
         {
           float swRoughShift = -(swMacroNoise - 0.5) * ${macroRoughAmp};
           roughnessFactor = clamp(roughnessFactor + swRoughShift + swDirtMask * 0.22, 0.06, 0.99);
         }`
      );
    }
  };

  mat.customProgramCacheKey = () =>
    `${prevCacheKey ? prevCacheKey() : 'std'}-sw-${options.key}`;
  mat.needsUpdate = true;
}

const wornPaintMaterials = new WeakSet<THREE.Material>();

/**
 * Adds subtle world-space weathering, scuffing, and edge chipping to painted
 * lane lines/stripes so no two dashes look freshly stamped.
 */
export function patchWornLanePaint(
  mat: THREE.MeshStandardMaterial,
  options: WornLanePaintOptions
): void {
  if (wornPaintMaterials.has(mat)) return;
  wornPaintMaterials.add(mat);

  const wearStrength = (options.wearStrength ?? 0.30).toFixed(4);
  const baseCol = new THREE.Color(options.baseSurfaceHex ?? '#2e3136');
  const bR = baseCol.r.toFixed(4);
  const bG = baseCol.g.toFixed(4);
  const bB = baseCol.b.toFixed(4);

  const prevCompile = mat.onBeforeCompile;
  const prevCacheKey = mat.customProgramCacheKey?.bind(mat);

  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile.call(mat, shader, renderer);

    if (!shader.vertexShader.includes('varying vec3 vWpWorldPos;')) {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <common>',
        `#include <common>
         varying vec3 vWpWorldPos;`
      );
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
         vec4 wpPos = vec4(transformed, 1.0);
         #ifdef USE_INSTANCING
           wpPos = instanceMatrix * wpPos;
         #endif
         vWpWorldPos = (modelMatrix * wpPos).xyz;`
      );
    }

    if (!shader.fragmentShader.includes('svFbm2(')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <common>',
        `#include <common>
         varying vec3 vWpWorldPos;
         ${SURFACE_VARIATION_GLSL}`
      );
    } else if (!shader.fragmentShader.includes('varying vec3 vWpWorldPos;')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <common>',
        `#include <common>
         varying vec3 vWpWorldPos;`
      );
    }

    if (shader.fragmentShader.includes('#include <color_fragment>')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
         float wpWear = 0.0;
         {
           float nMacro = svFbm2(vWpWorldPos.xz * 0.22 + vec2(3.7, -5.2));
           float nChip = svNoise2(vWpWorldPos.xz * 4.8 + vec2(11.1, 2.4));
           float nTire = svNoise2(vec2(vWpWorldPos.x * 1.4, vWpWorldPos.z * 0.12));
           float combined = nMacro * 0.52 + nChip * 0.28 + nTire * 0.20;
           wpWear = smoothstep(0.46, 0.86, combined) * ${wearStrength};
           // Subtle darkening & grit peeking through worn paint without losing legibility
           vec3 wornTone = vec3(${bR}, ${bG}, ${bB}) * (0.90 + 0.18 * nChip);
           diffuseColor.rgb = mix(diffuseColor.rgb * (0.96 + 0.06 * nMacro), wornTone, wpWear);
         }`
      );
    }

    if (shader.fragmentShader.includes('#include <roughnessmap_fragment>')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
         roughnessFactor = clamp(roughnessFactor + wpWear * 0.22, 0.15, 0.96);`
      );
    }
  };

  mat.customProgramCacheKey = () =>
    `${prevCacheKey ? prevCacheKey() : 'std'}-wp-${options.key}`;
  mat.needsUpdate = true;
}
