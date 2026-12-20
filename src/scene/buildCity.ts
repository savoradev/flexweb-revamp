import * as THREE from 'three';
import {
  BMW_DIMS,
  ImpactType,
  StudioId,
  StudioTheme,
  WeatherId,
} from './carConfig';
import {
  BuildingStyleId,
  CITY_LAYOUT,
  CITY_ROADS,
  CITY_SPEC,
} from './cityLayout';
import { createCityTextureAtlas } from './cityTextures';
import { StudioRig } from './buildStudio';
import { MdbTrolleyState } from './softBodyPhysics';
import { ProceduralTextureSet } from './textures';

interface MergedBuilder {
  pos: number[];
  norm: number[];
  uv: number[];
  col: number[];
  idx: number[];
}

function createMergedBuilder(): MergedBuilder {
  return { pos: [], norm: [], uv: [], col: [], idx: [] };
}

function pushQuad(
  b: MergedBuilder,
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
  p3: [number, number, number],
  nx: number,
  ny: number,
  nz: number,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  r: number,
  g: number,
  bl: number
): void {
  const base = b.pos.length / 3;
  b.pos.push(
    p0[0], p0[1], p0[2],
    p1[0], p1[1], p1[2],
    p2[0], p2[1], p2[2],
    p3[0], p3[1], p3[2]
  );
  for (let i = 0; i < 4; i++) {
    b.norm.push(nx, ny, nz);
    b.col.push(r, g, bl);
  }
  b.uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
  b.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

function pushFacadeBoxSides(
  b: MergedBuilder,
  cx: number,
  yBottom: number,
  cz: number,
  w: number,
  h: number,
  d: number,
  tileW: number,
  tileH: number,
  r: number,
  g: number,
  bl: number
): void {
  const x0 = cx - w * 0.5;
  const x1 = cx + w * 0.5;
  const z0 = cz - d * 0.5;
  const z1 = cz + d * 0.5;
  const y0 = yBottom;
  const y1 = yBottom + h;
  const uW = w / tileW;
  const uD = d / tileW;
  const vH = h / tileH;

  pushQuad(b, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], 0, 0, 1, 0, 0, uW, vH, r, g, bl);
  pushQuad(b, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], 0, 0, -1, 0, 0, uW, vH, r, g, bl);
  pushQuad(b, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], 1, 0, 0, 0, 0, uD, vH, r, g, bl);
  pushQuad(b, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], -1, 0, 0, 0, 0, uD, vH, r, g, bl);
}

function pushTopQuad(
  b: MergedBuilder,
  cx: number,
  y: number,
  cz: number,
  w: number,
  d: number,
  tileSize: number,
  r = 1,
  g = 1,
  bl = 1
): void {
  const x0 = cx - w * 0.5;
  const x1 = cx + w * 0.5;
  const z0 = cz - d * 0.5;
  const z1 = cz + d * 0.5;
  pushQuad(
    b,
    [x0, y, z1],
    [x1, y, z1],
    [x1, y, z0],
    [x0, y, z0],
    0,
    1,
    0,
    0,
    0,
    w / tileSize,
    d / tileSize,
    r,
    g,
    bl
  );
}

function pushSolidBox(
  b: MergedBuilder,
  cx: number,
  yBottom: number,
  cz: number,
  w: number,
  h: number,
  d: number,
  tileW: number,
  tileH: number,
  r = 1,
  g = 1,
  bl = 1
): void {
  pushFacadeBoxSides(b, cx, yBottom, cz, w, h, d, tileW, tileH, r, g, bl);
  pushTopQuad(b, cx, yBottom + h, cz, w, d, tileW, r, g, bl);
}

function finalizeMergedGeometry(b: MergedBuilder, useVertexColors: boolean): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(b.norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
  if (useVertexColors) {
    geo.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));
  }
  geo.setIndex(b.idx);
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Builds a single merged realistic tree trunk + 4 primary angled branches (used via 1 InstancedMesh).
 */
function buildRealisticTreeTrunkGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const mainTrunk = new THREE.CylinderGeometry(0.11, 0.24, 3.6, 8, 2);
  mainTrunk.translate(0, 1.8, 0);
  parts.push(mainTrunk);

  const branchSpecs: Array<[number, number, number, number, number]> = [
    // [yaw, tilt, len, startY, radTop]
    [0.2, 0.58, 1.9, 2.5, 0.045],
    [1.8, 0.62, 1.8, 2.65, 0.045],
    [3.3, 0.55, 1.95, 2.45, 0.045],
    [4.9, 0.64, 1.75, 2.75, 0.042],
  ];
  for (const [yaw, tilt, len, startY, rTop] of branchSpecs) {
    const br = new THREE.CylinderGeometry(rTop, 0.095, len, 6, 1);
    br.translate(0, len * 0.5, 0);
    br.rotateZ(tilt);
    br.rotateY(yaw);
    br.translate(0, startY, 0);
    parts.push(br);
  }

  return mergeSimpleGeometries(parts);
}

/**
 * Builds a realistic multi-layered botanical leaf crown out of 11 intersecting alpha-cutout leaf cards
 * with spherical outward-biased normals for natural volumetric sunlight shading (1 InstancedMesh draw call!).
 */
function buildRealisticFoliageCrownGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const cardConfigs: Array<[number, number, number, number, number, number, number]> = [
    // [x, y, z, size, rotX, rotY, rotZ]
    [0.0, 4.75, 0.0, 3.3, 0.08, 0.0, 0.0],
    [0.0, 4.75, 0.0, 3.3, -0.08, Math.PI * 0.33, 0.05],
    [0.0, 4.75, 0.0, 3.3, 0.06, Math.PI * 0.66, -0.05],
    [1.05, 4.15, 0.45, 2.65, 0.25, 0.4, -0.22],
    [-1.05, 4.2, -0.35, 2.7, -0.22, 1.9, 0.24],
    [0.35, 4.05, -1.1, 2.6, 0.28, 3.2, 0.18],
    [-0.4, 4.1, 1.08, 2.6, -0.26, 4.6, -0.18],
    [0.75, 5.25, -0.65, 2.35, 0.38, 0.9, 0.15],
    [-0.72, 5.3, 0.68, 2.35, -0.36, 2.5, -0.16],
    [0.0, 5.65, 0.0, 2.45, Math.PI * 0.44, 0.2, 0.0],
    [0.0, 3.85, 0.0, 2.55, Math.PI * 0.48, 1.3, 0.08],
  ];

  const crownCenter = new THREE.Vector3(0, 4.35, 0);
  const tmpV = new THREE.Vector3();

  for (const [x, y, z, size, rx, ry, rz] of cardConfigs) {
    const p = new THREE.PlaneGeometry(size, size);
    p.rotateX(rx);
    p.rotateY(ry);
    p.rotateZ(rz);
    p.translate(x, y, z);

    // Spherical crown-outward normals eliminate harsh flat-card lighting seams!
    const pos = p.attributes.position;
    const norm = p.attributes.normal;
    for (let i = 0; i < pos.count; i++) {
      tmpV.set(pos.getX(i), pos.getY(i), pos.getZ(i)).sub(crownCenter);
      tmpV.y = Math.max(-0.15, tmpV.y + 0.55); // gentle upward sky bias
      tmpV.normalize();
      norm.setXYZ(i, tmpV.x, tmpV.y, tmpV.z);
    }
    parts.push(p);
  }

  return mergeSimpleGeometries(parts);
}

function mergeSimpleGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  let vertOffset = 0;

  for (const g of geos) {
    const p = g.attributes.position;
    const n = g.attributes.normal;
    const u = g.attributes.uv;
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      norm.push(n.getX(i), n.getY(i), n.getZ(i));
      uv.push(u.getX(i), u.getY(i));
    }
    const index = g.index;
    if (index) {
      for (let i = 0; i < index.count; i++) {
        idx.push(index.getX(i) + vertOffset);
      }
    } else {
      for (let i = 0; i < p.count; i++) {
        idx.push(vertOffset + i);
      }
    }
    vertOffset += p.count;
    g.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  out.setIndex(idx);
  out.computeBoundingSphere();
  return out;
}

/**
 * Builds the complete "Belasco Downtown" City Map implementing `StudioRig`.
 * - 50+ multi-story skyscrapers & brick/stone mid-rises with 3D cornices, pilasters, awnings & beacons
 * - 1024×1024 meter-scaled procedural PBR textures (albedo + roughness + bump + night emissive)
 * - Realistic multi-branch bark trees with alpha-cutout botanical leaf-cluster crowns & sidewalk grates
 * - Real Night City Lights (illuminated windows, glowing streetlamp heads, additive ground light pools, aviation beacons)
 * - Wet reflective tarmac & storm sky in Rain weather mode (`setWeather('rain')`)
 */
