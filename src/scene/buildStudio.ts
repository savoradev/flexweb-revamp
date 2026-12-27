import * as THREE from 'three';
import { buildTruckTrailer } from './buildTruckTrailer';
import {
  type RealisticGraphicsConfig,
  type RealisticSharedUniforms,
  type RealisticTextureBundle,
  patchMaterialForRealism,
} from './realisticGraphics';
import {
  ROAD_PLANAR_REFL_DECLARATIONS,
  type RoadPlanarReflectionUniforms,
} from './roadPlanarReflection';
import {
  type SignLightSource,
  createNightWindowTextures,
  createSignLightPool,
  updateSignLightPool,
} from './nightSignLights';
import {
  SURFACE_VARIATION_GLSL,
  patchSurfaceWeathering,
  patchWornLanePaint,
} from './surfaceVariation';
import {
  BMW_DIMS,
  CRASH_EXTENSION_SPEC,
  CRASH_EXTENSION_TYPES,
  CRASH_ZONE,
  CrashPrimitive,
  GRID_MAP_SPEC,
  ImpactType,
  PERMANENT_OBSTACLE_LANES,
  SUSPENSION_LANES_SPEC,
  SUSPENSION_ZONE,
  StudioId,
  StudioTheme,
  WeatherId,
} from './carConfig';
import {
  BARRIER_SPEC,
  MdbTrolleyState,
  OBSTACLE_SPEC,
  sampleDoubleWedgeHeight,
  sampleHalfRampHeight,
  sampleMegaRampHeight,
  sampleRampHeight,
  sampleStuntJumpHeight,
} from './softBodyPhysics';
import {
  ALTBUMP_RX,
  ALTBUMP_RZ,
  ALTBUMP_TRACK,
  RIB_BASE_HALF,
  RIB_TOP_HALF,
  RUMBLE_HALF_DEPTH,
  SLAT_HALF_DEPTH,
  SPEEDBUMP_HALF_DEPTH,
  TOOTH_BASE_HALF,
  sampleSuspensionLaneHeight,
} from './suspensionLanes';
import {
  ATMOSPHERE_TRANSITION_SEC,
  AtmosphereBlender,
  gridLampLevel,
} from './atmosphereTransition';
import {
  ProceduralTextureSet,
  createDistanceBoardTexture,
  createLaneMarkerTexture,
} from './textures';

export interface StudioRig {
  group: THREE.Group;
  applyTheme: (theme: StudioTheme, scene: THREE.Scene, renderer: THREE.WebGLRenderer) => void;
  /**
   * Per-map base for scene.environmentIntensity. The controller multiplies this
   * by the graphics-quality factor; without it the Grid theme value (1.72)
   * silently overwrote Lago's tuned 1.05 on any quality change.
   */
  environmentIntensityBase?: (theme: StudioTheme) => number;
  setWeather?: (weather: WeatherId) => void;
  /**
   * Accumulated ground snow cover 0..1 (controller-integrated over
   * ~20 s, slower than the 5 s sky transition). Rigs write it straight
   * to their ground shader uniform; sky/light still blend via the
   * atmosphere blender.
   */
  setSnowAmount?: (amount: number) => void;
  /** True while a weather/day-night transition is animating (keeps the render loop alive). */
  atmosphereActive?: () => boolean;
  /**
   * Graphics-quality factor for scene.environmentIntensity. The rig owns
   * the displayed (animated) env base and writes base*factor itself, so
   * the controller no longer overwrites the transition mid-flight; the
   * settled value is exactly base*qualityFactor.
   */
  setEnvironmentQualityFactor?: (factor: number) => void;
  setShadowQuality: (enabled: boolean, mapSize: number) => void;
  setImpactType: (type: ImpactType) => void;
  updateFloorRotation: (deltaAngle: number) => void;
  updateSky: (dt: number) => void;
  updateCarShadow: (
    x: number,
    z: number,
    crushScaleZ: number,
    liftRatio: number,
    yawRad?: number
  ) => void;
  updateCarWheelShadows?: (
    wheels: ReadonlyArray<{ x: number; z: number; yaw: number; radius: number; grounded: boolean }>,
    footprintScaleX?: number,
    footprintScaleZ?: number
  ) => void;
  updateSecondCarShadow: (
    visible: boolean,
    x: number,
    z: number,
    crushScaleZ: number,
    liftRatio: number,
    yawRad?: number
  ) => void;
  updateExtraVehicleShadow: (
    slotIdx: number,
    visible: boolean,
    x: number,
    z: number,
    crushScaleZ: number,
    liftRatio: number,
    yawRad?: number
  ) => void;
  updateMdbTrolley: (mdb: MdbTrolleyState | null) => void;
  setSoftShadows?: (soft: boolean) => void;
  setContactAoEnabled?: (enabled: boolean) => void;
  setRealisticGraphics?: (
    config: RealisticGraphicsConfig,
    bundle: RealisticTextureBundle,
    sharedUniforms: RealisticSharedUniforms
  ) => void;
  getSunDirection?: () => THREE.Vector3;
  getSunColor?: () => THREE.Color;
  getFogColor?: () => THREE.Color;
  getRoadReflectionObjects?: () => THREE.Object3D[];
  getRoadReflectionPlaneY?: (carY: number) => number;
  bindRoadReflectionUniforms?: (uniforms: RoadPlanarReflectionUniforms) => void;
  dispose: () => void;
}

/**
 * One-time GPU bake (<3ms at startup) of a seamless tileable 1024×1024 volumetric cloud atlas:
 *  - R: sculpted 6-octave periodic gradient FBM + billowy Worley cumulus density (zero grid artifacts, zero seams!)
 *  - G: crisp fine cauliflower top/crest height for 3D volumetric sun-lit highlights & fluffy rims
 *  - B: delicate stretched high-altitude cirrus wisps
 * Hardware mipmaps + RepeatWrapping let the live skybox & PMREM cubemap render razor-sharp photographic clouds
 * with just 3 texture2D lookups per pixel (>15x faster than live per-pixel FBM -> zero GPU lag!).
 */
export function bakeSeamlessCloudTexture(
  renderer: THREE.WebGLRenderer,
  maxAnisotropy = 4
): THREE.WebGLRenderTarget {
  const size = 1024;
  const rt = new THREE.WebGLRenderTarget(size, size, {
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: true,
    depthBuffer: false,
    stencilBuffer: false,
    type: THREE.UnsignedByteType,
  });
  rt.texture.colorSpace = THREE.NoColorSpace;
  rt.texture.anisotropy = Math.min(8, Math.max(1, maxAnisotropy));

  const bakeScene = new THREE.Scene();
  const bakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const bakeMat = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: `
      varying vec2 vUv;

      vec2 hash22(vec2 p, float period) {
        p = mod(p, period);
        vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.xx + p3.yz) * p3.zy);
      }

      // C2 quintic periodic 2D gradient (Perlin) noise — mathematically 100% tileable!
      float pGradNoise(vec2 uv, float period) {
        vec2 p = uv * period;
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);

        vec2 g00 = normalize(hash22(i + vec2(0.0, 0.0), period) * 2.0 - 1.0 + vec2(1e-4));
        vec2 g10 = normalize(hash22(i + vec2(1.0, 0.0), period) * 2.0 - 1.0 + vec2(1e-4));
        vec2 g01 = normalize(hash22(i + vec2(0.0, 1.0), period) * 2.0 - 1.0 + vec2(1e-4));
        vec2 g11 = normalize(hash22(i + vec2(1.0, 1.0), period) * 2.0 - 1.0 + vec2(1e-4));

        float n00 = dot(g00, f - vec2(0.0, 0.0));
        float n10 = dot(g10, f - vec2(1.0, 0.0));
        float n01 = dot(g01, f - vec2(0.0, 1.0));
        float n11 = dot(g11, f - vec2(1.0, 1.0));

        float nx0 = mix(n00, n10, u.x);
        float nx1 = mix(n01, n11, u.x);
        return mix(nx0, nx1, u.y) * 0.5 + 0.5;
      }

      // Seamless periodic billowy Worley cellular puffs (authentic rounded cumulus tops!)
      float pWorleyBillow(vec2 uv, float period) {
        vec2 p = uv * period;
        vec2 i = floor(p);
        vec2 f = fract(p);
        float minDist = 1.0;
        for (int y = -1; y <= 1; y++) {
          for (int x = -1; x <= 1; x++) {
            vec2 nb = vec2(float(x), float(y));
            vec2 pt = hash22(i + nb, period);
            vec2 diff = nb + pt - f;
            minDist = min(minDist, dot(diff, diff));
          }
        }
        return clamp(1.0 - sqrt(minDist) * 1.15, 0.0, 1.0);
      }

      float pFbm(vec2 uv, float basePeriod) {
        float sum = 0.0;
        float amp = 0.50;
        float per = basePeriod;
        for (int i = 0; i < 5; i++) {
          sum += amp * pGradNoise(uv, per);
          per *= 2.0;
          amp *= 0.50;
        }
        return sum;
      }

      void main() {
        // Gentle domain warp (strictly periodic on [0,1]) for organic billowing wind-sculpted cloud edges
        vec2 w = vec2(
          pGradNoise(vUv + vec2(0.13, 0.41), 4.0) - 0.5,
          pGradNoise(vUv + vec2(0.71, 0.19), 4.0) - 0.5
        ) * 0.085;
        vec2 uvw = fract(vUv + w);

        // R: Sculpted cumulus density = broad Perlin-FBM clouds + rounded Worley cauliflower clusters
        float fbmBase = pFbm(uvw, 4.0);
        float w1 = pWorleyBillow(uvw, 6.0);
        float w2 = pWorleyBillow(uvw, 12.0);
        float w3 = pWorleyBillow(uvw, 24.0);
        float billow = w1 * 0.54 + w2 * 0.30 + w3 * 0.16;
        float cumulus = clamp(fbmBase * 0.62 + billow * 0.44 - 0.04, 0.0, 1.0);

        // G: Crisp high-frequency cauliflower detail for sharp edges & sunlit 3D volumetric crests
        float detailFbm = pGradNoise(uvw, 16.0) * 0.45 + pGradNoise(uvw, 32.0) * 0.35 + pGradNoise(uvw, 64.0) * 0.20;
        float fineBillow = pWorleyBillow(uvw, 18.0) * 0.60 + pWorleyBillow(uvw, 36.0) * 0.40;
        float crest = clamp(detailFbm * 0.55 + fineBillow * 0.45, 0.0, 1.0);

        // B: High-altitude wind-streaked wispy cirrus veil
        vec2 cUv = fract(vec2(vUv.x * 1.0, vUv.y * 3.0) + vec2(w.x * 0.6, w.y * 0.25));
        float cirrus = clamp(
          pGradNoise(cUv, 4.0) * 0.45 + pGradNoise(cUv, 8.0) * 0.32 + pGradNoise(cUv, 16.0) * 0.23,
          0.0,
          1.0
        );

        gl_FragColor = vec4(cumulus, crest, cirrus, 1.0);
      }
    `,
  });

  const quad = new THREE.Mesh(quadGeo, bakeMat);
  bakeScene.add(quad);

  const prevTarget = renderer.getRenderTarget();
  const prevAutoClear = renderer.autoClear;
  renderer.autoClear = true;
  renderer.setRenderTarget(rt);
  renderer.clear();
  renderer.render(bakeScene, bakeCam);
  renderer.setRenderTarget(prevTarget);
  renderer.autoClear = prevAutoClear;

  quadGeo.dispose();
  bakeMat.dispose();
  return rt;
}

/**
 * Generates a razor-sharp BeamNG.drive outdoor sky + sunlit cumulus cloud + dark-tarmac horizon HDR PMREM cubemap.
 * Samples the pre-baked 1024×1024 seamless cloud atlas so clearcoat car reflections match the live skybox 1:1!
 */
export type EnvironmentVariant = 'grid' | 'lago';

export function createAutomotiveStudioEnvironment(
  renderer: THREE.WebGLRenderer,
  themeId: StudioId = 'daylight',
  sharedCloudTex?: THREE.Texture,
  variant: EnvironmentVariant = 'grid'
): THREE.WebGLRenderTarget {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();

  const tempCloudRt = sharedCloudTex ? null : bakeSeamlessCloudTexture(renderer);
  const cloudTex = sharedCloudTex ?? tempCloudRt!.texture;

  const isDay = themeId === 'daylight';
  const isDark = themeId === 'dark';
  const isLago = variant === 'lago';

  const domeGeo = new THREE.SphereGeometry(28, 36, 24);
  const domeMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uCloudMap: { value: cloudTex },
      // Day env = blue-hour teal sky (Hugo's dusk reference): pale cyan
      // horizon, desaturated teal-blue zenith, so clearcoat streaks read
      // cold against warm lights. Lago pushed further than Grid.
      uZenith: {
        value: new THREE.Color(
          isDay ? (isLago ? '#274b63' : '#2e5a80') : isDark ? '#070d18' : '#010205'
        ),
      },
      uMidSky: {
        value: new THREE.Color(
          isDay ? (isLago ? '#5d8296' : '#6d97b5') : isDark ? '#142034' : '#02050c'
        ),
      },
      uHorizon: {
        value: new THREE.Color(
          isDay ? (isLago ? '#cfe0e2' : '#e6eef0') : isDark ? '#3a4658' : '#060c18'
        ),
      },
      uCloudLit: {
        value: new THREE.Color(
          isDay ? (isLago ? '#d8e6e8' : '#eef4f2') : isDark ? '#6f829c' : '#121d30'
        ),
      },
      uCloudShade: {
        value: new THREE.Color(
          isDay ? (isLago ? '#3d5a66' : '#55708a') : isDark ? '#141e2c' : '#03050a'
        ),
      },
      uGroundNear: {
        value: new THREE.Color(isDay ? '#0b0e13' : isDark ? '#04060a' : '#010102'),
      },
      uGroundFar: {
        value: new THREE.Color(isDay ? '#22272f' : isDark ? '#0a0f16' : '#020306'),
      },
      // Strong high-contrast HDR sky & horizon beltline for liquid-glass automotive reflections
      uCloudBoost: { value: isDay ? (isLago ? 2.15 : 2.55) : isDark ? 0.75 : 0.34 },
      uHorizonBoost: { value: isDay ? (isLago ? 1.65 : 1.90) : isDark ? 0.55 : 0.24 },
      uSunBoost: { value: isDay ? (isLago ? 14.0 : 16.0) : isDark ? 0.35 : 0.14 },
      uSunDir: {
        value: isLago
          ? new THREE.Vector3(-24, 15, 48).normalize()
          : new THREE.Vector3(0.56, 0.44, -0.70).normalize(),
      },
      uIsLago: { value: isLago ? 1.0 : 0.0 },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uCloudMap;
      uniform vec3 uZenith;
      uniform vec3 uMidSky;
      uniform vec3 uHorizon;
      uniform vec3 uCloudLit;
      uniform vec3 uCloudShade;
      uniform vec3 uGroundNear;
      uniform vec3 uGroundFar;
      uniform float uCloudBoost;
      uniform float uHorizonBoost;
      uniform float uSunBoost;
      uniform vec3 uSunDir;
      uniform float uIsLago;
      varying vec3 vDir;

      void main() {
        vec3 d = normalize(vDir);
        float y = d.y;
        // Sun aligned 1:1 with the map key light (Grid ~26 deg, Lago ~15.6 deg)
        vec3 sunDir = normalize(uSunDir);
        float sunDot = max(0.0, dot(d, sunDir));
        vec3 col;

        if (y >= 0.0) {
          // Crisp outdoor Rayleigh gradient
          float tMid = smoothstep(0.0, 0.22, y);
          float tZen = pow(clamp(y, 0.0, 1.0), 0.56);
          col = mix(uHorizon * uHorizonBoost, uMidSky, tMid);
          col = mix(col, uZenith, tZen);

          // Sample pre-baked 1024x1024 seamless cumulus/cirrus cloud atlas (exact match to live skybox!)
          vec2 cloudUv = d.xz / (y + 0.24) * 0.26 + vec2(0.18, -0.12);
          vec3 cSample = texture2D(uCloudMap, cloudUv).rgb;
          float cDetail = texture2D(uCloudMap, cloudUv * 2.15 + vec2(0.37, 0.19)).g;
          float cSun = texture2D(uCloudMap, cloudUv + sunDir.xz * 0.018).r;

          float shape = cSample.r * 0.78 + cDetail * 0.22;
          float density = smoothstep(0.46, 0.62, shape);

          // High-contrast sunlit cumulus crests vs cool slate bases for mirror-sharp car body reflections
          float lit = clamp(0.38 + (cSample.r - cSun) * 3.8 + smoothstep(0.50, 0.76, shape) * 0.28 + pow(sunDot, 4.5) * 0.52, 0.0, 1.0);
          vec3 cloudCol = mix(uCloudShade, uCloudLit * uCloudBoost, lit);

          // High-altitude bright wispy cirrus streaks
          float cirrus = smoothstep(0.56, 0.78, cSample.b) * 0.52;

          float horizonMask = smoothstep(0.012, 0.15, y);
          col = mix(col, cloudCol, clamp(density * horizonMask, 0.0, 0.98));
          col = mix(col, uCloudLit * (uCloudBoost * 0.98), cirrus * horizonMask * (1.0 - density * 0.65));

          // Crisp automotive horizon reflection strip (bright-over-dark band across doors & fenders!)
          float hBand = exp(-abs(y - 0.015) * 44.0);
          float hSide = 1.0;
          if (uIsLago > 0.5) {
            vec2 hFlat = normalize(d.xz + vec2(1e-5));
            hSide = mix(0.28, 1.0, smoothstep(-0.25, 0.75, dot(hFlat, normalize(vec2(0.61, 0.79)))));
          }
          col += uHorizon * (1.65 * uHorizonBoost) * hBand * hSide;

          // Tight high-energy HDR solar glint (sharp specular pinpoints without washing out panels)
          col += vec3(1.0, 0.96, 0.88) * pow(sunDot, 420.0) * uSunBoost;
          col += vec3(1.0, 0.90, 0.76) * pow(sunDot, 32.0) * (uSunBoost * 0.10);
        } else if (uIsLago > 0.5) {
          // Lago lower hemisphere: bright lake reflection sector toward the water
          // (+x/+z quadrant) against a dark forest sector opposite, so clearcoat
          // reflections read as lake-on-one-side / trees-on-the-other like the map.
          vec2 flatDir = normalize(d.xz + vec2(1e-5));
          float lakeSide = smoothstep(-0.25, 0.75, dot(flatDir, normalize(vec2(0.61, 0.79))));
          vec3 forestCol = mix(vec3(0.008, 0.018, 0.012), vec3(0.022, 0.042, 0.026), smoothstep(0.0, 0.35, -y));
          vec3 lakeCol = mix(vec3(0.45, 0.62, 0.74), vec3(0.12, 0.25, 0.34), smoothstep(0.0, 0.30, -y));
          col = mix(forestCol, lakeCol, lakeSide);
          col *= mix(1.0, 0.18, 1.0 - clamp(uSunBoost / 12.0, 0.0, 1.0));
        } else {
          // Razor-sharp horizon-to-dark-tarmac break below y = 0 (key to photorealistic automotive reflections!)
          float gt = smoothstep(0.0, 0.12, -y);
          col = mix(uGroundFar * 0.85, uGroundNear * 0.65, gt);
          vec2 gUv = d.xz / max(0.04, -y);
          vec2 gridCell = abs(fract(gUv * 0.22 - 0.5) - 0.5) / 0.5;
          float gridLine = smoothstep(0.92, 1.0, max(gridCell.x, gridCell.y)) * exp(-(-y) * 5.0);
          col += vec3(0.24, 0.27, 0.32) * gridLine * 0.45;
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const dome = new THREE.Mesh(domeGeo, domeMat);
  envScene.add(dome);

  // Tight sigma keeps clearcoat reflections mirror-sharp instead of hazy satin fog
  // (baked once at startup -> ZERO runtime FPS cost).
  const rt = pmrem.fromScene(envScene, isLago ? 0.010 : 0.008);

  domeGeo.dispose();
  domeMat.dispose();
  if (tempCloudRt) tempCloudRt.dispose();
  pmrem.dispose();

  return rt;
}

/**
 * Builds the composite multi-part 100 m Automotive Impact & Calibration Wall directly ahead of the BMW (+Z).
 * Seated flush on y = 0 at z = GRID_MAP_SPEC.wallFrontZ (102.397 m -> exact 100.0 m from the car nose!).
 */
function buildImpactWallAt100m(
  textures: ProceduralTextureSet,
  disposables: Array<{ dispose: () => void }>
): THREE.Group {
  const wallGroup = new THREE.Group();
  wallGroup.name = 'Impact_Wall_100m';

  const W = GRID_MAP_SPEC.wallWidth; // 22 m
  const H = GRID_MAP_SPEC.wallHeight; // 6.4 m
  const D = GRID_MAP_SPEC.wallDepth; // 3.2 m
  const frontZ = GRID_MAP_SPEC.wallFrontZ; // 102.397 m
  const centerZ = frontZ + D / 2;

  // Materials with real roughness/metalness contrast + tactile concrete bump across composite architectural parts
  const concreteMat = new THREE.MeshStandardMaterial({
    map: textures.wallConcrete,
    bumpMap: textures.floorGrainBump,
    bumpScale: 0.008,
    roughness: 0.88,
    metalness: 0.03,
  });
  const frontFaceMat = new THREE.MeshStandardMaterial({
    map: textures.wallFrontFace,
    bumpMap: textures.floorGrainBump,
    bumpScale: 0.006,
    roughness: 0.74,
    metalness: 0.05,
  });
  const steelMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#232a34'),
    roughness: 0.36,
    metalness: 0.78,
  });
  const hazardAccentMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#cf6226'), // worn safety orange, desaturated
    roughness: 0.42,
    metalness: 0.15,
  });
  patchSurfaceWeathering(concreteMat, {
    key: 'grid-wall-concrete',
    macroScale: 0.08,
    macroColorAmp: 0.09,
    macroRoughAmp: 0.12,
    groundDirtStrength: 0.28,
    groundDirtHeight: 1.55,
    ledgeDirtStrength: 0.28,
    streakStrength: 0.10,
  });
  patchSurfaceWeathering(frontFaceMat, {
    key: 'grid-wall-front',
    macroScale: 0.09,
    macroColorAmp: 0.08,
    macroRoughAmp: 0.10,
    groundDirtStrength: 0.24,
    groundDirtHeight: 1.35,
    ledgeDirtStrength: 0.24,
    streakStrength: 0.08,
  });
  patchSurfaceWeathering(hazardAccentMat, {
    key: 'grid-wall-hazard',
    macroScale: 0.12,
    macroColorAmp: 0.08,
    macroRoughAmp: 0.12,
    groundDirtStrength: 0.20,
    groundDirtHeight: 1.1,
    ledgeDirtStrength: 0.24,
  });
  const beaconMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#f59e0b'),
    emissive: new THREE.Color('#ff8c00'),
    emissiveIntensity: 2.2,
    roughness: 0.2,
    metalness: 0.1,
  });
  const wallShadowMat = new THREE.MeshBasicMaterial({
    map: textures.contactShadow,
    transparent: true,
    opacity: 0.58,
    depthWrite: false,
  });
  disposables.push(
    concreteMat,
    frontFaceMat,
    steelMat,
    hazardAccentMat,
    beaconMat,
    wallShadowMat
  );

  // 1. Primary Reinforced Concrete Barrier Block (BoxGeometry faces: +X, -X, +Y, -Y, +Z, -Z)
  // Note: the wall faces the car toward -Z (index 5 = front face facing the BMW!)
  const blockGeo = new THREE.BoxGeometry(W, H, D);
  const blockMesh = new THREE.Mesh(blockGeo, [
    concreteMat, // +X
    concreteMat, // -X
    concreteMat, // +Y
    concreteMat, // -Y
    concreteMat, // +Z (back)
    frontFaceMat, // -Z (front impact & calibration face looking directly at the car!)
  ]);
  blockMesh.position.set(0, H / 2, centerZ);
  blockMesh.castShadow = true;
  blockMesh.receiveShadow = true;
  wallGroup.add(blockMesh);
  disposables.push(blockGeo);

  // 2. Heavy Structural Steel Side Frame Columns & Top Cap I-Beam
  const colGeo = new THREE.BoxGeometry(0.55, H + 0.18, D + 0.24);
  for (const side of [-1, 1] as const) {
    const col = new THREE.Mesh(colGeo, steelMat);
    col.position.set(side * (W / 2 + 0.22), (H + 0.18) / 2, centerZ);
    col.castShadow = true;
    col.receiveShadow = true;
    wallGroup.add(col);
  }
  const topCapGeo = new THREE.BoxGeometry(W + 1.0, 0.34, D + 0.36);
  const topCap = new THREE.Mesh(topCapGeo, steelMat);
  topCap.position.set(0, H + 0.17, centerZ);
  wallGroup.add(topCap);
  disposables.push(colGeo, topCapGeo);

  // 3. Flush Steel Base Plinth & Orange Trim Rail recessed cleanly along the barrier plane (zero protrusion ahead of wallFrontZ!)
  const apronGeo = new THREE.BoxGeometry(W + 0.8, 0.24, 0.42);
  const apron = new THREE.Mesh(apronGeo, steelMat);
  apron.position.set(0, 0.12, frontZ + 0.22);
  apron.receiveShadow = true;
  wallGroup.add(apron);

  const trimRailGeo = new THREE.BoxGeometry(W + 0.82, 0.06, 0.44);
  const trimRail = new THREE.Mesh(trimRailGeo, hazardAccentMat);
  trimRail.position.set(0, 0.26, frontZ + 0.22);
  wallGroup.add(trimRail);
  disposables.push(apronGeo, trimRailGeo);

  // 4. Five Tapered Extruded Reinforced Concrete Rear Buttresses bracing the barrier
  const buttressShape = new THREE.Shape();
  buttressShape.moveTo(0, 0);
  buttressShape.lineTo(3.8, 0);
  buttressShape.lineTo(3.8, 0.55);
  buttressShape.lineTo(0.8, H - 0.4);
  buttressShape.lineTo(0, H - 0.4);
  buttressShape.closePath();

  const buttressGeo = new THREE.ExtrudeGeometry(buttressShape, {
    depth: 0.72,
    bevelEnabled: true,
    bevelThickness: 0.05,
    bevelSize: 0.05,
    bevelSegments: 2,
  });
  buttressGeo.translate(0, 0, -0.36);
  // Rotate so buttress extends backward (+Z behind the wall)
  buttressGeo.rotateY(-Math.PI / 2);
  disposables.push(buttressGeo);

  // Buttresses strictly inside wallWidth (W = 12 m -> -4.4..+4.4 m) so zero overhang
  for (const bx of [-4.4, -2.2, 0, 2.2, 4.4]) {
    const buttress = new THREE.Mesh(buttressGeo, concreteMat);
    buttress.position.set(bx, 0, frontZ + D - 0.05);
    buttress.castShadow = true;
    buttress.receiveShadow = true;
    wallGroup.add(buttress);
  }

  // 5. Overhead Steel Telemetry / Floodlight Gantry Rail + Dual Amber Warning Beacons (seated on wall top!)
  const postGeo = new THREE.CylinderGeometry(0.11, 0.12, 1.35, 12);
  const gantryBarGeo = new THREE.BoxGeometry(W - 1.2, 0.18, 0.22);
  const beaconGeo = new THREE.CylinderGeometry(0.22, 0.26, 0.36, 16);
  const floodGeo = new THREE.BoxGeometry(0.75, 0.28, 0.36);
  disposables.push(postGeo, gantryBarGeo, beaconGeo, floodGeo);

  for (const px of [-4.8, 0, 4.8]) {
    const post = new THREE.Mesh(postGeo, steelMat);
    post.position.set(px, H + 0.95, frontZ + 0.35);
    wallGroup.add(post);
  }
  const gantryBar = new THREE.Mesh(gantryBarGeo, steelMat);
  gantryBar.position.set(0, H + 1.55, frontZ + 0.35);
  wallGroup.add(gantryBar);

  for (const bx of [-(W / 2 - 0.6), W / 2 - 0.6]) {
    const beacon = new THREE.Mesh(beaconGeo, beaconMat);
    beacon.position.set(bx, H + 0.52, frontZ + 0.4);
    wallGroup.add(beacon);
  }
  for (const fx of [-3.8, 0, 3.8]) {
    const flood = new THREE.Mesh(floodGeo, steelMat);
    flood.position.set(fx, H + 1.48, frontZ - 0.02);
    flood.rotation.x = 0.28;
    wallGroup.add(flood);
  }

  // 6. Compact Flanking Angled Concrete Jersey Wing Barriers (extend only to ±9.5 m so side lanes have 12.5 m+ clear tarmac!)
  const jerseyShape = new THREE.Shape();
  jerseyShape.moveTo(-0.48, 0);
  jerseyShape.lineTo(0.48, 0);
  jerseyShape.lineTo(0.44, 0.28);
  jerseyShape.lineTo(0.24, 0.58);
  jerseyShape.lineTo(0.18, 1.25);
  jerseyShape.lineTo(-0.18, 1.25);
  jerseyShape.lineTo(-0.24, 0.58);
  jerseyShape.lineTo(-0.44, 0.28);
  jerseyShape.closePath();

  const wingGeo = new THREE.ExtrudeGeometry(jerseyShape, {
    depth: 3.6,
    bevelEnabled: true,
    bevelThickness: 0.04,
    bevelSize: 0.04,
    bevelSegments: 2,
  });
  wingGeo.translate(0, 0, -1.8);
  wingGeo.rotateY(Math.PI / 2);
  disposables.push(wingGeo);

  for (const side of [-1, 1] as const) {
    const wing = new THREE.Mesh(wingGeo, concreteMat);
    wing.position.set(side * (W / 2 + 1.95), 0, frontZ - 0.55);
    wing.rotation.y = side * 0.32;
    wing.castShadow = true;
    wing.receiveShadow = true;
    wallGroup.add(wing);
  }

  // 7. Grounded Contact Shadow Pad along the base of the 100 m barrier
  const wallShadowGeo = new THREE.PlaneGeometry(W + 6, D + 5.5);
  wallShadowGeo.rotateX(-Math.PI / 2);
  const wallShadow = new THREE.Mesh(wallShadowGeo, wallShadowMat);
  wallShadow.position.set(0, 0.008, centerZ + 0.2);
  wallShadow.renderOrder = 1;
  wallGroup.add(wallShadow);
  disposables.push(wallShadowGeo);

  return wallGroup;
}

