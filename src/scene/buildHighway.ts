import * as THREE from 'three';
import { ImpactType, StudioTheme, WeatherId } from './carConfig';
import { ProceduralTextureSet } from './textures';
import { MdbTrolleyState } from './softBodyPhysics';
import { StudioRig } from './buildStudio';
import {
  chunkInstancedMeshes,
  freezeStaticSubtree,
  mergeStaticMeshes,
} from './instancedChunks';
import { createCityTextureAtlas } from './cityTextures';
import {
  createBirchCanopyGeometry,
  createFernGeometry,
  createOakCanopyGeometry,
  createPineTreeGeometry,
  createTrunkGeometry,
} from './treeGeometry';
import { HIGHWAY_SPEC, computeRecycledChunkZ } from './highwayLayout';
import {
  ATMOSPHERE_TRANSITION_SEC,
  AtmosphereBlender,
} from './atmosphereTransition';

/**
 * Endless Divided Interstate Highway Environment ("Pacific Coast Expressway")
 *
 * Modular chunk-recycled infinite freeway supporting 300+ km/h endless driving:
 *  - 4 Northbound (+Z) lanes + beveled concrete Jersey median + 2 Oncoming Southbound (-Z) lanes
 *  - Wide paved emergency shoulders + galvanized steel W-beam guardrails with instanced posts
 *  - Overhead green interstate gantry signs ("BELASCO NORTH", "DOWNTOWN EXIT", "AIRPORT EXPRESS")
 *  - Dual-arm median cobra-head highway streetlights with night ground light pools & 2 moving PointLights
 *  - Rolling grassy highway embankments, roadside pine groves, and distant horizon hills
 *  - World-space rain puddles with dynamic sky Fresnel reflection & zero-freeze Day/Night/Rain switching
 *  - Implements exact `StudioBuildResult` contract for plug-and-play use in `BMWSceneController`.
 */

function createHighwaySignTexture(
  line1: string,
  line2: string,
  routeBadge: string,
  aniso: number
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  // 2048x512 (was 1024x256): text garbled at gantry distance/mips.
  c.width = 2048;
  c.height = 512;
  const g = c.getContext('2d')!;
  g.scale(2, 2);

  // Classic Interstate FHWA green reflective sheeting
  g.fillStyle = '#0e5a37';
  g.fillRect(0, 0, 1024, 256);

  // Crisp white rounded border
  g.strokeStyle = '#eef4f0';
  g.lineWidth = 10;
  g.strokeRect(14, 14, 996, 228);

  // Interstate shield badge on left
  g.fillStyle = '#1b4794';
  g.beginPath();
  g.roundRect(42, 46, 134, 164, 20);
  g.fill();
  g.fillStyle = '#c42428';
  g.fillRect(42, 46, 134, 42);
  g.strokeStyle = '#ffffff';
  g.lineWidth = 5;
  g.strokeRect(44, 48, 130, 160);

  g.fillStyle = '#ffffff';
  g.font = 'bold 20px sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('INTERSTATE', 109, 68);
  g.font = 'bold 64px sans-serif';
  g.fillText(routeBadge, 109, 148);

  // Destination typography, shrunk to fit before the arrows
  // (long lines used to run into/under them and read garbled).
  const fitFont = (text: string, weight: string, px: number, maxW: number) => {
    let size = px;
    g.font = `${weight} ${size}px sans-serif`;
    while (size > 20 && g.measureText(text).width > maxW) {
      size -= 2;
      g.font = `${weight} ${size}px sans-serif`;
    }
  };
  g.textAlign = 'left';
  g.fillStyle = '#f8fafc';
  fitFont(line1, 'bold', 64, 590);
  g.fillText(line1, 214, 106);

  g.fillStyle = '#d1fae5';
  fitFont(line2, '600', 40, 590);
  g.fillText(line2, 214, 178);

  // Downward lane arrows on right
  g.fillStyle = '#f8fafc';
  for (const ax of [845, 935]) {
    g.fillRect(ax - 7, 68, 14, 82);
    g.beginPath();
    g.moveTo(ax - 24, 146);
    g.lineTo(ax + 24, 146);
    g.lineTo(ax, 192);
    g.closePath();
    g.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, Math.max(1, aniso));
  tex.needsUpdate = true;
  return tex;
}