export function buildCityMap(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  isSoftwareGl: boolean,
  maxAnisotropy = 4,
  cloudTexture: THREE.Texture | null = null
): StudioRig {
  const group = new THREE.Group();
  group.name = 'BelascoCityMap';
  const disposables: Array<{ dispose: () => void }> = [];

  const atlas = createCityTextureAtlas(maxAnisotropy);
  disposables.push(atlas);

  // Shared uniforms for world-space rain puddles, splash ripples & grey-sky Fresnel reflections
  const puddleUniforms = {
    uRainAmount: { value: 0.0 },
    uRainTime: { value: 0.0 },
    uIsNight: { value: 0.0 },
    uSkyHorizon: { value: new THREE.Color('#939ea9') },
    uSkyZenith: { value: new THREE.Color('#3d4a58') },
    uCloudLit: { value: new THREE.Color('#a4aeb8') },
  };

  const patchGroundWithRainPuddles = (mat: THREE.MeshStandardMaterial, isSidewalk: boolean) => {
    mat.customProgramCacheKey = () => (isSidewalk ? 'city-ground-puddles-sidewalk-v1' : 'city-ground-puddles-asphalt-v1');
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uRainAmount = puddleUniforms.uRainAmount;
      shader.uniforms.uRainTime = puddleUniforms.uRainTime;
      shader.uniforms.uIsNight = puddleUniforms.uIsNight;
      shader.uniforms.uSkyHorizon = puddleUniforms.uSkyHorizon;
      shader.uniforms.uSkyZenith = puddleUniforms.uSkyZenith;
      shader.uniforms.uCloudLit = puddleUniforms.uCloudLit;
      shader.uniforms.uIsSidewalk = { value: isSidewalk ? 1.0 : 0.0 };

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vCityWorldPos;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vCityWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform float uRainAmount;
          uniform float uRainTime;
          uniform float uIsNight;
          uniform float uIsSidewalk;
          uniform vec3 uSkyHorizon;
          uniform vec3 uSkyZenith;
          uniform vec3 uCloudLit;
          varying vec3 vCityWorldPos;

          float cityHash21(vec2 p) {
            p = fract(p * vec2(123.34, 456.21));
            p += dot(p, p + 45.32);
            return fract(p.x * p.y);
          }

          float cityNoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            float a = cityHash21(i);
            float b = cityHash21(i + vec2(1.0, 0.0));
            float c = cityHash21(i + vec2(0.0, 1.0));
            float d = cityHash21(i + vec2(1.0, 1.0));
            return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
          }

          float cityFbm(vec2 p) {
            float v = 0.0;
            v += 0.54 * cityNoise(p);
            v += 0.30 * cityNoise(p * 2.07 + vec2(11.3, 5.7));
            v += 0.16 * cityNoise(p * 4.21 + vec2(-7.1, 19.4));
            return v;
          }

          vec2 cityRippleLayer(vec2 wp, float t, float scale) {
            vec2 uv = wp * scale;
            vec2 id = floor(uv);
            vec2 gv = fract(uv) - 0.5;
            float rnd = cityHash21(id);
            vec2 center = (vec2(cityHash21(id + 13.7), cityHash21(id + 29.1)) - 0.5) * 0.44;
            float age = fract(t * (0.85 + rnd * 0.55) + rnd * 6.283);
            vec2 diff = gv - center;
            float dist = length(diff);
            float radius = age * 0.42;
            float ring = exp(-abs(dist - radius) * 28.0) * sin((dist - radius) * 26.0);
            float fade = (1.0 - age) * (1.0 - age) * smoothstep(0.0, 0.12, age) * step(0.28, rnd);
            return (diff / (dist + 0.002)) * ring * fade;
          }

          vec2 cityRainRipples(vec2 wp, float t) {
            vec2 r1 = cityRippleLayer(wp, t, 2.55);
            vec2 r2 = cityRippleLayer(wp + vec2(4.3, -2.9), t * 1.19 + 0.37, 4.15);
            return r1 * 0.85 + r2 * 0.55;
          }`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          float cityMacroN = cityFbm(vCityWorldPos.xz * 0.052);
          diffuseColor.rgb *= mix(0.86, 1.14, cityMacroN);

          float cityPuddleMask = 0.0;
          float cityWetRim = 0.0;
          if (uRainAmount > 0.005) {
            // Multi-scale domain-warped organic puddles (~22-28% coverage in natural road depressions)
            vec2 warpOff = vec2(
              cityNoise(vCityWorldPos.xz * 0.24 + vec2(1.7, 9.2)),
              cityNoise(vCityWorldPos.xz * 0.24 + vec2(-5.4, 3.8))
            ) - 0.5;
            vec2 pUv = vCityWorldPos.xz * 0.145 + warpOff * 0.55;
            float pN = cityFbm(pUv + vec2(3.1, -1.7)) * 0.82 + cityNoise(vCityWorldPos.xz * 0.46) * 0.18;
            float pLow = uIsSidewalk > 0.5 ? 0.59 : 0.535;
            float pHigh = pLow + 0.065;
            cityPuddleMask = smoothstep(pLow, pHigh, pN) * uRainAmount * (uIsSidewalk > 0.5 ? 0.78 : 1.0);
            cityWetRim = smoothstep(pLow - 0.085, pLow + 0.015, pN) * (1.0 - cityPuddleMask) * uRainAmount;

            // Porous wet tarmac darkens realistically; submerged puddle basins are deep dark wet stone
            diffuseColor.rgb *= mix(1.0, uIsSidewalk > 0.5 ? 0.72 : 0.58, uRainAmount);
            diffuseColor.rgb *= mix(1.0, 0.70, cityWetRim);
            diffuseColor.rgb *= mix(1.0, 0.38, cityPuddleMask);
          }`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          roughnessFactor = clamp(roughnessFactor + (cityMacroN - 0.5) * 0.12, 0.34, 0.98);
          if (uRainAmount > 0.005) {
            float dampR = uIsSidewalk > 0.5 ? 0.70 : 0.64;
            roughnessFactor = mix(roughnessFactor, dampR, uRainAmount);
            roughnessFactor = mix(roughnessFactor, 0.32, cityWetRim);
            roughnessFactor = mix(roughnessFactor, 0.02, cityPuddleMask);
          }`
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          if (cityPuddleMask > 0.005) {
            float ripCamDist = length(cameraPosition - vCityWorldPos);
            float ripFade = 1.0 - smoothstep(14.0, 42.0, ripCamDist);
            vec2 cRip = ripFade > 0.01 ? cityRainRipples(vCityWorldPos.xz, uRainTime) * ripFade : vec2(0.0);
            vec3 waterWorldN = normalize(vec3(cRip.x * 0.065, 1.0, cRip.y * 0.065));
            vec3 waterViewN = normalize((viewMatrix * vec4(waterWorldN, 0.0)).xyz);
            normal = normalize(mix(normal, waterViewN, cityPuddleMask));
          }`
        )
        .replace(
          '#include <opaque_fragment>',
          `if (uRainAmount > 0.005) {
            vec3 toCam = cameraPosition - vCityWorldPos;
            float camDist = length(toCam);
            vec3 Vw = toCam / max(0.001, camDist);
            float ripFade = 1.0 - smoothstep(14.0, 42.0, camDist);
            vec2 rRip = (cityPuddleMask > 0.005 && ripFade > 0.01)
              ? cityRainRipples(vCityWorldPos.xz, uRainTime) * ripFade
              : vec2(0.0);
            vec3 wN = normalize(vec3(rRip.x * 0.055, 1.0, rRip.y * 0.055));
            vec3 Rw = reflect(-Vw, wN);
            float ry = clamp(Rw.y, 0.0, 1.0);
            vec2 reflCloudUv = Rw.xz / (ry + 0.36) * 1.1 + vec2(uRainTime * 0.010, -uRainTime * 0.006);
            float rCloud = cityFbm(reflCloudUv);
            vec3 skyRefl = mix(uSkyHorizon, uSkyZenith, pow(ry, 0.55));
            skyRefl = mix(skyRefl, uCloudLit, smoothstep(0.38, 0.76, rCloud) * 0.52 * smoothstep(0.02, 0.26, ry));
            // Subtle warm urban skyline & streetlamp reflection at night
            skyRefl += vec3(0.42, 0.30, 0.16) * (1.0 - smoothstep(0.0, 0.32, ry)) * uIsNight * 0.55;
            float ndv = clamp(dot(wN, Vw), 0.0, 1.0);
            float fresnel = 0.08 + 0.92 * pow(1.0 - ndv, 3.2);
            float distFade = 1.0 - smoothstep(95.0, 210.0, camDist);
            if (cityPuddleMask > 0.005) {
              float reflWeight = cityPuddleMask * clamp(0.14 + fresnel * 0.80, 0.0, 0.92) * distFade;
              outgoingLight = mix(outgoingLight, skyRefl * 1.02, reflWeight);
            }
            float dampSheen = (1.0 - cityPuddleMask) * uRainAmount * pow(1.0 - ndv, 4.8) * 0.16 * distFade;
            outgoingLight += skyRefl * dampSheen;
          }
          #include <opaque_fragment>`
        );
    };
  };

  // 1. Continuous City Asphalt Ground Plane (760m × 760m covering the expanded 600m downtown)
  const groundSize = 760;
  atlas.asphaltMap.repeat.set(groundSize / 5.2, groundSize / 5.2);
  atlas.asphaltRoughness.repeat.set(groundSize / 5.2, groundSize / 5.2);
  atlas.asphaltBump.repeat.set(groundSize / 5.2, groundSize / 5.2);

  const asphaltGeo = new THREE.PlaneGeometry(groundSize, groundSize);
  asphaltGeo.rotateX(-Math.PI / 2);
  const asphaltMat = new THREE.MeshStandardMaterial({
    map: atlas.asphaltMap,
    roughnessMap: atlas.asphaltRoughness,
    bumpMap: atlas.asphaltBump,
    bumpScale: 0.022,
    roughness: 0.90,
    metalness: 0.04,
    envMapIntensity: 0.45,
  });
  patchGroundWithRainPuddles(asphaltMat, false);
  const asphaltMesh = new THREE.Mesh(asphaltGeo, asphaltMat);
  asphaltMesh.receiveShadow = !isSoftwareGl;
  group.add(asphaltMesh);
  disposables.push(asphaltGeo, asphaltMat);

  // 2. Crisp Road Markings (Double-Yellow Centerlines, White Dashed Lanes, Zebra Crosswalks & Stop Bars)
  const whiteMarkings = createMergedBuilder();
  const yellowMarkings = createMergedBuilder();
  const markY = 0.012;
  const H = CITY_SPEC.halfExtent;

  const isInIntersection = (axis: 'x' | 'z', coord: number): boolean => {
    const crossList = axis === 'z' ? CITY_SPEC.streetZs : CITY_SPEC.avenueXs;
    for (let i = 0; i < crossList.length; i++) {
      const c = crossList[i];
      const hw = c === 0 ? CITY_SPEC.grandBlvdHalfW : CITY_SPEC.streetHalfW;
      if (Math.abs(coord - c) < hw + 4.4) return true;
    }
    return false;
  };

  for (const road of CITY_ROADS) {
    if (road.axis === 'z') {
      const x = road.coord;
      for (let z = -H + 4; z < H - 4; z += 4) {
        if (isInIntersection('z', z + 2)) continue;
        pushTopQuad(yellowMarkings, x - 0.14, markY, z + 2, 0.13, 3.9, 4);
        pushTopQuad(yellowMarkings, x + 0.14, markY, z + 2, 0.13, 3.9, 4);
        if (road.isGrandBoulevard && Math.floor((z + 320) / 4) % 2 === 0) {
          pushTopQuad(whiteMarkings, x - 4.0, markY, z + 2, 0.13, 2.8, 4);
          pushTopQuad(whiteMarkings, x + 4.0, markY, z + 2, 0.13, 2.8, 4);
        }
      }
    } else {
      const z = road.coord;
      for (let x = -H + 4; x < H - 4; x += 4) {
        if (isInIntersection('x', x + 2)) continue;
        pushTopQuad(yellowMarkings, x + 2, markY, z - 0.13, 3.9, 0.13, 4);
        pushTopQuad(yellowMarkings, x + 2, markY, z + 0.13, 3.9, 0.13, 4);
        if (road.isGrandBoulevard && Math.floor((x + 320) / 4) % 2 === 0) {
          pushTopQuad(whiteMarkings, x + 2, markY, z - 4.0, 2.8, 0.13, 4);
          pushTopQuad(whiteMarkings, x + 2, markY, z + 4.0, 2.8, 0.13, 4);
        }
      }
    }
  }

  for (const ix of CITY_SPEC.avenueXs) {
    const hwX = ix === 0 ? CITY_SPEC.grandBlvdHalfW : CITY_SPEC.streetHalfW;
    for (const iz of CITY_SPEC.streetZs) {
      const hwZ = iz === 0 ? CITY_SPEC.grandBlvdHalfW : CITY_SPEC.streetHalfW;
      for (const sgn of [-1, 1]) {
        const cz = iz + sgn * (hwZ + 1.85);
        for (let sx = ix - hwX + 1.1; sx <= ix + hwX - 1.1; sx += 1.45) {
          pushTopQuad(whiteMarkings, sx, markY, cz, 0.62, 2.8, 4);
        }
        pushTopQuad(whiteMarkings, ix + sgn * (hwX * 0.5), markY, iz + sgn * (hwZ + 3.85), hwX - 0.6, 0.42, 4);
      }
      for (const sgn of [-1, 1]) {
        const cx = ix + sgn * (hwX + 1.85);
        for (let sz = iz - hwZ + 1.1; sz <= iz + hwZ - 1.1; sz += 1.45) {
          pushTopQuad(whiteMarkings, cx, markY, sz, 2.8, 0.62, 4);
        }
      }
    }
  }

  const whiteMarkGeo = finalizeMergedGeometry(whiteMarkings, false);
  const whiteMarkMat = new THREE.MeshStandardMaterial({
    color: '#e5e7eb',
    roughness: 0.72,
    metalness: 0.02,
  });
  const whiteMarkMesh = new THREE.Mesh(whiteMarkGeo, whiteMarkMat);
  whiteMarkMesh.receiveShadow = !isSoftwareGl;
  group.add(whiteMarkMesh);
  disposables.push(whiteMarkGeo, whiteMarkMat);

  const yellowMarkGeo = finalizeMergedGeometry(yellowMarkings, false);
  const yellowMarkMat = new THREE.MeshStandardMaterial({
    color: '#eab308',
    roughness: 0.70,
    metalness: 0.02,
  });
  const yellowMarkMesh = new THREE.Mesh(yellowMarkGeo, yellowMarkMat);
  yellowMarkMesh.receiveShadow = !isSoftwareGl;
  group.add(yellowMarkMesh);
  disposables.push(yellowMarkGeo, yellowMarkMat);

  // 3. Raised Concrete Sidewalks + Civic Park Lawn & Fountain
  const sidewalkBuilder = createMergedBuilder();
  const curbH = CITY_SPEC.curbHeight;
  for (const blk of CITY_LAYOUT.blocks) {
    const cx = 0.5 * (blk.minX + blk.maxX);
    const cz = 0.5 * (blk.minZ + blk.maxZ);
    const w = blk.maxX - blk.minX;
    const d = blk.maxZ - blk.minZ;
    pushSolidBox(sidewalkBuilder, cx, 0, cz, w, curbH, d, 6.0, 6.0);

    if (blk.isPark) {
      const lawnW = w - CITY_SPEC.sidewalkWidth * 2;
      const lawnD = d - CITY_SPEC.sidewalkWidth * 2;
      atlas.parkGrassMap.repeat.set(lawnW / 8, lawnD / 8);
      const lawnGeo = new THREE.PlaneGeometry(lawnW, lawnD);
      lawnGeo.rotateX(-Math.PI / 2);
      const lawnMat = new THREE.MeshStandardMaterial({
        map: atlas.parkGrassMap,
        roughness: 0.94,
        metalness: 0.0,
      });
      const lawnMesh = new THREE.Mesh(lawnGeo, lawnMat);
      lawnMesh.position.set(cx, curbH + 0.015, cz);
      lawnMesh.receiveShadow = !isSoftwareGl;
      group.add(lawnMesh);
      disposables.push(lawnGeo, lawnMat);

      const fountainGeo = new THREE.BoxGeometry(9.0, 0.92, 9.0);
      const fountainMat = new THREE.MeshStandardMaterial({
        map: atlas.sidewalkMap,
        color: '#d4cfc5',
        roughness: 0.78,
        metalness: 0.04,
      });
      const fountainBase = new THREE.Mesh(fountainGeo, fountainMat);
      fountainBase.position.set(cx, curbH + 0.46, cz);
      fountainBase.castShadow = !isSoftwareGl;
      fountainBase.receiveShadow = !isSoftwareGl;
      group.add(fountainBase);

      const waterGeo = new THREE.PlaneGeometry(7.6, 7.6);
      waterGeo.rotateX(-Math.PI / 2);
      const waterMat = new THREE.MeshStandardMaterial({
        color: '#2d7fb8',
        roughness: 0.08,
        metalness: 0.25,
        envMapIntensity: 1.5,
      });
      const waterMesh = new THREE.Mesh(waterGeo, waterMat);
      waterMesh.position.set(cx, curbH + 0.94, cz);
      group.add(waterMesh);
      disposables.push(fountainGeo, fountainMat, waterGeo, waterMat);
    }
  }

  const sidewalkGeo = finalizeMergedGeometry(sidewalkBuilder, false);
  const sidewalkMat = new THREE.MeshStandardMaterial({
    map: atlas.sidewalkMap,
    bumpMap: atlas.sidewalkBump,
    bumpScale: 0.018,
    roughness: 0.88,
    metalness: 0.03,
    envMapIntensity: 0.45,
  });
  patchGroundWithRainPuddles(sidewalkMat, true);
  const sidewalkMesh = new THREE.Mesh(sidewalkGeo, sidewalkMat);
  sidewalkMesh.receiveShadow = !isSoftwareGl;
  group.add(sidewalkMesh);
  disposables.push(sidewalkGeo, sidewalkMat);

  // 3B. Iconic West Coast USA Ashlar Stone Retaining Walls bordering Parks & Grand Boulevard Plazas + Curb Parking Meters
  const stoneWallBuilder = createMergedBuilder();
  const meterPositions: Array<[number, number]> = [];
  for (const blk of CITY_LAYOUT.blocks) {
    const cx = 0.5 * (blk.minX + blk.maxX);
    const cz = 0.5 * (blk.minZ + blk.maxZ);
    const w = blk.maxX - blk.minX;
    const d = blk.maxZ - blk.minZ;
    const inset = CITY_SPEC.sidewalkWidth - 0.35;
    if (blk.isPark) {
      // Low dressed stone retaining wall around civic parks with wide pedestrian openings
      const wallH = 1.45;
      const wallT = 0.55;
      const segW = (w - inset * 2) * 0.34;
      const segD = (d - inset * 2) * 0.34;
      for (const side of [-1, 1]) {
        const zEdge = cz + side * (d * 0.5 - inset);
        pushSolidBox(stoneWallBuilder, cx - (w * 0.5 - inset - segW * 0.5), curbH, zEdge, segW, wallH, wallT, 4.0, 2.2);
        pushSolidBox(stoneWallBuilder, cx + (w * 0.5 - inset - segW * 0.5), curbH, zEdge, segW, wallH, wallT, 4.0, 2.2);
        const xEdge = cx + side * (w * 0.5 - inset);
        pushSolidBox(stoneWallBuilder, xEdge, curbH, cz - (d * 0.5 - inset - segD * 0.5), wallT, wallH, segD, 4.0, 2.2);
        pushSolidBox(stoneWallBuilder, xEdge, curbH, cz + (d * 0.5 - inset - segD * 0.5), wallT, wallH, segD, 4.0, 2.2);
      }
    }
    // Add crisp curb-side parking meters along Grand Boulevard sidewalks (x = +-8m)
    if (Math.abs(blk.minX - CITY_SPEC.grandBlvdHalfW) < 0.5 || Math.abs(blk.maxX + CITY_SPEC.grandBlvdHalfW) < 0.5) {
      const curbX =
        Math.abs(blk.minX - CITY_SPEC.grandBlvdHalfW) < 0.5
          ? blk.minX + 0.65
          : blk.maxX - 0.65;
      for (let mz = blk.minZ + 11; mz < blk.maxZ - 10; mz += 16) {
        meterPositions.push([curbX, mz]);
      }
    }
  }
  const stoneWallGeo = finalizeMergedGeometry(stoneWallBuilder, false);
  const stoneWallMat = new THREE.MeshStandardMaterial({
    map: atlas.stoneWallMap,
    bumpMap: atlas.stoneWallBump,
    bumpScale: 0.032,
    roughness: 0.88,
    metalness: 0.03,
  });
  const stoneWallMesh = new THREE.Mesh(stoneWallGeo, stoneWallMat);
  stoneWallMesh.castShadow = !isSoftwareGl;
  stoneWallMesh.receiveShadow = !isSoftwareGl;
  group.add(stoneWallMesh);
  disposables.push(stoneWallGeo, stoneWallMat);

  if (meterPositions.length > 0) {
    const meterPostGeo = new THREE.CylinderGeometry(0.035, 0.045, 1.15, 6);
    const meterHeadGeo = new THREE.BoxGeometry(0.14, 0.24, 0.12);
    const meterMat = new THREE.MeshStandardMaterial({
      color: '#47505a',
      roughness: 0.45,
      metalness: 0.68,
    });
    const meterPosts = new THREE.InstancedMesh(meterPostGeo, meterMat, meterPositions.length);
    const meterHeads = new THREE.InstancedMesh(meterHeadGeo, meterMat, meterPositions.length);
    const mDummy = new THREE.Object3D();
    for (let i = 0; i < meterPositions.length; i++) {
      const [mx, mz] = meterPositions[i];
      mDummy.position.set(mx, curbH + 0.575, mz);
      mDummy.rotation.set(0, 0, 0);
      mDummy.scale.set(1, 1, 1);
      mDummy.updateMatrix();
      meterPosts.setMatrixAt(i, mDummy.matrix);
      mDummy.position.set(mx, curbH + 1.22, mz);
      mDummy.updateMatrix();
      meterHeads.setMatrixAt(i, mDummy.matrix);
    }
    meterPosts.instanceMatrix.needsUpdate = true;
    meterHeads.instanceMatrix.needsUpdate = true;
    group.add(meterPosts, meterHeads);
    disposables.push(meterPostGeo, meterHeadGeo, meterMat, meterPosts, meterHeads);
  }

  // 4. Batched Downtown Buildings with 3D Cornices, Corner Pilasters, Retail Awnings & Rooftop Beacons
  const facadeBuilders: Record<BuildingStyleId, MergedBuilder> = {
    glassBlue: createMergedBuilder(),
    glassCharcoal: createMergedBuilder(),
    brickWarm: createMergedBuilder(),
    limestone: createMergedBuilder(),
    concreteModern: createMergedBuilder(),
  };
  const storefrontBuilder = createMergedBuilder();
  const roofBuilder = createMergedBuilder();
  const trimBuilder = createMergedBuilder();
  const beaconCoords: Array<[number, number, number]> = [];
  const tmpColor = new THREE.Color();

  for (const bld of CITY_LAYOUT.buildings) {
    tmpColor.set(bld.tint);
    const cr = tmpColor.r;
    const cg = tmpColor.g;
    const cb = tmpColor.b;
    const styleTex = atlas.facades[bld.style];
    const fb = facadeBuilders[bld.style];
    const isGlass = bld.style === 'glassBlue' || bld.style === 'glassCharcoal';

    // Ground-floor retail storefront plinth
    pushFacadeBoxSides(
      storefrontBuilder,
      bld.x,
      curbH,
      bld.z,
      bld.w,
      bld.plinthH,
      bld.d,
      atlas.storefront.tileWidthM,
      atlas.storefront.tileHeightM,
      1,
      1,
      1
    );

    // 3D projecting stone/metal cornice & retail awning canopy right above storefront!
    pushSolidBox(
      trimBuilder,
      bld.x,
      curbH + bld.plinthH - 0.12,
      bld.z,
      bld.w + 0.65,
      0.34,
      bld.d + 0.65,
      6,
      6,
      0.32,
      0.35,
      0.40
    );

    // 3D structural corner pilasters (eliminates flat-box silhouette!)
    const pilSize = 0.56;
    const pilColor: [number, number, number] = isGlass
      ? [0.22, 0.26, 0.32]
      : bld.style === 'brickWarm'
        ? [0.76, 0.72, 0.65]
        : [0.68, 0.69, 0.71];
    const mainBottom = curbH + bld.plinthH;
    const mainTotalH = bld.h - bld.plinthH;

    const addCornerPilasters = (cx: number, cz: number, bw: number, bd: number, y0: number, bh: number) => {
      const ox = bw * 0.5 - pilSize * 0.32;
      const oz = bd * 0.5 - pilSize * 0.32;
      pushSolidBox(trimBuilder, cx - ox, y0, cz - oz, pilSize, bh, pilSize, 4, 6, pilColor[0], pilColor[1], pilColor[2]);
      pushSolidBox(trimBuilder, cx + ox, y0, cz - oz, pilSize, bh, pilSize, 4, 6, pilColor[0], pilColor[1], pilColor[2]);
      pushSolidBox(trimBuilder, cx - ox, y0, cz + oz, pilSize, bh, pilSize, 4, 6, pilColor[0], pilColor[1], pilColor[2]);
      pushSolidBox(trimBuilder, cx + ox, y0, cz + oz, pilSize, bh, pilSize, 4, 6, pilColor[0], pilColor[1], pilColor[2]);
    };

    if (bld.setbackFrac > 0) {
      const lowerH = Math.max(7.2, Math.round((mainTotalH * 0.65) / 3.6) * 3.6);
      const upperH = Math.max(7.2, mainTotalH - lowerH);
      pushFacadeBoxSides(fb, bld.x, mainBottom, bld.z, bld.w, lowerH, bld.d, styleTex.tileWidthM, styleTex.tileHeightM, cr, cg, cb);
      addCornerPilasters(bld.x, bld.z, bld.w, bld.d, mainBottom, lowerH);
      pushTopQuad(roofBuilder, bld.x, mainBottom + lowerH, bld.z, bld.w, bld.d, 8.0);
      pushSolidBox(trimBuilder, bld.x, mainBottom + lowerH, bld.z, bld.w + 0.55, 0.68, bld.d + 0.55, 6, 6, 0.34, 0.37, 0.42);

      const uw = bld.w * bld.setbackFrac;
      const ud = bld.d * bld.setbackFrac;
      const upperTop = mainBottom + lowerH + upperH;
      pushFacadeBoxSides(fb, bld.x, mainBottom + lowerH, bld.z, uw, upperH, ud, styleTex.tileWidthM, styleTex.tileHeightM, cr, cg, cb);
      addCornerPilasters(bld.x, bld.z, uw, ud, mainBottom + lowerH, upperH);
      pushTopQuad(roofBuilder, bld.x, upperTop, bld.z, uw, ud, 8.0);
      pushSolidBox(trimBuilder, bld.x, upperTop, bld.z, uw + 0.52, 0.78, ud + 0.52, 6, 6, 0.30, 0.34, 0.40);

      if (bld.hasRooftopUnit) {
        pushSolidBox(trimBuilder, bld.x, upperTop + 0.78, bld.z, uw * 0.36, 2.5, ud * 0.34, 6, 6, 0.44, 0.47, 0.52);
      }
      if (bld.hasAntenna) {
        pushSolidBox(trimBuilder, bld.x, upperTop + 3.28, bld.z, 0.30, 9.0, 0.30, 4, 4, 0.62, 0.66, 0.70);
        beaconCoords.push([bld.x, upperTop + 12.4, bld.z]);
      }
    } else {
      const topY = curbH + bld.h;
      pushFacadeBoxSides(fb, bld.x, mainBottom, bld.z, bld.w, mainTotalH, bld.d, styleTex.tileWidthM, styleTex.tileHeightM, cr, cg, cb);
      addCornerPilasters(bld.x, bld.z, bld.w, bld.d, mainBottom, mainTotalH);

      // Mid-height architectural belt cornice on taller masonry buildings
      if (!isGlass && mainTotalH >= 14.4) {
        const midCorniceY = mainBottom + Math.round((mainTotalH * 0.5) / 3.6) * 3.6;
        pushSolidBox(trimBuilder, bld.x, midCorniceY - 0.14, bld.z, bld.w + 0.44, 0.30, bld.d + 0.44, 6, 6, 0.74, 0.70, 0.64);
      }

      pushTopQuad(roofBuilder, bld.x, topY, bld.z, bld.w, bld.d, 8.0);
      // Projecting rooftop crown cornice
      pushSolidBox(trimBuilder, bld.x, topY, bld.z, bld.w + 0.62, 0.75, bld.d + 0.62, 6, 6, 0.36, 0.38, 0.42);

      if (bld.hasRooftopUnit) {
        pushSolidBox(trimBuilder, bld.x - bld.w * 0.15, topY + 0.75, bld.z + bld.d * 0.12, bld.w * 0.28, 2.0, bld.d * 0.26, 6, 6, 0.48, 0.50, 0.54);
        pushSolidBox(trimBuilder, bld.x + bld.w * 0.18, topY + 0.75, bld.z - bld.d * 0.14, bld.w * 0.16, 1.15, bld.d * 0.16, 6, 6, 0.56, 0.58, 0.60);
      }
      if (bld.h >= 38) {
        beaconCoords.push([bld.x + bld.w * 0.44, topY + 1.1, bld.z + bld.d * 0.44]);
      }
    }
  }

  const buildingEmissiveMats: THREE.MeshStandardMaterial[] = [];

  (Object.keys(facadeBuilders) as BuildingStyleId[]).forEach((style) => {
    const builder = facadeBuilders[style];
    if (builder.pos.length === 0) return;
    const pbr = atlas.facades[style];
    const isGlass = style === 'glassBlue' || style === 'glassCharcoal';
    const geo = finalizeMergedGeometry(builder, true);
    const mat = new THREE.MeshStandardMaterial({
      map: pbr.map,
      roughnessMap: pbr.roughnessMap,
      bumpMap: pbr.bumpMap,
      bumpScale: isGlass ? 0.05 : 0.095,
      emissive: new THREE.Color('#ffdca8'),
      emissiveMap: pbr.emissiveMap,
      emissiveIntensity: 0.08,
      roughness: isGlass ? 0.42 : 0.85,
      metalness: isGlass ? 0.58 : 0.12,
      envMapIntensity: isGlass ? 1.45 : 0.65,
      vertexColors: true,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = !isSoftwareGl;
    mesh.receiveShadow = !isSoftwareGl;
    group.add(mesh);
    buildingEmissiveMats.push(mat);
    disposables.push(geo, mat);
  });

  const storefrontGeo = finalizeMergedGeometry(storefrontBuilder, false);
  const storefrontMat = new THREE.MeshStandardMaterial({
    map: atlas.storefront.map,
    roughnessMap: atlas.storefront.roughnessMap,
    bumpMap: atlas.storefront.bumpMap,
    bumpScale: 0.055,
    emissive: new THREE.Color('#ffdfa6'),
    emissiveMap: atlas.storefront.emissiveMap,
    emissiveIntensity: 0.22,
    roughness: 0.54,
    metalness: 0.22,
    envMapIntensity: 1.05,
  });
  const storefrontMesh = new THREE.Mesh(storefrontGeo, storefrontMat);
  storefrontMesh.castShadow = !isSoftwareGl;
  storefrontMesh.receiveShadow = !isSoftwareGl;
  group.add(storefrontMesh);
  buildingEmissiveMats.push(storefrontMat);
  disposables.push(storefrontGeo, storefrontMat);

  const roofGeo = finalizeMergedGeometry(roofBuilder, false);
  const roofMat = new THREE.MeshStandardMaterial({
    map: atlas.roofMap,
    roughness: 0.92,
    metalness: 0.05,
  });
  const roofMesh = new THREE.Mesh(roofGeo, roofMat);
  roofMesh.receiveShadow = !isSoftwareGl;
  group.add(roofMesh);
  disposables.push(roofGeo, roofMat);

  const trimGeo = finalizeMergedGeometry(trimBuilder, true);
  const trimMat = new THREE.MeshStandardMaterial({
    roughness: 0.72,
    metalness: 0.24,
    vertexColors: true,
  });
  const trimMesh = new THREE.Mesh(trimGeo, trimMat);
  trimMesh.castShadow = !isSoftwareGl;
  trimMesh.receiveShadow = !isSoftwareGl;
  group.add(trimMesh);
  disposables.push(trimGeo, trimMat);

  // Rooftop red aviation obstruction beacons (glow brightly at Dusk & Night!)
  const beaconMat = new THREE.MeshBasicMaterial({
    color: '#ff2b2b',
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  disposables.push(beaconMat);
  if (beaconCoords.length > 0) {
    const bGeo = new THREE.SphereGeometry(0.45, 8, 6);
    const bInst = new THREE.InstancedMesh(bGeo, beaconMat, beaconCoords.length);
    const dObj = new THREE.Object3D();
    for (let i = 0; i < beaconCoords.length; i++) {
      dObj.position.set(beaconCoords[i][0], beaconCoords[i][1], beaconCoords[i][2]);
      dObj.updateMatrix();
      bInst.setMatrixAt(i, dObj.matrix);
    }
    bInst.instanceMatrix.needsUpdate = true;
    group.add(bInst);
    disposables.push(bGeo);
  }

  // 5. Instanced Street Furniture, Realistic Botanical Trees & Night Streetlamp Light Pools
  const lamps = CITY_LAYOUT.poleColliders.filter((p) => p.kind === 'lamp');
  const traffics = CITY_LAYOUT.poleColliders.filter((p) => p.kind === 'traffic');
  const trees = CITY_LAYOUT.poleColliders.filter((p) => p.kind === 'tree');

  const dummy = new THREE.Object3D();
  const darkSteelMat = new THREE.MeshStandardMaterial({
    color: '#2c323a',
    roughness: 0.42,
    metalness: 0.80,
  });
  const lampGlowMat = new THREE.MeshStandardMaterial({
    color: '#fff6de',
    emissive: new THREE.Color('#ffcf78'),
    emissiveIntensity: 0.35,
    roughness: 0.18,
    metalness: 0.0,
    toneMapped: false,
  });
  // Additive warm ground light pools under every streetlamp (0.1 ms GPU cost, looks like real city lights at night!)
  const lightPoolMat = new THREE.MeshBasicMaterial({
    map: atlas.lightPoolMap,
    color: '#ffd185',
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const lampHaloMat = new THREE.MeshBasicMaterial({
    map: atlas.lightPoolMap,
    color: '#ffe2a8',
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  disposables.push(darkSteelMat, lampGlowMat, lightPoolMat, lampHaloMat);

  if (lamps.length > 0) {
    const poleGeo = new THREE.CylinderGeometry(0.10, 0.16, 7.4, 8);
    const armGeo = new THREE.BoxGeometry(0.10, 0.10, 1.9);
    const headGeo = new THREE.BoxGeometry(0.36, 0.12, 0.62);
    const poolGeo = new THREE.PlaneGeometry(13.5, 13.5);
    poolGeo.rotateX(-Math.PI / 2);
    const haloGeo = new THREE.PlaneGeometry(2.6, 2.6);

    const poleInst = new THREE.InstancedMesh(poleGeo, darkSteelMat, lamps.length);
    const armInst = new THREE.InstancedMesh(armGeo, darkSteelMat, lamps.length);
    const headInst = new THREE.InstancedMesh(headGeo, lampGlowMat, lamps.length);
    const poolInst = new THREE.InstancedMesh(poolGeo, lightPoolMat, lamps.length);
    const haloInst = new THREE.InstancedMesh(haloGeo, lampHaloMat, lamps.length);
    poleInst.castShadow = !isSoftwareGl;

    for (let i = 0; i < lamps.length; i++) {
      const l = lamps[i];
      dummy.position.set(l.x, curbH + 3.7, l.z);
      dummy.rotation.set(0, l.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      poleInst.setMatrixAt(i, dummy.matrix);

      const dx = Math.sin(l.yaw) * 0.9;
      const dz = Math.cos(l.yaw) * 0.9;
      dummy.position.set(l.x + dx, curbH + 7.35, l.z + dz);
      dummy.updateMatrix();
      armInst.setMatrixAt(i, dummy.matrix);

      const hx = l.x + dx * 1.85;
      const hz = l.z + dz * 1.85;
      dummy.position.set(hx, curbH + 7.26, hz);
      dummy.updateMatrix();
      headInst.setMatrixAt(i, dummy.matrix);

      // Ground light pool projected right onto road/sidewalk beneath luminaire!
      dummy.position.set(hx, 0.028, hz);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      poolInst.setMatrixAt(i, dummy.matrix);

      // Horizontal + vertical luminaire bloom halo
      dummy.position.set(hx, curbH + 7.12, hz);
      dummy.rotation.set(Math.PI * 0.5, 0, 0);
      dummy.updateMatrix();
      haloInst.setMatrixAt(i, dummy.matrix);
    }
    poleInst.instanceMatrix.needsUpdate = true;
    armInst.instanceMatrix.needsUpdate = true;
    headInst.instanceMatrix.needsUpdate = true;
    poolInst.instanceMatrix.needsUpdate = true;
    haloInst.instanceMatrix.needsUpdate = true;
    group.add(poleInst, armInst, headInst, poolInst, haloInst);
    disposables.push(poleGeo, armGeo, headGeo, poolGeo, haloGeo);
  }

  if (traffics.length > 0) {
    const mastGeo = new THREE.CylinderGeometry(0.14, 0.19, 6.8, 8);
    const boomGeo = new THREE.BoxGeometry(5.6, 0.18, 0.18);
    const boxGeo = new THREE.BoxGeometry(0.36, 1.0, 0.34);
    const lensGeo = new THREE.CircleGeometry(0.11, 10);
    const greenMat = new THREE.MeshBasicMaterial({ color: '#22c55e', side: THREE.DoubleSide });
    const redMat = new THREE.MeshBasicMaterial({ color: '#ef4444', side: THREE.DoubleSide });
    const mastInst = new THREE.InstancedMesh(mastGeo, darkSteelMat, traffics.length);
    const boomInst = new THREE.InstancedMesh(boomGeo, darkSteelMat, traffics.length);
    const boxInst = new THREE.InstancedMesh(boxGeo, darkSteelMat, traffics.length);
    const greenInst = new THREE.InstancedMesh(lensGeo, greenMat, traffics.length);
    const redInst = new THREE.InstancedMesh(lensGeo, redMat, traffics.length);
    for (let i = 0; i < traffics.length; i++) {
      const t = traffics[i];
      const sgn = t.yaw === 0 ? 1 : -1;
      dummy.position.set(t.x, curbH + 3.4, t.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mastInst.setMatrixAt(i, dummy.matrix);

      dummy.position.set(t.x + sgn * 2.8, curbH + 6.45, t.z);
      dummy.updateMatrix();
      boomInst.setMatrixAt(i, dummy.matrix);

      dummy.position.set(t.x + sgn * 3.8, curbH + 6.0, t.z);
      dummy.updateMatrix();
      boxInst.setMatrixAt(i, dummy.matrix);

      dummy.position.set(t.x + sgn * 3.8, curbH + 5.72, t.z + sgn * 0.18);
      dummy.updateMatrix();
      greenInst.setMatrixAt(i, dummy.matrix);

      dummy.position.set(t.x + sgn * 3.8, curbH + 6.26, t.z - sgn * 0.18);
      dummy.updateMatrix();
      redInst.setMatrixAt(i, dummy.matrix);
    }
    mastInst.instanceMatrix.needsUpdate = true;
    boomInst.instanceMatrix.needsUpdate = true;
    boxInst.instanceMatrix.needsUpdate = true;
    greenInst.instanceMatrix.needsUpdate = true;
    redInst.instanceMatrix.needsUpdate = true;
    group.add(mastInst, boomInst, boxInst, greenInst, redInst);
    disposables.push(mastGeo, boomGeo, boxGeo, lensGeo, greenMat, redMat);
  }

  // Photorealistic Multi-Branch Deciduous Urban Trees (Bark Trunk + Botanical Alpha-Cutout Foliage Crown + Tree Grates)
  if (trees.length > 0) {
    const trunkGeo = buildRealisticTreeTrunkGeometry();
    const trunkMat = new THREE.MeshStandardMaterial({
      map: atlas.barkMap,
      bumpMap: atlas.barkBump,
      bumpScale: 0.04,
      roughness: 0.92,
      metalness: 0.0,
    });
    const crownGeo = buildRealisticFoliageCrownGeometry();
    const crownMat = new THREE.MeshStandardMaterial({
      map: atlas.leafClusterMap,
      alphaTest: 0.42,
      side: THREE.DoubleSide,
      roughness: 0.78,
      metalness: 0.0,
    });
    const grateGeo = new THREE.BoxGeometry(1.65, 0.03, 1.65);
    const grateMat = new THREE.MeshStandardMaterial({
      color: '#25292e',
      roughness: 0.74,
      metalness: 0.48,
    });

    const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, trees.length);
    const crownInst = new THREE.InstancedMesh(crownGeo, crownMat, trees.length);
    const grateInst = new THREE.InstancedMesh(grateGeo, grateMat, trees.length);
    trunkInst.castShadow = !isSoftwareGl;
    crownInst.castShadow = !isSoftwareGl;
    crownInst.receiveShadow = !isSoftwareGl;

    const foliageTints = [
      new THREE.Color('#d8ecc8'),
      new THREE.Color('#c2dfb4'),
      new THREE.Color('#e2ebb8'),
      new THREE.Color('#b6d6a8'),
      new THREE.Color('#cfe4b8'),
    ];
    for (let i = 0; i < trees.length; i++) {
      const tr = trees[i];
      const sc = 0.88 + (i % 5) * 0.09;
      dummy.position.set(tr.x, curbH, tr.z);
      dummy.rotation.set(0, tr.yaw, 0);
      dummy.scale.set(sc, sc * (0.94 + (i % 3) * 0.08), sc);
      dummy.updateMatrix();
      trunkInst.setMatrixAt(i, dummy.matrix);
      crownInst.setMatrixAt(i, dummy.matrix);
      crownInst.setColorAt(i, foliageTints[i % foliageTints.length]);

      dummy.position.set(tr.x, curbH + 0.016, tr.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      grateInst.setMatrixAt(i, dummy.matrix);
    }
    trunkInst.instanceMatrix.needsUpdate = true;
    crownInst.instanceMatrix.needsUpdate = true;
    if (crownInst.instanceColor) crownInst.instanceColor.needsUpdate = true;
    grateInst.instanceMatrix.needsUpdate = true;
    group.add(trunkInst, crownInst, grateInst);
    disposables.push(trunkGeo, trunkMat, crownGeo, crownMat, grateGeo, grateMat);
  }

  // Perimeter Concrete Jersey Barriers
  const barrierBuilder = createMergedBuilder();
  for (const box of CITY_LAYOUT.boxColliders) {
    if (box.kind !== 'barrier') continue;
    pushSolidBox(
      barrierBuilder,
      0.5 * (box.minX + box.maxX),
      0,
      0.5 * (box.minZ + box.maxZ),
      box.maxX - box.minX,
      box.height,
      box.maxZ - box.minZ,
      6.0,
      2.0
    );
  }
  const barrierGeo = finalizeMergedGeometry(barrierBuilder, false);
  const barrierMat = new THREE.MeshStandardMaterial({
    map: atlas.sidewalkMap,
    color: '#9ca3af',
    roughness: 0.86,
    metalness: 0.04,
  });
  const barrierMesh = new THREE.Mesh(barrierGeo, barrierMat);
  barrierMesh.receiveShadow = !isSoftwareGl;
  group.add(barrierMesh);
  disposables.push(barrierGeo, barrierMat);

  // 6. Contact Shadow Blobs
  const makeCarShadowGroup = (w: number, l: number) => {
    const g = new THREE.Group();
    const sGeo = new THREE.PlaneGeometry(w * 1.45, l * 1.32);
    sGeo.rotateX(-Math.PI / 2);
    const sMat = new THREE.MeshBasicMaterial({
      map: textures.contactShadow,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    const m = new THREE.Mesh(sGeo, sMat);
    m.position.y = 0.018;
    g.add(m);
    disposables.push(sGeo, sMat);
    return { g, m, sMat };
  };
  const primaryShadow = makeCarShadowGroup(BMW_DIMS.width, BMW_DIMS.length);
  group.add(primaryShadow.g);
  const secondShadow = makeCarShadowGroup(BMW_DIMS.width, BMW_DIMS.length);
  secondShadow.g.visible = false;
  group.add(secondShadow.g);
  const extraShadows = Array.from({ length: 4 }, () => {
    const s = makeCarShadowGroup(BMW_DIMS.width, BMW_DIMS.length);
    s.g.visible = false;
    group.add(s.g);
    return s;
  });

  // 7. Volumetric Cloud Sky Dome
  const skyGeo = new THREE.SphereGeometry(560, 40, 24);
  const skyUniforms = {
    uZenith: { value: new THREE.Color('#1a52a8') },
    uMidSky: { value: new THREE.Color('#5d9ce0') },
    uHorizon: { value: new THREE.Color('#dce6f2') },
    uGround: { value: new THREE.Color('#7f8994') },
    uCloudLit: { value: new THREE.Color('#fffdf8') },
    uCloudShade: { value: new THREE.Color('#7c93b2') },
    uSunColor: { value: new THREE.Color('#ffe8be') },
    uSunStrength: { value: 0.78 },
    uCloudCoverage: { value: 0.56 },
    uStarStrength: { value: 0.0 },
    uTime: { value: 0 },
    uCloudMap: { value: cloudTexture },
    uHasCloudMap: { value: cloudTexture ? 1.0 : 0.0 },
  };
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
    uniforms: skyUniforms,
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vWorldDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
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
      uniform sampler2D uCloudMap;
      uniform float uHasCloudMap;
      varying vec3 vWorldDir;

      float hashStar(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      void main() {
        vec3 d = normalize(vWorldDir);
        float y = d.y;
        vec3 sunDir = normalize(vec3(0.56, 0.44, -0.70));
        float sDot = max(0.0, dot(d, sunDir));
        vec3 col;

        if (y >= 0.0) {
          float tMid = smoothstep(0.0, 0.25, y);
          float tZen = pow(clamp(y, 0.0, 1.0), 0.55);
          col = mix(uHorizon, uMidSky, tMid);
          col = mix(col, uZenith, tZen);
          col += uSunColor * (pow(sDot, 280.0) * 1.45 + pow(sDot, 14.0) * 0.28) * uSunStrength;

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
            vec2 wind = vec2(uTime * 0.0022, -uTime * 0.0011);
            vec2 cloudUv = d.xz / (y + 0.24) * 0.26 + vec2(0.18, -0.12) + wind;
            vec3 cMain = texture2D(uCloudMap, cloudUv).rgb;
            float cDetail = texture2D(uCloudMap, cloudUv * 2.15 + vec2(0.37, 0.19) - wind * 0.35).g;
            float cSun = texture2D(uCloudMap, cloudUv + sunDir.xz * 0.018).r;
            float shape = cMain.r * 0.78 + cDetail * 0.22;
            float thrLow = 0.84 - uCloudCoverage * 0.70;
            float density = smoothstep(thrLow, thrLow + 0.145, shape);
            float crest = smoothstep(thrLow + 0.035, thrLow + 0.23, shape);
            float selfLit = clamp(0.34 + (cMain.r - cSun) * 3.8 + crest * 0.30 + smoothstep(0.05, 0.45, y) * 0.14, 0.0, 1.0);
            float silverLining = pow(sDot, 7.0) * (1.0 - density * 0.52) * 0.58 * uSunStrength;
            vec3 cloudCol = mix(uCloudShade, uCloudLit, selfLit) + uSunColor * silverLining;
            float cirrus = smoothstep(0.56, 0.78, cMain.b) * 0.38;
            float horizonFade = smoothstep(0.012, 0.16, y);
            float cloudAlpha = clamp(density * horizonFade * 0.97, 0.0, 0.98);
            vec3 blendedCloud = mix(uHorizon, cloudCol, smoothstep(0.014, 0.19, y));
            col = mix(col, uCloudLit, cirrus * horizonFade * (1.0 - cloudAlpha * 0.65));
            col = mix(col, blendedCloud, cloudAlpha);
          }
        } else {
          float t = clamp(-y * 5.0, 0.0, 1.0);
          col = mix(uHorizon, uGround, t);
        }
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.frustumCulled = false;
  skyDome.renderOrder = 1000;
  group.add(skyDome);
  disposables.push(skyGeo, skyMat);

  // 8. 3-Light Outdoor City Rig
  const keyLightOffset = new THREE.Vector3(34, 46, -38);
  const keyLight = new THREE.DirectionalLight('#ffeed2', 2.55);
  keyLight.position.copy(keyLightOffset);
  keyLight.target.position.set(0, 0.5, 0);
  keyLight.castShadow = !isSoftwareGl;
  keyLight.shadow.mapSize.set(1536, 1536);
  keyLight.shadow.camera.near = 2;
  keyLight.shadow.camera.far = 145;
  keyLight.shadow.camera.left = -22;
  keyLight.shadow.camera.right = 22;
  keyLight.shadow.camera.top = 22;
  keyLight.shadow.camera.bottom = -22;
  keyLight.shadow.bias = -0.00035;
  keyLight.shadow.normalBias = 0.025;
  keyLight.shadow.radius = 2.4;
  scene.add(keyLight);
  scene.add(keyLight.target);

  const hemiLight = new THREE.HemisphereLight('#8bb8ef', '#383430', 0.52);
  hemiLight.position.set(0, 40, 0);
  scene.add(hemiLight);

  const rimLight = new THREE.DirectionalLight('#bfd8f8', 0.62);
  rimLight.position.set(-28, 22, 34);
  scene.add(rimLight);

  // Dynamic pool of 3 real PointLights that snap to the 3 closest streetlamps around the car at night/sunset
  // so the BMW's metallic paint, glass, and raindrops genuinely light up under every streetlamp (0 shadow cost!).
  const lampLightHeads: Array<{ x: number; y: number; z: number }> = CITY_LAYOUT.poleColliders
    .filter((p) => p.kind === 'lamp')
    .map((p) => ({
      x: p.x + Math.sin(p.yaw) * 1.45,
      y: 7.15,
      z: p.z + Math.cos(p.yaw) * 1.45,
    }));
  const streetPointLights: THREE.PointLight[] = [
    new THREE.PointLight('#ffd89c', 0, 42, 1.45),
    new THREE.PointLight('#ffd89c', 0, 42, 1.45),
    new THREE.PointLight('#ffe0b0', 0, 42, 1.45),
  ];
  for (const pl of streetPointLights) {
    pl.castShadow = false;
    scene.add(pl);
  }

  scene.add(group);

  let shadowsAllowed = true;
  let currentTheme: StudioTheme | null = null;
  let currentThemeId: StudioId = 'daylight';
  let currentWeather: WeatherId = 'clear';
  let lastSnapX = Number.NaN;
  let lastSnapZ = Number.NaN;
  let lastCarX: number = CITY_SPEC.spawnX;
  let lastCarZ: number = CITY_SPEC.spawnZ;
  let streetLampIntensity = 0;

  const updateNearestStreetLights = (cx: number, cz: number) => {
    if (streetLampIntensity <= 0.01 || lampLightHeads.length === 0) {
      for (let i = 0; i < streetPointLights.length; i++) {
        streetPointLights[i].intensity = 0;
      }
      return;
    }
    let i0 = -1;
    let i1 = -1;
    let i2 = -1;
    let d0 = Infinity;
    let d1 = Infinity;
    let d2 = Infinity;
    for (let i = 0; i < lampLightHeads.length; i++) {
      const lp = lampLightHeads[i];
      const dx = lp.x - cx;
      const dz = lp.z - cz;
      const d2sq = dx * dx + dz * dz;
      if (d2sq < d0) {
        d2 = d1;
        i2 = i1;
        d1 = d0;
        i1 = i0;
        d0 = d2sq;
        i0 = i;
      } else if (d2sq < d1) {
        d2 = d1;
        i2 = i1;
        d1 = d2sq;
        i1 = i;
      } else if (d2sq < d2) {
        d2 = d2sq;
        i2 = i;
      }
    }
    const indices = [i0, i1, i2];
    for (let k = 0; k < streetPointLights.length; k++) {
      const idx = indices[k];
      const pl = streetPointLights[k];
      if (idx >= 0) {
        const lp = lampLightHeads[idx];
        pl.position.set(lp.x, lp.y, lp.z);
        pl.intensity = streetLampIntensity;
      } else {
        pl.intensity = 0;
      }
    }
  };

  const syncAtmosphereAndWetness = (targetScene: THREE.Scene, renderer?: THREE.WebGLRenderer) => {
    const isNight = currentThemeId === 'midnight';
    const isSunset = currentThemeId === 'dark';
    const isRain = currentWeather === 'rain';

    if (currentTheme) {
      const fogCol = isRain
        ? isNight ? '#0a101d' : isSunset ? '#494e5a' : '#8d99a6'
        : currentTheme.fogHex;
      const bgHex = isRain ? fogCol : currentTheme.bgHex;
      if (targetScene.background instanceof THREE.Color) {
        targetScene.background.set(bgHex);
      } else {
        targetScene.background = new THREE.Color(bgHex);
      }
      const fogNear = isRain ? (isNight ? 75 : 95) : currentThemeId === 'daylight' ? 195 : 120;
      const fogFar = isRain ? (isNight ? 285 : 320) : currentThemeId === 'daylight' ? 450 : 355;
      if (targetScene.fog instanceof THREE.Fog) {
        targetScene.fog.color.set(fogCol);
        targetScene.fog.near = fogNear;
        targetScene.fog.far = fogFar;
      } else {
        targetScene.fog = new THREE.Fog(fogCol, fogNear, fogFar);
      }
    }

    if (currentThemeId === 'daylight') {
      skyUniforms.uZenith.value.set(isRain ? '#3d4a58' : '#1a52a8');
      skyUniforms.uMidSky.value.set(isRain ? '#5f6c79' : '#5d9ce0');
      skyUniforms.uHorizon.value.set(isRain ? '#939ea9' : '#dce6f2');
      skyUniforms.uGround.value.set(isRain ? '#555d66' : '#7f8994');
      skyUniforms.uCloudLit.value.set(isRain ? '#9fa9b3' : '#fffdf8');
      skyUniforms.uCloudShade.value.set(isRain ? '#49535e' : '#7c93b2');
      skyUniforms.uSunColor.value.set('#ffe8be');
      skyUniforms.uSunStrength.value = isRain ? 0.14 : 0.78;
      skyUniforms.uCloudCoverage.value = isRain ? 0.92 : 0.56;
      skyUniforms.uStarStrength.value = 0.0;
    } else if (isSunset) {
      skyUniforms.uZenith.value.set(isRain ? '#1e2532' : '#142442');
      skyUniforms.uMidSky.value.set(isRain ? '#384152' : '#465b80');
      skyUniforms.uHorizon.value.set(isRain ? '#696468' : '#d98d59');
      skyUniforms.uGround.value.set('#2c3038');
      skyUniforms.uCloudLit.value.set(isRain ? '#78747c' : '#ffc285');
      skyUniforms.uCloudShade.value.set('#2a2f3e');
      skyUniforms.uSunColor.value.set('#ff9944');
      skyUniforms.uSunStrength.value = isRain ? 0.22 : 0.92;
      skyUniforms.uCloudCoverage.value = isRain ? 0.90 : 0.52;
      skyUniforms.uStarStrength.value = isRain ? 0.0 : 0.08;
    } else {
      skyUniforms.uZenith.value.set(isRain ? '#060a14' : '#050914');
      skyUniforms.uMidSky.value.set(isRain ? '#0e1624' : '#0c1528');
      skyUniforms.uHorizon.value.set(isRain ? '#182336' : '#1a253b');
      skyUniforms.uGround.value.set('#0a0e16');
      skyUniforms.uCloudLit.value.set(isRain ? '#202b3e' : '#2b3b57');
      skyUniforms.uCloudShade.value.set('#080d18');
      skyUniforms.uSunColor.value.set('#6888b8');
      skyUniforms.uSunStrength.value = isRain ? 0.05 : 0.16;
      skyUniforms.uCloudCoverage.value = isRain ? 0.88 : 0.44;
      skyUniforms.uStarStrength.value = isRain ? 0.0 : 0.85;
    }

    // Dynamic Night City Lights: realistic muted dark glass in daylight, warm architectural glow at dusk/night!
    const winEmissive = isNight ? 1.55 : isSunset ? 0.65 : isRain ? 0.14 : 0.02;
    for (const m of buildingEmissiveMats) {
      m.emissiveIntensity = m === storefrontMat ? (isNight ? 1.35 : isSunset ? 0.52 : isRain ? 0.12 : 0.02) : winEmissive;
    }
    lampGlowMat.emissiveIntensity = isNight ? 4.2 : isSunset ? 1.8 : isRain ? 0.85 : 0.20;
    lightPoolMat.opacity = isNight ? (isRain ? 0.52 : 0.48) : isSunset ? (isRain ? 0.30 : 0.22) : isRain ? 0.10 : 0.0;
    lampHaloMat.opacity = isNight ? 0.65 : isSunset ? 0.32 : isRain ? 0.18 : 0.0;
    beaconMat.opacity = isNight ? 0.95 : isSunset ? 0.55 : isRain ? 0.35 : 0.0;

    // Real dynamic streetlamp PointLights illuminate the car's paint & raindrops at night/sunset!
    streetLampIntensity = isNight ? 68 : isSunset ? 24 : isRain ? 10 : 0;
    updateNearestStreetLights(lastCarX, lastCarZ);

    // World-space rain puddles with grey-sky Fresnel reflections & porous wet tarmac contrast
    puddleUniforms.uRainAmount.value = isRain ? 1.0 : 0.0;
    puddleUniforms.uIsNight.value = isNight ? 1.0 : isSunset ? 0.35 : 0.0;
    puddleUniforms.uSkyHorizon.value.copy(skyUniforms.uHorizon.value);
    puddleUniforms.uSkyZenith.value.copy(skyUniforms.uZenith.value);
    puddleUniforms.uCloudLit.value.copy(skyUniforms.uCloudLit.value);
    asphaltMat.roughness = 0.90;
    asphaltMat.envMapIntensity = isRain ? 1.35 : 0.45;
    asphaltMat.color.set('#ffffff');
    sidewalkMat.roughness = 0.88;
    sidewalkMat.envMapIntensity = isRain ? 1.05 : 0.45;
    sidewalkMat.color.set('#ffffff');

    if (currentTheme) {
      keyLight.color.set(isNight ? '#8aa8d8' : isRain ? '#c8d6e6' : currentTheme.keyColor);
      keyLight.intensity = isNight
        ? Math.max(0.55, currentTheme.keyIntensity * 0.85)
        : currentTheme.keyIntensity * (isRain ? 0.52 : 1.0);
      hemiLight.color.set(isNight ? '#3c5478' : isRain ? '#788a9e' : currentTheme.fillColor);
      hemiLight.groundColor.set(isNight ? '#3d3022' : '#383430');
      hemiLight.intensity = isNight ? 0.68 : isSunset ? 0.55 : isRain ? 0.64 : 0.55;
      rimLight.color.set(isNight ? '#ffdfa8' : currentTheme.rimColor);
      rimLight.intensity = isNight ? 0.58 : currentTheme.rimIntensity * (isRain ? 0.52 : 0.68);
      if (renderer) {
        renderer.toneMappingExposure = currentTheme.exposure * (isNight ? 1.12 : isRain ? 0.94 : 1.0);
      }
    }
    // Keep castShadow constant across Day/Night so NUM_DIR_LIGHT_SHADOWS never flips and recompiles all City shaders!
    keyLight.castShadow = !isSoftwareGl && shadowsAllowed;
  };

  // Freeze matrices on all static city geometry
  const dynamicRoots = new Set<THREE.Object3D>([
    skyDome,
    primaryShadow.g,
    secondShadow.g,
    ...extraShadows.map((s) => s.g),
  ]);
  const isDynamic = (obj: THREE.Object3D): boolean => {
    let cur: THREE.Object3D | null = obj;
    while (cur) {
      if (dynamicRoots.has(cur)) return true;
      cur = cur.parent;
    }
    return false;
  };
  group.updateMatrixWorld(true);
  group.traverse((obj) => {
    if (obj !== group && !isDynamic(obj)) {
      obj.matrixAutoUpdate = false;
    }
  });

  return {
    group,
    applyTheme(theme: StudioTheme, targetScene: THREE.Scene, renderer: THREE.WebGLRenderer) {
      currentTheme = theme;
      currentThemeId = theme.id;
      syncAtmosphereAndWetness(targetScene, renderer);
    },
    setWeather(weather: WeatherId) {
      currentWeather = weather;
      syncAtmosphereAndWetness(scene);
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

      const shadowTexelWorld = 44.0 / Math.max(512, keyLight.shadow.mapSize.width);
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
      updateNearestStreetLights(x, z);
    },
    updateSecondCarShadow(visible, x, z, crushScaleZ, liftRatio, yawRad = 0) {
      secondShadow.g.visible = visible;
      if (!visible) return;
      secondShadow.g.position.set(x, 0, z);
      secondShadow.g.rotation.y = yawRad;
      secondShadow.m.scale.set(1 + liftRatio * 0.12, 1, Math.max(0.55, crushScaleZ));
      secondShadow.sMat.opacity = Math.max(0.24, 0.72 * (1 - liftRatio * 0.5));
    },
    updateExtraVehicleShadow(slotIdx, visible, x, z, crushScaleZ, liftRatio, yawRad = 0) {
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
      scene.remove(rimLight);
      for (const pl of streetPointLights) {
        scene.remove(pl);
      }
      for (const d of disposables) d.dispose();
    },
  };
}