/**
 * Generates crisp yellow/black diagonal hazard stripe texture for Euro NCAP / IIHS crash barriers.
 */
function createHazardBarrierTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#eab308';
  ctx.fillRect(0, 0, 512, 512);

  ctx.fillStyle = '#18181b';
  const stripeW = 48;
  for (let i = -512; i < 1024; i += stripeW * 2) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + stripeW, 0);
    ctx.lineTo(i + stripeW - 512, 512);
    ctx.lineTo(i - 512, 512);
    ctx.closePath();
    ctx.fill();
  }

  // Subtle calibration crosshair & Euro NCAP / IIHS border framing
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 6;
  ctx.strokeRect(10, 10, 492, 492);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds the 3 toggleable Euro NCAP / IIHS specialized crash barriers right at wallFrontZ:
 *  - offset40: Euro NCAP 40% Offset Deformable Barrier block (driver side +X from -0.06m to +4.5m)
 *  - small25: IIHS 25% Small Overlap Rigid Barrier with rounded steel corner (from +0.44m to +3.6m)
 *  - pole: Euro NCAP / IIHS rigid 40cm vertical steel pole on bolted baseplate at x = 0
 */
function buildSpecialCrashBarriers(
  textures: ProceduralTextureSet,
  disposables: Array<{ dispose: () => void }>
): {
  offset40Barrier: THREE.Group;
  small25Barrier: THREE.Group;
  poleBarrier: THREE.Group;
  rampObstacle: THREE.Group;
  pillarsObstacle: THREE.Group;
  blocksObstacle: THREE.Group;
  wedgeObstacle: THREE.Group;
  bumpsObstacle: THREE.Group;
  mdbTrolley: THREE.Group;
  mdbHoneycomb: THREE.Mesh;
  mdbWheels: THREE.Mesh[];
} {
  const frontZ = GRID_MAP_SPEC.wallFrontZ;
  const concreteMat = new THREE.MeshStandardMaterial({
    map: textures.wallConcrete,
    roughness: 0.84,
    metalness: 0.05,
  });
  const hazardTex = createHazardBarrierTexture();
  const orangeRailMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#cf6226'), // worn safety orange, desaturated
    roughness: 0.42,
    metalness: 0.18,
  });
  disposables.push(concreteMat, orangeRailMat);
  const hazardMat = new THREE.MeshStandardMaterial({
    map: hazardTex,
    roughness: 0.48,
    metalness: 0.14,
  });
  patchSurfaceWeathering(concreteMat, {
    key: 'grid-barrier-concrete',
    macroScale: 0.085,
    macroColorAmp: 0.095,
    macroRoughAmp: 0.12,
    groundDirtStrength: 0.27,
    groundDirtHeight: 1.15,
    ledgeDirtStrength: 0.28,
    streakStrength: 0.09,
  });
  patchSurfaceWeathering(orangeRailMat, {
    key: 'grid-barrier-orange',
    macroScale: 0.11,
    macroColorAmp: 0.075,
    macroRoughAmp: 0.12,
    groundDirtStrength: 0.20,
    groundDirtHeight: 0.95,
    ledgeDirtStrength: 0.24,
  });
  patchSurfaceWeathering(hazardMat, {
    key: 'grid-barrier-hazard',
    macroScale: 0.10,
    macroColorAmp: 0.08,
    macroRoughAmp: 0.12,
    groundDirtStrength: 0.22,
    groundDirtHeight: 1.0,
    ledgeDirtStrength: 0.26,
  });
  const honeycombMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#9ca3af'),
    roughness: 0.42,
    metalness: 0.72,
  });
  const heavySteelMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#1f2937'),
    roughness: 0.36,
    metalness: 0.82,
  });
  const poleSteelMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#334155'),
    roughness: 0.32,
    metalness: 0.86,
  });
  const yellowBandMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#facc15'),
    roughness: 0.4,
    metalness: 0.12,
  });
  disposables.push(hazardTex, hazardMat, honeycombMat, heavySteelMat, poleSteelMat, yellowBandMat);

  // 1. Euro NCAP 40% Offset Barrier (permanently positioned in its dedicated +24m lane!)
  const offset40Barrier = new THREE.Group();
  offset40Barrier.name = 'Barrier_Offset40';
  offset40Barrier.visible = true;
  offset40Barrier.position.x = PERMANENT_OBSTACLE_LANES.offset40;
  {
    const edgeX = BARRIER_SPEC.offset40EdgeX;
    const width = 4.56; // -0.06 to +4.50 m
    const height = 1.48;
    const depth = 1.85;
    const centerX = edgeX + width * 0.5;

    const mainBlockGeo = new THREE.BoxGeometry(width, height, depth);
    const mainBlock = new THREE.Mesh(mainBlockGeo, [
      heavySteelMat,
      hazardMat, // -X inner corner face visible to car!
      heavySteelMat,
      heavySteelMat,
      heavySteelMat,
      hazardMat, // -Z front impact face!
    ]);
    mainBlock.position.set(centerX, height * 0.5, frontZ + depth * 0.5 + 0.18);
    mainBlock.castShadow = true;
    mainBlock.receiveShadow = true;
    offset40Barrier.add(mainBlock);

    // Aluminum honeycomb deformable front face flush at z = frontZ
    const honeyGeo = new THREE.BoxGeometry(width - 0.18, 0.72, 0.18);
    const honeyMesh = new THREE.Mesh(honeyGeo, honeycombMat);
    honeyMesh.position.set(centerX + 0.04, 0.56, frontZ + 0.09);
    honeyMesh.castShadow = true;
    honeyMesh.receiveShadow = true;
    offset40Barrier.add(honeyMesh);

    // Steel backing anchor struts
    const braceGeo = new THREE.BoxGeometry(0.28, 1.32, 2.2);
    for (const bx of [edgeX + 0.45, edgeX + 2.1, edgeX + 3.8]) {
      const brace = new THREE.Mesh(braceGeo, heavySteelMat);
      brace.position.set(bx, 0.66, frontZ + depth + 1.1);
      offset40Barrier.add(brace);
    }
    disposables.push(mainBlockGeo, honeyGeo, braceGeo);
  }

  // 2. IIHS 25% Small Overlap Rigid Barrier (permanently positioned in its dedicated +38m lane!)
  const small25Barrier = new THREE.Group();
  small25Barrier.name = 'Barrier_Small25';
  small25Barrier.visible = true;
  small25Barrier.position.x = PERMANENT_OBSTACLE_LANES.small25;
  {
    const edgeX = BARRIER_SPEC.small25EdgeX;
    const r = BARRIER_SPEC.cornerRadius;
    const width = 3.2; // +0.44 to +3.64 m
    const height = 1.56;
    const depth = 2.0;

    // Rounded vertical steel corner nose matching exact physics cylinder at (edgeX + r, frontZ + r)
    const cornerGeo = new THREE.CylinderGeometry(r, r, height, 24);
    const cornerMesh = new THREE.Mesh(cornerGeo, yellowBandMat);
    cornerMesh.position.set(edgeX + r, height * 0.5, frontZ + r);
    cornerMesh.castShadow = true;
    cornerMesh.receiveShadow = true;
    small25Barrier.add(cornerMesh);

    // Main rigid block behind the rounded corner (flush with frontZ from x = edgeX + r onward)
    const frontBlockGeo = new THREE.BoxGeometry(width - r, height, depth);
    const frontBlock = new THREE.Mesh(frontBlockGeo, [
      heavySteelMat,
      hazardMat,
      heavySteelMat,
      heavySteelMat,
      heavySteelMat,
      hazardMat,
    ]);
    frontBlock.position.set(edgeX + r + (width - r) * 0.5, height * 0.5, frontZ + depth * 0.5);
    frontBlock.castShadow = true;
    frontBlock.receiveShadow = true;
    small25Barrier.add(frontBlock);

    // Side steel cheek behind corner along x = edgeX
    const sideCheekGeo = new THREE.BoxGeometry(r * 2, height, depth - r);
    const sideCheek = new THREE.Mesh(sideCheekGeo, hazardMat);
    sideCheek.position.set(edgeX + r, height * 0.5, frontZ + r + (depth - r) * 0.5);
    small25Barrier.add(sideCheek);

    // Heavy steel floor anchor plate
    const plateGeo = new THREE.BoxGeometry(width + 0.5, 0.08, depth + 0.6);
    const plate = new THREE.Mesh(plateGeo, heavySteelMat);
    plate.position.set(edgeX + width * 0.5 + 0.1, 0.04, frontZ + depth * 0.5 + 0.2);
    small25Barrier.add(plate);

    disposables.push(cornerGeo, frontBlockGeo, sideCheekGeo, plateGeo);
  }

  // 3. Rigid Vertical Steel Pole (permanently positioned right beside the center wall at x = +12m!)
  const poleBarrier = new THREE.Group();
  poleBarrier.name = 'Barrier_Pole';
  poleBarrier.visible = true;
  poleBarrier.position.x = PERMANENT_OBSTACLE_LANES.pole;
  {
    const poleR = BARRIER_SPEC.poleRadius;
    const poleH = 4.2;
    const poleCenterZ = frontZ + poleR;

    const poleGeo = new THREE.CylinderGeometry(poleR, poleR, poleH, 28);
    const poleMesh = new THREE.Mesh(poleGeo, poleSteelMat);
    poleMesh.position.set(0, poleH * 0.5, poleCenterZ);
    poleMesh.castShadow = true;
    poleMesh.receiveShadow = true;
    poleBarrier.add(poleMesh);

    // High-contrast yellow/black calibration rings on the pole
    const ringGeo = new THREE.CylinderGeometry(poleR + 0.008, poleR + 0.008, 0.24, 28);
    for (const ry of [0.65, 1.35, 2.05]) {
      const ring = new THREE.Mesh(ringGeo, ry === 1.35 ? hazardMat : yellowBandMat);
      ring.position.set(0, ry, poleCenterZ);
      poleBarrier.add(ring);
    }

    // Bolted steel baseplate flush on y = 0
    const baseGeo = new THREE.BoxGeometry(1.15, 0.1, 1.15);
    const baseMesh = new THREE.Mesh(baseGeo, heavySteelMat);
    baseMesh.position.set(0, 0.05, poleCenterZ);
    baseMesh.receiveShadow = true;
    poleBarrier.add(baseMesh);

    disposables.push(poleGeo, ringGeo, baseGeo);
  }

  // 4. Corkscrew Barrel-Roll Launch Ramp (permanently positioned in its -25m lane!)
  const rampObstacle = new THREE.Group();
  rampObstacle.name = 'Obstacle_BeamNG_Ramp';
  rampObstacle.visible = true;
  rampObstacle.position.x = PERMANENT_OBSTACLE_LANES.ramp;
  {
    const spec = OBSTACLE_SPEC.ramp;
    const zStart = frontZ + spec.zStartOffset;
    const zSegs = 24;
    const xSegs = 8;

    // Build closed top deck + side cheeks + back plate BufferGeometry matching sampleRampHeight(x, z, frontZ)
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    const gridCols = xSegs + 1;
    const gridRows = zSegs + 1;
    for (let iz = 0; iz <= zSegs; iz++) {
      const tz = iz / zSegs;
      const wz = zStart + tz * spec.length;
      for (let ix = 0; ix <= xSegs; ix++) {
        const tx = ix / xSegs;
        const wx = spec.xMin + tx * (spec.xMax - spec.xMin);
        const wy = Math.max(0.015, sampleRampHeight(wx, wz, frontZ));
        positions.push(wx, wy, wz);
        uvs.push(tx * 2, tz * 4);
      }
    }
    for (let iz = 0; iz < zSegs; iz++) {
      for (let ix = 0; ix < xSegs; ix++) {
        const a = iz * gridCols + ix;
        const b = a + 1;
        const c = a + gridCols;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
    const deckGeo = new THREE.BufferGeometry();
    deckGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    deckGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    deckGeo.setIndex(indices);
    deckGeo.computeVertexNormals();

    const deckMat = new THREE.MeshStandardMaterial({
      map: hazardTex,
      roughness: 0.46,
      metalness: 0.34,
      side: THREE.DoubleSide,
    });
    const deckMesh = new THREE.Mesh(deckGeo, deckMat);
    deckMesh.castShadow = true;
    deckMesh.receiveShadow = true;
    rampObstacle.add(deckMesh);

    // Side structural steel truss walls + rear vertical steel backplate grounding the ramp solidly onto y = 0
    const buildSideWall = (wx: number, flip: boolean) => {
      const sPos: number[] = [];
      const sIdx: number[] = [];
      for (let iz = 0; iz <= zSegs; iz++) {
        const tz = iz / zSegs;
        const wz = zStart + tz * spec.length;
        const wy = Math.max(0.015, sampleRampHeight(wx, wz, frontZ));
        sPos.push(wx, 0, wz, wx, wy, wz);
      }
      for (let iz = 0; iz < zSegs; iz++) {
        const i0 = iz * 2;
        if (!flip) {
          sIdx.push(i0, i0 + 1, i0 + 2, i0 + 2, i0 + 1, i0 + 3);
        } else {
          sIdx.push(i0, i0 + 2, i0 + 1, i0 + 2, i0 + 3, i0 + 1);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(sPos, 3));
      g.setIndex(sIdx);
      g.computeVertexNormals();
      disposables.push(g);
      return g;
    };

    const sideWallL = new THREE.Mesh(buildSideWall(spec.xMax, true), heavySteelMat);
    sideWallL.castShadow = true;
    sideWallL.receiveShadow = true;
    const sideWallR = new THREE.Mesh(buildSideWall(spec.xMin, false), heavySteelMat);
    sideWallR.castShadow = true;
    sideWallR.receiveShadow = true;
    rampObstacle.add(sideWallL, sideWallR);

    // Rear closing bulkhead at z = zStart + spec.length
    const backPos: number[] = [];
    const backIdx: number[] = [];
    const zBack = zStart + spec.length;
    for (let ix = 0; ix <= xSegs; ix++) {
      const tx = ix / xSegs;
      const wx = spec.xMin + tx * (spec.xMax - spec.xMin);
      const wy = Math.max(0.015, sampleRampHeight(wx, zBack, frontZ));
      backPos.push(wx, 0, zBack, wx, wy, zBack);
    }
    for (let ix = 0; ix < xSegs; ix++) {
      const i0 = ix * 2;
      backIdx.push(i0, i0 + 1, i0 + 2, i0 + 2, i0 + 1, i0 + 3);
    }
    const backGeo = new THREE.BufferGeometry();
    backGeo.setAttribute('position', new THREE.Float32BufferAttribute(backPos, 3));
    backGeo.setIndex(backIdx);
    backGeo.computeVertexNormals();
    const backWall = new THREE.Mesh(backGeo, heavySteelMat);
    backWall.castShadow = true;
    backWall.receiveShadow = true;
    rampObstacle.add(backWall);

    // Heavy bolted steel floor baseplate & orange outer curb rail along the ramp crest
    const rampW = spec.xMax - spec.xMin;
    const rampBaseGeo = new THREE.BoxGeometry(rampW + 0.45, 0.06, spec.length + 0.5);
    const rampBase = new THREE.Mesh(rampBaseGeo, heavySteelMat);
    rampBase.position.set(0.5 * (spec.xMin + spec.xMax), 0.03, zStart + spec.length * 0.5);
    rampBase.receiveShadow = true;
    rampObstacle.add(rampBase);

    const pillarSupportGeo = new THREE.BoxGeometry(0.18, 1.0, 0.18);
    for (const tz of [0.35, 0.68, 0.96]) {
      const wz = zStart + tz * spec.length;
      const hOuter = sampleRampHeight(spec.xMax - 0.1, wz, frontZ);
      if (hOuter > 0.25) {
        const strut = new THREE.Mesh(pillarSupportGeo, orangeRailMat);
        strut.scale.set(1, hOuter, 1);
        strut.position.set(spec.xMax + 0.06, hOuter * 0.5, wz);
        strut.castShadow = true;
        rampObstacle.add(strut);
      }
    }
    disposables.push(deckGeo, deckMat, backGeo, rampBaseGeo, pillarSupportGeo);
  }

  // 5. Staggered Concrete Pillars (permanently positioned in their -38m lane!)
  const pillarsObstacle = new THREE.Group();
  pillarsObstacle.name = 'Obstacle_BeamNG_Pillars';
  pillarsObstacle.visible = true;
  pillarsObstacle.position.x = PERMANENT_OBSTACLE_LANES.pillars;
  {
    const spec = OBSTACLE_SPEC.pillars;
    for (const cyl of spec.cylinders) {
      const pz = frontZ + cyl.zOff;
      const colGeo = new THREE.CylinderGeometry(cyl.r, cyl.r, spec.height, 28);
      const colMesh = new THREE.Mesh(colGeo, concreteMat);
      colMesh.position.set(cyl.x, spec.height * 0.5, pz);
      colMesh.castShadow = true;
      colMesh.receiveShadow = true;
      pillarsObstacle.add(colMesh);

      const collarGeo = new THREE.CylinderGeometry(cyl.r + 0.10, cyl.r + 0.16, 0.24, 24);
      const collar = new THREE.Mesh(collarGeo, heavySteelMat);
      collar.position.set(cyl.x, 0.12, pz);
      collar.receiveShadow = true;
      pillarsObstacle.add(collar);

      const bandGeo = new THREE.CylinderGeometry(cyl.r + 0.012, cyl.r + 0.012, 0.42, 28);
      const bandA = new THREE.Mesh(bandGeo, hazardMat);
      bandA.position.set(cyl.x, 0.95, pz);
      const bandB = new THREE.Mesh(bandGeo, orangeRailMat);
      bandB.position.set(cyl.x, 2.35, pz);
      pillarsObstacle.add(bandA, bandB);

      const capGeo = new THREE.CylinderGeometry(cyl.r + 0.06, cyl.r + 0.06, 0.14, 24);
      const cap = new THREE.Mesh(capGeo, heavySteelMat);
      cap.position.set(cyl.x, spec.height + 0.07, pz);
      pillarsObstacle.add(cap);

      disposables.push(colGeo, collarGeo, bandGeo, capGeo);
    }
  }

  // 6. Stepped Beveled Concrete Suspension/Axle-Breaker Blocks (permanently positioned in their -51m lane!)
  const blocksObstacle = new THREE.Group();
  blocksObstacle.name = 'Obstacle_BeamNG_Blocks';
  blocksObstacle.visible = true;
  blocksObstacle.position.x = PERMANENT_OBSTACLE_LANES.blocks;
  {
    const spec = OBSTACLE_SPEC.blocks;
    for (const blk of spec.items) {
      const zCenter = frontZ + blk.zOff;
      const shape = new THREE.Shape();
      // Profile in (Z_local, Y) where Z_local goes from -halfD (leading front) to +halfD (trailing rear)
      shape.moveTo(-blk.halfD, 0);
      shape.lineTo(blk.halfD, 0);
      shape.lineTo(blk.halfD, blk.height);
      shape.lineTo(-blk.halfD + blk.bevel, blk.height);
      shape.closePath();

      const blockGeo = new THREE.ExtrudeGeometry(shape, {
        depth: blk.halfW * 2,
        bevelEnabled: false,
      });
      blockGeo.translate(0, 0, -blk.halfW);
      // Rotate around Y so shape +X maps to world +Z and extrude depth maps to world X
      blockGeo.rotateY(-Math.PI / 2);

      const blockMesh = new THREE.Mesh(blockGeo, concreteMat);
      blockMesh.position.set(blk.x, 0, zCenter);
      blockMesh.castShadow = true;
      blockMesh.receiveShadow = true;
      blocksObstacle.add(blockMesh);

      // High-visibility yellow/black steel leading strike plate flush with leading bevel!
      const bevelLen = Math.hypot(blk.bevel, blk.height);
      const bevelAngle = Math.atan2(blk.height, blk.bevel);
      const strikeGeo = new THREE.BoxGeometry(blk.halfW * 2 + 0.02, 0.04, bevelLen);
      const strikePlate = new THREE.Mesh(strikeGeo, hazardMat);
      strikePlate.position.set(blk.x, blk.height * 0.5 + 0.015, zCenter - blk.halfD + blk.bevel * 0.5 - 0.01);
      strikePlate.rotation.x = -bevelAngle;
      blocksObstacle.add(strikePlate);

      // Steel anchor curb plate at base
      const plateGeo = new THREE.BoxGeometry(blk.halfW * 2 + 0.36, 0.05, blk.halfD * 2 + 0.36);
      const plate = new THREE.Mesh(plateGeo, heavySteelMat);
      plate.position.set(blk.x, 0.025, zCenter);
      plate.receiveShadow = true;
      blocksObstacle.add(plate);

      disposables.push(blockGeo, strikeGeo, plateGeo);
    }
  }

  // 7. Heavy Steel Wedge Plow (permanently positioned in its -64m lane!)
  const wedgeObstacle = new THREE.Group();
  wedgeObstacle.name = 'Obstacle_BeamNG_Wedge';
  wedgeObstacle.visible = true;
  wedgeObstacle.position.x = PERMANENT_OBSTACLE_LANES.wedge;
  {
    const spec = OBSTACLE_SPEC.wedge;
    const zStart = frontZ + spec.zStartOffset;
    const shape = new THREE.Shape();
    // Triangular plow footprint in (X_local, Z_local) extruded vertically by spec.height
    shape.moveTo(0, 0);
    shape.lineTo(spec.halfW, spec.length);
    shape.lineTo(-spec.halfW, spec.length);
    shape.closePath();

    const wedgeGeo = new THREE.ExtrudeGeometry(shape, {
      depth: spec.height,
      bevelEnabled: false,
    });
    // Extrude is along +Z; rotateX(+PI/2) maps shape (x, y) -> (x, 0, y) and extrude depth -> -Y, so rotateX(-PI/2) maps (x, y) -> (x, 0, -y)!
    // Easier & exact: build prism directly by rotating shape so y->+Z, depth->+Y:
    wedgeGeo.rotateX(Math.PI / 2);
    wedgeGeo.translate(0, spec.height, 0);

    const wedgeMesh = new THREE.Mesh(wedgeGeo, heavySteelMat);
    wedgeMesh.position.set(spec.tipX, 0, zStart);
    wedgeMesh.castShadow = true;
    wedgeMesh.receiveShadow = true;
    wedgeObstacle.add(wedgeMesh);

    // Hazard-striped steel cheek bumper strips along both leading angled blades
    const cheekLen = Math.hypot(spec.halfW, spec.length);
    const cheekAngle = Math.atan2(spec.halfW, spec.length);
    const stripGeo = new THREE.BoxGeometry(0.06, 0.42, cheekLen);
    for (const side of [-1, 1] as const) {
      const strip = new THREE.Mesh(stripGeo, hazardMat);
      strip.position.set(
        spec.tipX + side * (spec.halfW * 0.5 + 0.025),
        0.52,
        zStart + spec.length * 0.5
      );
      strip.rotation.y = side * cheekAngle;
      strip.castShadow = true;
      wedgeObstacle.add(strip);
    }

    // Orange high-visibility nose blade & steel floor anchor base
    const nosePostGeo = new THREE.CylinderGeometry(0.08, 0.11, spec.height + 0.12, 16);
    const nosePost = new THREE.Mesh(nosePostGeo, orangeRailMat);
    nosePost.position.set(spec.tipX, (spec.height + 0.12) * 0.5, zStart + 0.04);
    nosePost.castShadow = true;
    wedgeObstacle.add(nosePost);

    const baseGeo = new THREE.BoxGeometry(spec.halfW * 2 + 0.5, 0.06, spec.length + 0.5);
    const base = new THREE.Mesh(baseGeo, heavySteelMat);
    base.position.set(spec.tipX, 0.03, zStart + spec.length * 0.5);
    base.receiveShadow = true;
    wedgeObstacle.add(base);

    disposables.push(wedgeGeo, stripGeo, nosePostGeo, baseGeo);
  }

  // 8. Staggered Concrete Axle-Breaker Ridges + Permanent Suspension Articulation Course (x = -13m!)
  const bumpsObstacle = new THREE.Group();
  bumpsObstacle.name = 'Obstacle_BeamNG_Bumps';
  bumpsObstacle.visible = true;
  bumpsObstacle.position.x = PERMANENT_OBSTACLE_LANES.bumps;
  {
    const spec = OBSTACLE_SPEC.bumps;
    for (const ridge of spec.ridges) {
      const zCenter = frontZ + ridge.zOff;
      const width = ridge.xMax - ridge.xMin;
      const xCenter = 0.5 * (ridge.xMin + ridge.xMax);

      // Parabolic ridge cross-section matching exact physics formula: y = height * (1 - (dz/halfD)^2)
      const shape = new THREE.Shape();
      const segs = 12;
      shape.moveTo(-ridge.halfD, 0);
      for (let i = 0; i <= segs; i++) {
        const u = -1 + (2 * i) / segs;
        shape.lineTo(u * ridge.halfD, ridge.height * Math.max(0, 1 - u * u));
      }
      shape.lineTo(ridge.halfD, 0);
      shape.closePath();

      const ridgeGeo = new THREE.ExtrudeGeometry(shape, {
        depth: width,
        bevelEnabled: false,
      });
      ridgeGeo.translate(0, 0, -width * 0.5);
      ridgeGeo.rotateY(-Math.PI / 2);

      const ridgeMesh = new THREE.Mesh(ridgeGeo, concreteMat);
      ridgeMesh.position.set(xCenter, 0, zCenter);
      ridgeMesh.castShadow = true;
      ridgeMesh.receiveShadow = true;
      bumpsObstacle.add(ridgeMesh);

      // High-visibility hazard crest stripe across top of each ridge
      const crestGeo = new THREE.BoxGeometry(width + 0.02, 0.035, 0.24);
      const crest = new THREE.Mesh(crestGeo, hazardMat);
      crest.position.set(xCenter, ridge.height - 0.01, zCenter);
      bumpsObstacle.add(crest);

      disposables.push(ridgeGeo, crestGeo);
    }

  }

  // 9. Euro NCAP 1,400 kg AE-MDB Mobile Deformable Barrier Trolley (4 rolling wheels + crushable honeycomb nose!)
  const mdbTrolley = new THREE.Group();
  mdbTrolley.name = 'EuroNCAP_AE_MDB_Trolley';
  mdbTrolley.visible = false;
  let mdbHoneycomb!: THREE.Mesh;
  const mdbWheels: THREE.Mesh[] = [];
  {
    const sledMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#27313e'),
      roughness: 0.42,
      metalness: 0.72,
    });
    const tireMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#14161a'),
      roughness: 0.84,
      metalness: 0.06,
    });
    const rimMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#cbd5e1'),
      roughness: 0.34,
      metalness: 0.78,
    });
    const fiducialRedMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ef4444'),
      roughness: 0.38,
      metalness: 0.14,
    });
    disposables.push(sledMat, tireMat, rimMat, fiducialRedMat);

    // Main steel test sled frame (shifted slightly +X behind the -X honeycomb block)
    const chassisGeo = new THREE.BoxGeometry(2.35, 0.36, 1.54);
    const chassis = new THREE.Mesh(chassisGeo, sledMat);
    chassis.position.set(0.32, 0.46, 0);
    chassis.castShadow = true;
    chassis.receiveShadow = true;
    mdbTrolley.add(chassis);

    // Upper Euro NCAP yellow/black hazard calibration cowling + steel ballast box
    const cowlGeo = new THREE.BoxGeometry(2.1, 0.44, 1.48);
    const cowl = new THREE.Mesh(cowlGeo, [
      sledMat,
      heavySteelMat,
      hazardMat,
      sledMat,
      hazardMat,
      hazardMat,
    ]);
    cowl.position.set(0.42, 0.84, 0);
    cowl.castShadow = true;
    cowl.receiveShadow = true;
    mdbTrolley.add(cowl);

    // Rear calibration mast & high-speed camera fiducial beacons
    const mastGeo = new THREE.BoxGeometry(0.14, 0.55, 1.38);
    const mast = new THREE.Mesh(mastGeo, orangeRailMat);
    mast.position.set(1.36, 1.24, 0);
    mast.castShadow = true;
    mdbTrolley.add(mast);

    const markerGeo = new THREE.CylinderGeometry(0.09, 0.09, 0.04, 16);
    markerGeo.rotateX(Math.PI / 2);
    for (const sz of [-0.75, 0.75]) {
      const mk = new THREE.Mesh(markerGeo, fiducialRedMat);
      mk.position.set(0.42, 0.88, sz);
      mdbTrolley.add(mk);
    }

    // Backing steel mounting plate directly behind the deformable aluminum honeycomb face
    const mountPlateGeo = new THREE.BoxGeometry(0.12, 0.76, 1.66);
    const mountPlate = new THREE.Mesh(mountPlateGeo, heavySteelMat);
    mountPlate.position.set(-0.92, 0.62, 0);
    mountPlate.castShadow = true;
    mdbTrolley.add(mountPlate);

    // Crushable Multi-Cell Aluminum Honeycomb Deformable Block on the -X strike face
    // Pivoted cleanly at its rear mounting face (x = -0.98) so scaling X compresses the nose naturally!
    const honeyDepth = 0.56;
    const honeyGeo = new THREE.BoxGeometry(honeyDepth, 0.62, 1.66);
    honeyGeo.translate(-honeyDepth * 0.5, 0, 0);
    mdbHoneycomb = new THREE.Mesh(honeyGeo, honeycombMat);
    mdbHoneycomb.position.set(-0.96, 0.58, 0);
    mdbHoneycomb.castShadow = true;
    mdbHoneycomb.receiveShadow = true;
    mdbTrolley.add(mdbHoneycomb);

    // 4 heavy rolling rubber tires + metallic hubs (radius = 0.34 m)
    const wheelGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.24, 22);
    wheelGeo.rotateX(Math.PI / 2);
    const hubGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.255, 14);
    hubGeo.rotateX(Math.PI / 2);
    for (const [wx, wz] of [
      [-0.58, 0.82],
      [-0.58, -0.82],
      [1.06, 0.82],
      [1.06, -0.82],
    ] as Array<[number, number]>) {
      const wheel = new THREE.Mesh(wheelGeo, tireMat);
      wheel.position.set(wx, 0.34, wz);
      wheel.castShadow = true;
      const hub = new THREE.Mesh(hubGeo, rimMat);
      wheel.add(hub);
      mdbTrolley.add(wheel);
      mdbWheels.push(wheel);
    }

    disposables.push(
      chassisGeo,
      cowlGeo,
      mastGeo,
      markerGeo,
      mountPlateGeo,
      honeyGeo,
      wheelGeo,
      hubGeo
    );
  }

  return {
    offset40Barrier,
    small25Barrier,
    poleBarrier,
    rampObstacle,
    pillarsObstacle,
    blocksObstacle,
    wedgeObstacle,
    bumpsObstacle,
    mdbTrolley,
    mdbHoneycomb,
    mdbWheels,
  };
}