export function buildHighwayMap(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  isSoftwareGl: boolean,
  aniso: number,
  cloudTexture: THREE.Texture
): StudioRig {
  const group = new THREE.Group();
  group.name = 'Endless_Highway_World';
  scene.add(group);

  const disposables: Array<{ dispose: () => void }> = [];
  const atlas = createCityTextureAtlas(aniso);
  disposables.push(atlas);

  // 1. Volumetric Cloud Sky Dome (matches City & Grid Map seamless atmosphere)
  const skyUniforms = {
    uZenith: { value: new THREE.Color('#1d56a8') },
    uMidSky: { value: new THREE.Color('#649edb') },
    uHorizon: { value: new THREE.Color('#dce6f0') },
    uGround: { value: new THREE.Color('#6f7984') },
    uCloudLit: { value: new THREE.Color('#fffdf8') },
    uCloudShade: { value: new THREE.Color('#7f94b0') },
    uSunColor: { value: new THREE.Color('#ffe8be') },
    uSunDir: { value: new THREE.Vector3(0.46, 0.42, -0.78).normalize() },
    uSunStrength: { value: 0.78 },
    uCloudCoverage: { value: 0.50 },
    uStarStrength: { value: 0.0 },
    uCloudMap: { value: cloudTexture },
    uTime: { value: 0 },
  };

  // 470 m < camera far (650) even at max orbit distance, like the Lago dome fix
  const skyGeo = new THREE.SphereGeometry(470, 32, 20);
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
        // Sun disc in the sky on the key-light direction, veiled by cloud.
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
  group.add(skyDome);
  disposables.push(skyGeo, skyMat);

  // 2. Shared Rain-Puddle Road Shader Patch (zero extra passes, crisp wet reflections in Rain mode!)
  const puddleUniforms = {
    uRainAmount: { value: 0.0 },
    uSnowAmount: { value: 0.0 },
    uRainTime: { value: 0.0 },
    uIsNight: { value: 0.0 },
    uSkyHorizon: { value: new THREE.Color('#95a2b0') },
    uSkyZenith: { value: new THREE.Color('#3f4d5c') },
  };

  const patchRoadWithRain = (mat: THREE.MeshStandardMaterial) => {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uRainAmount = puddleUniforms.uRainAmount;
      shader.uniforms.uSnowAmount = puddleUniforms.uSnowAmount;
      shader.uniforms.uRainTime = puddleUniforms.uRainTime;
      shader.uniforms.uIsNight = puddleUniforms.uIsNight;
      shader.uniforms.uSkyHorizon = puddleUniforms.uSkyHorizon;
      shader.uniforms.uSkyZenith = puddleUniforms.uSkyZenith;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec3 vHwWorldPos;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
           vHwWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           varying vec3 vHwWorldPos;
           uniform float uRainAmount;
           uniform float uSnowAmount;
           uniform float uRainTime;
           uniform float uIsNight;
           uniform vec3 uSkyHorizon;
           uniform vec3 uSkyZenith;
           float hwHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
           float hwNoise(vec2 p) {
             vec2 i = floor(p); vec2 f = fract(p);
             vec2 u = f * f * (3.0 - 2.0 * f);
             return mix(mix(hwHash(i), hwHash(i + vec2(1.0, 0.0)), u.x),
                        mix(hwHash(i + vec2(0.0, 1.0)), hwHash(i + vec2(1.0, 1.0)), u.x), u.y);
           }`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           float hwMacro = hwNoise(vHwWorldPos.xz * vec2(0.05, 0.022));
           float hwMicro = hwNoise(vHwWorldPos.xz * 2.1 + vec2(1.3, 6.4));
           diffuseColor.rgb *= 0.90 + hwMacro * 0.15 + hwMicro * 0.05;
           float hwSnow = 0.0;
           if (uSnowAmount > 0.01) {
             float sn1 = hwNoise(vHwWorldPos.xz * vec2(0.06, 0.035));
             float sn2 = hwNoise(vHwWorldPos.xz * vec2(0.3, 0.18) + vec2(5.1, 3.3));
             float sn3 = hwNoise(vHwWorldPos.xz * 1.5 + vec2(9.7, 4.2));
             float snMask = sn1 * 0.55 + sn2 * 0.30 + sn3 * 0.15;
             hwSnow = smoothstep(0.92 - uSnowAmount * 1.06, 1.18 - uSnowAmount * 1.06, snMask);
             // Early dusting: a thin uniform whitening in the first
             // seconds (patch mask alone was ~invisible for 10-15 s of
             // the 52 s build), then the patchy blanket takes over.
             hwSnow = max(hwSnow, smoothstep(0.01, 0.16, uSnowAmount) * 0.18 * (0.5 + 0.5 * sn3));
             // Deep phase drift shading (see Grid): thick layer reads
             // through blue hollows / bright crests, dusting stays flat.
             float snDepth = smoothstep(0.45, 1.0, uSnowAmount);
             float snDrift = hwNoise(vHwWorldPos.xz * vec2(0.10, 0.16) + vec2(2.8, 7.4));
             vec3 snowAlbedo = mix(vec3(0.67, 0.72, 0.79), vec3(0.83, 0.86, 0.90), sn3);
             snowAlbedo = mix(snowAlbedo,
               mix(vec3(0.51, 0.59, 0.70), vec3(0.89, 0.91, 0.94),
                   clamp(sn3 * 0.45 + snDrift * 0.65, 0.0, 1.0)), snDepth);
             snowAlbedo *= 1.0 + (snDrift - 0.5) * 0.30 * snDepth;
             diffuseColor.rgb = mix(diffuseColor.rgb, snowAlbedo, hwSnow * 0.97);
           }`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
           if (hwSnow > 0.01) {
             roughnessFactor = mix(roughnessFactor, 0.92, hwSnow);
           }
           float hwPuddle = 0.0;
           if (uRainAmount > 0.01) {
             float p1 = hwNoise(vHwWorldPos.xz * vec2(0.11, 0.045));
             float p2 = hwNoise(vHwWorldPos.xz * vec2(0.28, 0.14) + vec2(7.2, 3.4));
             hwPuddle = smoothstep(0.56, 0.74, p1 * 0.68 + p2 * 0.32) * uRainAmount;
             roughnessFactor = mix(roughnessFactor, 0.06, hwPuddle * 0.88);
             roughnessFactor *= mix(1.0, 0.62, uRainAmount * (1.0 - hwPuddle));
           }`
        )
        // Pre-tonemap injection (see Grid puddles) so the linear sky
        // mirror is tone-mapped like the rest of the scene.
        .replace(
          '#include <opaque_fragment>',
          `#include <opaque_fragment>
           if (uRainAmount > 0.01) {
             vec3 hwView = normalize(cameraPosition - vHwWorldPos);
             float fres = pow(1.0 - clamp(hwView.y, 0.0, 1.0), 2.4);
             vec3 skyRefl = mix(uSkyZenith, uSkyHorizon, clamp(0.32 + fres * 0.88, 0.0, 1.0));
             gl_FragColor.rgb = mix(gl_FragColor.rgb, gl_FragColor.rgb * (0.58 + 0.14 * uIsNight), uRainAmount * (1.0 - hwPuddle * 0.4));
             // DRFT wet mirror: stronger puddle sky + grazing sheen on
             // the damp asphalt between puddles (no SSR, same shader).
             gl_FragColor.rgb = mix(gl_FragColor.rgb, skyRefl * (1.44 - 0.50 * uIsNight), hwPuddle * (0.38 + 0.62 * fres));
             gl_FragColor.rgb += skyRefl * fres * uRainAmount * (1.0 - hwPuddle) * 0.17;
           }`
        );
    };
    mat.customProgramCacheKey = () => 'highway-rain-puddles-snow-v6';
  };

  // 3. Shared Highway Materials & Reusable Geometries
  const roadWidth = HIGHWAY_SPEC.asphaltMaxX - HIGHWAY_SPEC.asphaltMinX; // 32.6m
  const roadCenterX = 0.5 * (HIGHWAY_SPEC.asphaltMinX + HIGHWAY_SPEC.asphaltMaxX); // -3.9m
  const chunkLen = HIGHWAY_SPEC.chunkLength; // 120m

  const roadTex = atlas.asphaltMap.clone();
  roadTex.needsUpdate = true;
  roadTex.repeat.set(roadWidth / 4.2, chunkLen / 4.2);
  const roadRgh = atlas.asphaltRoughness.clone();
  roadRgh.needsUpdate = true;
  roadRgh.repeat.set(roadWidth / 4.2, chunkLen / 4.2);
  const roadBmp = atlas.asphaltBump.clone();
  roadBmp.needsUpdate = true;
  roadBmp.repeat.set(roadWidth / 4.2, chunkLen / 4.2);
  disposables.push(roadTex, roadRgh, roadBmp);

  const roadMat = new THREE.MeshStandardMaterial({
    map: roadTex,
    roughnessMap: roadRgh,
    bumpMap: roadBmp,
    bumpScale: 0.02,
    roughness: 0.90,
    metalness: 0.0,
    envMapIntensity: 0.55,
  });
  patchRoadWithRain(roadMat);

  const grassTex = atlas.parkGrassMap.clone();
  grassTex.needsUpdate = true;
  grassTex.repeat.set(16, 12);
  disposables.push(grassTex);

  const embankmentMat = new THREE.MeshStandardMaterial({
    map: grassTex,
    color: '#6b7d5e',
    roughness: 0.95,
    metalness: 0.0,
  });

  const concreteMat = new THREE.MeshStandardMaterial({
    map: atlas.sidewalkMap,
    bumpMap: atlas.sidewalkBump,
    bumpScale: 0.016,
    color: '#c8c6c0',
    roughness: 0.86,
    metalness: 0.04,
  });

  const steelRailMat = new THREE.MeshStandardMaterial({
    color: '#9ca3af',
    roughness: 0.42,
    metalness: 0.72,
  });

  const postDarkMat = new THREE.MeshStandardMaterial({
    color: '#4b5563',
    roughness: 0.55,
    metalness: 0.65,
  });

  const whiteStripeMat = new THREE.MeshStandardMaterial({
    color: '#eceff3',
    roughness: 0.72,
    metalness: 0.02,
  });

  const yellowStripeMat = new THREE.MeshStandardMaterial({
    color: '#eab308',
    roughness: 0.70,
    metalness: 0.02,
  });

  const reflectorAmberMat = new THREE.MeshStandardMaterial({
    color: '#fbbf24',
    emissive: '#f59e0b',
    emissiveIntensity: 0.78,
    roughness: 0.22,
  });

  const delineatorWhiteMat = new THREE.MeshStandardMaterial({
    color: '#f8fafc',
    emissive: '#e2e8f0',
    emissiveIntensity: 0.45,
    roughness: 0.28,
  });

  const expansionJointMat = new THREE.MeshBasicMaterial({
    color: '#1b1f26',
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });

  const lampGlowMat = new THREE.MeshStandardMaterial({
    color: '#fff4dc',
    emissive: '#ffd28a',
    emissiveIntensity: 0.2,
    roughness: 0.18,
  });

  // Iteration 5: pool meshes tracked so they can be hidden outright
  // when opacity is 0 (day): additive transparent ellipses otherwise
  // still rasterise over the road every frame.
  const lightPoolMeshes: THREE.Mesh[] = [];
  const lightPoolMat = new THREE.MeshBasicMaterial({
    map: atlas.lightPoolMap,
    color: '#ffd288',
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const crownMat = new THREE.MeshStandardMaterial({
    envMapIntensity: 0.3,
    color: '#ffffff',
    roughness: 0.86,
    metalness: 0.0,
    vertexColors: true,
  });
  // Mixed roadside forest at Lago level (Hugo 2026-12-27: Highway
  // trees still read low-poly). Cause: Highway had ONLY tiered pines
  // with a flat vertex-colour material (no foliage texture), one
  // geometry repeated 28x/chunk and Y-squashed to 0.78, so the tiers
  // read as stacked plastic discs. Now oak + birch multi-lobe crowns
  // with the leaf-cluster texture over the baked vertex gradient,
  // branched trunks, unsquashed pines and fern undergrowth.
  const leafTex = atlas.leafClusterMap.clone();
  leafTex.wrapS = THREE.RepeatWrapping;
  leafTex.wrapT = THREE.RepeatWrapping;
  leafTex.repeat.set(4, 4);
  leafTex.needsUpdate = true;
  const oakCanopyMat = new THREE.MeshStandardMaterial({
    envMapIntensity: 0.35,
    // Dark desaturated multiplier: the raw leaf-cluster texture is
    // bright cartoon green at full strength (capture check).
    color: '#8fa183',
    map: leafTex,
    roughness: 0.84,
    metalness: 0.0,
    vertexColors: true,
  });
  const birchCanopyMat = new THREE.MeshStandardMaterial({
    envMapIntensity: 0.35,
    color: '#a9b89b',
    map: leafTex,
    roughness: 0.8,
    metalness: 0.0,
    vertexColors: true,
  });
  const oakTrunkMat = new THREE.MeshStandardMaterial({
    envMapIntensity: 0.3,
    map: atlas.barkMap,
    color: '#6b5b4a',
    roughness: 0.94,
    metalness: 0.0,
    vertexColors: true,
  });
  const birchTrunkMat = new THREE.MeshStandardMaterial({
    envMapIntensity: 0.3,
    color: '#c9cdc4',
    roughness: 0.88,
    metalness: 0.0,
    vertexColors: true,
  });
  const fernMat = new THREE.MeshStandardMaterial({
    envMapIntensity: 0.3,
    color: '#7e9074',
    map: leafTex,
    alphaTest: 0.35,
    side: THREE.DoubleSide,
    roughness: 0.85,
    metalness: 0.0,
    vertexColors: true,
  });
  // Snow settles on upward-facing canopy, driven by the same ground
  // accumulation amount as the road (~52 s build), like Lago leaves.
  const patchCanopySnow = (mat: THREE.MeshStandardMaterial, key: string) => {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uSnowAmount = puddleUniforms.uSnowAmount;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n         varying vec3 vHwLeafWN;`)
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
           vec3 hwLeafN = objectNormal;
           #ifdef USE_INSTANCING
             hwLeafN = mat3(instanceMatrix) * hwLeafN;
           #endif
           vHwLeafWN = normalize(mat3(modelMatrix) * hwLeafN);`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>\n         varying vec3 vHwLeafWN;\n         uniform float uSnowAmount;`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
           float hwLeafSnow = uSnowAmount *
             smoothstep(0.18, 0.72, normalize(vHwLeafWN).y);
           diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.78, 0.83, 0.89),
             hwLeafSnow * 0.85);`
        );
    };
    mat.customProgramCacheKey = () => key;
  };
  patchCanopySnow(crownMat, 'highway-pine-snow-v1');
  patchCanopySnow(oakCanopyMat, 'highway-oak-snow-v1');
  patchCanopySnow(birchCanopyMat, 'highway-birch-snow-v1');
  patchCanopySnow(fernMat, 'highway-fern-snow-v1');
  const hillMat = new THREE.MeshStandardMaterial({
    envMapIntensity: 0.25,
    color: '#55665c',
    roughness: 0.96,
    metalness: 0.0,
  });

  disposables.push(
    roadMat,
    embankmentMat,
    concreteMat,
    steelRailMat,
    postDarkMat,
    whiteStripeMat,
    yellowStripeMat,
    reflectorAmberMat,
    delineatorWhiteMat,
    expansionJointMat,
    lampGlowMat,
    lightPoolMat,
    crownMat,
    leafTex,
    oakCanopyMat,
    birchCanopyMat,
    oakTrunkMat,
    birchTrunkMat,
    fernMat,
    hillMat
  );

  // Overhead highway gantry textures (cycled across chunks for authentic highway sense of travel)
  const signSpecs = [
    { line1: 'BELASCO NORTH', line2: 'EXPRESS LANES · ALL TRAFFIC', badge: '80' },
    { line1: 'PACIFIC COAST', line2: 'EXIT 42 · DOWNTOWN 2 MI', badge: '101' },
    { line1: 'AIRPORT EXPRESS', line2: 'KEEP RIGHT EXCEPT TO PASS', badge: '5' },
  ];
  // Plain panel back/edges: one material on all box faces stretched
  // the texture over the sides and mirrored the text on the back
  // (EXIT read garbled/mirrored from behind/southbound).
  const signBackMat = new THREE.MeshStandardMaterial({
    color: '#3d4a42',
    roughness: 0.7,
    metalness: 0.25,
    envMapIntensity: 0.4,
  });
  disposables.push(signBackMat);
  const signMats = signSpecs.map((sp) => {
    const tex = createHighwaySignTexture(sp.line1, sp.line2, sp.badge, aniso);
    const face = new THREE.MeshStandardMaterial({
      map: tex,
      emissiveMap: tex,
      emissive: '#ffffff',
      emissiveIntensity: 0.08,
      // Contained env/roughness: glossy face + env 1.35 washed the
      // green panel to white/empty at sun angles in playtest.
      roughness: 0.55,
      metalness: 0.0,
      envMapIntensity: 0.25,
    });
    disposables.push(tex, face);
    // Box face order +x,-x,+y,-y,+z,-z; panel is rotated PI so the
    // +z face (index 4) faces approaching northbound drivers.
    return [signBackMat, signBackMat, signBackMat, signBackMat, face, signBackMat];
  });

  // Shared chunk geometries (built ONCE, shared across all 7 recycled chunks!)
  const roadGeo = new THREE.PlaneGeometry(roadWidth, chunkLen);
  roadGeo.rotateX(-Math.PI / 2);

  // Beveled trapezoidal concrete Jersey barrier profile extruded along chunkLen
  const jerseyShape = new THREE.Shape();
  jerseyShape.moveTo(-1.12, 0);
  jerseyShape.lineTo(1.12, 0);
  jerseyShape.lineTo(0.88, 0.24);
  jerseyShape.lineTo(0.42, 0.56);
  jerseyShape.lineTo(0.32, HIGHWAY_SPEC.medianHeight);
  jerseyShape.lineTo(-0.32, HIGHWAY_SPEC.medianHeight);
  jerseyShape.lineTo(-0.42, 0.56);
  jerseyShape.lineTo(-0.88, 0.24);
  jerseyShape.closePath();
  const jerseyGeo = new THREE.ExtrudeGeometry(jerseyShape, {
    depth: chunkLen,
    bevelEnabled: false,
    steps: 1,
  });
  jerseyGeo.translate(0, 0, -chunkLen * 0.5);

  const solidLineGeo = new THREE.PlaneGeometry(0.18, chunkLen);
  solidLineGeo.rotateX(-Math.PI / 2);
  const dashGeo = new THREE.PlaneGeometry(0.16, 3.6);
  dashGeo.rotateX(-Math.PI / 2);

  const railBeamGeo = new THREE.BoxGeometry(0.18, 0.36, chunkLen);
  const railPostGeo = new THREE.BoxGeometry(0.12, 0.92, 0.12);
  const reflectorGeo = new THREE.BoxGeometry(0.24, 0.10, 0.06);
  const delineatorGeo = new THREE.BoxGeometry(0.10, 1.05, 0.06);
  const expansionJointGeo = new THREE.PlaneGeometry(roadWidth - 0.8, 0.14);
  expansionJointGeo.rotateX(-Math.PI / 2);

  // Roadside grassy embankments extending far out to the horizon
  const bankGeo = new THREE.PlaneGeometry(180, chunkLen);
  bankGeo.rotateX(-Math.PI / 2);

  // Highway dual-arm cobra-head streetlight geometries
  const lampPoleGeo = new THREE.CylinderGeometry(0.11, 0.18, 10.6, 8);
  const lampArmGeo = new THREE.BoxGeometry(5.6, 0.14, 0.16);
  const lampHeadGeo = new THREE.BoxGeometry(0.95, 0.14, 0.36);
  const lightPoolGeo = new THREE.PlaneGeometry(24, 26);
  lightPoolGeo.rotateX(-Math.PI / 2);

  // Overhead freeway gantry bridge truss geometries
  const gantryLegGeo = new THREE.CylinderGeometry(0.28, 0.34, 8.2, 10);
  const gantryBeamGeo = new THREE.BoxGeometry(20.6, 0.58, 0.52);
  const gantrySignGeo = new THREE.BoxGeometry(10.8, 2.7, 0.16);

  // Mixed-species forest geometries (treeGeometry.ts, same set as
  // Lago): oak/birch = branched trunk + multi-lobe crown, pine =
  // whole tiered tree in one geometry, fern undergrowth. Software GL
  // gets detail 0 AND reduced counts (see chunk scatter), so its
  // tree triangle total stays below the old pine-only version.
  const treeDetail = isSoftwareGl ? 0 : 1;
  const pineGeo = createPineTreeGeometry(treeDetail);
  const oakCanopyGeo = createOakCanopyGeometry(treeDetail);
  const birchCanopyGeo = createBirchCanopyGeometry(treeDetail);
  const oakTrunkGeo = createTrunkGeometry({
    height: 11.5, baseRadius: 0.62, topRadius: 0.28,
    branches: 5, branchReach: 4.6, detail: treeDetail, seed: 3,
  });
  const birchTrunkGeo = createTrunkGeometry({
    height: 12.8, baseRadius: 0.28, topRadius: 0.14,
    branches: 4, branchReach: 3.2, detail: treeDetail, seed: 7,
  });
  const fernGeo = createFernGeometry(1.6);
  // Rolling hillside backdrop: displaced, smooth-shaded cone (was a
  // faceted 10-segment cone).
  const hillGeo = new THREE.ConeGeometry(42, 24, 28, 3);
  {
    const hp = hillGeo.getAttribute('position');
    for (let i = 0; i < hp.count; i++) {
      const hx = hp.getX(i);
      const hy = hp.getY(i);
      const hz = hp.getZ(i);
      const ang = Math.atan2(hz, hx);
      const n =
        Math.sin(ang * 3 + hy * 0.11) * 0.1 +
        Math.sin(ang * 7 - hy * 0.23) * 0.05;
      hp.setX(i, hx * (1 + n));
      hp.setZ(i, hz * (1 + n));
    }
    hillGeo.computeVertexNormals();
  }

  disposables.push(
    roadGeo,
    jerseyGeo,
    solidLineGeo,
    dashGeo,
    railBeamGeo,
    railPostGeo,
    reflectorGeo,
    delineatorGeo,
    expansionJointGeo,
    bankGeo,
    lampPoleGeo,
    lampArmGeo,
    lampHeadGeo,
    lightPoolGeo,
    gantryLegGeo,
    gantryBeamGeo,
    gantrySignGeo,
    pineGeo,
    oakCanopyGeo,
    birchCanopyGeo,
    oakTrunkGeo,
    birchTrunkGeo,
    fernGeo,
    hillGeo
  );

  // 4. Build 7 Recycled Highway Chunks (840 m seamless corridor)
  const chunks: THREE.Group[] = [];
  const lampZAnchorsPerChunk = [-40, 0, 40];
  const dummy = new THREE.Object3D();

  for (let c = 0; c < HIGHWAY_SPEC.chunkCount; c++) {
    const chunk = new THREE.Group();

    // Roadbed surface
    const roadMesh = new THREE.Mesh(roadGeo, roadMat);
    roadMesh.position.set(roadCenterX, 0, 0);
    roadMesh.receiveShadow = !isSoftwareGl;
    chunk.add(roadMesh);

    // Side grassy embankments (left & right out to +-200m so zero empty void!)
    const rightBank = new THREE.Mesh(bankGeo, embankmentMat);
    rightBank.position.set(HIGHWAY_SPEC.asphaltMinX - 90, -0.06, 0);
    chunk.add(rightBank);

    const leftBank = new THREE.Mesh(bankGeo, embankmentMat);
    leftBank.position.set(HIGHWAY_SPEC.asphaltMaxX + 90, -0.06, 0);
    chunk.add(leftBank);

    // Central Concrete Jersey Median
    const medianMesh = new THREE.Mesh(jerseyGeo, concreteMat);
    medianMesh.castShadow = !isSoftwareGl;
    medianMesh.receiveShadow = !isSoftwareGl;
    chunk.add(medianMesh);

    // Solid yellow inner shoulder lines (beside median) & white outer shoulder lines
    const lineY = 0.022;
    for (const yx of [-1.52, 1.52]) {
      const yl = new THREE.Mesh(solidLineGeo, yellowStripeMat);
      yl.position.set(yx, lineY, 0);
      chunk.add(yl);
    }
    for (const wx of [-16.82, 9.22]) {
      const wl = new THREE.Mesh(solidLineGeo, whiteStripeMat);
      wl.position.set(wx, lineY, 0);
      chunk.add(wl);
    }

    // Dashed white lane dividers (InstancedMesh per chunk: 4 divider columns × 10 dashes = 40 instances)
    const dashXs = [-5.35, -9.15, -12.95, 5.35];
    const dashCount = dashXs.length * 10;
    const dashInst = new THREE.InstancedMesh(dashGeo, whiteStripeMat, dashCount);
    let di = 0;
    for (const dx of dashXs) {
      for (let dz = -chunkLen * 0.5 + 6; dz < chunkLen * 0.5; dz += 12) {
        dummy.position.set(dx, lineY, dz);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        dashInst.setMatrixAt(di++, dummy.matrix);
      }
    }
    dashInst.instanceMatrix.needsUpdate = true;
    chunk.add(dashInst);
    disposables.push(dashInst);

    // Outer galvanized steel W-beam guardrails (left & right shoulders)
    for (const gx of [HIGHWAY_SPEC.rightGuardrailX, HIGHWAY_SPEC.leftGuardrailX]) {
      const rail = new THREE.Mesh(railBeamGeo, steelRailMat);
      rail.position.set(gx, 0.66, 0);
      chunk.add(rail);
    }

    // Instanced guardrail posts + median amber reflectors (1 draw call each per chunk)
    const postCount = 2 * 20;
    const postInst = new THREE.InstancedMesh(railPostGeo, postDarkMat, postCount);
    let pi = 0;
    for (const gx of [HIGHWAY_SPEC.rightGuardrailX - 0.14, HIGHWAY_SPEC.leftGuardrailX + 0.14]) {
      for (let pz = -chunkLen * 0.5 + 3; pz < chunkLen * 0.5; pz += 6) {
        dummy.position.set(gx, 0.46, pz);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        postInst.setMatrixAt(pi++, dummy.matrix);
      }
    }
    postInst.instanceMatrix.needsUpdate = true;
    chunk.add(postInst);
    disposables.push(postInst);

    // Subtle asphalt transverse expansion joints every 15m (8 per chunk -> crisp ground-speed ticks!)
    const jointInst = new THREE.InstancedMesh(expansionJointGeo, expansionJointMat, 8);
    for (let j = 0; j < 8; j++) {
      dummy.position.set(roadCenterX, 0.014, -chunkLen * 0.5 + 7.5 + j * 15);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      jointInst.setMatrixAt(j, dummy.matrix);
    }
    jointInst.instanceMatrix.needsUpdate = true;
    chunk.add(jointInst);
    disposables.push(jointInst);

    // High-contrast white roadside shoulder delineator reflector posts every 15m (16 per chunk)
    const delinInst = new THREE.InstancedMesh(delineatorGeo, delineatorWhiteMat, 16);
    let dli = 0;
    for (const gx of [HIGHWAY_SPEC.rightGuardrailX + 0.28, HIGHWAY_SPEC.leftGuardrailX - 0.28]) {
      for (let j = 0; j < 8; j++) {
        dummy.position.set(gx, 0.54, -chunkLen * 0.5 + 7.5 + j * 15);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        delinInst.setMatrixAt(dli++, dummy.matrix);
      }
    }
    delinInst.instanceMatrix.needsUpdate = true;
    chunk.add(delinInst);
    disposables.push(delinInst);

    // Median amber cat's-eye reflectors every 8m (15 per chunk)
    const reflInst = new THREE.InstancedMesh(reflectorGeo, reflectorAmberMat, 15);
    for (let r = 0; r < 15; r++) {
      dummy.position.set(0, HIGHWAY_SPEC.medianHeight + 0.05, -chunkLen * 0.5 + 4 + r * 8);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      reflInst.setMatrixAt(r, dummy.matrix);
    }
    reflInst.instanceMatrix.needsUpdate = true;
    chunk.add(reflInst);
    disposables.push(reflInst);

    // Median Dual-Arm Cobra-Head Highway Streetlights (3 per 120m chunk = every 40m)
    for (const lz of lampZAnchorsPerChunk) {
      const pole = new THREE.Mesh(lampPoleGeo, postDarkMat);
      pole.position.set(0, 5.3, lz);
      chunk.add(pole);

      const arm = new THREE.Mesh(lampArmGeo, postDarkMat);
      arm.position.set(-0.3, 10.4, lz);
      chunk.add(arm);

      for (const hx of [-2.9, 2.3]) {
        const head = new THREE.Mesh(lampHeadGeo, lampGlowMat);
        head.position.set(hx, 10.28, lz);
        chunk.add(head);

        const pool = new THREE.Mesh(lightPoolGeo, lightPoolMat);
        pool.position.set(hx * 2.1, 0.032, lz);
        pool.visible = false; // updateSky shows them when opacity > 0
        lightPoolMeshes.push(pool);
        chunk.add(pool);
      }
    }

    // Overhead Green Interstate Gantry Sign on every 2nd chunk (spaced every 240m)
    if (c % 2 === 0) {
      const gantryZ = 56;
      const legL = new THREE.Mesh(gantryLegGeo, postDarkMat);
      legL.position.set(-1.35, 4.1, gantryZ);
      const legR = new THREE.Mesh(gantryLegGeo, postDarkMat);
      legR.position.set(-19.5, 4.1, gantryZ);
      const beam = new THREE.Mesh(gantryBeamGeo, postDarkMat);
      beam.position.set(-10.4, 7.9, gantryZ);

      const signMat = signMats[(c / 2) % signMats.length];
      const signPanel = new THREE.Mesh(gantrySignGeo, signMat);
      // Face -Z so northbound (+Z) drivers read it crisply head-on!
      signPanel.position.set(-9.4, 7.6, gantryZ - 0.34);
      signPanel.rotation.y = Math.PI;
      chunk.add(legL, legR, beam, signPanel);
    }

    // Mixed roadside forest (oak/birch/pine + ferns), 6 instanced
    // draw calls per chunk. Deterministic hash scatter in three
    // depth bands per side (near 5-14 m past the guardrail for
    // parallax, mid 14-28 m, far 28-52 m for forest depth) so the
    // corridor reads as woodland, not a single row of cones.
    // Counts: GPU 12 oak + 8 birch + 18 pine + 28 fern per chunk
    // (10.2k tris/chunk, 71.6k over 7 chunks vs 35.5k pine-only,
    // still small next to one car); software GL 8+4+12+14 at
    // detail 0 (4.2k tris/chunk vs old 3.7k pine-only).
    const hash01 = (n: number) => {
      const h = Math.sin(n * 12.9898) * 43758.5453;
      return h - Math.floor(h);
    };
    const tint = new THREE.Color();
    const placeTree = (
      trunkInst: THREE.InstancedMesh | null,
      canopyInst: THREE.InstancedMesh,
      idx: number,
      count: number,
      seedBase: number,
      canopyY: number,
      scMin: number,
      scSpan: number
    ) => {
      const f1 = hash01(seedBase + 1);
      const f2 = hash01(seedBase + 2);
      const f3 = hash01(seedBase + 3);
      const rightSide = idx % 2 === 0;
      const band = idx % 4;
      const lateralOffset =
        band < 2 ? 4.5 + f1 * 7.5 : band < 3 ? 12 + f1 * 12 : 24 + f1 * 22;
      const tx = rightSide
        ? HIGHWAY_SPEC.rightGuardrailX - lateralOffset
        : HIGHWAY_SPEC.leftGuardrailX + lateralOffset;
      const tz = -chunkLen * 0.5 + ((idx + 0.5) / count) * chunkLen + (f2 - 0.5) * 7;
      const sc = scMin + f3 * scSpan;
      const yaw = f1 * Math.PI * 2;
      const lean = (f2 - 0.5) * 0.05;
      if (trunkInst) {
        dummy.position.set(tx, -0.3, tz);
        dummy.rotation.set(lean, yaw, lean * 0.7);
        dummy.scale.set(sc, sc, sc);
        dummy.updateMatrix();
        trunkInst.setMatrixAt(idx, dummy.matrix);
      }
      // Non-uniform per-instance scale breaks the repeated silhouette.
      dummy.position.set(tx, -0.3 + canopyY * sc, tz);
      dummy.rotation.set(lean * 0.6, yaw, lean * 0.4);
      dummy.scale.set(
        sc * (0.92 + f1 * 0.24),
        sc * (0.9 + f2 * 0.26),
        sc * (0.92 + f3 * 0.24)
      );
      dummy.updateMatrix();
      canopyInst.setMatrixAt(idx, dummy.matrix);
      tint.setRGB(0.84 + f3 * 0.22, 0.92 + f1 * 0.16, 0.84 + f2 * 0.18);
      canopyInst.setColorAt(idx, tint);
    };
    const mountSpecies = (
      count: number,
      trunkGeo: THREE.BufferGeometry | null,
      trunkMat: THREE.Material | null,
      canopyGeo: THREE.BufferGeometry,
      canopyMat: THREE.Material,
      seedBase: number,
      canopyY: number,
      scMin: number,
      scSpan: number
    ) => {
      const canopyInst = new THREE.InstancedMesh(canopyGeo, canopyMat, count);
      canopyInst.castShadow = !isSoftwareGl;
      const trunkInst =
        trunkGeo && trunkMat
          ? new THREE.InstancedMesh(trunkGeo, trunkMat, count)
          : null;
      if (trunkInst) trunkInst.castShadow = !isSoftwareGl;
      for (let t = 0; t < count; t++) {
        placeTree(trunkInst, canopyInst, t, count, seedBase + c * 101 + t * 17, canopyY, scMin, scSpan);
      }
      canopyInst.instanceMatrix.needsUpdate = true;
      if (canopyInst.instanceColor) canopyInst.instanceColor.needsUpdate = true;
      chunk.add(canopyInst);
      disposables.push(canopyInst);
      if (trunkInst) {
        trunkInst.instanceMatrix.needsUpdate = true;
        chunk.add(trunkInst);
        disposables.push(trunkInst);
      }
    };
    // Oak/birch scales keep crowns (13 m / 10 m wide at sc 1) clear
    // of the lanes: canopy centre 8.9/9.5 m up like Lago.
    mountSpecies(isSoftwareGl ? 8 : 12, oakTrunkGeo, oakTrunkMat, oakCanopyGeo, oakCanopyMat, 1000, 8.9, 0.68, 0.36);
    mountSpecies(isSoftwareGl ? 4 : 8, birchTrunkGeo, birchTrunkMat, birchCanopyGeo, birchCanopyMat, 2000, 9.5, 0.7, 0.38);
    // Pine: whole tree, canopyY 0 (geometry base at ground), no more
    // 0.78 Y-squash flattening the tiers into discs.
    mountSpecies(isSoftwareGl ? 12 : 18, null, null, pineGeo, crownMat, 3000, 0, 0.78, 0.5);
    // Fern undergrowth hugging both guardrails.
    const fernCount = isSoftwareGl ? 14 : 28;
    const fernInst = new THREE.InstancedMesh(fernGeo, fernMat, fernCount);
    for (let t = 0; t < fernCount; t++) {
      const f1 = hash01(4000 + c * 101 + t * 13);
      const f2 = hash01(4001 + c * 101 + t * 13);
      const rightSide = t % 2 === 0;
      const lateralOffset = 2.2 + f1 * 6.5;
      dummy.position.set(
        rightSide
          ? HIGHWAY_SPEC.rightGuardrailX - lateralOffset
          : HIGHWAY_SPEC.leftGuardrailX + lateralOffset,
        0.15,
        -chunkLen * 0.5 + ((t + 0.5) / fernCount) * chunkLen + (f2 - 0.5) * 4
      );
      dummy.rotation.set(0, f1 * Math.PI * 2, 0);
      const fsc = 0.55 + f2 * 0.7;
      dummy.scale.set(fsc, fsc * (0.8 + f1 * 0.4), fsc);
      dummy.updateMatrix();
      fernInst.setMatrixAt(t, dummy.matrix);
      tint.setRGB(0.8 + f2 * 0.25, 0.9 + f1 * 0.18, 0.8 + f1 * 0.2);
      fernInst.setColorAt(t, tint);
    }
    fernInst.instanceMatrix.needsUpdate = true;
    if (fernInst.instanceColor) fernInst.instanceColor.needsUpdate = true;
    chunk.add(fernInst);
    disposables.push(fernInst);

    // Distant Rolling Horizon Hills flanking left & right
    for (const side of [-1, 1]) {
      const hill = new THREE.Mesh(hillGeo, hillMat);
      const hOff = ((c * 23) % 19) - 9;
      hill.position.set(side < 0 ? -98 - Math.abs(hOff) : 92 + Math.abs(hOff), 11, hOff * 2.2);
      hill.scale.set(1.5, 0.9 + (c % 3) * 0.25, 2.2);
      chunk.add(hill);
    }

    // Structural perf (2026-12-28): merge static meshes sharing a
    // material inside the chunk (lamp poles/heads/pools, rails,
    // gantry) — same image, fewer draws per recycled chunk. Baked
    // relative to the chunk so recycling keeps working.
    // Iteration 4: merge cell 140 -> 60 m (a whole-chunk merged
    // mesh drew all its tris whenever its 120 m bounding sphere
    // touched the frustum) and split the per-chunk tree/fern
    // InstancedMeshes into 60 m cells for the same reason in the
    // main + shadow passes. Cells are children of the chunk, so
    // recycling carries them; no distance registry needed.
    mergeStaticMeshes(chunk, 60, disposables);
    for (const entry of chunkInstancedMeshes(chunk, 60, 8)) {
      disposables.push(entry.object as THREE.InstancedMesh);
    }
    freezeStaticSubtree(chunk);
    chunk.position.z = computeRecycledChunkZ(c, HIGHWAY_SPEC.spawnZ);
    group.add(chunk);
    chunks.push(chunk);
  }

  // 5. Contact Shadow Rig for Player + Spawned Fleet Vehicles
  const makeContactShadow = () => {
    const g = new THREE.Group();
    g.name = 'ContactShadow';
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
    m.position.y = 0.024;
    g.add(m);
    group.add(g);
    disposables.push(sGeo, sMat);
    return { g, m, sMat };
  };
  const primaryShadow = makeContactShadow();
  // Per-tire contact patches (same rig as Lago): anchors the car on the
  // asphalt day/night/snow where the blob alone read as floating.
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
    wm.position.y = 0.032;
    wm.visible = false;
    primaryShadow.g.add(wm);
    wheelPatchMeshes.push(wm);
  }
  disposables.push(wheelPatchGeo, wheelPatchMat);
  const secondShadow = makeContactShadow();
  secondShadow.g.visible = false;
  const extraShadows = [makeContactShadow(), makeContactShadow(), makeContactShadow(), makeContactShadow()];
  for (const s of extraShadows) s.g.visible = false;

  // 6. Outdoor Freeway Lighting Rig (sun + hemi, rim folded in) + 2 Recycled Night Streetlamp PointLights
  // Aligned 1:1 with sky uSunDir (0.46, 0.42, -0.78), ~25 deg elevation.
  // Was (38, 48, -36) ~42.5 deg: shadows/glints disagreed with the sky sun.
  const keyLightOffset = new THREE.Vector3(32.2, 29.4, -54.6);
  const keyLight = new THREE.DirectionalLight('#ffeed4', 2.45);
  keyLight.position.copy(keyLightOffset);
  keyLight.target.position.set(HIGHWAY_SPEC.spawnX, 0.5, HIGHWAY_SPEC.spawnZ);
  keyLight.castShadow = !isSoftwareGl;
  keyLight.shadow.mapSize.set(1536, 1536);
  keyLight.shadow.camera.near = 6;
  keyLight.shadow.camera.far = 145;
  keyLight.shadow.camera.left = -24;
  keyLight.shadow.camera.right = 24;
  keyLight.shadow.camera.top = 24;
  keyLight.shadow.camera.bottom = -24;
  keyLight.shadow.bias = -0.0005;
  keyLight.shadow.normalBias = 0.025;
  scene.add(keyLight);
  scene.add(keyLight.target);

  const hemiLight = new THREE.HemisphereLight('#a6cdf8', '#485046', 0.65);
  scene.add(hemiLight);

  // Iteration 5: no rim DirectionalLight. Maps are built once per
  // controller (weather/theme only blend intensities, no rebuild), so
  // a day-only light removal would either break night or force a
  // shader recompile on switch. Instead the faint rim (0.12-0.30,
  // "sky bounce, not a second sun") is folded permanently into the
  // hemisphere fill below (+55% of the old rim intensity at each
  // theme) and the env map keeps the specular edge. One fewer
  // directional BRDF on every lit fragment, all modes.

  // 2 moving warm sodium-LED streetlamp PointLights on the two nearest
  // lamp posts (was 3, iteration 5: the third sat 40-60 m away, its
  // contribution at the car was negligible next to the fake pools, but
  // its BRDF was paid by every lit fragment in every mode).
  // (ALWAYS visible=true so NUM_POINT_LIGHTS never changes -> ZERO shader recompile freeze!)
  const streetPointLights: THREE.PointLight[] = [];
  for (let i = 0; i < 2; i++) {
    const pl = new THREE.PointLight('#ffcf86', 0, 44, 1.5);
    pl.position.set(-2.5, 9.8, i * 40);
    scene.add(pl);
    streetPointLights.push(pl);
  }

  let currentTheme: StudioTheme | null = null;
  let lastRenderer: THREE.WebGLRenderer | null = null;
  let currentThemeId: StudioTheme['id'] = 'daylight';
  let currentWeather: WeatherId = 'clear';
  let shadowsAllowed = true;
  let streetLampIntensity = 0;
  let lastCarX: number = HIGHWAY_SPEC.spawnX;
  let lastCarZ: number = HIGHWAY_SPEC.spawnZ;
  let lastSnapX = Number.NaN;
  let lastSnapZ = Number.NaN;

  const updateNearestHighwayLamps = (carZ: number) => {
    // Lamp posts sit every 40m along Z (z = 40 * k). Two lights: the
    // nearest post and the next one in the direction the car is
    // offset toward, so illumination blends across the midpoint
    // instead of flipping (same trick as the 2-light maps).
    const baseZ = Math.round(carZ / 40) * 40;
    const ahead = carZ >= baseZ ? 40 : -40;
    streetPointLights[0].position.set(-3.2, 9.6, baseZ);
    streetPointLights[0].intensity = streetLampIntensity;
    streetPointLights[1].position.set(-3.2, 9.6, baseZ + ahead);
    streetPointLights[1].intensity = streetLampIntensity;
  };

  // Animated transitions: persistent background/fog + every value
  // syncAtmosphereAndWetness writes registered with the blender.
  const bgColor = new THREE.Color('#dce6f0');
  const fogObj = new THREE.Fog('#dce6f0', 210, 490);
  const atmosphere = new AtmosphereBlender();
  let displayedExposure = 1.02;
  let displayedEnvBase = 1.35;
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
    skyUniforms.uSunColor.value, puddleUniforms.uSkyHorizon.value,
    puddleUniforms.uSkyZenith.value, roadMat.color,
    keyLight.color, hemiLight.color, hemiLight.groundColor,
  ]) atmosphere.registerColor(c);
  const regNum = (get: () => number, set: (v: number) => void) =>
    atmosphere.registerNumber(get, set);
  regNum(() => skyUniforms.uSunStrength.value, (v) => { skyUniforms.uSunStrength.value = v; });
  regNum(() => skyUniforms.uCloudCoverage.value, (v) => { skyUniforms.uCloudCoverage.value = v; });
  regNum(() => skyUniforms.uStarStrength.value, (v) => { skyUniforms.uStarStrength.value = v; });
  regNum(() => lampGlowMat.emissiveIntensity, (v) => { lampGlowMat.emissiveIntensity = v; });
  regNum(() => lightPoolMat.opacity, (v) => { lightPoolMat.opacity = v; });
  regNum(() => reflectorAmberMat.emissiveIntensity, (v) => { reflectorAmberMat.emissiveIntensity = v; });
  for (const sm of signMats) {
    const face = sm[4];
    regNum(() => face.emissiveIntensity, (v) => { face.emissiveIntensity = v; });
  }
  regNum(() => streetLampIntensity, (v) => { streetLampIntensity = v; });
  regNum(() => puddleUniforms.uRainAmount.value, (v) => { puddleUniforms.uRainAmount.value = v; });
  regNum(() => puddleUniforms.uIsNight.value, (v) => { puddleUniforms.uIsNight.value = v; });
  regNum(() => roadMat.envMapIntensity, (v) => { roadMat.envMapIntensity = v; });
  regNum(() => roadMat.roughness, (v) => { roadMat.roughness = v; });
  regNum(() => keyLight.intensity, (v) => { keyLight.intensity = v; });
  regNum(() => hemiLight.intensity, (v) => { hemiLight.intensity = v; });
  regNum(() => displayedExposure, setDisplayedExposure);
  regNum(() => displayedEnvBase, setDisplayedEnvBase);
  atmosphere.registerTwilightWarm(skyUniforms.uSunColor.value, { r: 1, g: 0.3, b: 0.06 }, 0.45);
  atmosphere.registerTwilightWarm(keyLight.color, { r: 1, g: 0.34, b: 0.08 }, 0.4);
  let atmosphereReady = false;
  let transitionWarm = false;

  const syncAtmosphereAndWetness = (targetScene: THREE.Scene, renderer?: THREE.WebGLRenderer) => {
    const isNight = currentThemeId === 'midnight';
    const isSunset = currentThemeId === 'dark';
    const isRain = currentWeather === 'rain';
    const isSnow = currentWeather === 'snow';

    if (currentTheme) {
      const fogCol = isSnow
        ? isNight
          ? '#141d29'
          : isSunset
            ? '#3d4756'
            : '#c3ccd4'
        : isRain
          ? isNight
            ? '#090f1c'
            : isSunset
              ? '#494e5a'
              : '#8d99a6'
          : currentTheme.fogHex;
      const bgHex = isRain || isSnow ? fogCol : currentTheme.bgHex;
      bgColor.set(bgHex);
      targetScene.background = bgColor;
      const fogNear = isSnow ? 70 : isRain ? (isNight ? 85 : 105) : currentThemeId === 'daylight' ? 210 : 130;
      const fogFar = isSnow ? 300 : isRain ? (isNight ? 320 : 350) : currentThemeId === 'daylight' ? 490 : 390;
      fogObj.color.set(fogCol);
      fogObj.near = fogNear;
      fogObj.far = fogFar;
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
      skyUniforms.uCloudCoverage.value = isSnow ? 0.97 : isRain ? 0.96 : 0.50;
      skyUniforms.uStarStrength.value = 0.0;
    } else if (isSunset) {
      skyUniforms.uZenith.value.set(isSnow ? '#232f42' : isRain ? '#1e2532' : '#142442');
      skyUniforms.uMidSky.value.set(isSnow ? '#3c4c61' : isRain ? '#384152' : '#465b80');
      skyUniforms.uHorizon.value.set(isSnow ? '#7d8b9a' : isRain ? '#696468' : '#d98d59');
      skyUniforms.uGround.value.set(isSnow ? '#39434e' : '#2c3038');
      skyUniforms.uCloudLit.value.set(isSnow ? '#8b9aab' : isRain ? '#78747c' : '#ffc285');
      skyUniforms.uCloudShade.value.set(isSnow ? '#2a3647' : '#2a2f3e');
      skyUniforms.uSunColor.value.set(isSnow ? '#c8d6e4' : '#ff9944');
      skyUniforms.uSunStrength.value = isSnow ? 0.05 : isRain ? 0.22 : 0.92;
      skyUniforms.uCloudCoverage.value = isSnow ? 0.95 : isRain ? 0.90 : 0.50;
      skyUniforms.uStarStrength.value = isRain || isSnow ? 0.0 : 0.08;
    } else {
      skyUniforms.uZenith.value.set(isSnow ? '#070d17' : isRain ? '#060a14' : '#050914');
      skyUniforms.uMidSky.value.set(isSnow ? '#111c2a' : isRain ? '#0e1624' : '#0c1528');
      skyUniforms.uHorizon.value.set(isSnow ? '#27384c' : isRain ? '#182336' : '#1a253b');
      skyUniforms.uGround.value.set(isSnow ? '#1b2632' : '#0a0e16');
      skyUniforms.uCloudLit.value.set(isSnow ? '#2c405a' : isRain ? '#202b3e' : '#2b3b57');
      skyUniforms.uCloudShade.value.set(isSnow ? '#0d1622' : '#080d18');
      skyUniforms.uSunColor.value.set('#6888b8');
      skyUniforms.uSunStrength.value = isSnow ? 0.0 : isRain ? 0.05 : 0.16;
      skyUniforms.uCloudCoverage.value = isSnow ? 0.95 : isRain ? 0.88 : 0.44;
      skyUniforms.uStarStrength.value = isRain || isSnow ? 0.0 : 0.85;
    }

    lampGlowMat.emissiveIntensity = isNight ? 4.8 : isSunset ? 2.0 : isSnow ? 1.6 : isRain ? 0.9 : 0.18;
    lightPoolMat.opacity = isNight ? (isRain || isSnow ? 0.56 : 0.46) : isSunset ? 0.24 : isSnow ? 0.20 : 0.0;
    reflectorAmberMat.emissiveIntensity = isNight ? 1.8 : isSunset ? 1.0 : 0.45;
    for (const sm of signMats) {
      sm[4].emissiveIntensity = isNight ? 0.24 : isSunset ? 0.14 : 0.03;
    }

    streetLampIntensity = isNight ? 72 : isSunset ? 24 : isSnow ? 14 : isRain ? 8 : 0;
    updateNearestHighwayLamps(lastCarZ);

    puddleUniforms.uRainAmount.value = isRain ? 1.0 : 0.0;
    puddleUniforms.uIsNight.value = isNight ? 1.0 : isSunset ? 0.35 : 0.0;
    puddleUniforms.uSkyHorizon.value.copy(skyUniforms.uHorizon.value);
    puddleUniforms.uSkyZenith.value.copy(skyUniforms.uZenith.value);
    roadMat.envMapIntensity = isSnow ? 0.32 : isRain ? 1.35 : 0.55;
    roadMat.color.set(isSnow ? (isNight ? '#a7b4c0' : '#e2e8ec') : '#ffffff');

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
      hemiLight.groundColor.set(isSnow ? (isNight ? '#333e49' : '#e2e8ec') : isNight ? '#262422' : '#40483c');
      hemiLight.intensity = isSnow ? (isNight ? 0.66 : 0.88) : isNight ? 0.58 : isSunset ? 0.54 : isRain ? 0.52 : 0.58;
      // Folded rim (iteration 5): +55% of old rim into hemi fill.
      hemiLight.intensity +=
        (isNight ? 0.30 : currentTheme.rimIntensity * (isRain ? 0.5 : isSnow ? 0.55 : 0.68)) * 0.55;
      if (renderer) {
        lastRenderer = renderer;
        setDisplayedExposure(
          currentTheme.exposure *
            (isNight ? (isSnow ? 1.16 : 1.1) : isSnow ? 0.92 : isRain ? 0.86 : 1.0)
        );
      }
      setDisplayedEnvBase(
        currentThemeId === 'daylight'
          ? isRain
            ? 0.55
            : isSnow
              ? 0.85
              : 1.35
          : currentTheme.envIntensity * (isRain ? 0.7 : isSnow ? 1.25 : 1.0)
      );
    }
    // Never flip keyLight.castShadow between Day and Night -> ZERO shader recompilation freeze!
    keyLight.castShadow = !isSoftwareGl && shadowsAllowed;
  };

  return {
    group,
    applyTheme(theme: StudioTheme, targetScene: THREE.Scene, renderer: THREE.WebGLRenderer) {
      const wasDaylight = currentThemeId === 'daylight';
      currentTheme = theme;
      currentThemeId = theme.id;
      lastRenderer = renderer;
      if (!atmosphereReady) {
        atmosphereReady = true;
        syncAtmosphereAndWetness(targetScene, renderer);
        return;
      }
      const warm =
        wasDaylight !== (theme.id === 'daylight') ||
        (atmosphere.active && transitionWarm);
      transitionWarm = warm;
      atmosphere.begin(
        () => syncAtmosphereAndWetness(targetScene, renderer),
        ATMOSPHERE_TRANSITION_SEC,
        { twilightWarm: warm }
      );
      // PointLights were set to target intensity during capture.
      updateNearestHighwayLamps(lastCarZ);
    },
    atmosphereActive: () => atmosphere.active,
    setEnvironmentQualityFactor: (factor: number) => {
      envQualityFactor = factor;
      scene.environmentIntensity = displayedEnvBase * factor;
    },
    environmentIntensityBase: (theme: StudioTheme) =>
      theme.id === 'daylight'
        ? currentWeather === 'rain'
          ? 0.55
          : currentWeather === 'snow'
            ? 0.85
            : 1.35
        : theme.envIntensity *
          (currentWeather === 'rain' ? 0.7 : currentWeather === 'snow' ? 1.25 : 1.0),
    setSnowAmount(amount: number) {
      puddleUniforms.uSnowAmount.value = Math.max(0, Math.min(1, amount));
    },
    setWeather(weather: WeatherId) {
      currentWeather = weather;
      if (!atmosphereReady) {
        syncAtmosphereAndWetness(scene, lastRenderer ?? undefined);
        return;
      }
      const warm = atmosphere.active && transitionWarm;
      transitionWarm = warm;
      atmosphere.begin(
        () => syncAtmosphereAndWetness(scene, lastRenderer ?? undefined),
        ATMOSPHERE_TRANSITION_SEC,
        { twilightWarm: warm }
      );
      updateNearestHighwayLamps(lastCarZ);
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
    setImpactType(_type: ImpactType) {},
    updateFloorRotation(_deltaAngle: number) {},
    updateSky(dt: number) {
      const poolsVisible = lightPoolMat.opacity > 0.001;
      for (const pool of lightPoolMeshes) {
        if (pool.visible !== poolsVisible) pool.visible = poolsVisible;
      }
      const wasActive = atmosphere.active;
      if (atmosphere.step(dt) || wasActive) updateNearestHighwayLamps(lastCarZ);
      skyUniforms.uTime.value += dt;
      if (puddleUniforms.uRainAmount.value > 0.005) {
        puddleUniforms.uRainTime.value += dt;
      }
    },
    updateCarShadow(x: number, z: number, crushScaleZ: number, liftRatio: number, yawRad = 0) {
      lastCarX = x;
      lastCarZ = z;
      primaryShadow.g.position.set(x, 0, z);
      primaryShadow.g.rotation.y = yawRad;
      primaryShadow.m.scale.set(1 + liftRatio * 0.12, 1, Math.max(0.55, crushScaleZ));
      primaryShadow.sMat.opacity = Math.max(0.24, 0.72 * (1 - liftRatio * 0.5));

      // Seamlessly recycle all 7 modular highway chunks ahead of the player forever!
      for (let i = 0; i < chunks.length; i++) {
        chunks[i].position.z = computeRecycledChunkZ(i, z);
        // Structural perf (2026-12-28): chunks whose nearest edge is
        // beyond the fully-fogged range (fog far max 490 m day,
        // 390 night, 300 snow; chunk half-length 60 m) are invisible
        // by construction — hide them instead of drawing ~45 meshes
        // each. 560 m centre distance keeps a safety margin in fog.
        chunks[i].visible = Math.abs(chunks[i].position.z - z) < 560;
      }

      const shadowTexelWorld = 48.0 / Math.max(512, keyLight.shadow.mapSize.width);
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
      updateNearestHighwayLamps(z);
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
        wm.position.set(w.x * scaleX, 0.032, w.z * scaleZ);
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
      secondShadow.g.visible = visible;
      if (!visible) return;
      secondShadow.g.position.set(x, 0, z);
      secondShadow.g.rotation.y = yawRad;
      secondShadow.m.scale.set(1 + liftRatio * 0.12, 1, Math.max(0.55, crushScaleZ));
      secondShadow.sMat.opacity = Math.max(0.24, 0.72 * (1 - liftRatio * 0.5));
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
      const slot = extraShadows[slotIdx];
      if (!slot) return;
      slot.g.visible = visible;
      if (!visible) return;
      slot.g.position.set(x, 0, z);
      slot.g.rotation.y = yawRad;
      slot.m.scale.set(1 + liftRatio * 0.12, 1, Math.max(0.55, crushScaleZ));
      slot.sMat.opacity = Math.max(0.24, 0.72 * (1 - liftRatio * 0.5));
    },
    updateMdbTrolley(_mdb: MdbTrolleyState | null) {},
    dispose() {
      scene.remove(group);
      scene.remove(keyLight);
      scene.remove(keyLight.target);
      scene.remove(hemiLight);
      for (const pl of streetPointLights) {
        scene.remove(pl);
      }
      for (const d of disposables) d.dispose();
    },
  };
}
