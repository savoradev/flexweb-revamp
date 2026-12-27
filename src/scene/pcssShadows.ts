import * as THREE from 'three';

/**
 * Installs a hardware-compatible PCSS-style contact-hardening soft shadow filter
 * on Three.js r187's `ShaderChunk.shadowmap_pars_fragment`.
 *
 * Why this approach works on WebGL2 `sampler2DShadow`:
 * - Standard `PCFShadowMap` binds a depth-comparison `sampler2DShadow`, which
 *   returns `1.0` when `refZ <= storedDepth` (lit) and `0.0` when `refZ > storedDepth`
 *   (occluded).
 * - Probing a close ring at progressive depth offsets toward the light
 *   (`refZ - d1`, `refZ - d2`, `refZ - d3`) estimates how far the occluder sits
 *   from the receiving surface:
 *     - Contact (tires touching asphalt): near offsets clear -> tight penumbra (1.0x)
 *     - Elevated object (roof, spoiler, tree, gantry): offsets still occluded -> wide soft penumbra (up to 4.2x)
 * - Runs 9 rotated Vogel-disk hardware PCF taps scaled by that penumbra radius,
 *   keeping tire contacts razor-sharp and far shadow edges silky-soft.
 */
const ORIGINAL_PCF_REGEX =
  /vec2 texelSize = vec2\( 1\.0 \) \/ shadowMapSize;[\s\S]*?vogelDiskSample\( 4, 5, phi \) \* radius, shadowCoord\.z \) \)\s*\) \* 0\.2;/;

const PCSS_PCF_SNIPPET = `				// Contact-hardening soft shadows (PCSS-style multi-plane blocker estimate on sampler2DShadow)
				vec2 texelSize = vec2( 1.0 ) / shadowMapSize;
				float phi = interleavedGradientNoise( gl_FragCoord.xy ) * PI2;
				vec2 searchR = max( 1.5, shadowRadius * 2.2 ) * texelSize;

				// Probe toward the light at 3 depth planes to estimate occluder-to-receiver distance
				#ifdef USE_REVERSED_DEPTH_BUFFER
					float zNear = shadowCoord.z + 0.0025;
					float zMid  = shadowCoord.z + 0.0090;
					float zFar  = shadowCoord.z + 0.0220;
				#else
					float zNear = shadowCoord.z - 0.0025;
					float zMid  = shadowCoord.z - 0.0090;
					float zFar  = shadowCoord.z - 0.0220;
				#endif

				float occNear = 1.0 - (
					texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 0, 4, phi ) * searchR, zNear ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 1, 4, phi ) * searchR, zNear ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 2, 4, phi ) * searchR, zNear ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 3, 4, phi ) * searchR, zNear ) )
				) * 0.25;
				float occMid = 1.0 - texture( shadowMap, vec3( shadowCoord.xy, zMid ) );
				float occFar = 1.0 - texture( shadowMap, vec3( shadowCoord.xy, zFar ) );

				// 1.0x crisp at object contact -> up to 4.2x softer far from the occluder
				float penumbraMul = 1.0 + ( occNear * 1.15 + occMid * 1.15 + occFar * 0.90 );
				vec2 radius = shadowRadius * penumbraMul * texelSize;

				shadow = (
					texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 0, 9, phi ) * radius, shadowCoord.z ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 1, 9, phi ) * radius, shadowCoord.z ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 2, 9, phi ) * radius, shadowCoord.z ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 3, 9, phi ) * radius, shadowCoord.z ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 4, 9, phi ) * radius, shadowCoord.z ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 5, 9, phi ) * radius, shadowCoord.z ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 6, 9, phi ) * radius, shadowCoord.z ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 7, 9, phi ) * radius, shadowCoord.z ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 8, 9, phi ) * radius, shadowCoord.z ) )
				) / 9.0;`;

let installed = false;

/**
 * Pure helper computing the contact-hardening penumbra multiplier from
 * occluder-probe ratios (0 = lit, 1 = occluded). Exported for unit testing.
 */
export function computePenumbraMultiplier(
  occNear: number,
  occMid: number,
  occFar: number
): number {
  const n = Math.max(0, Math.min(1, occNear));
  const m = Math.max(0, Math.min(1, occMid));
  const f = Math.max(0, Math.min(1, occFar));
  return 1.0 + (n * 1.15 + m * 1.15 + f * 0.90);
}

/**
 * Patches `THREE.ShaderChunk.shadowmap_pars_fragment` once at startup so
 * directional `PCFShadowMap` shadows harden at contact and blur with distance.
 * Returns `true` when installed (or already installed).
 */
export function installPcssShadowChunk(): boolean {
  if (installed) return true;
  const chunk = THREE.ShaderChunk.shadowmap_pars_fragment;
  if (chunk.includes('Contact-hardening soft shadows')) {
    installed = true;
    return true;
  }
  if (!ORIGINAL_PCF_REGEX.test(chunk)) {
    return false;
  }
  THREE.ShaderChunk.shadowmap_pars_fragment = chunk.replace(
    ORIGINAL_PCF_REGEX,
    PCSS_PCF_SNIPPET
  );
  installed = true;
  return true;
}

/**
 * Tuned directional shadow map configuration for a given orthographic frustum
 * width and map resolution (default 2048). Ensures crisp grounding without
 * shadow acne or floating peter-panning gaps.
 */
export function computeTunedShadowConfig(
  frustumWidthM: number,
  mapSize = 2048
): { mapSize: number; bias: number; normalBias: number; texelWorldM: number; radius: number } {
  const safeMap = Math.max(512, mapSize);
  const texelWorldM = frustumWidthM / safeMap;
  return {
    mapSize: safeMap,
    bias: Number((-Math.max(0.00015, Math.min(0.00045, texelWorldM * 0.014))).toFixed(5)),
    normalBias: Number(Math.max(0.006, Math.min(0.024, texelWorldM * 0.78)).toFixed(4)),
    texelWorldM,
    radius: 1.65,
  };
}