export function buildAutomotiveStudio(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  isSoftwareGl: boolean,
  maxAnisotropy = 8,
  cloudMap?: THREE.Texture
): StudioRig {
  const group = new THREE.Group();
  group.name = 'BMW_GridMap_ProvingGround';
  scene.add(group);

  const disposables: Array<{ dispose: () => void }> = [];

  // 1. Expansive 600m x 600m Photorealistic PBR Concrete Grid Map Floor (exact 10m/5m/1m squares!)
  const floorMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#dfdcd5'),
    map: textures.gridMapLight,
    bumpMap: textures.floorGrainBump,
    bumpScale: 0.016,
    roughnessMap: textures.floorRoughnessMap,
    roughness: 0.88,
    metalness: 0.0,
    envMapIntensity: 0.45,
  });

  // Rain puddles on the Grid concrete (same zero-extra-pass recipe as
  // Highway/Lago): irregular multi-scale noise mask, near-mirror roughness
  // inside the puddle, grey-sky Fresnel reflection added after lighting —
  // bright at grazing angles, dark from above, like real water under an
  // overcast sky. Dry day: uRainAmount 0, floor untouched.
  const puddleUniforms = {
    uRainAmount: { value: 0.0 },
    uSnowAmount: { value: 0.0 },
    uIsNight: { value: 0.0 },
    uRainTime: { value: 0.0 },
    uSkyHorizon: { value: new THREE.Color('#939ea9') },
    uSkyZenith: { value: new THREE.Color('#3d4a58') },
    uRoadReflMap: { value: null as THREE.Texture | null },
    uRoadReflMatrix: { value: new THREE.Matrix4() },
    uRoadReflEnabled: { value: 0.0 },
    uRoadReflTexel: { value: new THREE.Vector2(1 / 512, 1 / 288) },
  };
  floorMat.onBeforeCompile = (shader) => {
    shader.uniforms.uRainAmount = puddleUniforms.uRainAmount;
    shader.uniforms.uSnowAmount = puddleUniforms.uSnowAmount;
    shader.uniforms.uIsNight = puddleUniforms.uIsNight;
    shader.uniforms.uRainTime = puddleUniforms.uRainTime;
    shader.uniforms.uSkyHorizon = puddleUniforms.uSkyHorizon;
    shader.uniforms.uSkyZenith = puddleUniforms.uSkyZenith;
    shader.uniforms.uRoadReflMap = puddleUniforms.uRoadReflMap;
    shader.uniforms.uRoadReflMatrix = puddleUniforms.uRoadReflMatrix;
    shader.uniforms.uRoadReflEnabled = puddleUniforms.uRoadReflEnabled;
    shader.uniforms.uRoadReflTexel = puddleUniforms.uRoadReflTexel;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         varying vec3 vGridWorldPos;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
         vGridWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         varying vec3 vGridWorldPos;
         uniform float uRainAmount;
         uniform float uSnowAmount;
         uniform float uIsNight;
         uniform float uRainTime;
         uniform vec3 uSkyHorizon;
         uniform vec3 uSkyZenith;
         ${ROAD_PLANAR_REFL_DECLARATIONS}
         ${SURFACE_VARIATION_GLSL}
         float gridHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
         float gridNoise(vec2 p) {
           vec2 i = floor(p); vec2 f = fract(p);
           vec2 u = f * f * (3.0 - 2.0 * f);
           return mix(mix(gridHash(i), gridHash(i + vec2(1.0, 0.0)), u.x),
                      mix(gridHash(i + vec2(0.0, 1.0)), gridHash(i + vec2(1.0, 1.0)), u.x), u.y);
         }`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
         float gridMacroNoise = svFbm2(vGridWorldPos.xz * 0.042 + vec2(2.3, -4.1));
         float gridCrack = 0.0;
         float gridTyre = 0.0;
         float gridSnow = 0.0;
         if (uSnowAmount > 0.01) {
           float sn1 = gridNoise(vGridWorldPos.xz * 0.045);
           float sn2 = gridNoise(vGridWorldPos.xz * 0.22 + vec2(4.7, 9.3));
           float sn3 = gridNoise(vGridWorldPos.xz * 1.4 + vec2(11.1, 2.9));
           float snMask = sn1 * 0.55 + sn2 * 0.30 + sn3 * 0.15;
           // Patchy first, then a full blanket: grid paint disappears
           // under the cover as accumulation completes.
           gridSnow = smoothstep(1.04 - uSnowAmount * 1.18, 1.30 - uSnowAmount * 1.18, snMask);
           vec3 snowAlbedo = mix(vec3(0.68, 0.73, 0.80), vec3(0.84, 0.87, 0.91), sn3);
           diffuseColor.rgb = mix(diffuseColor.rgb, snowAlbedo, gridSnow * 0.97);
         }
         {
           float dryFade = 1.0 - gridSnow;
           float gridMid = svNoise2(vGridWorldPos.xz * 0.15 + vec2(-3.7, 6.4));
           float gridTone = 1.0 + (gridMacroNoise - 0.5) * 0.095;
           vec3 gridTint = mix(vec3(0.97, 0.985, 1.015), vec3(1.02, 1.00, 0.97), gridMid);
           diffuseColor.rgb *= mix(vec3(1.0), gridTint * gridTone, dryFade);

           float camDist = length(cameraPosition - vGridWorldPos);
           gridCrack = svRoadCracks(vGridWorldPos.xz, camDist) * dryFade;
           // Subtle launch-corridor wheel tracks + sparse proving-ground scuffs
           float mainTrack = svLaneTyrePair(vGridWorldPos.x, 0.0, 0.88, vGridWorldPos.z)
             * smoothstep(-14.0, -4.0, vGridWorldPos.z)
             * (1.0 - smoothstep(98.0, 104.0, vGridWorldPos.z));
           float scuff = svRoadScuffs(vGridWorldPos.xz * vec2(0.85, 0.75)) * 0.55;
           gridTyre = clamp(mainTrack * 0.78 + scuff, 0.0, 1.0) * dryFade;

           diffuseColor.rgb *= 1.0 - gridTyre * 0.105;
           diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.52, gridCrack * 0.42);
         }`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
         roughnessFactor = clamp(
           roughnessFactor - (gridMacroNoise - 0.5) * 0.11 - gridTyre * 0.065 + gridCrack * 0.055,
           0.08, 0.98
         );
         if (gridSnow > 0.01) {
           roughnessFactor = mix(roughnessFactor, 0.92, gridSnow);
         }
         float gridWet = max(uRainAmount, uRoadReflEnabled * 0.92) * (1.0 - gridSnow);
         float gridPuddle = 0.0;
         float gridDamp = 0.0;
         if (gridWet > 0.01) {
           float p1 = gridNoise(vGridWorldPos.xz * 0.065);
           float p2 = gridNoise(vGridWorldPos.xz * 0.19 + vec2(7.2, 3.4));
           float p3 = gridNoise(vGridWorldPos.xz * 0.52 + vec2(13.7, 9.1));
           float mask = p1 * 0.60 + p2 * 0.28 + p3 * 0.12;
           gridPuddle = smoothstep(0.49, 0.66, mask) * gridWet;
           gridDamp = smoothstep(0.32, 0.56, mask) * gridWet;
           roughnessFactor = mix(roughnessFactor, 0.04, gridPuddle * 0.94);
           roughnessFactor *= mix(1.0, 0.58, gridWet * (1.0 - gridPuddle));
         }`
      )
      // Inject BEFORE tone mapping (opaque_fragment): planar mirror and sky
      // uniforms are linear HDR colors processed by ACES + sRGB.
      .replace(
        '#include <opaque_fragment>',
        `#include <opaque_fragment>
         if (gridWet > 0.01) {
           vec3 gridView = normalize(cameraPosition - vGridWorldPos);
           float fres = pow(1.0 - clamp(gridView.y, 0.0, 1.0), 2.5);
           vec3 skyRefl = mix(uSkyZenith, uSkyHorizon, clamp(0.35 + fres * 0.85, 0.0, 1.0));
           vec3 reflCol = uRoadReflEnabled > 0.5
             ? sampleRoadPlanarRefl(vGridWorldPos, gridPuddle, uRainTime)
             : skyRefl * (1.36 - 0.50 * uIsNight);
           // Wet concrete darkening around puddles so sharp mirrors pop clearly
           gl_FragColor.rgb *= mix(1.0, 0.56, gridWet * (0.65 + 0.35 * gridDamp));
           // Puddles: sharp mirror reflection scaled by Fresnel (strongest at low viewing angles)
           float puddleReflW = gridPuddle * (0.28 + 0.72 * fres);
           gl_FragColor.rgb = mix(gl_FragColor.rgb, reflCol, puddleReflW);
           // Damp asphalt: softer vertically-streaked reflection (long light streaks!)
           float dampReflW = gridWet * (1.0 - gridPuddle) * (0.10 + 0.52 * fres);
           gl_FragColor.rgb = mix(gl_FragColor.rgb, reflCol * 0.92, dampReflW);
         }
         if (gridSnow > 0.01) {
           // Sparse crystal sparkle in the snow blanket (hash cells,
           // strongest at grazing view angles, never a white-out).
           vec3 gridViewS = normalize(cameraPosition - vGridWorldPos);
           float fresS = pow(1.0 - clamp(gridViewS.y, 0.0, 1.0), 2.0);
           float sparkle = step(0.9965, gridHash(floor(vGridWorldPos.xz * 85.0)));
           gl_FragColor.rgb += vec3(0.75, 0.82, 0.92) * sparkle * gridSnow *
             (0.10 + 0.5 * fresS) * (1.0 - 0.55 * uIsNight);
         }`
      );
  };
  floorMat.customProgramCacheKey = () => 'grid-rain-puddles-snow-planar-v6';

  const floorGeo = new THREE.PlaneGeometry(GRID_MAP_SPEC.floorSize, GRID_MAP_SPEC.floorSize);
  floorGeo.rotateX(-Math.PI / 2);
  const floorMesh = new THREE.Mesh(floorGeo, floorMat);
  floorMesh.position.set(0, 0, 50); // Centered around the 100m test corridor so 250m+ extends behind AND past the wall!
  floorMesh.receiveShadow = true;
  group.add(floorMesh);
  disposables.push(floorGeo, floorMat);

  // 2. Crisp 100m Proving-Ground Test Lane Leading Straight from Car Nose (+2.397m) to Wall (+102.397m)
  const laneLength = GRID_MAP_SPEC.wallClearDistanceM + 14; // -11.6m to +102.4m
  const laneCenterZ = GRID_MAP_SPEC.wallFrontZ - laneLength / 2;

  const laneLineMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#cf6226'), // worn safety orange, desaturated
    roughness: 0.55,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const centerDashMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#334155'),
    roughness: 0.6,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  patchWornLanePaint(laneLineMat, {
    key: 'grid-lane-orange',
    wearStrength: 0.28,
    baseSurfaceHex: '#6c6b66',
  });
  patchWornLanePaint(centerDashMat, {
    key: 'grid-lane-dash',
    wearStrength: 0.30,
    baseSurfaceHex: '#6c6b66',
  });
  disposables.push(laneLineMat, centerDashMat);

  // Left & Right continuous orange corridor edge stripes (x = +/-3.2 m)
  const edgeStripeGeo = new THREE.PlaneGeometry(0.14, laneLength);
  edgeStripeGeo.rotateX(-Math.PI / 2);
  disposables.push(edgeStripeGeo);
  for (const side of [-1, 1] as const) {
    const stripe = new THREE.Mesh(edgeStripeGeo, laneLineMat);
    stripe.position.set(side * GRID_MAP_SPEC.laneHalfWidth, 0.014, laneCenterZ);
    group.add(stripe);
  }

  // Subtle painted guide lines for ALL permanent spaced side lanes (18m apart, wide clear buffer from center wall!)
  const sideLaneGuideGeo = new THREE.PlaneGeometry(0.10, 96);
  sideLaneGuideGeo.rotateX(-Math.PI / 2);
  disposables.push(sideLaneGuideGeo);
  for (const laneX of [
    PERMANENT_OBSTACLE_LANES['double-wedge'],
    PERMANENT_OBSTACLE_LANES['step-drop'],
    PERMANENT_OBSTACLE_LANES['split-wall'],
    PERMANENT_OBSTACLE_LANES.wedge,
    PERMANENT_OBSTACLE_LANES.blocks,
    PERMANENT_OBSTACLE_LANES.pillars,
    PERMANENT_OBSTACLE_LANES.ramp,
    PERMANENT_OBSTACLE_LANES.bumps,
    PERMANENT_OBSTACLE_LANES.pole,
    PERMANENT_OBSTACLE_LANES.offset40,
    PERMANENT_OBSTACLE_LANES.small25,
    PERMANENT_OBSTACLE_LANES['stunt-jump'],
    PERMANENT_OBSTACLE_LANES['half-ramp'],
    PERMANENT_OBSTACLE_LANES.bollard,
    PERMANENT_OBSTACLE_LANES['mega-ramp'],
    PERMANENT_OBSTACLE_LANES['narrow-gate'],
    ...CRASH_EXTENSION_TYPES.map((t) => PERMANENT_OBSTACLE_LANES[t]),
  ]) {
    const halfW = 2.6;
    for (const s of [-1, 1] as const) {
      const guide = new THREE.Mesh(sideLaneGuideGeo, centerDashMat);
      guide.position.set(laneX + s * halfW, 0.012, 54);
      group.add(guide);
    }
  }

  // Crisp Start-Line Transverse Bar at 0 m directly in front of car nose (z = +2.40 m)
  const startBarGeo = new THREE.PlaneGeometry(GRID_MAP_SPEC.laneHalfWidth * 2, 0.22);
  startBarGeo.rotateX(-Math.PI / 2);
  const startBar = new THREE.Mesh(startBarGeo, laneLineMat);
  startBar.position.set(0, 0.015, BMW_DIMS.halfLength + 0.12);
  group.add(startBar);
  disposables.push(startBarGeo);

  // Instanced dashed centerline leading cleanly from car nose to the 100 m wall
  const dashGeo = new THREE.PlaneGeometry(0.10, 2.2);
  dashGeo.rotateX(-Math.PI / 2);
  const dashCount = 19;
  const dashInst = new THREE.InstancedMesh(dashGeo, centerDashMat, dashCount);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < dashCount; i++) {
    const zPos = BMW_DIMS.halfLength + 4.5 + i * 5.0;
    dummy.position.set(0, 0.014, zPos);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    dashInst.setMatrixAt(i, dummy.matrix);
  }
  dashInst.instanceMatrix.needsUpdate = true;
  dashInst.computeBoundingSphere();
  group.add(dashInst);
  disposables.push(dashGeo);

  // Painted Ground Distance Stencils every 20 m (20m, 40m, 60m, 80m) along the 100 m runway
  const laneMarkerGeo = new THREE.PlaneGeometry(3.2, 1.6);
  laneMarkerGeo.rotateX(-Math.PI / 2);
  disposables.push(laneMarkerGeo);

  const laneMarkerMats: Array<{
    mat: THREE.MeshStandardMaterial;
    lightTex: THREE.CanvasTexture;
    darkTex: THREE.CanvasTexture;
  }> = [];

  for (const distM of [20, 40, 60, 80]) {
    const lightTex = createLaneMarkerTexture(`${distM}m`, maxAnisotropy, true);
    const darkTex = createLaneMarkerTexture(`${distM}m`, maxAnisotropy, false);
    const mat = new THREE.MeshStandardMaterial({
      map: lightTex,
      roughness: 0.92,
      metalness: 0.0,
      envMapIntensity: 0.04,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const marker = new THREE.Mesh(laneMarkerGeo, mat);
    // Rotate 180 deg around Y so text reads right-side-up when looking from car toward the +Z wall!
    marker.rotation.y = Math.PI;
    marker.position.set(0, 0.018, BMW_DIMS.halfLength + distM);
    marker.renderOrder = 2;
    group.add(marker);
    laneMarkerMats.push({ mat, lightTex, darkTex });
    disposables.push(lightTex, darkTex, mat);
  }

  // Roadside Calibration Distance Marker Boards (25m, 50m, 75m, 100m) along both sides of the corridor
  const postMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#27303d'),
    roughness: 0.42,
    metalness: 0.72,
  });
  const basePlateGeo = new THREE.BoxGeometry(0.45, 0.06, 0.45);
  const signPostGeo = new THREE.CylinderGeometry(0.045, 0.05, 1.55, 10);
  const signBoardGeo = new THREE.BoxGeometry(1.35, 0.68, 0.07);
  disposables.push(postMat, basePlateGeo, signPostGeo, signBoardGeo);

  const gridSignMats: THREE.MeshStandardMaterial[] = [];
  const gridSignLightSources: SignLightSource[] = [];

  for (const distM of [25, 50, 75, 100]) {
    const signTex = createDistanceBoardTexture(`${distM}m`, maxAnisotropy);
    const signFaceMat = new THREE.MeshStandardMaterial({
      map: signTex,
      emissiveMap: signTex,
      emissive: new THREE.Color('#ffecd1'),
      emissiveIntensity: 0.08,
      roughness: 0.42,
      metalness: 0.08,
    });
    gridSignMats.push(signFaceMat);
    disposables.push(signTex, signFaceMat);

    const zPos =
      distM === 100
        ? GRID_MAP_SPEC.wallFrontZ - 2.6
        : Math.min(GRID_MAP_SPEC.wallFrontZ - 1.2, BMW_DIMS.halfLength + distM);
    const pylonX = 5.6;
    for (const side of [-1, 1] as const) {
      const pylon = new THREE.Group();
      pylon.position.set(side * pylonX, 0, zPos);

      const basePlate = new THREE.Mesh(basePlateGeo, postMat);
      basePlate.position.y = 0.03;
      pylon.add(basePlate);

      const post = new THREE.Mesh(signPostGeo, postMat);
      post.position.y = 0.80;
      pylon.add(post);

      // Face index 5 (-Z) looks back toward the car!
      const board = new THREE.Mesh(signBoardGeo, [
        postMat,
        postMat,
        postMat,
        postMat,
        signFaceMat,
        signFaceMat,
      ]);
      board.position.y = 1.48;
      pylon.add(board);

      group.add(pylon);
      gridSignLightSources.push({
        x: side * (pylonX - 0.55),
        y: 1.55,
        z: zPos - 0.55,
        color: '#ffb266',
        range: distM === 100 ? 22 : 17,
        weight: distM === 100 ? 1.25 : 1.0,
      });
    }
  }

  // Observation / Control Tower Booth beside the 100m wall (outside all crash lanes)
  // with selectively lit HDR windows that bloom warmly and reflect in the wet road.
  const boothWinTex = createNightWindowTextures(6, 3, 2026, maxAnisotropy);
  const boothBodyMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#181f2b'),
    roughness: 0.72,
    metalness: 0.35,
  });
  patchSurfaceWeathering(boothBodyMat, {
    key: 'grid-booth-body',
    macroScale: 0.08,
    macroColorAmp: 0.09,
    macroRoughAmp: 0.12,
    groundDirtStrength: 0.24,
    groundDirtHeight: 1.6,
    ledgeDirtStrength: 0.30,
    streakStrength: 0.11,
  });
  const boothWinMat = new THREE.MeshStandardMaterial({
    map: boothWinTex.map,
    emissiveMap: boothWinTex.emissiveMap,
    emissive: new THREE.Color('#fff2dc'),
    emissiveIntensity: 0.04,
    roughness: 0.16,
    metalness: 0.25,
  });
  const boothGeo = new THREE.BoxGeometry(8.5, 9.2, 6.2);
  const boothRoofGeo = new THREE.BoxGeometry(9.2, 0.45, 6.8);
  const boothGroup = new THREE.Group();
  boothGroup.position.set(17.8, 0, GRID_MAP_SPEC.wallFrontZ + 1.8);
  const boothMesh = new THREE.Mesh(boothGeo, [
    boothWinMat,
    boothWinMat,
    boothBodyMat,
    boothBodyMat,
    boothWinMat,
    boothWinMat,
  ]);
  boothMesh.position.y = 4.6;
  boothMesh.castShadow = !isSoftwareGl;
  boothMesh.receiveShadow = !isSoftwareGl;
  const boothRoof = new THREE.Mesh(boothRoofGeo, boothBodyMat);
  boothRoof.position.y = 9.42;
  boothGroup.add(boothMesh, boothRoof);
  group.add(boothGroup);
  disposables.push(
    boothWinTex.map,
    boothWinTex.emissiveMap,
    boothBodyMat,
    boothWinMat,
    boothGeo,
    boothRoofGeo
  );

  // 3. Composite Architectural 100 m Impact & Calibration Wall + Euro NCAP/IIHS Specialized Barriers!
  const impactWall = buildImpactWallAt100m(textures, disposables);
  group.add(impactWall);

  const {
    offset40Barrier,
    small25Barrier,
    poleBarrier,
    rampObstacle,
    pillarsObstacle,
    blocksObstacle,
    wedgeObstacle,
    bumpsObstacle,
    mdbTrolley,
    mdbHoneycomb,
    mdbWheels,
  } = buildSpecialCrashBarriers(textures, disposables);
  group.add(offset40Barrier);
  group.add(small25Barrier);
  group.add(poleBarrier);
  group.add(rampObstacle);
  group.add(pillarsObstacle);
  group.add(blocksObstacle);
  group.add(wedgeObstacle);
  group.add(bumpsObstacle);
  group.add(mdbTrolley);

  // 3B. 4 Additional Real Physical Crash Obstacles & Ramps (100% matched to OBSTACLE_SPEC — zero decorative fluff!)
  {
    const frontZ = GRID_MAP_SPEC.wallFrontZ;
    const steelDarkMat = new THREE.MeshStandardMaterial({
      color: '#1e2631',
      roughness: 0.48,
      metalness: 0.62,
    });
    const concreteMat = new THREE.MeshStandardMaterial({
      color: '#889099',
      roughness: 0.86,
      metalness: 0.05,
    });
    const safetyOrangeMat = new THREE.MeshStandardMaterial({
      color: '#ea580c',
      roughness: 0.42,
      metalness: 0.14,
    });
    const hazardYellowMat = new THREE.MeshStandardMaterial({
      color: '#eab308',
      roughness: 0.40,
      metalness: 0.12,
    });
    const redSteelMat = new THREE.MeshStandardMaterial({
      color: '#b91c1c',
      roughness: 0.40,
      metalness: 0.25,
    });
    disposables.push(steelDarkMat, concreteMat, safetyOrangeMat, hazardYellowMat, redSteelMat);

    // Helper: build exact solid ramp geometry directly from a physics height sampler
    const buildRampMesh = (
      xMin: number,
      xMax: number,
      zStartOffset: number,
      length: number,
      sampler: (x: number, z: number, wallZ: number) => number,
      mat: THREE.Material
    ): THREE.Mesh => {
      const z0 = frontZ + zStartOffset;
      const zSegs = 20;
      const positions: number[] = [];
      const addTri = (a: [number, number, number], b: [number, number, number], c: [number, number, number]) => {
        positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      };
      for (let iz = 0; iz < zSegs; iz++) {
        const za = z0 + (iz / zSegs) * length;
        const zb = z0 + ((iz + 1) / zSegs) * length;
        const ha = Math.max(0.015, sampler(0, za, frontZ));
        const hb = Math.max(0.015, sampler(0, zb, frontZ));
        // Top deck
        addTri([xMin, ha, za], [xMin, hb, zb], [xMax, hb, zb]);
        addTri([xMin, ha, za], [xMax, hb, zb], [xMax, ha, za]);
        // Left side cheek
        addTri([xMin, 0, za], [xMin, 0, zb], [xMin, hb, zb]);
        addTri([xMin, 0, za], [xMin, hb, zb], [xMin, ha, za]);
        // Right side cheek
        addTri([xMax, 0, za], [xMax, ha, za], [xMax, hb, zb]);
        addTri([xMax, 0, za], [xMax, hb, zb], [xMax, 0, zb]);
      }
      // Back wall face
      const zBack = z0 + length;
      const hBack = Math.max(0.015, sampler(0, zBack, frontZ));
      addTri([xMin, 0, zBack], [xMax, 0, zBack], [xMax, hBack, zBack]);
      addTri([xMin, 0, zBack], [xMax, hBack, zBack], [xMin, hBack, zBack]);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.computeVertexNormals();
      disposables.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      return mesh;
    };

    // (1) Full-Width Stunt Jump Ramp (x = +76m)
    const sjSpec = OBSTACLE_SPEC['stunt-jump'];
    const stuntJumpGroup = new THREE.Group();
    stuntJumpGroup.name = 'Obstacle_StuntJump';
    stuntJumpGroup.position.x = PERMANENT_OBSTACLE_LANES['stunt-jump'];
    stuntJumpGroup.add(
      buildRampMesh(
        -sjSpec.halfW,
        sjSpec.halfW,
        sjSpec.zStartOffset,
        sjSpec.length,
        sampleStuntJumpHeight,
        safetyOrangeMat
      )
    );
    const lipGeo = new THREE.BoxGeometry(sjSpec.halfW * 2, 0.08, 0.45);
    disposables.push(lipGeo);
    const lip = new THREE.Mesh(lipGeo, hazardYellowMat);
    lip.position.set(0, sjSpec.maxHeight - 0.04, frontZ + sjSpec.zStartOffset + sjSpec.length - 0.22);
    stuntJumpGroup.add(lip);
    group.add(stuntJumpGroup);

    // (2) Narrow 1-Wheel Kicker Ramp (x = +94m)
    const hrSpec = OBSTACLE_SPEC['half-ramp'];
    const halfRampGroup = new THREE.Group();
    halfRampGroup.name = 'Obstacle_HalfRamp';
    halfRampGroup.position.x = PERMANENT_OBSTACLE_LANES['half-ramp'];
    halfRampGroup.add(
      buildRampMesh(
        hrSpec.xMin,
        hrSpec.xMax,
        hrSpec.zStartOffset,
        hrSpec.length,
        sampleHalfRampHeight,
        hazardYellowMat
      )
    );
    group.add(halfRampGroup);

    // (3) 5-Post Steel Crash Bollards (x = +112m)
    const bSpec = OBSTACLE_SPEC.bollard;
    const bollardGroup = new THREE.Group();
    bollardGroup.name = 'Obstacle_Bollards';
    bollardGroup.position.x = PERMANENT_OBSTACLE_LANES.bollard;
    const bandGeo = new THREE.CylinderGeometry(0.255, 0.255, 0.18, 16);
    disposables.push(bandGeo);
    for (const post of bSpec.posts) {
      const pGeo = new THREE.CylinderGeometry(post.r, post.r, bSpec.height, 16);
      disposables.push(pGeo);
      const pMesh = new THREE.Mesh(pGeo, redSteelMat);
      pMesh.position.set(post.x, bSpec.height * 0.5, frontZ + post.zOff);
      pMesh.castShadow = true;
      pMesh.receiveShadow = true;
      bollardGroup.add(pMesh);

      const band = new THREE.Mesh(bandGeo, hazardYellowMat);
      band.position.set(post.x, bSpec.height * 0.72, frontZ + post.zOff);
      bollardGroup.add(band);
    }
    group.add(bollardGroup);

    // (4) V-Funnel Twin Angled Steel Crusher Walls (x = -112m)
    const swSpec = OBSTACLE_SPEC['split-wall'];
    const splitWallGroup = new THREE.Group();
    splitWallGroup.name = 'Obstacle_SplitWall';
    splitWallGroup.position.x = PERMANENT_OBSTACLE_LANES['split-wall'];
    const dxW = swSpec.outerHalfW - swSpec.innerGapHalfW;
    const wallLen = Math.hypot(swSpec.length, dxW);
    const wallAngle = Math.atan2(dxW, swSpec.length);
    const wingGeo = new THREE.BoxGeometry(0.55, swSpec.height, wallLen);
    const trimGeo = new THREE.BoxGeometry(0.62, 0.26, wallLen);
    disposables.push(wingGeo, trimGeo);
    const midZ = frontZ + swSpec.zStartOffset + swSpec.length * 0.5;
    const midX = (swSpec.outerHalfW + swSpec.innerGapHalfW) * 0.5 + 0.26;
    for (const side of [-1, 1] as const) {
      const wMesh = new THREE.Mesh(wingGeo, concreteMat);
      wMesh.position.set(side * midX, swSpec.height * 0.5, midZ);
      wMesh.rotation.y = side * wallAngle;
      wMesh.castShadow = true;
      wMesh.receiveShadow = true;
      splitWallGroup.add(wMesh);

      const tMesh = new THREE.Mesh(trimGeo, steelDarkMat);
      tMesh.position.set(side * midX, swSpec.height - 0.13, midZ);
      tMesh.rotation.y = side * wallAngle;
      splitWallGroup.add(tMesh);
    }
    group.add(splitWallGroup);

    // (5) Mega Launch Ramp 4.2m tall (x = +130m)
    const mrSpec = OBSTACLE_SPEC['mega-ramp'];
    const megaRampGroup = new THREE.Group();
    megaRampGroup.name = 'Obstacle_MegaRamp';
    megaRampGroup.position.x = PERMANENT_OBSTACLE_LANES['mega-ramp'];
    megaRampGroup.add(
      buildRampMesh(
        -mrSpec.halfW,
        mrSpec.halfW,
        mrSpec.zStartOffset,
        mrSpec.length,
        sampleMegaRampHeight,
        redSteelMat
      )
    );
    const mrLipGeo = new THREE.BoxGeometry(mrSpec.halfW * 2, 0.12, 0.6);
    disposables.push(mrLipGeo);
    const mrLip = new THREE.Mesh(mrLipGeo, hazardYellowMat);
    mrLip.position.set(0, mrSpec.maxHeight - 0.06, frontZ + mrSpec.zStartOffset + mrSpec.length - 0.3);
    megaRampGroup.add(mrLip);
    group.add(megaRampGroup);

    // (6) Double Alternating Whip-Roll Kickers (x = -148m)
    const dwGroup = new THREE.Group();
    dwGroup.name = 'Obstacle_DoubleWedge';
    dwGroup.position.x = PERMANENT_OBSTACLE_LANES['double-wedge'];
    for (const k of OBSTACLE_SPEC['double-wedge'].kickers) {
      dwGroup.add(
        buildRampMesh(
          k.xMin,
          k.xMax,
          k.zStartOff,
          k.length,
          (_x, z, wz) => sampleDoubleWedgeHeight(0.5 * (k.xMin + k.xMax), z, wz),
          safetyOrangeMat
        )
      );
    }
    group.add(dwGroup);

    // (7) Narrow Concrete Side-Shearing Gate (x = +148m)
    const ngSpec = OBSTACLE_SPEC['narrow-gate'];
    const narrowGateGroup = new THREE.Group();
    narrowGateGroup.name = 'Obstacle_NarrowGate';
    narrowGateGroup.position.x = PERMANENT_OBSTACLE_LANES['narrow-gate'];
    const blockW = ngSpec.outerHalfW - ngSpec.gapHalfW;
    const ngGeo = new THREE.BoxGeometry(blockW, ngSpec.height, ngSpec.depth);
    const ngStripeGeo = new THREE.BoxGeometry(blockW + 0.04, 0.28, ngSpec.depth + 0.04);
    disposables.push(ngGeo, ngStripeGeo);
    for (const side of [-1, 1] as const) {
      const cx = side * (ngSpec.gapHalfW + blockW * 0.5);
      const cz = frontZ + ngSpec.zStartOffset + ngSpec.depth * 0.5;
      const ngMesh = new THREE.Mesh(ngGeo, concreteMat);
      ngMesh.position.set(cx, ngSpec.height * 0.5, cz);
      ngMesh.castShadow = true;
      ngMesh.receiveShadow = true;
      narrowGateGroup.add(ngMesh);

      const stripe = new THREE.Mesh(ngStripeGeo, hazardYellowMat);
      stripe.position.set(cx, ngSpec.height * 0.55, cz);
      narrowGateGroup.add(stripe);
    }
    group.add(narrowGateGroup);

    // (8) 5-Step Concrete Stair-Drop Slabs (x = -130m)
    const sdSpec = OBSTACLE_SPEC['step-drop'];
    const stepDropGroup = new THREE.Group();
    stepDropGroup.name = 'Obstacle_StepDrop';
    stepDropGroup.position.x = PERMANENT_OBSTACLE_LANES['step-drop'];
    for (let i = 0; i < sdSpec.steps.length; i++) {
      const st = sdSpec.steps[i];
      const stGeo = new THREE.BoxGeometry(sdSpec.halfW * 2, st.height, st.length);
      disposables.push(stGeo);
      const stMesh = new THREE.Mesh(stGeo, i % 2 === 0 ? concreteMat : steelDarkMat);
      stMesh.position.set(0, st.height * 0.5, frontZ + sdSpec.zStartOffset + st.zOff + st.length * 0.5);
      stMesh.castShadow = true;
      stMesh.receiveShadow = true;
      stepDropGroup.add(stMesh);
    }
    group.add(stepDropGroup);
  }

  // 3B2. Crash-zone west extension (Hugo 2026-12-25: more crash
  // elements, organised like the suspension zone). Seven permanent
  // lanes continuing the crash row westward at the same 18 m spacing
  // (x=-166..-274, obstacles aligned z~102), geometry built directly
  // from CRASH_EXTENSION_SPEC primitives so visual = collision.
  // Painted border + "CRASH" entry stencil + per-lane name stencils;
  // the east suspension zone and its buffer stay untouched.
  {
    const frontZ = GRID_MAP_SPEC.wallFrontZ;
    const mat = (color: string, roughness = 0.6, metalness = 0.1) => {
      const m = new THREE.MeshStandardMaterial({ color, roughness, metalness });
      disposables.push(m);
      return m;
    };
    const styleMats: Record<CrashPrimitive['style'], THREE.Material> = {
      honeycomb: mat('#c8a028', 0.75, 0.05),
      trailer: mat('#e8e9ea', 0.5, 0.15),
      'underride-bar': mat('#b91c1c', 0.45, 0.3),
      guardrail: mat('#9aa4ae', 0.38, 0.75),
      concrete: mat('#889099', 0.86, 0.05),
      'car-body': mat('#31517d', 0.32, 0.35),
      'car-cabin': mat('#141a21', 0.22, 0.4),
      foam: mat('#e8e4da', 0.95, 0),
      barrel: mat('#ea580c', 0.55, 0.05),
      // Truck styles are rendered by buildTruckTrailer; these entries
      // only satisfy the exhaustive record.
      'trailer-wheel': mat('#17191c', 0.9, 0),
      'landing-gear': mat('#3a3e43', 0.55, 0.7),
      'side-guard': mat('#9aa1a7', 0.42, 0.8),
    };
    const darkMat = mat('#1e2631', 0.5, 0.6);
    const whiteMat = mat('#f2f3f4', 0.6, 0.05);
    const redMat = mat('#b91c1c', 0.4, 0.25);
    const yellowMat = mat('#eab308', 0.45, 0.1);
    const tireMat = mat('#17191c', 0.9, 0);
    const foamMats = [styleMats.foam, mat('#3b6ea5', 0.95, 0), mat('#c0453e', 0.95, 0)];

    const addBox = (
      parent: THREE.Group,
      material: THREE.Material,
      w: number, h: number, d: number,
      x: number, y: number, z: number,
      rotY = 0
    ): THREE.Mesh => {
      const geo = new THREE.BoxGeometry(w, h, d);
      disposables.push(geo);
      const mesh = new THREE.Mesh(geo, material);
      mesh.position.set(x, y, z);
      mesh.rotation.y = rotY;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };
    const addCylinder = (
      parent: THREE.Group,
      material: THREE.Material,
      r: number, h: number,
      x: number, y: number, z: number,
      rotZ = 0
    ): THREE.Mesh => {
      const geo = new THREE.CylinderGeometry(r, r, h, 18);
      disposables.push(geo);
      const mesh = new THREE.Mesh(geo, material);
      mesh.position.set(x, y, z);
      mesh.rotation.z = rotZ;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };

    const laneLabels: Record<string, string> = {
      'deformable-offset': 'DEFORM 40%',
      'truck-underride': 'TRUCK',
      guardrail: 'GUARDRAIL',
      corner45: 'CORNER 45',
      'parked-car': 'PARKED CAR',
      'foam-wall': 'FOAM WALL',
      barrels: 'BARRELS',
    };

    for (const type of CRASH_EXTENSION_TYPES) {
      const laneGroup = new THREE.Group();
      laneGroup.name = `Obstacle_${type}`;
      laneGroup.position.x = PERMANENT_OBSTACLE_LANES[type];
      const spec = CRASH_EXTENSION_SPEC[type];

      if (type === 'truck-underride') {
        // Detailed semi-trailer (buildTruckTrailer.ts) built to the
        // exact spec primitives; skip the generic box rendering.
        laneGroup.add(buildTruckTrailer(0, frontZ, disposables));
        group.add(laneGroup);
      } else {
      for (const p of spec.primitives) {
        const cz = frontZ + p.czOff;
        const cy = (p.yMin + p.yMax) / 2;
        const h = p.yMax - p.yMin;
        const rotY = ((p.angleDeg ?? 0) * Math.PI) / 180;
        if (p.shape === 'cylinder') {
          addCylinder(laneGroup, styleMats[p.style], p.halfW, h, p.cx, cy, cz);
          // Reflective white band (visual, inside the collider radius).
          addCylinder(laneGroup, whiteMat, p.halfW + 0.005, 0.16, p.cx, p.yMax - 0.22, cz);
          continue;
        }
        if (p.style === 'foam') {
          // Stacked foam blocks filling the exact collider volume.
          const cols = 4;
          const rows = 3;
          for (let c = 0; c < cols; c++) {
            for (let r = 0; r < rows; r++) {
              addBox(
                laneGroup, foamMats[(c + r) % foamMats.length],
                (p.halfW * 2) / cols - 0.04, h / rows - 0.04, p.halfD * 2 - 0.04,
                p.cx - p.halfW + ((c + 0.5) * p.halfW * 2) / cols,
                p.yMin + ((r + 0.5) * h) / rows,
                cz
              );
            }
          }
          continue;
        }
        addBox(laneGroup, styleMats[p.style], p.halfW * 2, h, p.halfD * 2, p.cx, cy, cz, rotY);

        // Per-style visual detail, all inside/behind the collider.
        if (p.style === 'honeycomb') {
          // Dark cell grid on the impact face.
          const faceZ = cz - p.halfD - 0.012;
          for (let i = 0; i < 6; i++) {
            addBox(laneGroup, darkMat, 0.05, h - 0.1, 0.025,
              p.cx - p.halfW + ((i + 0.5) * p.halfW * 2) / 6, cy, faceZ);
          }
          for (let i = 0; i < 3; i++) {
            addBox(laneGroup, darkMat, p.halfW * 2 - 0.1, 0.05, 0.025,
              p.cx, p.yMin + ((i + 0.5) * h) / 3, faceZ);
          }
          addBox(laneGroup, yellowMat, p.halfW * 2, 0.14, p.halfD * 2, p.cx, p.yMax + 0.07, cz);
        } else if (p.style === 'guardrail') {
          // Posts behind the rail (visual only; rail is the collider).
          const a = rotY;
          for (let i = 0; i < 7; i++) {
            const lz = -p.halfD + 1.5 + i * ((p.halfD * 2 - 3) / 6);
            const px = p.cx + Math.sin(a) * lz + Math.cos(a) * (p.halfW + 0.22);
            const pz = cz + Math.cos(a) * lz - Math.sin(a) * (p.halfW + 0.22);
            addBox(laneGroup, darkMat, 0.14, 0.78, 0.14, px, 0.39, pz, a);
          }
          // Yellow end terminal cap at the entry end.
          const ex = p.cx + Math.sin(a) * -p.halfD;
          const ez = cz + Math.cos(a) * -p.halfD;
          addBox(laneGroup, yellowMat, 0.4, 0.6, 0.5, ex, 0.55, ez, a);
        } else if (p.style === 'concrete' && type === 'corner45') {
          // Hazard stripes along the angled impact face.
          const a = rotY;
          for (let i = 0; i < 5; i++) {
            const lx = -p.halfW + ((i + 0.5) * p.halfW * 2) / 5;
            const px = p.cx + Math.cos(a) * lx + Math.sin(a) * (-p.halfD - 0.03);
            const pz = cz - Math.sin(a) * lx + Math.cos(a) * (-p.halfD - 0.03);
            addBox(laneGroup, i % 2 === 0 ? yellowMat : darkMat,
              (p.halfW * 2) / 5 - 0.05, 0.5, 0.05, px, 0.55, pz, a);
          }
        } else if (p.style === 'car-body') {
          // Parked-car rear: lights, bumper, wheels (visual).
          const faceZ = cz - p.halfD - 0.012;
          for (const s of [-1, 1] as const) {
            addBox(laneGroup, redMat, 0.52, 0.14, 0.03, s * 0.58, 0.78, faceZ);
            addCylinder(laneGroup, tireMat, 0.33, 0.24, s * 0.82, 0.33, cz - 1.55, Math.PI / 2);
            addCylinder(laneGroup, tireMat, 0.33, 0.24, s * 0.82, 0.33, cz + 1.55, Math.PI / 2);
          }
          addBox(laneGroup, darkMat, p.halfW * 2 - 0.06, 0.2, 0.05, p.cx, 0.36, faceZ);
        }
      }
      group.add(laneGroup);
      } // end generic primitive rendering (truck has its own builder)

      // Painted lane-name stencil at the aligned start line.
      const tex = createLaneMarkerTexture(laneLabels[type], maxAnisotropy, true);
      const markerMat = new THREE.MeshStandardMaterial({
        map: tex, roughness: 0.92, metalness: 0, envMapIntensity: 0.04,
        transparent: true, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      });
      const markerGeo = new THREE.PlaneGeometry(7.5, 1.9);
      markerGeo.rotateX(-Math.PI / 2);
      const marker = new THREE.Mesh(markerGeo, markerMat);
      marker.scale.x = -1;
      marker.position.set(PERMANENT_OBSTACLE_LANES[type], 0.02, 6);
      marker.renderOrder = 2;
      group.add(marker);
      disposables.push(tex, markerMat, markerGeo);
    }

    // Painted border around the west crash extension + CRASH entry
    // stencil, mirroring the suspension zone organisation. Paint
    // only: nothing blocks a trajectory, lamps stay clear (west of
    // x=-157 there are no lamp columns).
    const borderMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ea580c'), roughness: 0.6, metalness: 0,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });
    disposables.push(borderMat);
    const extXMin = CRASH_ZONE.xMin;
    const extXMax = PERMANENT_OBSTACLE_LANES['double-wedge'] - CRASH_ZONE.laneSpacing / 2;
    const borderLongGeo = new THREE.PlaneGeometry(0.22, CRASH_ZONE.zMax - CRASH_ZONE.zMin);
    borderLongGeo.rotateX(-Math.PI / 2);
    const borderCrossGeo = new THREE.PlaneGeometry(extXMax - extXMin, 0.22);
    borderCrossGeo.rotateX(-Math.PI / 2);
    disposables.push(borderLongGeo, borderCrossGeo);
    for (const bx of [extXMin, extXMax]) {
      const border = new THREE.Mesh(borderLongGeo, borderMat);
      border.position.set(bx, 0.016, (CRASH_ZONE.zMin + CRASH_ZONE.zMax) / 2);
      border.receiveShadow = true;
      group.add(border);
    }
    for (const bz of [CRASH_ZONE.zMin, CRASH_ZONE.zMax]) {
      const border = new THREE.Mesh(borderCrossGeo, borderMat);
      border.position.set((extXMin + extXMax) / 2, 0.016, bz);
      border.receiveShadow = true;
      group.add(border);
    }
    const zoneTex = createLaneMarkerTexture('CRASH', maxAnisotropy, true);
    const zoneMat = new THREE.MeshStandardMaterial({
      map: zoneTex, roughness: 0.92, metalness: 0, envMapIntensity: 0.04,
      transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    const zoneGeo = new THREE.PlaneGeometry(26, 5);
    zoneGeo.rotateX(-Math.PI / 2);
    const zoneMarker = new THREE.Mesh(zoneGeo, zoneMat);
    zoneMarker.scale.x = -1;
    zoneMarker.position.set((extXMin + extXMax) / 2, 0.02, CRASH_ZONE.zMin - 4.5);
    zoneMarker.renderOrder = 2;
    group.add(zoneMarker);
    disposables.push(zoneTex, zoneMat, zoneGeo);
  }

  // 3C. BeamNG suspension test lanes (spec in carConfig, analytic
  // collision in suspensionLanes.ts): light slab, yellow edge lines,
  // black element ends, instanced elements (no draw call per bump).
  // Hugo 2026-12-25: dedicated zone east of the proving ground
  // (x=186..271, 38 m clear of the nearest crash lane), 11 lanes
  // aligned on the same start line, numbered entries, painted zone
  // border. Crash lanes/obstacles untouched.
  {
    const slabMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#cfd0cc'), roughness: 0.9, metalness: 0.02, envMapIntensity: 0.35,
    });
    const elementMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#dcdcd6'), roughness: 0.82, metalness: 0.02, envMapIntensity: 0.4,
    });
    const blackEndMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#17191c'), roughness: 0.7, metalness: 0.05,
    });
    const yellowLineMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#eab308'), roughness: 0.6, metalness: 0.0,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });
    const grooveMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#3c4046'), roughness: 0.95, metalness: 0.0,
    });
    disposables.push(slabMat, elementMat, blackEndMat, yellowLineMat, grooveMat);

    const laneDummy = new THREE.Object3D();
    const makeInstanced = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      positions: Array<[number, number, number]>
    ) => {
      const inst = new THREE.InstancedMesh(geo, mat, positions.length);
      for (let i = 0; i < positions.length; i++) {
        laneDummy.position.set(positions[i][0], positions[i][1], positions[i][2]);
        laneDummy.rotation.set(0, 0, 0);
        laneDummy.scale.set(1, 1, 1);
        laneDummy.updateMatrix();
        inst.setMatrixAt(i, laneDummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      inst.receiveShadow = true;
      group.add(inst);
      disposables.push(geo);
      return inst;
    };

    // Prism from a (z,y) profile extruded across x: crisp visual edges
    // (collision profile is the same shape softened by ~5 cm).
    const prismGeo = (profile: Array<[number, number]>, width: number) => {
      const pos: number[] = [];
      const hw = width / 2;
      const tri = (
        ax: number, ay: number, az: number,
        bx: number, by: number, bz: number,
        cx: number, cy: number, cz: number
      ) => pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
      for (let i = 0; i < profile.length - 1; i++) {
        const [z0, y0] = profile[i];
        const [z1, y1] = profile[i + 1];
        // Top/flank quad, +y winding.
        tri(-hw, y0, z0, hw, y1, z1, hw, y0, z0);
        tri(-hw, y0, z0, -hw, y1, z1, hw, y1, z1);
      }
      // Side fans: +x as-is, -x reversed.
      for (let i = 1; i < profile.length - 1; i++) {
        const [z0, y0] = profile[0];
        const [z1, y1] = profile[i];
        const [z2, y2] = profile[i + 1];
        tri(hw, y0, z0, hw, y1, z1, hw, y2, z2);
        tri(-hw, y0, z0, -hw, y2, z2, -hw, y1, z1);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.computeVertexNormals();
      return geo;
    };

    // Yellow edge lines for every aligned lane in the zone.
    const yellowLineGeo = new THREE.PlaneGeometry(1, 1);
    yellowLineGeo.rotateX(-Math.PI / 2);
    const yellowPositions: Array<[number, number, number, number]> = [];

    // Continuous surface sampled from the analytic collision height
    // (twist / potholes / cobbles / drop): one merged mesh + side skirts,
    // so the drawn surface is exactly the surface the tires feel.
    const surfaceMesh = (
      lane: (typeof SUSPENSION_LANES_SPEC)[number],
      cols: number,
      rows: number,
      mat: THREE.Material
    ) => {
      const hw = lane.width / 2;
      const zLen = lane.zMax - lane.zMin;
      const positions: number[] = [];
      const indices: number[] = [];
      for (let r = 0; r <= rows; r++) {
        const z = lane.zMin + (zLen * r) / rows;
        for (let c = 0; c <= cols; c++) {
          const x = lane.laneX - hw + (lane.width * c) / cols;
          positions.push(x, sampleSuspensionLaneHeight(lane, x, z), z);
        }
      }
      const rowVerts = cols + 1;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const a = r * rowVerts + c;
          const b = a + 1;
          const d = a + rowVerts;
          const e = d + 1;
          indices.push(a, e, b, a, d, e);
        }
      }
      const skirtBase = positions.length / 3;
      for (let r = 0; r <= rows; r++) {
        const z = lane.zMin + (zLen * r) / rows;
        positions.push(lane.laneX - hw, 0, z, lane.laneX + hw, 0, z);
      }
      for (let r = 0; r < rows; r++) {
        const topL0 = r * rowVerts;
        const topL1 = (r + 1) * rowVerts;
        const botL0 = skirtBase + r * 2;
        const botL1 = skirtBase + (r + 1) * 2;
        indices.push(topL0, botL1, topL1, topL0, botL0, botL1);
        const topR0 = r * rowVerts + cols;
        const topR1 = (r + 1) * rowVerts + cols;
        const botR0 = skirtBase + r * 2 + 1;
        const botR1 = skirtBase + (r + 1) * 2 + 1;
        indices.push(topR0, topR1, botR1, topR0, botR1, botR0);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.receiveShadow = true;
      mesh.castShadow = true;
      group.add(mesh);
      disposables.push(geo);
    };

    for (const lane of SUSPENSION_LANES_SPEC) {
      const zMid = (lane.zMin + lane.zMax) / 2;
      const zLen = lane.zMax - lane.zMin;
      const isSurface =
        lane.kind === 'twist' || lane.kind === 'potholes' ||
        lane.kind === 'cobbles' || lane.kind === 'drop';
      if (!isSurface) {
        // Slab + elements sit at analytic height (+2 mm anti-z-fight):
        // the old 12-14 mm lift put every drawn element that far above
        // the collision heightfield, so tires sank into the mesh.
        const slabGeo = new THREE.PlaneGeometry(lane.width + 0.7, zLen);
        slabGeo.rotateX(-Math.PI / 2);
        const slab = new THREE.Mesh(slabGeo, slabMat);
        slab.position.set(lane.laneX, 0.002, zMid);
        slab.receiveShadow = true;
        group.add(slab);
        disposables.push(slabGeo);
      }
      for (const side of [-1, 1] as const) {
        yellowPositions.push([lane.laneX + side * (lane.width / 2 + 0.18), 0.018, zMid, zLen]);
      }

      if (lane.kind === 'ribs') {
        const ribProfile: Array<[number, number]> = [
          [-RIB_BASE_HALF, 0], [-RIB_TOP_HALF, lane.height],
          [RIB_TOP_HALF, lane.height], [RIB_BASE_HALF, 0],
        ];
        const toothH = lane.toothHeight ?? lane.height / 2;
        const toothProfile: Array<[number, number]> = [
          [-TOOTH_BASE_HALF, 0], [0, toothH], [TOOTH_BASE_HALF, 0],
        ];
        const ribPos: Array<[number, number, number]> = [];
        const toothPos: Array<[number, number, number]> = [];
        const ribCapPos: Array<[number, number, number]> = [];
        const toothCapPos: Array<[number, number, number]> = [];
        for (let k = 0; k < lane.count; k++) {
          const z = lane.firstZ + k * lane.pitch;
          ribPos.push([lane.laneX, 0.002, z]);
          for (const side of [-1, 1] as const) {
            ribCapPos.push([lane.laneX + side * (lane.width / 2 - 0.08), 0.002, z]);
          }
          if (k < lane.count - 1) {
            const tz = z + lane.pitch / 2;
            toothPos.push([lane.laneX, 0.002, tz]);
            for (const side of [-1, 1] as const) {
              toothCapPos.push([lane.laneX + side * (lane.width / 2 - 0.08), 0.002, tz]);
            }
          }
        }
        makeInstanced(prismGeo(ribProfile, lane.width), elementMat, ribPos);
        makeInstanced(prismGeo(toothProfile, lane.width), elementMat, toothPos);
        // Black painted ends, profile a hair proud to avoid z-fighting.
        const ribCapProfile = ribProfile.map(
          ([z, y]) => [z * 1.02, y > 0 ? y + 0.004 : 0] as [number, number]
        );
        const toothCapProfile = toothProfile.map(
          ([z, y]) => [z * 1.03, y > 0 ? y + 0.004 : 0] as [number, number]
        );
        makeInstanced(prismGeo(ribCapProfile, 0.16), blackEndMat, ribCapPos);
        makeInstanced(prismGeo(toothCapProfile, 0.16), blackEndMat, toothCapPos);
      } else if (lane.kind === 'slats') {
        // Dark groove bed showing between the light slats.
        const grooveGeo = new THREE.PlaneGeometry(lane.width, zLen);
        grooveGeo.rotateX(-Math.PI / 2);
        const groove = new THREE.Mesh(grooveGeo, grooveMat);
        groove.position.set(lane.laneX, 0.002, zMid);
        groove.receiveShadow = true;
        group.add(groove);
        disposables.push(grooveGeo);
        const slatGeo = new THREE.BoxGeometry(lane.width, lane.height, SLAT_HALF_DEPTH * 2);
        slatGeo.translate(0, lane.height / 2, 0);
        const capGeo = new THREE.BoxGeometry(0.16, lane.height + 0.004, SLAT_HALF_DEPTH * 2 + 0.008);
        capGeo.translate(0, lane.height / 2, 0);
        const slatPos: Array<[number, number, number]> = [];
        const capPos: Array<[number, number, number]> = [];
        for (let k = 0; k < lane.count; k++) {
          const z = lane.firstZ + k * lane.pitch;
          slatPos.push([lane.laneX, 0.002, z]);
          for (const side of [-1, 1] as const) {
            capPos.push([lane.laneX + side * (lane.width / 2 - 0.08), 0.002, z]);
          }
        }
        makeInstanced(slatGeo, elementMat, slatPos);
        makeInstanced(capGeo, blackEndMat, capPos);
      } else if (lane.kind === 'logs') {
        const segLen = lane.segmentLength ?? 1.55;
        const segOff = lane.segmentOffset ?? 0.82;
        // Full cylinder centred on y=0: top half is the half-log, the
        // bottom half is buried under the slab/floor.
        const logGeo = new THREE.CylinderGeometry(lane.height, lane.height, segLen, 20);
        logGeo.rotateZ(Math.PI / 2);
        const endGeo = new THREE.SphereGeometry(lane.height + 0.002, 16, 12);
        endGeo.scale(0.3, 1, 1); // flattened cap, matches analytic logsHeight
        const logPos: Array<[number, number, number]> = [];
        const endPos: Array<[number, number, number]> = [];
        for (let k = 0; k < lane.count; k++) {
          const z = lane.firstZ + k * lane.pitch;
          const cx = lane.laneX + (k % 2 === 0 ? -1 : 1) * segOff;
          logPos.push([cx, 0.002, z]);
          endPos.push([cx - segLen / 2, 0.002, z], [cx + segLen / 2, 0.002, z]);
        }
        makeInstanced(logGeo, elementMat, logPos);
        makeInstanced(endGeo, blackEndMat, endPos);
      } else if (lane.kind === 'whoops') {
        // Smooth strip sampled from the analytic collision profile.
        const rows = Math.ceil(zLen / 0.15) + 1;
        const hw = lane.width / 2;
        const topPos: number[] = [];
        const sidePos: number[] = [];
        const tri = (
          arr: number[],
          ax: number, ay: number, az: number,
          bx: number, by: number, bz: number,
          cx: number, cy: number, cz: number
        ) => arr.push(ax, ay, az, bx, by, bz, cx, cy, cz);
        let prevZ = lane.zMin;
        let prevY = sampleSuspensionLaneHeight(lane, lane.laneX, prevZ);
        for (let i = 1; i < rows; i++) {
          const z = Math.min(lane.zMax, lane.zMin + i * 0.15);
          const y = sampleSuspensionLaneHeight(lane, lane.laneX, z);
          tri(topPos, lane.laneX - hw, prevY, prevZ, lane.laneX + hw, y, z, lane.laneX + hw, prevY, prevZ);
          tri(topPos, lane.laneX - hw, prevY, prevZ, lane.laneX - hw, y, z, lane.laneX + hw, y, z);
          // Black painted side ends (skirts), a hair outside the strip.
          const sx = hw + 0.006;
          tri(sidePos, lane.laneX + sx, prevY, prevZ, lane.laneX + sx, y, z, lane.laneX + sx, 0, z);
          tri(sidePos, lane.laneX + sx, prevY, prevZ, lane.laneX + sx, 0, z, lane.laneX + sx, 0, prevZ);
          tri(sidePos, lane.laneX - sx, prevY, prevZ, lane.laneX - sx, 0, z, lane.laneX - sx, y, z);
          tri(sidePos, lane.laneX - sx, prevY, prevZ, lane.laneX - sx, 0, prevZ, lane.laneX - sx, 0, z);
          prevZ = z;
          prevY = y;
        }
        for (const [arr, mat] of [[topPos, elementMat], [sidePos, blackEndMat]] as const) {
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
          geo.computeVertexNormals();
          const mesh = new THREE.Mesh(geo, mat);
          mesh.receiveShadow = true;
          group.add(mesh);
          disposables.push(geo);
        }
      } else if (lane.kind === 'twist') {
        surfaceMesh(lane, 32, 360, slabMat);
      } else if (lane.kind === 'potholes') {
        surfaceMesh(lane, 36, 480, elementMat);
      } else if (lane.kind === 'cobbles') {
        surfaceMesh(lane, 44, 720, elementMat);
      } else if (lane.kind === 'drop') {
        surfaceMesh(lane, 4, 260, elementMat);
      } else if (lane.kind === 'speedbumps') {
        // Rounded bump prism following the raised-cosine collision profile.
        const profile: Array<[number, number]> = [];
        for (let i = 0; i <= 10; i++) {
          const dz = -SPEEDBUMP_HALF_DEPTH + (2 * SPEEDBUMP_HALF_DEPTH * i) / 10;
          profile.push([
            dz,
            lane.height * 0.5 * (1 + Math.cos((Math.PI * dz) / SPEEDBUMP_HALF_DEPTH)),
          ]);
        }
        const bumpPos: Array<[number, number, number]> = [];
        const capPos: Array<[number, number, number]> = [];
        for (let k = 0; k < lane.count; k++) {
          const z = lane.firstZ + k * lane.pitch;
          bumpPos.push([lane.laneX, 0.002, z]);
          for (const side of [-1, 1] as const) {
            capPos.push([lane.laneX + side * (lane.width / 2 - 0.08), 0.002, z]);
          }
        }
        makeInstanced(prismGeo(profile, lane.width), elementMat, bumpPos);
        const capProfile = profile.map(
          ([z, y]) => [z * 1.01, y > 0 ? y + 0.004 : 0] as [number, number]
        );
        makeInstanced(prismGeo(capProfile, 0.16), blackEndMat, capPos);
      } else if (lane.kind === 'altbumps') {
        // Squashed-sphere domes alternating on the wheel tracks.
        const domeGeo = new THREE.SphereGeometry(1, 20, 12);
        domeGeo.scale(ALTBUMP_RX, lane.height, ALTBUMP_RZ);
        const domePos: Array<[number, number, number]> = [];
        for (let k = 0; k < lane.count; k++) {
          const z = lane.firstZ + k * lane.pitch;
          const cx = lane.laneX + (k % 2 === 0 ? -1 : 1) * ALTBUMP_TRACK;
          domePos.push([cx, 0.002, z]);
        }
        makeInstanced(domeGeo, elementMat, domePos);
      } else if (lane.kind === 'rumble') {
        const stripGeo = new THREE.BoxGeometry(lane.width, lane.height, RUMBLE_HALF_DEPTH * 2);
        stripGeo.translate(0, lane.height / 2, 0);
        const stripPos: Array<[number, number, number]> = [];
        for (let k = 0; k < lane.count; k++) {
          stripPos.push([lane.laneX, 0.002, lane.firstZ + k * lane.pitch]);
        }
        makeInstanced(stripGeo, elementMat, stripPos);
      }
    }

    const yellowInst = new THREE.InstancedMesh(yellowLineGeo, yellowLineMat, yellowPositions.length);
    for (let i = 0; i < yellowPositions.length; i++) {
      const [x, y, z, len] = yellowPositions[i];
      laneDummy.position.set(x, y, z);
      laneDummy.rotation.set(0, 0, 0);
      laneDummy.scale.set(0.12, 1, len);
      laneDummy.updateMatrix();
      yellowInst.setMatrixAt(i, laneDummy.matrix);
    }
    yellowInst.instanceMatrix.needsUpdate = true;
    yellowInst.computeBoundingSphere();
    yellowInst.receiveShadow = true;
    group.add(yellowInst);
    disposables.push(yellowLineGeo);

    // Painted zone border + aligned start/finish lines + numbered lane
    // entries, so the suspension zone reads as one organised area from
    // the spawn side. Paint only: nothing blocks a trajectory.
    const zoneW = SUSPENSION_ZONE.xMax - SUSPENSION_ZONE.xMin;
    const zoneCx = (SUSPENSION_ZONE.xMin + SUSPENSION_ZONE.xMax) / 2;
    const borderLongGeo = new THREE.PlaneGeometry(0.22, SUSPENSION_ZONE.zMax - SUSPENSION_ZONE.zMin);
    borderLongGeo.rotateX(-Math.PI / 2);
    const borderCrossGeo = new THREE.PlaneGeometry(zoneW, 0.22);
    borderCrossGeo.rotateX(-Math.PI / 2);
    disposables.push(borderLongGeo, borderCrossGeo);
    for (const bx of [SUSPENSION_ZONE.xMin, SUSPENSION_ZONE.xMax]) {
      const border = new THREE.Mesh(borderLongGeo, yellowLineMat);
      border.position.set(bx, 0.016, (SUSPENSION_ZONE.zMin + SUSPENSION_ZONE.zMax) / 2);
      border.receiveShadow = true;
      group.add(border);
    }
    for (const bz of [SUSPENSION_ZONE.zMin, SUSPENSION_ZONE.zMax]) {
      const border = new THREE.Mesh(borderCrossGeo, yellowLineMat);
      border.position.set(zoneCx, 0.016, bz);
      border.receiveShadow = true;
      group.add(border);
    }
    const numberGeo = new THREE.PlaneGeometry(2.4, 1.5);
    numberGeo.rotateX(-Math.PI / 2);
    disposables.push(numberGeo);
    SUSPENSION_LANES_SPEC.forEach((lane, i) => {
      const tex = createLaneMarkerTexture(`${i + 1}`, maxAnisotropy, true);
      const mat = new THREE.MeshStandardMaterial({
        map: tex, roughness: 0.92, metalness: 0.0, envMapIntensity: 0.04,
        transparent: true, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      });
      const marker = new THREE.Mesh(numberGeo, mat);
      marker.scale.x = -1; // ground-plane texture reads mirrored otherwise
      marker.position.set(lane.laneX, 0.02, SUSPENSION_ZONE.zMin + 4.2);
      marker.renderOrder = 2;
      group.add(marker);
      disposables.push(tex, mat);
    });
    const zoneTex = createLaneMarkerTexture('SUSPENSION', maxAnisotropy, true);
    const zoneMat = new THREE.MeshStandardMaterial({
      map: zoneTex, roughness: 0.92, metalness: 0.0, envMapIntensity: 0.04,
      transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    const zoneGeo = new THREE.PlaneGeometry(26, 5);
    zoneGeo.rotateX(-Math.PI / 2);
    const zoneMarker = new THREE.Mesh(zoneGeo, zoneMat);
    zoneMarker.scale.x = -1;
    zoneMarker.position.set(zoneCx, 0.02, SUSPENSION_ZONE.zMin - 4.5);
    zoneMarker.renderOrder = 2;
    group.add(zoneMarker);
    disposables.push(zoneTex, zoneMat, zoneGeo);
  }

  // 3D. Painted zone signage at the spawn (2026-12-26): the suspension
  // zone (east) and crash extension (west) are ~220 m away, so flat
  // ground paint beside the corridor points each way — yellow east,
  // orange west, matching the zone borders. Paint only: no colliders,
  // no lamps, nothing in a launch trajectory (labels sit at |x|>=4.5,
  // clear of the corridor and of the pole/bumps guide lines).
  {
    const signage: Array<{
      label: string;
      side: 1 | -1;
      color: string;
      fontPx: number;
    }> = [
      { label: 'SUSPENSION', side: 1, color: '#eab308', fontPx: 68 },
      { label: 'CRASH', side: -1, color: '#ea580c', fontPx: 104 },
    ];
    // Chevron arrowhead pointing outward (+X east / -X west).
    const chevronShape = new THREE.Shape();
    chevronShape.moveTo(1.6, 0);
    chevronShape.lineTo(-1.1, 1.25);
    chevronShape.lineTo(-0.35, 0);
    chevronShape.lineTo(-1.1, -1.25);
    chevronShape.closePath();
    const chevronGeo = new THREE.ShapeGeometry(chevronShape);
    chevronGeo.rotateX(-Math.PI / 2);
    const dashGeoSign = new THREE.PlaneGeometry(2.2, 0.2);
    dashGeoSign.rotateX(-Math.PI / 2);
    disposables.push(chevronGeo, dashGeoSign);
    for (const sign of signage) {
      const paintMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(sign.color), roughness: 0.6, metalness: 0,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
      });
      disposables.push(paintMat);
      // Dashed guide from the corridor edge out past the label.
      for (let i = 0; i < 7; i++) {
        const dash = new THREE.Mesh(dashGeoSign, paintMat);
        dash.position.set(sign.side * (5.5 + i * 3.6), 0.014, 19.8);
        dash.receiveShadow = true;
        group.add(dash);
      }
      const chevron = new THREE.Mesh(chevronGeo, paintMat);
      chevron.scale.set(sign.side * 1.5, 1, 1.5);
      chevron.position.set(sign.side * 23, 0.016, 24);
      chevron.receiveShadow = true;
      group.add(chevron);
      const tex = createLaneMarkerTexture(sign.label, maxAnisotropy, true, sign.fontPx);
      const mat = new THREE.MeshStandardMaterial({
        map: tex, roughness: 0.92, metalness: 0, envMapIntensity: 0.04,
        transparent: true, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      });
      const geo = new THREE.PlaneGeometry(16, 4);
      geo.rotateX(-Math.PI / 2);
      const marker = new THREE.Mesh(geo, mat);
      marker.scale.x = -1; // reads correctly from the spawn, like lane stencils
      marker.position.set(sign.side * 12.5, 0.02, 24);
      marker.renderOrder = 2;
      group.add(marker);
      disposables.push(tex, mat, geo);
    }
  }

  // 4. Multi-Layer Grounded Car-Footprint + Per-Tire Contact AO Shadows (anchors car firmly day & night)
  const carShadowGroup = new THREE.Group();
  carShadowGroup.name = 'BMW_Contact_Shadow_Group';
  group.add(carShadowGroup);

  const mainShadowMat = new THREE.MeshBasicMaterial({
    map: textures.contactShadow,
    color: new THREE.Color('#000000'),
    transparent: true,
    opacity: 0.68,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const mainShadowGeo = new THREE.PlaneGeometry(2.58, 5.26);
  mainShadowGeo.rotateX(-Math.PI / 2);
  const mainShadow = new THREE.Mesh(mainShadowGeo, mainShadowMat);
  mainShadow.position.set(0, 0.008, 0.0);
  mainShadow.renderOrder = 2;
  carShadowGroup.add(mainShadow);
  disposables.push(mainShadowGeo, mainShadowMat);

  // 4 lightweight grounded per-tire contact AO patches (track each car's exact wheelbase, track & steer!)
  const wheelShadowMat = new THREE.MeshBasicMaterial({
    map: textures.wheelShadow,
    color: new THREE.Color('#000000'),
    transparent: true,
    opacity: 0.80,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const wheelShadowGeo = new THREE.PlaneGeometry(0.64, 1.02);
  wheelShadowGeo.rotateX(-Math.PI / 2);
  const wheelShadowMeshes: THREE.Mesh[] = [];
  const defaultWheelCoords: Array<[number, number]> = [
    [BMW_DIMS.frontTrackHalf, BMW_DIMS.frontAxleZ],
    [-BMW_DIMS.frontTrackHalf, BMW_DIMS.frontAxleZ],
    [BMW_DIMS.rearTrackHalf, BMW_DIMS.rearAxleZ],
    [-BMW_DIMS.rearTrackHalf, BMW_DIMS.rearAxleZ],
  ];
  for (let i = 0; i < 4; i++) {
    const wm = new THREE.Mesh(wheelShadowGeo, wheelShadowMat);
    wm.name = `Car_Tire_Contact_AO_${i}`;
    wm.position.set(defaultWheelCoords[i][0], 0.011, defaultWheelCoords[i][1]);
    wm.renderOrder = 3;
    carShadowGroup.add(wm);
    wheelShadowMeshes.push(wm);
  }
  disposables.push(wheelShadowGeo, wheelShadowMat);

  // Second Contact Shadow (for Dual-Vehicle Car-to-Car crashes!)
  const secondCarShadowGroup = new THREE.Group();
  secondCarShadowGroup.name = 'Second_Contact_Shadow_Group';
  secondCarShadowGroup.visible = false;
  group.add(secondCarShadowGroup);
  const secondMainShadowMat = mainShadowMat.clone();
  disposables.push(secondMainShadowMat);
  const secondMainShadow = new THREE.Mesh(mainShadowGeo, secondMainShadowMat);
  secondMainShadow.position.set(0, 0.008, 0.0);
  secondMainShadow.renderOrder = 2;
  secondCarShadowGroup.add(secondMainShadow);

  // Additional Contact Shadow pool for up to 4 multi-spawned vehicles!
  const extraCarShadowGroups: THREE.Group[] = [];
  const extraCarShadowMats: THREE.MeshBasicMaterial[] = [];
  for (let slot = 0; slot < 4; slot++) {
    const sg = new THREE.Group();
    sg.name = `Extra_Vehicle_Shadow_${slot}`;
    sg.visible = false;
    group.add(sg);
    const smat = mainShadowMat.clone();
    disposables.push(smat);
    const smesh = new THREE.Mesh(mainShadowGeo, smat);
    smesh.position.set(0, 0.008, 0.0);
    smesh.renderOrder = 2;
    sg.add(smesh);
    extraCarShadowGroups.push(sg);
    extraCarShadowMats.push(smat);
  }

  let baseMainShadowOpacity = 0.68;
  let baseWheelShadowOpacity = 0.80;
  let footprintScaleX = 1.0;
  let footprintScaleZ = 1.0;

  // 5. Ultra-Fast High-Resolution UE5 Volumetric Cloud Skybox (pre-baked 1024×1024 seamless atlas -> ZERO lag!)
  const skyGeo = new THREE.SphereGeometry(480, 32, 24);
  const skyUniforms = {
    uCloudMap: { value: cloudMap ?? null },
    uHasCloudMap: { value: cloudMap ? 1.0 : 0.0 },
    uZenith: { value: new THREE.Color('#3d6fa8') },
    uMidSky: { value: new THREE.Color('#82b1d8') },
    uHorizon: { value: new THREE.Color('#eef2f4') },
    uGround: { value: new THREE.Color('#a6b0ba') },
    uCloudLit: { value: new THREE.Color('#fffdf8') },
    uCloudShade: { value: new THREE.Color('#7c93b2') },
    uSunColor: { value: new THREE.Color('#ffe8be') },
    uSunStrength: { value: 0.74 },
    uCloudCoverage: { value: 0.30 },
    uStarStrength: { value: 0.0 },
    uTime: { value: 0.0 },
  };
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
      uniform sampler2D uCloudMap;
      uniform float uHasCloudMap;
      uniform vec3 uZenith;
      uniform vec3 uMidSky;
      uniform vec3 uHorizon;
      uniform vec3 uGround;
      uniform vec3 uCloudLit;
      uniform vec3 uCloudShade;
      uniform vec3 uSunColor;
      uniform float uSunStrength;
      uniform float uCloudCoverage;
      uniform float uStarStrength;
      uniform float uTime;
      varying vec3 vWorldDir;

      float hashStar(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      void main() {
        vec3 d = normalize(vWorldDir);
        float y = d.y;
        vec3 sunDir = normalize(vec3(0.56, 0.44, -0.70));
        float sDot = max(0.0, dot(d, sunDir));
        vec3 col;

        if (y >= 0.0) {
          // Layered atmospheric Rayleigh/Mie sky gradient
          float tMid = smoothstep(0.0, 0.25, y);
          float tZen = pow(clamp(y, 0.0, 1.0), 0.55);
          col = mix(uHorizon, uMidSky, tMid);
          col = mix(col, uZenith, tZen);

          // Sun disc + halo are added AFTER the clouds (below), dimmed by
          // cloud alpha: drawn here they were painted over by cumulus and
          // the only visible "sun" was the glare on the car.
          float cloudAlpha = 0.0;

          // Crisp circular pinpoint night stars in Midnight theme peeking between clouds
          if (uStarStrength > 0.01) {
            vec2 starUv = d.xz / (y + 0.38) * 145.0;
            vec2 starCell = floor(starUv);
            vec2 starLocal = fract(starUv) - 0.5;
            float starRnd = hashStar(starCell);
            vec2 jitter = vec2(hashStar(starCell + 17.3) - 0.5, hashStar(starCell + 53.7) - 0.5) * 0.55;
            float starDist = length(starLocal - jitter);
            float starDot = smoothstep(0.16, 0.02, starDist);
            float starMask = smoothstep(0.986, 0.998, starRnd) * starDot * smoothstep(0.06, 0.34, y);
            col += vec3(0.86, 0.92, 1.0) * starMask * uStarStrength * 1.15;
          }

          if (uHasCloudMap > 0.5) {
            // Hardware-filtered 1024x1024 seamless cumulus/cirrus sampling (3 taps total -> silky 60+ fps!)
            vec2 wind = vec2(uTime * 0.0022, -uTime * 0.0011);
            vec2 cloudUv = d.xz / (y + 0.24) * 0.26 + vec2(0.18, -0.12) + wind;

            vec3 cMain = texture2D(uCloudMap, cloudUv).rgb;
            float cDetail = texture2D(uCloudMap, cloudUv * 2.15 + vec2(0.37, 0.19) - wind * 0.35).g;
            float cSun = texture2D(uCloudMap, cloudUv + sunDir.xz * 0.018).r;

            // Sculpted cauliflower cumulus silhouette with crisp sunlit edges
            float shape = cMain.r * 0.78 + cDetail * 0.22;
            float thrLow = 0.84 - uCloudCoverage * 0.70;
            float density = smoothstep(thrLow, thrLow + 0.145, shape);

            // Real directional 3D sunlight self-shadowing (bright golden-white crests, cool slate bases & warm silver lining)
            float crest = smoothstep(thrLow + 0.035, thrLow + 0.23, shape);
            float selfLit = clamp(0.34 + (cMain.r - cSun) * 3.8 + crest * 0.30 + smoothstep(0.05, 0.45, y) * 0.14, 0.0, 1.0);
            float silverLining = pow(sDot, 7.0) * (1.0 - density * 0.52) * 0.58 * uSunStrength;
            vec3 cloudCol = mix(uCloudShade, uCloudLit, selfLit) + uSunColor * silverLining;

            // High-altitude wispy cirrus veil
            float cirrus = smoothstep(0.56, 0.78, cMain.b) * 0.38;

            // Smooth aerial-perspective blend into horizon haze
            float horizonFade = smoothstep(0.012, 0.16, y);
            cloudAlpha = clamp(density * horizonFade * 0.97, 0.0, 0.98);
            vec3 blendedCloud = mix(uHorizon, cloudCol, smoothstep(0.014, 0.19, y));

            col = mix(col, uCloudLit, cirrus * horizonFade * (1.0 - cloudAlpha * 0.65));
            col = mix(col, blendedCloud, cloudAlpha);
          }

          // The sun itself, in the sky, on the key-light direction
          // (0.56, 0.44, -0.70) ~26 deg: a ~2 deg disc bright enough to
          // read as the source (and bloom gently past the 1.35 threshold),
          // a tight inner halo and a wide Mie glow. Thick cloud veils it;
          // rain sets uSunStrength ~0.05 so it disappears behind the grey.
          float sunDisc = smoothstep(0.99930, 0.99972, sDot);
          float sunVeil = 1.0 - cloudAlpha * 0.88;
          col += uSunColor * (sunDisc * 2.6 + pow(sDot, 90.0) * 0.55 + pow(sDot, 8.0) * 0.16)
            * uSunStrength * sunVeil;
        } else {
          float t = clamp(-y * 5.0, 0.0, 1.0);
          col = mix(uHorizon, uGround, t);
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.position.set(0, 0, 0);
  skyDome.frustumCulled = false;
  // Render AFTER opaque floor/car/walls so hardware Early-Z skips the sky shader on ~60% of screen pixels!
  skyDome.renderOrder = 1000;
  group.add(skyDome);
  disposables.push(skyGeo, skyMat);

  // 6. UE5 Golden-Daylight 3-Light Outdoor Rig (1 Crisp Raking Sun + 1 Sky/Ground Hemi + 1 Cool Rim)
  const keyLightOffset = new THREE.Vector3(16.8, 13.2, -21.0);
  const keyLight = new THREE.DirectionalLight('#ffeed2', 2.55);
  keyLight.position.copy(keyLightOffset);
  keyLight.target.position.set(0, 0.5, 0);
  keyLight.castShadow = !isSoftwareGl;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.near = 2;
  keyLight.shadow.camera.far = 58;
  keyLight.shadow.camera.left = -7.4;
  keyLight.shadow.camera.right = 7.4;
  keyLight.shadow.camera.top = 7.4;
  keyLight.shadow.camera.bottom = -7.4;
  keyLight.shadow.bias = -0.00018;
  keyLight.shadow.normalBias = 0.008;
  keyLight.shadow.radius = 1.65;
  scene.add(keyLight);
  scene.add(keyLight.target);

  const hemiLight = new THREE.HemisphereLight('#8bb8ef', '#302c28', 0.44);
  hemiLight.position.set(0, 30, 0);
  scene.add(hemiLight);

  const rimLight = new THREE.DirectionalLight('#bfd8f8', 0.20);
  rimLight.position.set(-15, 11, 20);
  scene.add(rimLight);

  let shadowsAllowed = true;
  let contactAoEnabled = true;
  let realisticRoughnessOn = true;
  let realisticFloorPatched = false;
  let floorOriginalBumpScale = floorMat.bumpScale;
  const keyLightDir = keyLightOffset.clone().normalize();
  let currentThemeId: StudioId = 'daylight';
  let currentWeather: WeatherId = 'clear';
  let lastTheme: StudioTheme | null = null;
  let lastScene: THREE.Scene | null = null;
  let lastRenderer: THREE.WebGLRenderer | null = null;
  let lastSnapX = Number.NaN;
  let lastSnapZ = Number.NaN;

  // Env base the controller multiplies by the quality factor. Rain drops
  // it hard: a grey sky reflects far less than the clear-day cumulus dome,
  // and the old full-strength env was the white glare on the wet car.
  const envBaseFor = (theme: StudioTheme): number =>
    theme.id === 'daylight'
      ? currentWeather === 'rain'
        ? 1.25
        : currentWeather === 'snow'
          ? 1.45
          : 1.95
      : Math.max(0.55, theme.envIntensity * 1.8) *
        (currentWeather === 'rain' ? 0.85 : currentWeather === 'snow' ? 1.5 : 1.0);

  // 6B. Night lampadaires (Hugo: Grid at night was too dark). Instanced
  // furniture in the buffers BETWEEN crash lanes (lanes at x=0,±22,±40,
  // ±58,±76,±94,±112,±130,±148; lamps at the midpoints ±11,±31,...),
  // staggered along z=-20..100, so no pole sits in a crash trajectory.
  // No colliders: thin poles outside every lane, nothing to clip into.
  // 4 instanced draw calls (poles/heads/halos/ground pools) + 2 recycled
  // PointLights on the lamps nearest the car, always present at intensity
  // 0 by day so NUM_POINT_LIGHTS never changes (zero recompile).
  const lampPositions: Array<{ x: number; z: number }> = [];
  // Hugo 2026-12-24: 72 lamps was too many. Every other buffer column
  // and 40 m spacing instead of 30 m -> 28 lamps. Hugo 2026-12-25: the
  // suspension zone moved east (x=186..271), so 6 lamps relocate to its
  // perimeter (below); total stays 28, no pole in any trajectory.
  const lampColumns = [11, 49, 85, 121];
  for (let ci = 0; ci < lampColumns.length; ci++) {
    const zStart = ci % 2 === 0 ? -20 : 0;
    for (const side of [-1, 1] as const) {
      for (let z = zStart; z <= 100; z += 40) {
        let x = side * lampColumns[ci];
        // Guard: keep poles off any suspension lane (zone is east now,
        // so this no longer triggers, but stays as a safety net).
        for (const lane of SUSPENSION_LANES_SPEC) {
          if (
            Math.abs(x - lane.laneX) < lane.width / 2 + 0.9 &&
            z > lane.zMin - 1 &&
            z < lane.zMax + 1
          ) {
            x = lane.laneX + side * (lane.width / 2 + 1.1);
          }
        }
        lampPositions.push({ x, z });
      }
    }
  }
  {
    // Relocate 6 lamps to the suspension-zone perimeter (both long
    // sides, z=16/46/76) so the aligned lanes stay readable at night.
    const relocateFrom: Array<[number, number]> = [
      [121, 0], [121, 40], [121, 80], [85, 100], [-85, 100], [-121, 80],
    ];
    const relocateTo: Array<[number, number]> = [
      [SUSPENSION_ZONE.xMin - 1.5, 16], [SUSPENSION_ZONE.xMax + 1.5, 16],
      [SUSPENSION_ZONE.xMin - 1.5, 46], [SUSPENSION_ZONE.xMax + 1.5, 46],
      [SUSPENSION_ZONE.xMin - 1.5, 76], [SUSPENSION_ZONE.xMax + 1.5, 76],
    ];
    relocateFrom.forEach(([fx, fz], i) => {
      const idx = lampPositions.findIndex((l) => l.x === fx && l.z === fz);
      if (idx >= 0) {
        lampPositions[idx] = { x: relocateTo[i][0], z: relocateTo[i][1] };
      }
    });
  }
  const lampPoleMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#2b323c'),
    roughness: 0.5,
    metalness: 0.7,
  });
  const lampHeadMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#3a3f45'),
    emissive: new THREE.Color('#ffb45c'),
    emissiveIntensity: 0.02,
    roughness: 0.35,
    metalness: 0.3,
  });
  const lampGlowCanvas = document.createElement('canvas');
  lampGlowCanvas.width = 128;
  lampGlowCanvas.height = 128;
  const lampGlowCtx = lampGlowCanvas.getContext('2d')!;
  const lampGlowGrad = lampGlowCtx.createRadialGradient(64, 64, 2, 64, 64, 62);
  lampGlowGrad.addColorStop(0, 'rgba(255,255,255,1)');
  lampGlowGrad.addColorStop(0.35, 'rgba(255,255,255,0.42)');
  lampGlowGrad.addColorStop(1, 'rgba(255,255,255,0)');
  lampGlowCtx.fillStyle = lampGlowGrad;
  lampGlowCtx.fillRect(0, 0, 128, 128);
  const lampGlowTex = new THREE.CanvasTexture(lampGlowCanvas);
  const lampHaloMat = new THREE.MeshBasicMaterial({
    map: lampGlowTex,
    color: new THREE.Color('#ffbe78'),
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const lampPoolMat = new THREE.MeshBasicMaterial({
    map: lampGlowTex,
    color: new THREE.Color('#ffbe78'),
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const lampPoleGeo = new THREE.CylinderGeometry(0.055, 0.085, 5.6, 10);
  lampPoleGeo.translate(0, 2.8, 0);
  const lampHeadGeo = new THREE.BoxGeometry(0.66, 0.13, 0.3);
  lampHeadGeo.translate(0, 5.66, 0);
  const lampHaloGeo = new THREE.SphereGeometry(0.52, 16, 12);
  lampHaloGeo.translate(0, 5.66, 0);
  const lampPoolGeo = new THREE.CircleGeometry(7.6, 28);
  lampPoolGeo.rotateX(-Math.PI / 2);
  lampPoolGeo.translate(0, 0.02, 0);
  const lampPoleInst = new THREE.InstancedMesh(lampPoleGeo, lampPoleMat, lampPositions.length);
  const lampHeadInst = new THREE.InstancedMesh(lampHeadGeo, lampHeadMat, lampPositions.length);
  const lampHaloInst = new THREE.InstancedMesh(lampHaloGeo, lampHaloMat, lampPositions.length);
  const lampPoolInst = new THREE.InstancedMesh(lampPoolGeo, lampPoolMat, lampPositions.length);
  lampPoolInst.renderOrder = 1;
  lampHaloInst.renderOrder = 9;
  {
    const lampDummy = new THREE.Object3D();
    for (let i = 0; i < lampPositions.length; i++) {
      lampDummy.position.set(lampPositions[i].x, 0, lampPositions[i].z);
      lampDummy.rotation.set(0, 0, 0);
      lampDummy.scale.set(1, 1, 1);
      lampDummy.updateMatrix();
      lampPoleInst.setMatrixAt(i, lampDummy.matrix);
      lampHeadInst.setMatrixAt(i, lampDummy.matrix);
      lampHaloInst.setMatrixAt(i, lampDummy.matrix);
      lampPoolInst.setMatrixAt(i, lampDummy.matrix);
    }
    for (const inst of [lampPoleInst, lampHeadInst, lampHaloInst, lampPoolInst]) {
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      group.add(inst);
    }
  }
  lampHaloInst.visible = false;
  lampPoolInst.visible = false;
  const lampPointLights: THREE.PointLight[] = [];
  // 2 recycled point lights (was 3): forward-renderer point lights tax
  // every fragment; pools/halos carry the rest of the night look.
  for (let i = 0; i < 2; i++) {
    const pl = new THREE.PointLight('#ffb45c', 0, 38, 1.6);
    pl.position.set(i % 2 === 0 ? 11 : -11, 5.6, 10 + i * 30);
    scene.add(pl);
    lampPointLights.push(pl);
  }
  // 8 real PointLights recycled onto the nearest 8 signs so signs light nearby road & walls!
  const signPointLights = createSignLightPool(scene, 8, 22, 1.8);
  let lastSignCarX = 0;
  let lastSignCarZ = 0;
  disposables.push(
    lampPoleMat, lampHeadMat, lampHaloMat, lampPoolMat, lampGlowTex,
    lampPoleGeo, lampHeadGeo, lampHaloGeo, lampPoolGeo
  );
  // Animated lamp level 0..1 (registered with the blender below); every
  // lamp/sign/window material & light derives from it in one place.
  let lampLevel = 0;
  const syncLampMaterials = () => {
    lampHeadMat.emissiveIntensity = 0.02 + lampLevel * 4.2;
    lampHaloMat.opacity = lampLevel * 0.16;
    lampPoolMat.opacity = lampLevel * 0.34;
    // Keep lettering crisp & readable: emissiveIntensity ~1.24 makes only bright
    // text/borders softly exceed bloom threshold 1.02 while dark plate stays near 0.
    const signEmissive = 0.08 + lampLevel * 1.16;
    for (let i = 0; i < gridSignMats.length; i++) {
      gridSignMats[i].emissiveIntensity = signEmissive;
    }
    boothWinMat.emissiveIntensity = 0.04 + lampLevel * 2.1;
    const glowVisible = lampLevel > 0.01;
    lampHaloInst.visible = glowVisible;
    lampPoolInst.visible = glowVisible;
    const pointIntensity = isSoftwareGl ? 0 : lampLevel * 46;
    for (const pl of lampPointLights) pl.intensity = pointIntensity;
    updateSignLightPool(
      signPointLights,
      gridSignLightSources,
      lastSignCarX,
      lastSignCarZ,
      isSoftwareGl ? 0 : lampLevel * 18
    );
  };
  syncLampMaterials();

  // Freeze matrices on all static proving-ground meshes (~120 meshes) so Three.js skips redundant per-frame transforms
  const dynamicRoots = new Set<THREE.Object3D>([
    skyDome,
    carShadowGroup,
    secondCarShadowGroup,
    mdbTrolley,
    ...extraCarShadowGroups,
  ]);
  const isUnderDynamicRoot = (obj: THREE.Object3D): boolean => {
    let cur: THREE.Object3D | null = obj;
    while (cur) {
      if (dynamicRoots.has(cur)) return true;
      cur = cur.parent;
    }
    return false;
  };
  group.updateMatrixWorld(true);
  group.traverse((obj) => {
    if (obj !== group && !isUnderDynamicRoot(obj)) {
      obj.matrixAutoUpdate = false;
    }
  });

  // Animated weather/day-night transitions: every value applyThemeInstant
  // writes is registered here; begin() captures displayed -> instant
  // target -> restores displayed, updateSky steps the ease. Background
  // and fog are persistent objects mutated in place so their colour
  // bindings stay valid forever.
  const atmosphere = new AtmosphereBlender();
  const bgColor = new THREE.Color('#dfe8f2');
  const fogObj = new THREE.Fog('#dfe8f2', 140, 285);
  let displayedExposure = 1.02;
  let displayedEnvBase = 1.35;
  let envQualityFactor = 1;
  const setDisplayedExposure = (v: number) => {
    displayedExposure = v;
    if (lastRenderer) lastRenderer.toneMappingExposure = v;
  };
  const setDisplayedEnvBase = (v: number) => {
    displayedEnvBase = v;
    if (lastScene) lastScene.environmentIntensity = v * envQualityFactor;
  };
  atmosphere.registerColor(bgColor);
  atmosphere.registerColor(fogObj.color);
  atmosphere.registerNumber(() => fogObj.near, (v) => { fogObj.near = v; });
  atmosphere.registerNumber(() => fogObj.far, (v) => { fogObj.far = v; });
  for (const c of [
    skyUniforms.uZenith.value, skyUniforms.uMidSky.value, skyUniforms.uHorizon.value,
    skyUniforms.uGround.value, skyUniforms.uCloudLit.value, skyUniforms.uCloudShade.value,
    skyUniforms.uSunColor.value, puddleUniforms.uSkyHorizon.value,
    puddleUniforms.uSkyZenith.value, floorMat.color, centerDashMat.color,
    keyLight.color, hemiLight.color, hemiLight.groundColor, rimLight.color,
  ]) atmosphere.registerColor(c);
  const regNum = (get: () => number, set: (v: number) => void) =>
    atmosphere.registerNumber(get, set);
  regNum(() => skyUniforms.uSunStrength.value, (v) => { skyUniforms.uSunStrength.value = v; });
  regNum(() => skyUniforms.uCloudCoverage.value, (v) => { skyUniforms.uCloudCoverage.value = v; });
  regNum(() => skyUniforms.uStarStrength.value, (v) => { skyUniforms.uStarStrength.value = v; });
  regNum(() => floorMat.roughness, (v) => { floorMat.roughness = v; });
  regNum(() => floorMat.metalness, (v) => { floorMat.metalness = v; });
  regNum(() => floorMat.envMapIntensity, (v) => { floorMat.envMapIntensity = v; });
  regNum(() => puddleUniforms.uRainAmount.value, (v) => { puddleUniforms.uRainAmount.value = v; });
  regNum(() => puddleUniforms.uIsNight.value, (v) => { puddleUniforms.uIsNight.value = v; });
  regNum(() => laneLineMat.envMapIntensity, (v) => { laneLineMat.envMapIntensity = v; });
  atmosphere.registerColor(laneLineMat.color);
  for (const item of laneMarkerMats) {
    regNum(() => item.mat.opacity, (v) => { item.mat.opacity = v; });
  }
  regNum(() => centerDashMat.envMapIntensity, (v) => { centerDashMat.envMapIntensity = v; });
  for (const item of laneMarkerMats) {
    regNum(() => item.mat.envMapIntensity, (v) => { item.mat.envMapIntensity = v; });
  }
  regNum(() => baseMainShadowOpacity, (v) => { baseMainShadowOpacity = v; });
  regNum(() => baseWheelShadowOpacity, (v) => { baseWheelShadowOpacity = v; });
  regNum(() => mainShadowMat.opacity, (v) => { mainShadowMat.opacity = v; });
  regNum(() => wheelShadowMat.opacity, (v) => { wheelShadowMat.opacity = v; });
  regNum(() => keyLight.intensity, (v) => { keyLight.intensity = v; });
  regNum(() => hemiLight.intensity, (v) => { hemiLight.intensity = v; });
  regNum(() => rimLight.intensity, (v) => { rimLight.intensity = v; });
  regNum(() => displayedExposure, setDisplayedExposure);
  regNum(() => displayedEnvBase, setDisplayedEnvBase);
  regNum(() => lampLevel, (v) => { lampLevel = v; });
  // Dusk/dawn warmth on the sun disc + key light (day<->night only).
  atmosphere.registerTwilightWarm(skyUniforms.uSunColor.value, { r: 1, g: 0.3, b: 0.06 }, 0.45);
  atmosphere.registerTwilightWarm(keyLight.color, { r: 1, g: 0.34, b: 0.08 }, 0.4);
  let atmosphereReady = false;
  let transitionWarm = false;
  let pendingMapSwap: (() => void) | null = null;

  const applyThemeInstant = (
    theme: StudioTheme,
    targetScene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    deferMapSwap: boolean
  ) => {
      lastTheme = theme;
      lastScene = targetScene;
      lastRenderer = renderer;
      const isRain = currentWeather === 'rain';
      const isSnow = currentWeather === 'snow';
      bgColor.set(
        isSnow
          ? theme.id === 'daylight'
            ? '#c3ccd4'
            : theme.id === 'dark'
              ? '#1c2735'
              : '#141d29' // snowfield bounce: night never goes black
          : isRain && theme.id === 'daylight'
            ? '#8d99a6'
            : theme.bgHex
      );
      targetScene.background = bgColor;
      // Seamless horizon haze that completes before the 300m floor edge (mutated in-place -> zero recompile!)
      // Rain: grey fog, closer in, so the map reads overcast not washed white.
      const fogNear = isSnow ? 65 : isRain ? 90 : theme.id === 'daylight' ? 180 : 85;
      const fogFar = isSnow ? 225 : isRain ? 240 : theme.id === 'daylight' ? 320 : 245;
      const fogHex = isSnow
        ? theme.id === 'daylight'
          ? '#c3ccd4'
          : theme.id === 'dark'
            ? '#1c2735'
            : '#141d29'
        : isRain && theme.id === 'daylight'
          ? '#8d99a6'
          : theme.fogHex;
      fogObj.color.set(fogHex);
      fogObj.near = fogNear;
      fogObj.far = fogFar;
      targetScene.fog = fogObj;

      if (theme.id === 'daylight') {
        // Pale blue sky whitening at the horizon, near cloudless,
        // like the reference test-pad footage (sun disc still visible).
        skyUniforms.uZenith.value.set('#35648f');
        skyUniforms.uMidSky.value.set('#74a3c4');
        skyUniforms.uHorizon.value.set('#e8f0ee');
        skyUniforms.uGround.value.set('#a6b0ba');
        skyUniforms.uCloudLit.value.set('#fffdf8');
        skyUniforms.uCloudShade.value.set('#7c93b2');
        skyUniforms.uSunColor.value.set('#ffe8be');
        skyUniforms.uSunStrength.value = 0.74;
        skyUniforms.uCloudCoverage.value = 0.30; // clear day: near cloudless, sun disc visible
        skyUniforms.uStarStrength.value = 0.0;
      } else if (theme.id === 'dark') {
        skyUniforms.uZenith.value.set('#050912');
        skyUniforms.uMidSky.value.set('#0c1422');
        skyUniforms.uHorizon.value.set(theme.fogHex);
        skyUniforms.uGround.value.set(theme.fogHex);
        skyUniforms.uCloudLit.value.set('#303d52');
        skyUniforms.uCloudShade.value.set('#0d1420');
        skyUniforms.uSunColor.value.set('#5b76a0');
        skyUniforms.uSunStrength.value = 0.08;
        skyUniforms.uCloudCoverage.value = 0.50;
        skyUniforms.uStarStrength.value = 0.42;
      } else {
        skyUniforms.uZenith.value.set('#010205');
        skyUniforms.uMidSky.value.set('#02050c');
        skyUniforms.uHorizon.value.set(theme.fogHex);
        skyUniforms.uGround.value.set(theme.fogHex);
        skyUniforms.uCloudLit.value.set('#0b1322');
        skyUniforms.uCloudShade.value.set('#020409');
        skyUniforms.uSunColor.value.set('#466494');
        skyUniforms.uSunStrength.value = 0.03;
        skyUniforms.uCloudCoverage.value = 0.44;
        skyUniforms.uStarStrength.value = 0.96;
      }

      if (isRain) {
        // Overcast: grey cloud deck covers the sky, sun veiled out.
        // (Grid previously had NO setWeather at all: rain only added
        // particles + saturation while sky/lights stayed full daylight.)
        if (theme.id === 'daylight') {
          skyUniforms.uZenith.value.set('#3d4a58');
          skyUniforms.uMidSky.value.set('#5f6c79');
          skyUniforms.uHorizon.value.set('#939ea9');
          skyUniforms.uGround.value.set('#555d66');
          skyUniforms.uCloudLit.value.set('#9fa9b3');
          skyUniforms.uCloudShade.value.set('#49535e');
          skyUniforms.uSunStrength.value = 0.05;
        } else {
          skyUniforms.uSunStrength.value = theme.id === 'dark' ? 0.02 : 0.0;
        }
        skyUniforms.uCloudCoverage.value = 0.95;
        skyUniforms.uStarStrength.value = 0.0;
      }

      if (isSnow) {
        // Pale overcast snow sky: bright grey deck, sun fully veiled,
        // horizon merges into the white ground. Night snow keeps a
        // lifted blue-grey horizon (lamp light bouncing off the field)
        // so the map stays readable instead of going black.
        if (theme.id === 'daylight') {
          skyUniforms.uZenith.value.set('#71808f');
          skyUniforms.uMidSky.value.set('#9fb0bd');
          skyUniforms.uHorizon.value.set('#dde4e8');
          skyUniforms.uGround.value.set('#c9d2d9');
          skyUniforms.uCloudLit.value.set('#eef1f3');
          skyUniforms.uCloudShade.value.set('#8494a3');
          skyUniforms.uSunColor.value.set('#dfe9f2');
          skyUniforms.uSunStrength.value = 0.04;
        } else if (theme.id === 'dark') {
          skyUniforms.uZenith.value.set('#101a28');
          skyUniforms.uMidSky.value.set('#1d2a3c');
          skyUniforms.uHorizon.value.set('#33465c');
          skyUniforms.uGround.value.set('#26313d');
          skyUniforms.uCloudLit.value.set('#41556c');
          skyUniforms.uCloudShade.value.set('#16212f');
          skyUniforms.uSunStrength.value = 0.02;
        } else {
          skyUniforms.uZenith.value.set('#070d17');
          skyUniforms.uMidSky.value.set('#111c2a');
          skyUniforms.uHorizon.value.set('#27384c');
          skyUniforms.uGround.value.set('#1b2632');
          skyUniforms.uCloudLit.value.set('#2c405a');
          skyUniforms.uCloudShade.value.set('#0d1622');
          skyUniforms.uSunStrength.value = 0.0;
        }
        skyUniforms.uCloudCoverage.value = 0.97;
        skyUniforms.uStarStrength.value = 0.0;
      }

      // Albedo maps cannot blend: during a transition they swap at eased
      // midpoint (peak dimming) instead of popping at full daylight.
      const swapMaps = () => {
        floorMat.map = theme.isLightUI ? textures.gridMapLight : textures.gridMapDark;
        for (const item of laneMarkerMats) {
          item.mat.map = theme.isLightUI ? item.lightTex : item.darkTex;
        }
      };
      if (deferMapSwap) {
        pendingMapSwap = swapMaps;
      } else {
        pendingMapSwap = null;
        swapMaps();
      }
      // Keep roughnessMap permanently bound (never toggle null <-> texture) so floor shader NEVER recompiles on Day/Night!
      if (!floorMat.roughnessMap && realisticRoughnessOn) {
        floorMat.roughnessMap = textures.floorRoughnessMap;
      }
      // Wet concrete in rain: darker, smoother, sheen from the dimmed env.
      const wetDay = isRain && theme.id === 'daylight';
      floorMat.color.set(
        isSnow
          ? theme.id === 'daylight'
            ? '#eef1f4'
            : '#c7d2dc' // night snowfield still catches lamp light
          : wetDay
            ? '#b7babd'
            : theme.floorHex
      );
      floorMat.roughness = isSnow ? 0.92 : wetDay ? 0.38 : theme.floorRoughness;
      floorMat.metalness = theme.floorMetalness;
      // Zero phantom sky-reflection on the ground at dusk/night: pavement stays matte and only lights up under headlights!
      floorMat.envMapIntensity = isSnow
        ? theme.id === 'daylight'
          ? 0.30
          : 0.10
        : wetDay
          ? 0.95
          : theme.id === 'daylight'
            ? 0.45
            : theme.id === 'dark'
              ? 0.04
              : 0.01;
      // Puddles reflect the actual sky of this theme/weather (grey in rain).
      puddleUniforms.uRainAmount.value = isRain ? 1.0 : 0.0;
      puddleUniforms.uIsNight.value = theme.id === 'daylight' ? 0.0 : 1.0;
      puddleUniforms.uSkyHorizon.value.copy(skyUniforms.uHorizon.value);
      puddleUniforms.uSkyZenith.value.copy(skyUniforms.uZenith.value);

      laneLineMat.envMapIntensity = theme.id === 'daylight' ? 0.45 : theme.id === 'dark' ? 0.12 : 0.02;
      // Painted lines/stencils bury under snow cover (faint ghost only).
      laneLineMat.color.set(isSnow ? '#c8cfd6' : '#cf6226');
      centerDashMat.envMapIntensity = theme.id === 'daylight' ? 0.45 : theme.id === 'dark' ? 0.12 : 0.02;
      centerDashMat.color.set(isSnow ? '#c2cad2' : theme.isLightUI ? '#334155' : '#94a3b8');
      for (const item of laneMarkerMats) {
        item.mat.envMapIntensity = theme.id === 'daylight' ? 0.2 : 0.02;
        item.mat.opacity = isSnow ? 0.22 : 1.0;
      }

      // Day: sun shadow does the work, blob is only contact AO. Night: blob anchors the car.
      baseMainShadowOpacity = isSnow ? 0.62 : isRain ? 0.66 : theme.isLightUI ? 0.80 : theme.id === 'dark' ? 0.78 : 0.74;
      baseWheelShadowOpacity = isSnow ? 0.70 : isRain ? 0.74 : theme.isLightUI ? 0.88 : theme.id === 'dark' ? 0.84 : 0.82;
      mainShadowMat.color.set('#000000');
      wheelShadowMat.color.set('#000000');
      secondMainShadowMat.color.set('#000000');
      for (const smat of extraCarShadowMats) {
        smat.color.set('#000000');
      }
      mainShadowMat.opacity = baseMainShadowOpacity;
      wheelShadowMat.opacity = baseWheelShadowOpacity;

      keyLight.color.set(
        isSnow && theme.id === 'daylight'
          ? '#d9e6f2'
          : isRain && theme.id === 'daylight'
            ? '#c8d6e6'
            : theme.keyColor
      );
      // Precip sun is diffused by the cloud deck: rain 2.55 -> 1.05,
      // snow a brighter cold diffuse (white ground bounces it back).
      keyLight.intensity = isSnow
        ? theme.id === 'daylight'
          ? 1.35
          : Math.max(theme.keyIntensity, theme.id === 'dark' ? 0.40 : 0.34)
        : isRain
          ? theme.id === 'daylight'
            ? 1.05
            : theme.keyIntensity * 0.7
          : theme.keyIntensity;
      currentThemeId = theme.id;
      // Keep castShadow constant across Day/Night so NUM_DIR_LIGHT_SHADOWS never changes & stalls shader compilation!
      keyLight.castShadow = !isSoftwareGl && shadowsAllowed;

      if (isSnow) {
        // Snow bounce: the ground becomes a bright cold reflector.
        hemiLight.color.set(theme.id === 'daylight' ? '#b9c9d8' : '#42597a');
        hemiLight.groundColor.set(theme.id === 'daylight' ? '#e6ebef' : '#39434e');
        hemiLight.intensity = theme.id === 'daylight' ? 0.88 : theme.id === 'dark' ? 0.42 : 0.44;
      } else if (isRain && theme.id === 'daylight') {
        hemiLight.color.set('#788a9e');
        hemiLight.groundColor.set('#3a3f3a');
        hemiLight.intensity = 0.50;
      } else {
        hemiLight.color.set(theme.hemiSky);
        hemiLight.groundColor.set(theme.hemiGround);
        hemiLight.intensity = theme.hemiIntensity;
      }

      rimLight.color.set(theme.rimColor);
      rimLight.intensity = theme.rimIntensity * (isRain ? 0.4 : isSnow ? 0.55 : 1.0);

      lampLevel = gridLampLevel(theme.id, currentWeather);
      syncLampMaterials();
      setDisplayedEnvBase(envBaseFor(theme));
      setDisplayedExposure(
        theme.exposure *
          (isSnow
            ? theme.id === 'daylight'
              ? 0.92 // contain the white field, keep the car readable
              : 1.06 // lift night snow out of black
            : isRain
              ? theme.id === 'daylight'
                ? 0.87
                : 0.92
              : 1.0)
      );
  };

  const rig: StudioRig = {
    group,
    applyTheme(theme: StudioTheme, targetScene: THREE.Scene, renderer: THREE.WebGLRenderer) {
      if (!atmosphereReady) {
        // Boot: first apply is instant, never a fade from an arbitrary state.
        atmosphereReady = true;
        applyThemeInstant(theme, targetScene, renderer, false);
        return;
      }
      const warm =
        (currentThemeId === 'daylight') !== (theme.id === 'daylight') ||
        (atmosphere.active && transitionWarm);
      transitionWarm = warm;
      atmosphere.begin(
        () => applyThemeInstant(theme, targetScene, renderer, true),
        ATMOSPHERE_TRANSITION_SEC,
        {
          twilightWarm: warm,
          onCrossHalf: () => {
            if (pendingMapSwap) {
              pendingMapSwap();
              pendingMapSwap = null;
            }
          },
        }
      );
      // Derived lamp materials were synced to target during capture;
      // re-sync to the restored displayed level.
      syncLampMaterials();
    },
    atmosphereActive: () => atmosphere.active,
    setEnvironmentQualityFactor: (factor: number) => {
      envQualityFactor = factor;
      if (lastScene) lastScene.environmentIntensity = displayedEnvBase * factor;
    },
    environmentIntensityBase: (theme: StudioTheme) => envBaseFor(theme),
    setWeather(weather: WeatherId) {
      currentWeather = weather;
      if (lastTheme && lastScene && lastRenderer) {
        rig.applyTheme(lastTheme, lastScene, lastRenderer);
      }
    },
    setSnowAmount(amount: number) {
      puddleUniforms.uSnowAmount.value = Math.max(0, Math.min(1, amount));
    },
    setShadowQuality(enabled: boolean, mapSize: number) {
      shadowsAllowed = enabled;
      keyLight.castShadow = !isSoftwareGl && shadowsAllowed;
      if (keyLight.shadow.mapSize.width !== mapSize) {
        keyLight.shadow.mapSize.set(mapSize, mapSize);
        lastSnapX = Number.NaN;
        lastSnapZ = Number.NaN;
        if (keyLight.shadow.map) {
          keyLight.shadow.map.dispose();
          keyLight.shadow.map = null;
        }
      }
    },
    setImpactType(type: ImpactType) {
      // ALL proving ground obstacles stay permanently in place — zero popping in or out!
      impactWall.position.z = 0;
      mdbTrolley.visible = type === 'side-mdb';
      if (type === 'side-mdb') {
        mdbTrolley.position.set(7.8, 0, 50.1);
        mdbHoneycomb.scale.set(1, 1, 1);
      }
    },
    updateFloorRotation(_deltaAngle: number) {
      // Static proving-ground Grid Map floor (wheels still spin cleanly in place)
    },
    updateSky(dt: number) {
      skyUniforms.uTime.value = (skyUniforms.uTime.value + dt) % 6000;
      puddleUniforms.uRainTime.value = (puddleUniforms.uRainTime.value + dt) % 6000;
      const wasActive = atmosphere.active;
      if (atmosphere.step(dt) || wasActive || lampLevel > 0) syncLampMaterials();
    },
    updateCarShadow(
      x: number,
      z: number,
      crushScaleZ: number,
      liftRatio: number,
      yawRad = 0
    ) {
      carShadowGroup.position.set(x, 0, z);
      carShadowGroup.rotation.y = yawRad;
      const spread = 1 + Math.min(0.45, liftRatio * 0.22);
      mainShadow.scale.set(
        footprintScaleX * spread,
        1,
        footprintScaleZ * Math.max(0.64, Math.min(1.25, crushScaleZ * spread))
      );
      const fade = Math.max(0.12, 1 - liftRatio * 0.78);
      mainShadowMat.opacity = contactAoEnabled ? baseMainShadowOpacity * fade : 0;
      const wheelFade = Math.max(0, 1 - liftRatio * 1.35);
      wheelShadowMat.opacity = contactAoEnabled ? baseWheelShadowOpacity * wheelFade : 0;

      // Texel-snapped shadow frustum eliminates sub-texel shadow edge shimmer/flicker while driving!
      const shadowTexelWorld = 14.8 / Math.max(512, keyLight.shadow.mapSize.width);
      const snapX = Math.round(x / shadowTexelWorld) * shadowTexelWorld;
      const snapZ = Math.round(z / shadowTexelWorld) * shadowTexelWorld;
      if (snapX !== lastSnapX || snapZ !== lastSnapZ) {
        lastSnapX = snapX;
        lastSnapZ = snapZ;
        keyLight.target.position.set(snapX, 0.5, snapZ);
        keyLight.position.set(snapX + keyLightOffset.x, keyLightOffset.y, snapZ + keyLightOffset.z);
        keyLight.target.updateMatrixWorld();
      }
      skyDome.position.set(x, 0, z);
      // Recycle the 2 lamp PointLights onto the lamps nearest the car.
      if (lampLevel > 0.001) {
        let b0 = 0, b1 = 0;
        let d0 = Infinity, d1 = Infinity;
        for (let i = 0; i < lampPositions.length; i++) {
          const dx = lampPositions[i].x - x;
          const dz = lampPositions[i].z - z;
          const dist = dx * dx + dz * dz;
          if (dist < d0) { d1 = d0; b1 = b0; d0 = dist; b0 = i; }
          else if (dist < d1) { d1 = dist; b1 = i; }
        }
        lampPointLights[0].position.set(lampPositions[b0].x, 5.6, lampPositions[b0].z);
        lampPointLights[1].position.set(lampPositions[b1].x, 5.6, lampPositions[b1].z);
        lastSignCarX = x;
        lastSignCarZ = z;
        updateSignLightPool(
          signPointLights,
          gridSignLightSources,
          x,
          z,
          isSoftwareGl ? 0 : lampLevel * 18
        );
      }
    },
    updateCarWheelShadows(wheels, scaleX = 1.0, scaleZ = 1.0) {
      footprintScaleX = scaleX;
      footprintScaleZ = scaleZ;
      for (let i = 0; i < wheelShadowMeshes.length; i++) {
        const wm = wheelShadowMeshes[i];
        const w = wheels[i];
        if (!w || !w.grounded || !contactAoEnabled) {
          wm.visible = false;
          continue;
        }
        wm.visible = true;
        wm.position.set(w.x, 0.011, w.z);
        wm.rotation.y = w.yaw;
        const rScale = Math.max(0.85, Math.min(1.38, w.radius / 0.34));
        wm.scale.set(rScale, 1, rScale);
      }
    },
    updateSecondCarShadow(
      visible: boolean,
      x: number,
      z: number,
      crushScaleZ: number,
      liftRatio: number,
      yawRad = 0
    ) {
      secondCarShadowGroup.visible = visible;
      if (!visible) return;
      secondCarShadowGroup.position.set(x, 0, z);
      secondCarShadowGroup.rotation.y = yawRad;
      const spread = 1 + Math.min(0.45, liftRatio * 0.22);
      secondCarShadowGroup.scale.set(spread, 1, Math.max(0.64, Math.min(1.25, crushScaleZ * spread)));
      const fade = Math.max(0.12, 1 - liftRatio * 0.78);
      secondMainShadowMat.opacity = contactAoEnabled ? baseMainShadowOpacity * fade : 0;
    },
    updateExtraVehicleShadow(
      slotIdx: number,
      visible: boolean,
      x: number,
      z: number,
      crushScaleZ: number,
      liftRatio: number,
      yawRad = 0
    ) {
      const sg = extraCarShadowGroups[slotIdx];
      const smat = extraCarShadowMats[slotIdx];
      if (!sg || !smat) return;
      sg.visible = visible;
      if (!visible) return;
      sg.position.set(x, 0, z);
      sg.rotation.y = yawRad;
      const spread = 1 + Math.min(0.45, liftRatio * 0.22);
      sg.scale.set(spread, 1, Math.max(0.64, Math.min(1.25, crushScaleZ * spread)));
      const fade = Math.max(0.12, 1 - liftRatio * 0.78);
      smat.opacity = contactAoEnabled ? baseMainShadowOpacity * fade : 0;
    },
    updateMdbTrolley(mdb: MdbTrolleyState | null) {
      if (!mdb || !mdb.active) {
        return;
      }
      mdbTrolley.visible = true;
      mdbTrolley.position.set(mdb.x, 0, mdb.z);
      // Visually compress the front aluminum honeycomb block in sync with 1000 Hz impact crush!
      const crushScale = Math.max(0.24, 1 - mdb.crushM / 0.54);
      mdbHoneycomb.scale.set(crushScale, 1 + (1 - crushScale) * 0.08, 1 + (1 - crushScale) * 0.05);
      for (let i = 0; i < mdbWheels.length; i++) {
        mdbWheels[i].rotation.z = mdb.wheelSpinRad;
      }
    },
    setSoftShadows(soft: boolean) {
      keyLight.shadow.radius = soft ? 1.65 : 0;
    },
    setContactAoEnabled(enabled: boolean) {
      contactAoEnabled = enabled;
      mainShadow.visible = enabled;
      if (!enabled) {
        for (const wm of wheelShadowMeshes) wm.visible = false;
      }
    },
    setRealisticGraphics(config, bundle, sharedUniforms) {
      realisticRoughnessOn = config.roughnessMaps;
      if (!realisticFloorPatched) {
        realisticFloorPatched = true;
        floorOriginalBumpScale = floorMat.bumpScale || 0.014;
        patchMaterialForRealism(floorMat, sharedUniforms, {
          key: 'grid-floor',
          noiseScale: 0.12,
          noiseAmp: 0.18,
          cavityAmp: 0.44,
          rimAmp: 0.14,
          rimPower: 3.4,
        });
      }
      floorMat.bumpScale = config.normalMapping ? floorOriginalBumpScale : 0;
      const desiredRough = config.roughnessMaps
        ? textures.floorRoughnessMap
        : bundle.neutralRoughnessMap;
      if (floorMat.roughnessMap !== desiredRough) {
        floorMat.roughnessMap = desiredRough;
      }
    },
    getSunDirection: () => keyLightDir,
    getSunColor: () => keyLight.color,
    getFogColor: () =>
      (lastScene?.fog as THREE.Fog | THREE.FogExp2 | undefined)?.color ??
      keyLight.color,
    getRoadReflectionObjects: () => [floorMesh],
    getRoadReflectionPlaneY: () => 0,
    bindRoadReflectionUniforms(uniforms) {
      puddleUniforms.uRoadReflMap = uniforms.uRoadReflMap;
      puddleUniforms.uRoadReflMatrix = uniforms.uRoadReflMatrix;
      puddleUniforms.uRoadReflEnabled = uniforms.uRoadReflEnabled;
      puddleUniforms.uRoadReflTexel = uniforms.uRoadReflTexel;
    },
    dispose() {
      for (const pl of lampPointLights) scene.remove(pl);
      for (const pl of signPointLights) scene.remove(pl);
      for (const d of disposables) {
        d.dispose();
      }
    },
  };
  return rig;
}
