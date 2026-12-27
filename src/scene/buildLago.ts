import * as THREE from 'three';
import { ImpactType, StudioTheme, WeatherId } from './carConfig';
import { ProceduralTextureSet } from './textures';
import { MdbTrolleyState } from './softBodyPhysics';
import { StudioRig } from './buildStudio';
import {
  ATMOSPHERE_TRANSITION_SEC,
  AtmosphereBlender,
} from './atmosphereTransition';
import { createCityTextureAtlas } from './cityTextures';
import {
  LAGO_SPEC,
  LAGO_TRACK,
  queryLagoRoad,
  sampleLagoTerrainHeight,
} from './lagoLayout';
import {
  createPlanarReflectiveWater,
  patchMaterialForRealism,
} from './realisticGraphics';
import { ROAD_PLANAR_REFL_DECLARATIONS } from './roadPlanarReflection';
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

/**
 * Photorealistic "Lago di Sera — Bosco Verde" Alpine Lakefront & Forest Corniche
 *
 * Engineered for AAA Driveclub / Forza / Gran Turismo visuals at silky 60 FPS (< 35 draw calls):
 *  - Continuous merged damp-reflective European mountain tarmac with custom GLSL Fresnel puddle sheen
 *  - Sun-drenched "Bosco Verde" forest tunnel with tall white birch trees, arching oaks, mossy cliff boulders,
 *    roadside ferns, yellow-on-black chevron curve signs, and volumetric golden-hour sunbeams
 *  - Panoramic "Lago di Sera" alpine lakefront corniche with animated emerald GLSL water, distant alpine peaks,
 *    sailboats, stone balustrade, vintage warm-glowing cast-iron streetlamps, and hexagonal timber gazebos
 *  - Continuous galvanized steel W-beam guardrails matching exact JBeam soft-body colliders
 *  - Rear taillight red bounce-glow on damp asphalt beneath the player vehicle
 *  - Implements exact `StudioRig` contract for plug-and-play use in `BMWSceneController`.
 */

function createChevronSignTexture(pointRight: boolean, aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d')!;

  // Deep reflective charcoal sign plate with crisp silver border
  g.fillStyle = '#14181e';
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = '#e5e7eb';
  g.lineWidth = 10;
  g.strokeRect(8, 8, 240, 240);

  // Bold European reflective amber-yellow chevron arrow
  g.fillStyle = '#facc15';
  g.beginPath();
  if (pointRight) {
    g.moveTo(74, 34);
    g.lineTo(132, 34);
    g.lineTo(202, 128);
    g.lineTo(132, 222);
    g.lineTo(74, 222);
    g.lineTo(144, 128);
  } else {
    g.moveTo(182, 34);
    g.lineTo(124, 34);
    g.lineTo(54, 128);
    g.lineTo(124, 222);
    g.lineTo(182, 222);
    g.lineTo(112, 128);
  }
  g.closePath();
  g.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, Math.max(1, aniso));
  tex.needsUpdate = true;
  return tex;
}

function createBirchBarkTexture(aniso: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 512;
  const g = c.getContext('2d')!;

  // Iconic silvery-ivory European birch bark base
  const grad = g.createLinearGradient(0, 0, 256, 0);
  grad.addColorStop(0, '#cfc8bc');
  grad.addColorStop(0.5, '#e8e3d8');
  grad.addColorStop(1, '#c8c0b4');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 512);

  // Horizontal dark lenticel fissures & dark weathered base knots
  for (let i = 0; i < 160; i++) {
    const x = ((i * 73) % 256);
    const y = ((i * 137) % 512);
    const w = 14 + ((i * 29) % 58);
    const h = 1.5 + (i % 4);
    g.fillStyle = i % 7 === 0 ? 'rgba(34, 30, 26, 0.85)' : 'rgba(56, 50, 44, 0.58)';
    g.fillRect(x, y, w, h);
  }
  // Darker fissured lower trunk collar
  const baseGrad = g.createLinearGradient(0, 390, 0, 512);
  baseGrad.addColorStop(0, 'rgba(42, 37, 32, 0)');
  baseGrad.addColorStop(1, 'rgba(38, 33, 28, 0.9)');
  g.fillStyle = baseGrad;
  g.fillRect(0, 390, 256, 122);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.min(8, Math.max(1, aniso));
  tex.needsUpdate = true;
  return tex;
}

function createFoliageClusterTexture(
  palette: readonly string[],
  aniso: number
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, 512, 512);

  // Organic multi-branch dappled leaf cluster (crisp alpha cutout, rich sunlit highlights + deep canopy shadows)
  let seed = 1337;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Subtle dark interior twigs
  g.strokeStyle = 'rgba(46, 36, 26, 0.82)';
  g.lineWidth = 4;
  for (let b = 0; b < 7; b++) {
    const a = (b / 7) * Math.PI * 2 + rnd() * 0.4;
    g.beginPath();
    g.moveTo(256, 268);
    g.quadraticCurveTo(
      256 + Math.cos(a + 0.25) * 90,
      256 + Math.sin(a + 0.25) * 90,
      256 + Math.cos(a) * 185,
      256 + Math.sin(a) * 185
    );
    g.stroke();
  }

  // 220 layered individual elliptical leaves radiating organically around cluster center
  for (let i = 0; i < 220; i++) {
    const ang = rnd() * Math.PI * 2;
    const dist = Math.pow(rnd(), 0.62) * 205;
    const lx = 256 + Math.cos(ang) * dist;
    const ly = 256 + Math.sin(ang) * dist * 0.92;
    const rx = 14 + rnd() * 19;
    const ry = 8 + rnd() * 11;
    const rot = ang + (rnd() - 0.5) * 1.4;
    // Upper/outer leaves catch warm golden sunlight; lower/inner leaves sit in lush emerald shade
    const sunBias = (256 - ly) / 256 + (dist / 205) * 0.35;
    const idx = Math.max(
      0,
      Math.min(
        palette.length - 1,
        Math.floor((sunBias * 0.45 + 0.42 + (rnd() - 0.5) * 0.38) * palette.length)
      )
    );
    g.save();
    g.translate(lx, ly);
    g.rotate(rot);
    g.fillStyle = palette[idx];
    g.beginPath();
    g.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    g.fill();
    g.restore();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, Math.max(1, aniso));
  tex.needsUpdate = true;
  return tex;
}

function createGodRayTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 512;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0.0, 'rgba(255, 224, 156, 0.0)');
  grad.addColorStop(0.18, 'rgba(255, 224, 156, 0.42)');
  grad.addColorStop(0.55, 'rgba(255, 212, 132, 0.24)');
  grad.addColorStop(1.0, 'rgba(255, 200, 110, 0.0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 512);

  // Soft horizontal feathering so ray shafts have zero hard polygon edges
  g.globalCompositeOperation = 'destination-in';
  const hGrad = g.createLinearGradient(0, 0, 256, 0);
  hGrad.addColorStop(0.0, 'rgba(0,0,0,0)');
  hGrad.addColorStop(0.28, 'rgba(0,0,0,0.85)');
  hGrad.addColorStop(0.5, 'rgba(0,0,0,1)');
  hGrad.addColorStop(0.72, 'rgba(0,0,0,0.85)');
  hGrad.addColorStop(1.0, 'rgba(0,0,0,0)');
  g.fillStyle = hGrad;
  g.fillRect(0, 0, 256, 512);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createTaillightBounceTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d')!;
  // Subtle twin-lobe ruby crimson reflection on damp tarmac directly behind left & right LED taillights
  for (const cx of [86, 170]) {
    const grad = g.createRadialGradient(cx, 128, 6, cx, 128, 86);
    grad.addColorStop(0.0, 'rgba(255, 34, 22, 0.72)');
    grad.addColorStop(0.38, 'rgba(215, 22, 14, 0.36)');
    grad.addColorStop(0.75, 'rgba(155, 14, 10, 0.10)');
    grad.addColorStop(1.0, 'rgba(120, 8, 6, 0.0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 256);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds a crossed 3-plane volumetric foliage cluster BufferGeometry for crisp lush instanced trees
 * (looks full from EVERY viewing angle with only 6 triangles per cluster -> blazing 60 FPS!).
 */
function createCrossedCanopyGeometry(radius: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let vOff = 0;

  const planes = [
    { rotY: 0, tiltX: 0.12, yOff: 0, sc: 1.0 },
    { rotY: Math.PI / 3, tiltX: -0.14, yOff: radius * 0.18, sc: 0.94 },
    { rotY: (2 * Math.PI) / 3, tiltX: 0.1, yOff: -radius * 0.14, sc: 0.92 },
    // Soft horizontal canopy cap so looking up/down into branches looks lush
    { rotY: 0.4, tiltX: Math.PI * 0.42, yOff: radius * 0.24, sc: 0.88 },
  ];

  const m = new THREE.Matrix4();
  const e = new THREE.Euler();
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();

  for (const p of planes) {
    e.set(p.tiltX, p.rotY, 0, 'YXZ');
    m.makeRotationFromEuler(e);
    const r = radius * p.sc;
    const corners = [
      [-r, -r, 0],
      [r, -r, 0],
      [r, r, 0],
      [-r, r, 0],
    ];
    const cornerUvs = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    n.set(0, 0.35, 1).normalize().applyMatrix4(m).normalize();
    for (let i = 0; i < 4; i++) {
      v.set(corners[i][0], corners[i][1], corners[i][2]).applyMatrix4(m);
      positions.push(v.x, v.y + p.yOff, v.z);
      // Outward spherical-biased normal so directional sun lights the top & side of the crown naturally!
      const nx = v.x * 0.4 + n.x * 0.3;
      const ny = Math.max(0.25, (v.y + r * 0.7) / (r * 1.4));
      const nz = v.z * 0.4 + n.z * 0.3;
      const nl = Math.hypot(nx, ny, nz) || 1;
      normals.push(nx / nl, ny / nl, nz / nl);
      uvs.push(cornerUvs[i][0], cornerUvs[i][1]);
    }
    indices.push(vOff, vOff + 1, vOff + 2, vOff, vOff + 2, vOff + 3);
    vOff += 4;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * Builds the continuous closed-loop curved spline road ribbon (1 draw call for entire 2.2 km circuit!).
 */
function buildSplineRoadGeometry(): {
  roadGeo: THREE.BufferGeometry;
  markingsGeo: THREE.BufferGeometry;
  leftRailGeo: THREE.BufferGeometry;
  rightRailGeo: THREE.BufferGeometry;
  balustradeGeo: THREE.BufferGeometry;
} {
  const samples = LAGO_TRACK.samples;
  const N = samples.length;
  const hw = LAGO_SPEC.roadHalfWidth;
  const verge = 0.75; // Gravel/moss shoulder verge blending into guardrail

  // 1. Road Ribbon (4 strips across width for crisp road camber & smooth shading)
  const xs = [-(hw + verge), -hw, 0, hw, hw + verge];
  const rPos: number[] = [];
  const rNorm: number[] = [];
  const rUv: number[] = [];
  const rIdx: number[] = [];

  for (let i = 0; i <= N; i++) {
    const sp = samples[i % N];
    const sDist = i === N ? LAGO_TRACK.totalLength : sp.s;
    for (let j = 0; j < xs.length; j++) {
      const lat = xs[j];
      const isEdge = j === 0 || j === xs.length - 1;
      const y = sp.y + (isEdge ? -0.05 : j === 2 ? 0.025 : 0.0);
      rPos.push(sp.x + sp.lx * lat, y, sp.z + sp.lz * lat);
      rNorm.push(0, 1, 0);
      // Exact world-meter UV scale (1 UV unit = 4.6 m -> ultra-crisp damp tarmac texture & high speed sense!)
      rUv.push((lat + hw + verge) / 4.6, sDist / 4.6);
    }
  }
  const cols = xs.length;
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < cols - 1; j++) {
      const a = i * cols + j;
      const b = a + 1;
      const c = (i + 1) * cols + j;
      const d = c + 1;
      rIdx.push(a, c, b, b, c, d);
    }
  }
  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
  roadGeo.setAttribute('normal', new THREE.Float32BufferAttribute(rNorm, 3));
  roadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(rUv, 2));
  roadGeo.setIndex(rIdx);
  roadGeo.computeVertexNormals();

  // 2. Crisp Painted Road Markings (solid white shoulder edge lines + dashed white centerline)
  const mPos: number[] = [];
  const mNorm: number[] = [];
  const mIdx: number[] = [];
  let mv = 0;
  const pushStripQuad = (
    sp0: (typeof samples)[number],
    sp1: (typeof samples)[number],
    latCenter: number,
    halfW: number,
    yLift: number
  ) => {
    const l0 = latCenter - halfW;
    const l1 = latCenter + halfW;
    mPos.push(
      sp0.x + sp0.lx * l0, sp0.y + yLift, sp0.z + sp0.lz * l0,
      sp0.x + sp0.lx * l1, sp0.y + yLift, sp0.z + sp0.lz * l1,
      sp1.x + sp1.lx * l0, sp1.y + yLift, sp1.z + sp1.lz * l0,
      sp1.x + sp1.lx * l1, sp1.y + yLift, sp1.z + sp1.lz * l1
    );
    for (let k = 0; k < 4; k++) mNorm.push(0, 1, 0);
    mIdx.push(mv, mv + 2, mv + 1, mv + 1, mv + 2, mv + 3);
    mv += 4;
  };

  for (let i = 0; i < N; i++) {
    const sp0 = samples[i];
    const sp1 = samples[(i + 1) % N];
    // Continuous solid white edge lines
    pushStripQuad(sp0, sp1, -(hw - 0.34), 0.08, 0.022);
    pushStripQuad(sp0, sp1, hw - 0.34, 0.08, 0.022);
    // Crisp white centerline dashes (1 segment on, 2 segments off -> ~4.2m dash every 12.6m!)
    if (i % 3 === 0) {
      pushStripQuad(sp0, sp1, 0, 0.075, 0.036);
    }
  }
  const markingsGeo = new THREE.BufferGeometry();
  markingsGeo.setAttribute('position', new THREE.Float32BufferAttribute(mPos, 3));
  markingsGeo.setAttribute('normal', new THREE.Float32BufferAttribute(mNorm, 3));
  markingsGeo.setIndex(mIdx);

  // 3. Continuous 3D Extruded Galvanized Steel W-Beam Guardrails (both sides) + Lakefront Stone Balustrade
  const buildBeamRibbon = (
    sideSign: 1 | -1,
    latBase: number,
    profile: ReadonlyArray<[number, number]>,
    filterFn?: (sp: (typeof samples)[number]) => boolean
  ) => {
    const pos: number[] = [];
    const idx: number[] = [];
    const pLen = profile.length;
    let vBase = 0;
    for (let i = 0; i < N; i++) {
      const sp0 = samples[i];
      const sp1 = samples[(i + 1) % N];
      if (filterFn && !filterFn(sp0)) continue;
      for (const sp of [sp0, sp1]) {
        for (let p = 0; p < pLen; p++) {
          const lat = latBase + profile[p][0] * sideSign;
          const y = sp.y + profile[p][1];
          pos.push(sp.x + sp.lx * lat, y, sp.z + sp.lz * lat);
        }
      }
      for (let p = 0; p < pLen - 1; p++) {
        const a = vBase + p;
        const b = vBase + p + 1;
        const c = vBase + pLen + p;
        const d = vBase + pLen + p + 1;
        if (sideSign > 0) {
          idx.push(a, b, c, b, d, c);
        } else {
          idx.push(a, c, b, b, c, d);
        }
      }
      vBase += pLen * 2;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  };

  // Authentic double-corrugated steel W-beam cross-section profile [outwardOffset, heightAboveRoad]
  const wBeamProfile: ReadonlyArray<[number, number]> = [
    [0.08, 0.44],
    [0.0, 0.49],
    [0.07, 0.59],
    [0.0, 0.69],
    [0.08, 0.77],
    [0.14, 0.77],
    [0.14, 0.44],
    [0.08, 0.44],
  ];

  // Low stone lakeside parapet wall along Lago di Sera water's edge
  const stoneWallProfile: ReadonlyArray<[number, number]> = [
    [-0.18, -0.35],
    [-0.18, 0.52],
    [-0.22, 0.58],
    [0.24, 0.58],
    [0.20, 0.52],
    [0.20, -2.6],
  ];

  const leftRailGeo = buildBeamRibbon(1, LAGO_SPEC.barrierOffset, wBeamProfile);
  const rightRailGeo = buildBeamRibbon(-1, -LAGO_SPEC.barrierOffset, wBeamProfile);
  const balustradeGeo = buildBeamRibbon(
    1,
    LAGO_SPEC.barrierOffset + 0.55,
    stoneWallProfile,
    (sp) => sp.lakeOnLeft
  );

  return { roadGeo, markingsGeo, leftRailGeo, rightRailGeo, balustradeGeo };
}

/**
 * Builds the continuous vertex-colored sculpted Alpine terrain mesh covering the entire valley,
 * mossy Bosco Verde cliff walls, lake bed, and distant snow-dusted peaks across Lago di Sera.
 */
function buildSculptedAlpineTerrain(): THREE.BufferGeometry {
  const minX = -380;
  const maxX = 680;
  const minZ = -460;
  const maxZ = 660;
  const segX = 128;
  const segZ = 128;
  const vCount = (segX + 1) * (segZ + 1);

  const positions = new Float32Array(vCount * 3);
  const colors = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);

  for (let iz = 0; iz <= segZ; iz++) {
    const vz = iz / segZ;
    const z = minZ + (maxZ - minZ) * vz;
    for (let ix = 0; ix <= segX; ix++) {
      const vx = ix / segX;
      const x = minX + (maxX - minX) * vx;
      const idx = iz * (segX + 1) + ix;
      const y = sampleLagoTerrainHeight(x, z);
      // Slightly recess terrain beneath road centerline so zero road z-fighting ever occurs
      const q = queryLagoRoad(x, z);
      const underRoadDrop =
        Math.abs(q.lateral) < LAGO_SPEC.roadHalfWidth + 0.85 ? -0.22 : 0;
      positions[idx * 3] = x;
      positions[idx * 3 + 1] = y + underRoadDrop;
      positions[idx * 3 + 2] = z;
      uvs[idx * 2] = x * 0.16;
      uvs[idx * 2 + 1] = z * 0.16;
    }
  }

  const indices: number[] = [];
  for (let iz = 0; iz < segZ; iz++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iz * (segX + 1) + ix;
      const b = a + 1;
      const c = (iz + 1) * (segX + 1) + ix;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  // Biome vertex coloring from elevation + surface slope (mossy forest floor, dark wet granite cliffs,
  // pebbly shore, and alpine pine / snow-dusted distant mountain peaks!)
  const normAttr = geo.getAttribute('normal');
  const col = new THREE.Color();
  const forestMoss = new THREE.Color('#3b4c2d');
  const leafLitter = new THREE.Color('#4a432b');
  const graniteCliff = new THREE.Color('#464a4c');
  const shorePebble = new THREE.Color('#666256');
  const alpineSlope = new THREE.Color('#2c4232');
  const snowRidge = new THREE.Color('#c9d4dc');

  for (let i = 0; i < vCount; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    const ny = normAttr.getY(i);
    const slopeSteep = Math.max(0, Math.min(1, (0.88 - ny) / 0.34));
    const micro = 0.5 + 0.5 * Math.sin(x * 0.09 + z * 0.11);

    if (y < LAGO_SPEC.waterLevelY + 0.65) {
      col.copy(shorePebble).lerp(graniteCliff, 0.35);
    } else if (y > 68) {
      const snowT = Math.min(1, (y - 68) / 38) * Math.max(0.25, ny);
      col.copy(alpineSlope).lerp(graniteCliff, slopeSteep * 0.85).lerp(snowRidge, snowT * 0.72);
    } else if (y > 22) {
      col.copy(alpineSlope).lerp(forestMoss, 0.35).lerp(graniteCliff, slopeSteep * 0.78);
    } else {
      col.copy(forestMoss).lerp(leafLitter, micro * 0.42).lerp(graniteCliff, slopeSteep * 0.82);
    }
    colors[i * 3] = col.r;
    colors[i * 3 + 1] = col.g;
    colors[i * 3 + 2] = col.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

export function buildLagoMap(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  isSoftwareGl: boolean,
  aniso: number,
  cloudTexture: THREE.Texture
): StudioRig {
  const group = new THREE.Group();
  group.name = 'Lago_Di_Sera_World';
  scene.add(group);

  const disposables: Array<{ dispose: () => void }> = [];
  const atlas = createCityTextureAtlas(aniso);
  disposables.push(atlas);

  // Cheap real-foliage cues: backlit translucency (leaves glow toward the sun,
  // trunks/forest floor stay dark) + gentle vertex wind sway. Instancing and
  // draw calls unchanged; shadow depth pass is untouched (sway is centimetres).
  const leafUniforms = {
    uLeafTime: { value: 0 },
    uLeafSunDir: { value: new THREE.Vector3(-24, 15, 48).normalize() },
    uLeafSunColor: { value: new THREE.Color('#ffdfae') },
    uLeafStrength: { value: 0.38 },
    uSssMultiplier: { value: 1.0 },
  };
  const applyLeafShader = (
    mat: THREE.MeshStandardMaterial,
    strengthScale: number,
    windAmp: number
  ) => {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uLeafTime = leafUniforms.uLeafTime;
      shader.uniforms.uLeafSunDir = leafUniforms.uLeafSunDir;
      shader.uniforms.uLeafSunColor = leafUniforms.uLeafSunColor;
      shader.uniforms.uLeafStrength = leafUniforms.uLeafStrength;
      shader.uniforms.uSssMultiplier = leafUniforms.uSssMultiplier;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nuniform float uLeafTime;'
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          {
            #ifdef USE_INSTANCING
              float leafPhase = instanceMatrix[3].x * 0.35 + instanceMatrix[3].z * 0.27;
            #else
              float leafPhase = 0.0;
            #endif
            float leafSway =
              sin(uLeafTime * 1.25 + leafPhase) * 0.6 +
              sin(uLeafTime * 2.3 + leafPhase * 1.7) * 0.4;
            float leafWeight = uv.y * uv.y;
            transformed.x += leafSway * ${windAmp.toFixed(3)} * leafWeight;
            transformed.z += leafSway * ${(windAmp * 0.6).toFixed(3)} * leafWeight;
          }`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform vec3 uLeafSunDir;
           uniform vec3 uLeafSunColor;
           uniform float uLeafStrength;
           uniform float uSssMultiplier;`
        )
        .replace(
          '#include <opaque_fragment>',
          `{
             vec3 leafViewDir = normalize(vViewPosition);
             vec3 leafSunView = normalize((viewMatrix * vec4(uLeafSunDir, 0.0)).xyz);
             float leafBack = pow(max(-dot(leafViewDir, leafSunView), 0.0), 3.0);
             outgoingLight +=
               diffuseColor.rgb * uLeafSunColor * leafBack *
               uLeafStrength * uSssMultiplier * ${strengthScale.toFixed(2)};
           }
           #include <opaque_fragment>`
        );
    };
    mat.customProgramCacheKey = () => `lago-leaf-${strengthScale}-${windAmp}`;
  };

  // 1. Golden-Hour Italian Alpine Sky Dome with Sun Disc & Soft Volumetric Clouds
  const skyUniforms = {
    uZenith: { value: new THREE.Color('#3e71b5') },
    uMidSky: { value: new THREE.Color('#86aacd') },
    uHorizon: { value: new THREE.Color('#dfe8f2') },
    uGround: { value: new THREE.Color('#3a483a') },
    uCloudLit: { value: new THREE.Color('#fff5dc') },
    uCloudShade: { value: new THREE.Color('#86939e') },
    uSunColor: { value: new THREE.Color('#ffda92') },
    // Warm golden sun positioned down the Bosco Verde forest corridor so sunbeams glow straight ahead!
    // Aligned 1:1 with keyLightOffset (-24, 15, 48): ~15.6 deg elevation golden sun
    uSunDir: { value: new THREE.Vector3(-24, 15, 48).normalize() },
    uSunStrength: { value: 1.05 },
    uCloudCoverage: { value: 0.46 },
    uStarStrength: { value: 0.0 },
    uCloudMap: { value: cloudTexture },
    uTime: { value: 0 },
  };

  // 470 m: inside the camera far plane (650 m) even at max orbit distance (165 m).
  // The old 920 m dome was entirely clipped by the far plane and never rendered.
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
        if (y > 0.015) {
          vec2 uv = d.xz / (y + 0.16) * 0.22 + vec2(uTime * 0.0018, -uTime * 0.0007);
          vec4 cTex = texture2D(uCloudMap, uv);
          float cov = smoothstep(0.92 - uCloudCoverage * 0.58, 0.96, cTex.r);
          float horizonFade = smoothstep(0.015, 0.20, y);
          vec3 cloudCol = mix(uCloudShade, uCloudLit, clamp(cTex.g * 0.72 + sunDot * 0.46, 0.0, 1.0));
          // Rain coverage (~0.96) closes the deck almost fully; clear day
          // (0.46) keeps the softer 0.85 cumulus blend.
          cloudAlpha = cov * horizonFade * mix(0.85, 0.97, smoothstep(0.60, 0.95, uCloudCoverage));
          sky = mix(sky, cloudCol, cloudAlpha);
        }
        // The sun itself in the sky, on the key-light direction (-24,15,48)
        // ~15.6 deg, added after clouds and veiled by them. Drawn before
        // the clouds it was painted over; rain uSunStrength 0.05 hides it.
        float sunDisc = smoothstep(0.99930, 0.99972, sunDot);
        sky += uSunColor * (sunDisc * 2.6 + pow(sunDot, 42.0) * 0.42 + pow(sunDot, 6.0) * 0.34)
          * uSunStrength * (1.0 - cloudAlpha * 0.88);
        if (uStarStrength > 0.01 && y > 0.08) {
          vec2 sg = floor(d.xz / (y + 0.22) * 190.0);
          float h = hash21(sg);
          if (h > 0.992) {
            sky += vec3(0.84, 0.90, 1.0) * ((h - 0.992) / 0.008) * uStarStrength * smoothstep(0.08, 0.35, y);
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

  // 2. Damp Reflective Mountain Tarmac Shader (matches the signature wet-sheen alpine road in reference!)
  const roadUniforms = {
    uSnowAmount: { value: 0.0 },
    uWetness: { value: 0.16 }, // Clear day: mostly dry matte asphalt, faint damp patches only
    uRainTime: { value: 0.0 },
    uIsNight: { value: 0.0 },
    uSkyHorizon: { value: new THREE.Color('#dfe4ea') },
    uSkyZenith: { value: new THREE.Color('#5a7562') }, // Warm forest canopy & sky bounce reflection
    uRoadReflMap: { value: null as THREE.Texture | null },
    uRoadReflMatrix: { value: new THREE.Matrix4() },
    uRoadReflEnabled: { value: 0.0 },
    uRoadReflTexel: { value: new THREE.Vector2(1 / 512, 1 / 288) },
  };

  const roadTex = atlas.asphaltMap.clone();
  roadTex.needsUpdate = true;
  roadTex.anisotropy = Math.max(1, aniso);
  const roadRgh = atlas.asphaltRoughness.clone();
  roadRgh.needsUpdate = true;
  const roadBmp = atlas.asphaltBump.clone();
  roadBmp.needsUpdate = true;
  disposables.push(roadTex, roadRgh, roadBmp);

  const roadMat = new THREE.MeshStandardMaterial({
    map: roadTex,
    roughnessMap: roadRgh,
    bumpMap: roadBmp,
    bumpScale: 0.024,
    color: '#9ca2a8',
    roughness: 0.78,
    metalness: 0.0,
    envMapIntensity: 0.50,
  });

  roadMat.onBeforeCompile = (shader) => {
    shader.uniforms.uSnowAmount = roadUniforms.uSnowAmount;
    shader.uniforms.uWetness = roadUniforms.uWetness;
    shader.uniforms.uRainTime = roadUniforms.uRainTime;
    shader.uniforms.uIsNight = roadUniforms.uIsNight;
    shader.uniforms.uSkyHorizon = roadUniforms.uSkyHorizon;
    shader.uniforms.uSkyZenith = roadUniforms.uSkyZenith;
    shader.uniforms.uRoadReflMap = roadUniforms.uRoadReflMap;
    shader.uniforms.uRoadReflMatrix = roadUniforms.uRoadReflMatrix;
    shader.uniforms.uRoadReflEnabled = roadUniforms.uRoadReflEnabled;
    shader.uniforms.uRoadReflTexel = roadUniforms.uRoadReflTexel;

    const lagoLatOffset = (LAGO_SPEC.roadHalfWidth + 0.75).toFixed(4);
    const lagoLaneCenter = (LAGO_SPEC.roadHalfWidth * 0.5).toFixed(4);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         varying vec3 vLagoWorldPos;
         varying vec2 vLagoRoadCoord;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
         vLagoWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
         vLagoRoadCoord = vec2(uv.x * 4.6 - ${lagoLatOffset}, uv.y * 4.6);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         varying vec3 vLagoWorldPos;
         varying vec2 vLagoRoadCoord;
         uniform float uSnowAmount;
         uniform float uWetness;
         uniform float uRainTime;
         uniform float uIsNight;
         uniform vec3 uSkyHorizon;
         uniform vec3 uSkyZenith;
         ${ROAD_PLANAR_REFL_DECLARATIONS}
         ${SURFACE_VARIATION_GLSL}
         float lgHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
         float lgNoise(vec2 p) {
           vec2 i = floor(p); vec2 f = fract(p);
           vec2 u = f * f * (3.0 - 2.0 * f);
           return mix(mix(lgHash(i), lgHash(i + vec2(1.0, 0.0)), u.x),
                      mix(lgHash(i + vec2(0.0, 1.0)), lgHash(i + vec2(1.0, 1.0)), u.x), u.y);
         }`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
         float lgMacroNoise = svFbm2(vLagoWorldPos.xz * 0.048 + vec2(-1.7, 3.3));
         float lgCrack = 0.0;
         float lgTyre = 0.0;
         float lgSnow = 0.0;
         if (uSnowAmount > 0.01) {
           float sn1 = lgNoise(vLagoWorldPos.xz * vec2(0.05, 0.04));
           float sn2 = lgNoise(vLagoWorldPos.xz * vec2(0.3, 0.24) + vec2(6.2, 1.8));
           float sn3 = lgNoise(vLagoWorldPos.xz * 1.6 + vec2(2.4, 8.8));
           float snMask = sn1 * 0.55 + sn2 * 0.30 + sn3 * 0.15;
           lgSnow = smoothstep(1.04 - uSnowAmount * 1.18, 1.30 - uSnowAmount * 1.18, snMask);
           vec3 snowAlbedo = mix(vec3(0.66, 0.71, 0.78), vec3(0.83, 0.86, 0.90), sn3);
           diffuseColor.rgb = mix(diffuseColor.rgb, snowAlbedo, lgSnow * 0.97);
         }
         {
           float dryFade = 1.0 - lgSnow;
           float lgMid = svNoise2(vLagoWorldPos.xz * 0.16 + vec2(5.1, -2.9));
           vec3 lgTint = mix(vec3(0.97, 0.985, 1.015), vec3(1.02, 1.00, 0.97), lgMid);
           diffuseColor.rgb *= mix(vec3(1.0), lgTint * (1.0 + (lgMacroNoise - 0.5) * 0.105), dryFade);

           float camDist = length(cameraPosition - vLagoWorldPos);
           lgCrack = svRoadCracks(vLagoRoadCoord, camDist) * dryFade;
           float tL = svLaneTyrePair(vLagoRoadCoord.x, -${lagoLaneCenter}, 0.78, vLagoRoadCoord.y);
           float tR = svLaneTyrePair(vLagoRoadCoord.x,  ${lagoLaneCenter}, 0.78, vLagoRoadCoord.y);
           float scuff = svRoadScuffs(vLagoRoadCoord * vec2(1.0, 0.75)) * 0.5;
           lgTyre = clamp(max(tL, tR) * 0.82 + scuff, 0.0, 1.0) * dryFade;

           diffuseColor.rgb *= 1.0 - lgTyre * 0.115;
           diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.48, lgCrack * 0.46);
         }`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
         roughnessFactor = clamp(
           roughnessFactor - (lgMacroNoise - 0.5) * 0.11 - lgTyre * 0.07 + lgCrack * 0.06,
           0.08, 0.98
         );
         if (lgSnow > 0.01) {
           roughnessFactor = mix(roughnessFactor, 0.92, lgSnow);
         }
         float lgWet = max(uWetness, uRoadReflEnabled * 0.92) * (1.0 - lgSnow);
         float lgPuddle = 0.0;
         if (lgWet > 0.01) {
           float p1 = lgNoise(vLagoWorldPos.xz * vec2(0.09, 0.065));
           float p2 = lgNoise(vLagoWorldPos.xz * vec2(0.24, 0.19) + vec2(4.1, 8.7));
           lgPuddle = smoothstep(0.46, 0.68, p1 * 0.66 + p2 * 0.34) * lgWet;
           roughnessFactor = mix(roughnessFactor, 0.04, lgPuddle * 0.92);
           roughnessFactor *= mix(1.0, 0.60, lgWet * (1.0 - lgPuddle));
         }`
      )
      // Pre-tonemap injection so linear HDR mirror reflections go through ACES + sRGB
      .replace(
        '#include <opaque_fragment>',
        `#include <opaque_fragment>
         if (lgWet > 0.01) {
           vec3 lgView = normalize(cameraPosition - vLagoWorldPos);
           float fres = pow(1.0 - clamp(lgView.y, 0.0, 1.0), 2.5);
           vec3 envRefl = mix(uSkyZenith, uSkyHorizon, clamp(0.30 + fres * 0.90, 0.0, 1.0));
           vec3 reflCol = uRoadReflEnabled > 0.5
             ? sampleRoadPlanarRefl(vLagoWorldPos, lgPuddle, uRainTime)
             : envRefl * (1.30 - 0.46 * uIsNight);
           // Rich damp tarmac darkening so sharp puddle mirrors pop cleanly
           gl_FragColor.rgb = mix(gl_FragColor.rgb, gl_FragColor.rgb * (0.56 + 0.12 * uIsNight), lgWet * (0.65 - lgPuddle * 0.25));
           // Puddles: sharp mirror reflection scaled by Fresnel
           gl_FragColor.rgb = mix(gl_FragColor.rgb, reflCol, lgPuddle * (0.28 + 0.72 * fres));
           // Damp asphalt: softer vertically-streaked reflection
           gl_FragColor.rgb = mix(gl_FragColor.rgb, reflCol * 0.90, lgWet * (1.0 - lgPuddle) * (0.10 + 0.52 * fres));
         }`
      );
  };
  roadMat.customProgramCacheKey = () => 'lago-damp-tarmac-snow-planar-v6';
  disposables.push(roadMat);

  // 3. Build Curved Spline Road, Crisp Markings, W-Beam Guardrails & Lakefront Stone Balustrade
  const { roadGeo, markingsGeo, leftRailGeo, rightRailGeo, balustradeGeo } =
    buildSplineRoadGeometry();
  disposables.push(roadGeo, markingsGeo, leftRailGeo, rightRailGeo, balustradeGeo);

  const roadMesh = new THREE.Mesh(roadGeo, roadMat);
  roadMesh.receiveShadow = !isSoftwareGl;
  group.add(roadMesh);

  const markingsMat = new THREE.MeshStandardMaterial({
    color: '#eceff2',
    roughness: 0.58,
    metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const markingsMesh = new THREE.Mesh(markingsGeo, markingsMat);
  markingsMesh.receiveShadow = !isSoftwareGl;
  group.add(markingsMesh);
  disposables.push(markingsMat);

  const steelRailMat = new THREE.MeshStandardMaterial({
    color: '#b4bdc6',
    roughness: 0.34,
    metalness: 0.76,
    envMapIntensity: 1.1,
  });
  const leftRailMesh = new THREE.Mesh(leftRailGeo, steelRailMat);
  const rightRailMesh = new THREE.Mesh(rightRailGeo, steelRailMat);
  leftRailMesh.castShadow = !isSoftwareGl;
  rightRailMesh.castShadow = !isSoftwareGl;
  leftRailMesh.receiveShadow = !isSoftwareGl;
  rightRailMesh.receiveShadow = !isSoftwareGl;
  group.add(leftRailMesh, rightRailMesh);

  const stoneBalustradeMat = new THREE.MeshStandardMaterial({
    map: atlas.sidewalkMap,
    bumpMap: atlas.sidewalkBump,
    bumpScale: 0.025,
    color: '#b7b3a8',
    roughness: 0.84,
    metalness: 0.0,
  });
  patchWornLanePaint(markingsMat, {
    key: 'lago-markings',
    wearStrength: 0.30,
    baseSurfaceHex: '#34383e',
  });
  patchSurfaceWeathering(steelRailMat, {
    key: 'lago-guardrail',
    macroScale: 0.09,
    macroColorAmp: 0.07,
    macroRoughAmp: 0.11,
    groundDirtStrength: 0.16,
    groundDirtHeight: 0.70,
    useLocalGround: true,
    ledgeDirtStrength: 0.22,
    streakStrength: 0.06,
  });
  patchSurfaceWeathering(stoneBalustradeMat, {
    key: 'lago-balustrade',
    macroScale: 0.08,
    macroColorAmp: 0.10,
    macroRoughAmp: 0.12,
    groundDirtStrength: 0.24,
    groundDirtHeight: 0.75,
    useLocalGround: true,
    ledgeDirtStrength: 0.28,
    streakStrength: 0.10,
  });
  const balustradeMesh = new THREE.Mesh(balustradeGeo, stoneBalustradeMat);
  balustradeMesh.receiveShadow = !isSoftwareGl;
  group.add(balustradeMesh);
  disposables.push(steelRailMat, stoneBalustradeMat);

  // Instanced Guardrail Posts + Red/White Roadside Reflectors + Yellow-on-Black Chevron Curve Signs
  const samples = LAGO_TRACK.samples;
  const N = samples.length;
  const dummy = new THREE.Object3D();

  const postGeo = new THREE.BoxGeometry(0.11, 0.88, 0.11);
  const postMat = new THREE.MeshStandardMaterial({
    color: '#5a626c',
    roughness: 0.52,
    metalness: 0.68,
  });
  const reflGeo = new THREE.BoxGeometry(0.08, 0.12, 0.06);
  const reflRedMat = new THREE.MeshStandardMaterial({
    color: '#ef4444',
    emissive: '#dc2626',
    emissiveIntensity: 0.9,
    roughness: 0.2,
  });
  const reflWhiteMat = new THREE.MeshStandardMaterial({
    color: '#f8fafc',
    emissive: '#e2e8f0',
    emissiveIntensity: 0.65,
    roughness: 0.2,
  });

  const postInst = new THREE.InstancedMesh(postGeo, postMat, N * 2);
  const reflRedInst = new THREE.InstancedMesh(reflGeo, reflRedMat, Math.ceil(N / 3));
  const reflWhiteInst = new THREE.InstancedMesh(reflGeo, reflWhiteMat, Math.ceil(N / 3));
  let pi = 0;
  let rri = 0;
  let rwi = 0;
  for (let i = 0; i < N; i++) {
    const sp = samples[i];
    const yaw = Math.atan2(sp.tx, sp.tz);
    for (const side of [-1, 1] as const) {
      const lat = side * (LAGO_SPEC.barrierOffset + 0.11);
      dummy.position.set(sp.x + sp.lx * lat, sp.y + 0.41, sp.z + sp.lz * lat);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      postInst.setMatrixAt(pi++, dummy.matrix);
    }
    if (i % 3 === 0) {
      // Red reflectors along right guardrail, white along left guardrail (authentic European alpine standard!)
      dummy.position.set(
        sp.x - sp.lx * (LAGO_SPEC.barrierOffset - 0.02),
        sp.y + 0.82,
        sp.z - sp.lz * (LAGO_SPEC.barrierOffset - 0.02)
      );
      dummy.rotation.set(0, yaw, 0);
      dummy.updateMatrix();
      if (rri < reflRedInst.count) reflRedInst.setMatrixAt(rri++, dummy.matrix);

      dummy.position.set(
        sp.x + sp.lx * (LAGO_SPEC.barrierOffset - 0.02),
        sp.y + 0.82,
        sp.z + sp.lz * (LAGO_SPEC.barrierOffset - 0.02)
      );
      dummy.updateMatrix();
      if (rwi < reflWhiteInst.count) reflWhiteInst.setMatrixAt(rwi++, dummy.matrix);
    }
  }
  postInst.instanceMatrix.needsUpdate = true;
  reflRedInst.count = rri;
  reflRedInst.instanceMatrix.needsUpdate = true;
  reflWhiteInst.count = rwi;
  reflWhiteInst.instanceMatrix.needsUpdate = true;
  group.add(postInst, reflRedInst, reflWhiteInst);
  disposables.push(postGeo, postMat, reflGeo, reflRedMat, reflWhiteMat, postInst, reflRedInst, reflWhiteInst);

  // Iconic Yellow-on-Black Chevron Curve Warning Signs (< / >) placed on outer bends (matches maxres.jpg!)
  const chevLeftTex = createChevronSignTexture(false, aniso);
  const chevRightTex = createChevronSignTexture(true, aniso);
  const chevLeftMat = new THREE.MeshStandardMaterial({
    map: chevLeftTex,
    emissiveMap: chevLeftTex,
    emissive: '#ffffff',
    emissiveIntensity: 0.16,
    roughness: 0.34,
    metalness: 0.12,
  });
  const chevRightMat = new THREE.MeshStandardMaterial({
    map: chevRightTex,
    emissiveMap: chevRightTex,
    emissive: '#ffffff',
    emissiveIntensity: 0.16,
    roughness: 0.34,
    metalness: 0.12,
  });
  const chevPanelGeo = new THREE.BoxGeometry(0.76, 0.76, 0.05);
  const chevPostGeo = new THREE.CylinderGeometry(0.036, 0.04, 1.85, 6);

  const leftCurveSigns: Array<{ x: number; y: number; z: number; yaw: number }> = [];
  const rightCurveSigns: Array<{ x: number; y: number; z: number; yaw: number }> = [];
  for (let i = 0; i < N; i += 4) {
    const sp = samples[i];
    if (Math.abs(sp.curvature) < 0.0046) continue;
    // Curvature > 0 bends LEFT -> outer edge is driver-RIGHT (-L) -> sign points LEFT!
    // Curvature < 0 bends RIGHT -> outer edge is driver-LEFT (+L) -> sign points RIGHT!
    const bendsLeft = sp.curvature > 0;
    const outerLat = bendsLeft ? -(LAGO_SPEC.barrierOffset + 0.58) : LAGO_SPEC.barrierOffset + 0.58;
    const sx = sp.x + sp.lx * outerLat;
    const sz = sp.z + sp.lz * outerLat;
    // Face approaching (+s) drivers cleanly
    const yaw = Math.atan2(-sp.tx, -sp.tz);
    if (bendsLeft) {
      leftCurveSigns.push({ x: sx, y: sp.y, z: sz, yaw });
    } else {
      rightCurveSigns.push({ x: sx, y: sp.y, z: sz, yaw });
    }
  }

  const totalChevrons = leftCurveSigns.length + rightCurveSigns.length;
  const curveSignLightSources: SignLightSource[] = [];
  for (const sg of leftCurveSigns) {
    curveSignLightSources.push({
      x: sg.x,
      y: sg.y + 1.55,
      z: sg.z,
      color: '#ffd066',
      range: 18,
    });
  }
  for (const sg of rightCurveSigns) {
    curveSignLightSources.push({
      x: sg.x,
      y: sg.y + 1.55,
      z: sg.z,
      color: '#ffd066',
      range: 18,
    });
  }
  if (totalChevrons > 0) {
    const chevPostInst = new THREE.InstancedMesh(chevPostGeo, postMat, totalChevrons);
    let cpIdx = 0;
    if (leftCurveSigns.length > 0) {
      const inst = new THREE.InstancedMesh(chevPanelGeo, chevLeftMat, leftCurveSigns.length);
      leftCurveSigns.forEach((sg, idx) => {
        dummy.position.set(sg.x, sg.y + 1.52, sg.z);
        dummy.rotation.set(0, sg.yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        inst.setMatrixAt(idx, dummy.matrix);

        dummy.position.set(sg.x, sg.y + 0.9, sg.z);
        dummy.updateMatrix();
        chevPostInst.setMatrixAt(cpIdx++, dummy.matrix);
      });
      inst.instanceMatrix.needsUpdate = true;
      group.add(inst);
      disposables.push(inst);
    }
    if (rightCurveSigns.length > 0) {
      const inst = new THREE.InstancedMesh(chevPanelGeo, chevRightMat, rightCurveSigns.length);
      rightCurveSigns.forEach((sg, idx) => {
        dummy.position.set(sg.x, sg.y + 1.52, sg.z);
        dummy.rotation.set(0, sg.yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        inst.setMatrixAt(idx, dummy.matrix);

        dummy.position.set(sg.x, sg.y + 0.9, sg.z);
        dummy.updateMatrix();
        chevPostInst.setMatrixAt(cpIdx++, dummy.matrix);
      });
      inst.instanceMatrix.needsUpdate = true;
      group.add(inst);
      disposables.push(inst);
    }
    chevPostInst.instanceMatrix.needsUpdate = true;
    group.add(chevPostInst);
    disposables.push(chevPostInst);
  }
  disposables.push(chevLeftTex, chevRightTex, chevLeftMat, chevRightMat, chevPanelGeo, chevPostGeo);

  // 4. Sculpted Vertex-Colored Alpine Valley Terrain + Cliffs + Across-Lake Mountains
  const terrainGeo = buildSculptedAlpineTerrain();
  const terrainTex = atlas.parkGrassMap.clone();
  terrainTex.wrapS = THREE.RepeatWrapping;
  terrainTex.wrapT = THREE.RepeatWrapping;
  terrainTex.repeat.set(1, 1);
  terrainTex.anisotropy = aniso;
  terrainTex.needsUpdate = true;
  const terrainMat = new THREE.MeshStandardMaterial({
    map: terrainTex,
    vertexColors: true,
    roughness: 0.94,
    metalness: 0.0,
    envMapIntensity: 0.35,
  });
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = !isSoftwareGl;
  group.add(terrainMesh);
  disposables.push(terrainGeo, terrainTex, terrainMat);

  // 5. Shimmering Emerald Alpine Lake ("Lago di Sera") with Planar Reflections + Caustics + Waves
  const planarWater = createPlanarReflectiveWater(
    520,
    620,
    {
      sunDir: skyUniforms.uSunDir.value,
      sunColor: new THREE.Color('#ffe09e'),
      deepColor: new THREE.Color('#134650'),
      shallowColor: new THREE.Color('#276a6c'),
      skyColor: new THREE.Color('#9ab7c8'),
      fogColor: new THREE.Color('#c2d0da'),
      fogDensity: 0.00175,
    },
    isSoftwareGl
  );
  const waterUniforms = planarWater.uniforms as {
    uTime: { value: number };
    uSunDir: { value: THREE.Vector3 };
    uSunColor: { value: THREE.Color };
    uDeepColor: { value: THREE.Color };
    uShallowColor: { value: THREE.Color };
    uSkyColor: { value: THREE.Color };
    uFogColor: { value: THREE.Color };
    uFogDensity: { value: number };
    uPlanarReflectionStrength: { value: number };
    uCausticsStrength: { value: number };
  };
  const waterMesh = planarWater.mesh;
  waterMesh.position.set(LAGO_SPEC.lakeCenterX, LAGO_SPEC.waterLevelY, LAGO_SPEC.lakeCenterZ);
  group.add(waterMesh);
  disposables.push(planarWater);

  // Charming distant white sailboats floating on Lago di Sera (sculpted beveled hull!)
  const hullShape = new THREE.Shape();
  hullShape.moveTo(0, 1.75);
  hullShape.quadraticCurveTo(0.62, 0.75, 0.56, -1.25);
  hullShape.quadraticCurveTo(0.45, -1.62, 0, -1.65);
  hullShape.quadraticCurveTo(-0.45, -1.62, -0.56, -1.25);
  hullShape.quadraticCurveTo(-0.62, 0.75, 0, 1.75);
  const boatHullGeo = new THREE.ExtrudeGeometry(hullShape, {
    depth: 0.36,
    bevelEnabled: true,
    bevelThickness: 0.06,
    bevelSize: 0.05,
    bevelSegments: 2,
    curveSegments: 8,
  });
  boatHullGeo.rotateX(Math.PI / 2);
  boatHullGeo.translate(0, 0.24, 0);
  const boatSailGeo = new THREE.ConeGeometry(1.4, 4.6, 3);
  const boatWhiteMat = new THREE.MeshStandardMaterial({
    color: '#f3f5f8',
    roughness: 0.45,
    metalness: 0.05,
  });
  const boatPositions = [
    { x: 148, z: 215, yaw: 0.6 },
    { x: 215, z: 165, yaw: -1.1 },
    { x: 112, z: 120, yaw: 2.1 },
    { x: 185, z: 270, yaw: 0.2 },
    { x: 248, z: 105, yaw: -0.5 },
  ];
  const hullInst = new THREE.InstancedMesh(boatHullGeo, boatWhiteMat, boatPositions.length);
  const sailInst = new THREE.InstancedMesh(boatSailGeo, boatWhiteMat, boatPositions.length);
  boatPositions.forEach((bp, idx) => {
    dummy.position.set(bp.x, LAGO_SPEC.waterLevelY + 0.16, bp.z);
    dummy.rotation.set(0, bp.yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    hullInst.setMatrixAt(idx, dummy.matrix);

    dummy.position.set(bp.x, LAGO_SPEC.waterLevelY + 2.55, bp.z);
    dummy.scale.set(0.28, 1, 1);
    dummy.updateMatrix();
    sailInst.setMatrixAt(idx, dummy.matrix);
  });
  hullInst.instanceMatrix.needsUpdate = true;
  sailInst.instanceMatrix.needsUpdate = true;
  group.add(hullInst, sailInst);
  disposables.push(boatHullGeo, boatSailGeo, boatWhiteMat, hullInst, sailInst);

  // 6. Iconic Lakeside Corniche Architecture: Vintage Cast-Iron Streetlamps + Hexagonal Timber Gazebos (hq3.jpg!)
  const ironMat = new THREE.MeshStandardMaterial({
    color: '#22262b',
    roughness: 0.44,
    metalness: 0.72,
  });
  const warmLanternMat = new THREE.MeshStandardMaterial({
    color: '#fff4d6',
    emissive: '#ffae42',
    emissiveIntensity: 1.65,
    roughness: 0.2,
  });
  const gazeboRoofMat = new THREE.MeshStandardMaterial({
    color: '#2d3336',
    roughness: 0.78,
    metalness: 0.12,
  });
  const gazeboWoodMat = new THREE.MeshStandardMaterial({
    color: '#3c2e22',
    roughness: 0.82,
    metalness: 0.04,
  });
  patchSurfaceWeathering(gazeboRoofMat, {
    key: 'lago-gazebo-roof',
    macroScale: 0.12,
    macroColorAmp: 0.09,
    macroRoughAmp: 0.12,
    groundDirtStrength: 0.0,
    ledgeDirtStrength: 0.30,
  });
  patchSurfaceWeathering(gazeboWoodMat, {
    key: 'lago-gazebo-wood',
    macroScale: 0.10,
    macroColorAmp: 0.09,
    macroRoughAmp: 0.11,
    groundDirtStrength: 0.24,
    groundDirtHeight: 0.9,
    useLocalGround: true,
    ledgeDirtStrength: 0.26,
    streakStrength: 0.08,
  });

  const lampPostGeo = new THREE.CylinderGeometry(0.06, 0.11, 4.4, 8);
  const lampGlobeGeo = new THREE.CylinderGeometry(0.22, 0.15, 0.52, 6);
  const lampCapGeo = new THREE.ConeGeometry(0.28, 0.24, 6);

  const lakeLamps: Array<{ x: number; y: number; z: number }> = [];
  for (let i = 0; i < N; i += 7) {
    const sp = samples[i];
    if (!sp.lakeOnLeft) continue;
    const lat = LAGO_SPEC.barrierOffset + 0.62;
    lakeLamps.push({
      x: sp.x + sp.lx * lat,
      y: sp.y,
      z: sp.z + sp.lz * lat,
    });
  }
  if (lakeLamps.length > 0) {
    const lpInst = new THREE.InstancedMesh(lampPostGeo, ironMat, lakeLamps.length);
    const lgInst = new THREE.InstancedMesh(lampGlobeGeo, warmLanternMat, lakeLamps.length);
    const lcInst = new THREE.InstancedMesh(lampCapGeo, ironMat, lakeLamps.length);
    lakeLamps.forEach((lm, idx) => {
      dummy.position.set(lm.x, lm.y + 2.2, lm.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      lpInst.setMatrixAt(idx, dummy.matrix);

      dummy.position.set(lm.x, lm.y + 4.55, lm.z);
      dummy.updateMatrix();
      lgInst.setMatrixAt(idx, dummy.matrix);

      dummy.position.set(lm.x, lm.y + 4.92, lm.z);
      dummy.updateMatrix();
      lcInst.setMatrixAt(idx, dummy.matrix);
    });
    lpInst.instanceMatrix.needsUpdate = true;
    lgInst.instanceMatrix.needsUpdate = true;
    lcInst.instanceMatrix.needsUpdate = true;
    group.add(lpInst, lgInst, lcInst);
    disposables.push(lpInst, lgInst, lcInst);
  }

  // 2 Composite Hexagonal Lakeside Gazebos overhanging Lago di Sera (straight out of hq3.jpg!)
  const gazDeckGeo = new THREE.CylinderGeometry(4.1, 4.3, 0.45, 6);
  const gazPierGeo = new THREE.CylinderGeometry(3.5, 3.8, 3.6, 6);
  const gazPillarGeo = new THREE.CylinderGeometry(0.11, 0.13, 3.3, 6);
  const gazRoofGeo = new THREE.ConeGeometry(4.65, 2.15, 6);
  const gazLanternGeo = new THREE.CylinderGeometry(0.24, 0.18, 0.56, 6);
  for (const gz of LAGO_TRACK.gazebos) {
    const gg = new THREE.Group();
    gg.position.set(gz.x, gz.y, gz.z);
    gg.rotation.y = gz.yaw;

    const deck = new THREE.Mesh(gazDeckGeo, stoneBalustradeMat);
    deck.position.y = 0.05;
    const pier = new THREE.Mesh(gazPierGeo, stoneBalustradeMat);
    pier.position.y = -1.95;
    gg.add(deck, pier);

    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      const pil = new THREE.Mesh(gazPillarGeo, gazeboWoodMat);
      pil.position.set(Math.cos(a) * 3.55, 1.85, Math.sin(a) * 3.55);
      pil.castShadow = !isSoftwareGl;
      gg.add(pil);
    }

    const roof = new THREE.Mesh(gazRoofGeo, gazeboRoofMat);
    roof.position.y = 4.45;
    roof.castShadow = !isSoftwareGl;
    const lantern = new THREE.Mesh(gazLanternGeo, warmLanternMat);
    lantern.position.y = 3.15;
    gg.add(roof, lantern);

    group.add(gg);
  }

  // Distant lakeside alpine villas with selectively glowing warm windows reflected in water at night
  const villaWinTex = createNightWindowTextures(3, 2, 777, aniso);
  const villaWinMat = new THREE.MeshStandardMaterial({
    map: villaWinTex.map,
    emissiveMap: villaWinTex.emissiveMap,
    emissive: '#ffcf7d',
    emissiveIntensity: 0.0,
    roughness: 0.28,
    metalness: 0.15,
  });
  const villaWallMat = new THREE.MeshStandardMaterial({
    color: '#22262e',
    roughness: 0.88,
  });
  patchSurfaceWeathering(villaWallMat, {
    key: 'lago-villa-wall',
    macroScale: 0.06,
    macroColorAmp: 0.095,
    macroRoughAmp: 0.12,
    groundDirtStrength: 0.22,
    groundDirtHeight: 1.8,
    useLocalGround: true,
    ledgeDirtStrength: 0.28,
    streakStrength: 0.10,
  });
  const villaBodyGeo = new THREE.BoxGeometry(10, 7.2, 8);
  const villaRoofGeo = new THREE.ConeGeometry(8.2, 3.6, 4);
  const villaCoords = [
    { x: 245, z: 240, yaw: -0.7 },
    { x: 268, z: 185, yaw: -1.1 },
    { x: 258, z: 120, yaw: -1.4 },
    { x: 225, z: 300, yaw: -0.4 },
    { x: 180, z: 335, yaw: 0.2 },
    { x: 280, z: 55, yaw: -1.6 },
  ];
  for (const vc of villaCoords) {
    const vy = Math.max(LAGO_SPEC.waterLevelY + 2.0, sampleLagoTerrainHeight(vc.x, vc.z));
    const vg = new THREE.Group();
    vg.position.set(vc.x, vy, vc.z);
    vg.rotation.y = vc.yaw;
    const vb = new THREE.Mesh(villaBodyGeo, [
      villaWinMat,
      villaWinMat,
      villaWallMat,
      villaWallMat,
      villaWinMat,
      villaWinMat,
    ]);
    vb.position.y = 3.6;
    const vr = new THREE.Mesh(villaRoofGeo, gazeboRoofMat);
    vr.position.y = 8.9;
    vr.rotation.y = Math.PI / 4;
    vg.add(vb, vr);
    group.add(vg);
  }
  disposables.push(
    villaWinTex.map,
    villaWinTex.emissiveMap,
    villaWinMat,
    villaWallMat,
    villaBodyGeo,
    villaRoofGeo,
    ironMat,
    warmLanternMat,
    gazeboRoofMat,
    gazeboWoodMat,
    lampPostGeo,
    lampGlobeGeo,
    lampCapGeo,
    gazDeckGeo,
    gazPierGeo,
    gazPillarGeo,
    gazRoofGeo,
    gazLanternGeo
  );

  // 7. Lush Multi-Species Instanced Forest (Birch + Arching Oak/Beech + Alpine Pine + Boulders + Ferns!)
  const birchBarkTex = createBirchBarkTexture(aniso);
  const oakFoliageTex = createFoliageClusterTexture(
    ['#14251e', '#1d3629', '#2a4a36', '#3d5c3a', '#6d7038', '#a87c34'],
    aniso
  );
  const birchFoliageTex = createFoliageClusterTexture(
    ['#1c3529', '#2c4d34', '#40603c', '#5f743e', '#9a843c', '#c49a44'],
    aniso
  );
  const fernFoliageTex = createFoliageClusterTexture(
    ['#152a20', '#20402c', '#2f5438', '#46663e', '#6d7a3a'],
    aniso
  );

  const birchTrunkMat = new THREE.MeshStandardMaterial({
    map: birchBarkTex,
    roughness: 0.88,
    metalness: 0.0,
  });
  const oakTrunkMat = new THREE.MeshStandardMaterial({
    map: atlas.barkMap,
    color: '#6b5b4a',
    roughness: 0.94,
    metalness: 0.0,
  });
  const oakCanopyMat = new THREE.MeshStandardMaterial({
    map: oakFoliageTex,
    alphaTest: 0.42,
    side: THREE.DoubleSide,
    roughness: 0.84,
    metalness: 0.0,
  });
  const birchCanopyMat = new THREE.MeshStandardMaterial({
    map: birchFoliageTex,
    alphaTest: 0.42,
    side: THREE.DoubleSide,
    roughness: 0.80,
    metalness: 0.0,
  });
  const pineCanopyMat = new THREE.MeshStandardMaterial({
    color: '#253d28',
    roughness: 0.90,
    metalness: 0.0,
  });
  const boulderMat = new THREE.MeshStandardMaterial({
    map: atlas.stoneWallMap,
    bumpMap: atlas.stoneWallBump,
    bumpScale: 0.08,
    color: '#676b62',
    roughness: 0.94,
    metalness: 0.0,
    flatShading: true,
  });
  const fernMat = new THREE.MeshStandardMaterial({
    map: fernFoliageTex,
    alphaTest: 0.4,
    side: THREE.DoubleSide,
    roughness: 0.85,
    metalness: 0.0,
  });
  applyLeafShader(oakCanopyMat, 1.0, 0.055);
  applyLeafShader(birchCanopyMat, 1.15, 0.07);
  applyLeafShader(fernMat, 0.8, 0.045);
  applyLeafShader(pineCanopyMat, 0.35, 0.02);

  // Extra-deep trunk skirts extend 2.4m below base so ZERO trunks ever float on steep Alpine slopes!
  const oakTrunkGeo = new THREE.CylinderGeometry(0.28, 0.62, 13.8, 7);
  oakTrunkGeo.translate(0, 4.6, 0); // spans y = -2.3..+11.5
  const birchTrunkGeo = new THREE.CylinderGeometry(0.14, 0.28, 15.2, 7);
  birchTrunkGeo.translate(0, 5.2, 0); // spans y = -2.4..+12.8
  const oakCanopyGeo = createCrossedCanopyGeometry(5.6);
  const birchCanopyGeo = createCrossedCanopyGeometry(4.3);
  const pineCrownGeo = new THREE.ConeGeometry(3.4, 12.2, 7);
  // Sculpted angular granite crag geometry (displaced icosahedron with flatShading)
  const boulderGeo = new THREE.DodecahedronGeometry(1.65, 1);
  {
    const bPos = boulderGeo.getAttribute('position');
    for (let bi = 0; bi < bPos.count; bi++) {
      const bx = bPos.getX(bi);
      const by = bPos.getY(bi);
      const bz = bPos.getZ(bi);
      const crag = 0.82 + 0.34 * Math.sin(bx * 2.7 + bz * 1.9) * Math.cos(by * 2.3 - bx * 1.4);
      bPos.setXYZ(bi, bx * crag, by * (crag * 0.82), bz * crag);
    }
    boulderGeo.computeVertexNormals();
  }
  const fernGeo = createCrossedCanopyGeometry(1.6);

  disposables.push(
    birchBarkTex,
    oakFoliageTex,
    birchFoliageTex,
    fernFoliageTex,
    birchTrunkMat,
    oakTrunkMat,
    oakCanopyMat,
    birchCanopyMat,
    pineCanopyMat,
    boulderMat,
    fernMat,
    oakTrunkGeo,
    birchTrunkGeo,
    oakCanopyGeo,
    birchCanopyGeo,
    pineCrownGeo,
    boulderGeo,
    fernGeo
  );

  // Deterministic scatter around road corridor (respecting lake water & never blocking asphalt!)
  let fSeed = 424242;
  const frnd = () => {
    fSeed = (fSeed * 16807) % 2147483647;
    return (fSeed - 1) / 2147483646;
  };

  interface TreeSpot {
    x: number;
    y: number;
    z: number;
    sc: number;
    yaw: number;
    leanX: number;
    leanZ: number;
    tint: number;
  }
  const oakSpots: TreeSpot[] = [];
  const birchSpots: TreeSpot[] = [];
  const pineSpots: TreeSpot[] = [];
  const boulderSpots: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number }> = [];
  const fernSpots: Array<{ x: number; y: number; z: number; sc: number; yaw: number }> = [];

  for (let i = 0; i < N; i++) {
    const sp = samples[i];
    const isBosco = sp.zone === 'bosco' || sp.zone === 'ridge';

    // Roadside Oak & Birch canopy trees hugging Bosco Verde & right cliffs of Lago di Sera
    for (const side of [-1, 1] as const) {
      // Never put forest trees blocking the open lake view on lakefront driver-LEFT (+1)!
      if (sp.lakeOnLeft && side === 1) continue;

      if (i % 2 === 0 || (isBosco && frnd() < 0.72)) {
        const distOut = 6.9 + frnd() * (isBosco ? 18 : 22);
        const tx = sp.x + sp.lx * side * distOut;
        const tz = sp.z + sp.lz * side * distOut;
        const ty = sampleLagoTerrainHeight(tx, tz);
        if (ty < LAGO_SPEC.waterLevelY + 0.4) continue;

        const isBirch = frnd() < (isBosco ? 0.36 : 0.24);
        // Subtle inward canopy lean toward road on near trees -> lush overarching forest tunnel!
        const leanAmt = distOut < 11.5 ? 0.08 + frnd() * 0.06 : (frnd() - 0.5) * 0.06;
        const leanX = -sp.lx * side * leanAmt;
        const leanZ = -sp.lz * side * leanAmt;

        const spot: TreeSpot = {
          x: tx,
          y: ty - 0.35,
          z: tz,
          sc: 0.85 + frnd() * 0.58,
          yaw: frnd() * Math.PI * 2,
          leanX,
          leanZ,
          tint: frnd(),
        };
        if (isBirch) birchSpots.push(spot);
        else oakSpots.push(spot);
      }

      // Mossy granite cliff outcrops & lush undergrowth ferns firmly rooted behind guardrails!
      if (frnd() < (isBosco ? 0.58 : 0.44)) {
        const bDist = 6.6 + frnd() * 10.0;
        const bx = sp.x + sp.lx * side * bDist;
        const bz = sp.z + sp.lz * side * bDist;
        const by = sampleLagoTerrainHeight(bx, bz);
        if (by > LAGO_SPEC.waterLevelY + 0.5) {
          boulderSpots.push({
            x: bx,
            y: by - 0.85,
            z: bz,
            sx: 0.75 + frnd() * 1.35,
            sy: 0.55 + frnd() * 0.9,
            sz: 0.75 + frnd() * 1.35,
            yaw: frnd() * Math.PI * 2,
          });
        }
      }
      if (frnd() < 0.78) {
        const fDist = 5.8 + frnd() * 7.2;
        const fx = sp.x + sp.lx * side * fDist;
        const fz = sp.z + sp.lz * side * fDist;
        const fy = sampleLagoTerrainHeight(fx, fz);
        if (fy > LAGO_SPEC.waterLevelY + 0.45) {
          fernSpots.push({
            x: fx,
            y: fy + 0.08,
            z: fz,
            sc: 0.72 + frnd() * 0.68,
            yaw: frnd() * Math.PI * 2,
          });
        }
      }
    }

    // Upper-ridge alpine pines flanking the valley & across-lake slopes
    if (i % 3 === 0) {
      const side = sp.lakeOnLeft ? -1 : frnd() < 0.5 ? -1 : 1;
      const distOut = 28 + frnd() * 58;
      const px = sp.x + sp.lx * side * distOut;
      const pz = sp.z + sp.lz * side * distOut;
      const py = sampleLagoTerrainHeight(px, pz);
      if (py > LAGO_SPEC.waterLevelY + 3.0 && py < 62) {
        pineSpots.push({
          x: px,
          y: py - 0.5,
          z: pz,
          sc: 1.0 + frnd() * 0.85,
          yaw: frnd() * Math.PI * 2,
          leanX: 0,
          leanZ: 0,
          tint: frnd(),
        });
      }
    }
  }

  const tmpColor = new THREE.Color();

  // Mount Oak / Beech Instanced Forest (1 trunk mesh + 2 canopy cluster tiers -> 3 draw calls total!)
  if (oakSpots.length > 0) {
    const trunkInst = new THREE.InstancedMesh(oakTrunkGeo, oakTrunkMat, oakSpots.length);
    const canopyInst = new THREE.InstancedMesh(oakCanopyGeo, oakCanopyMat, oakSpots.length * 2);
    trunkInst.castShadow = !isSoftwareGl;
    canopyInst.castShadow = !isSoftwareGl;
    let ci = 0;
    oakSpots.forEach((t, idx) => {
      // Trunk base sits directly at t.y with -2.3m root skirt penetrating deep into hillside slope
      dummy.position.set(t.x, t.y, t.z);
      dummy.rotation.set(t.leanZ, t.yaw, -t.leanX);
      dummy.scale.set(t.sc, t.sc, t.sc);
      dummy.updateMatrix();
      trunkInst.setMatrixAt(idx, dummy.matrix);

      // Lower & upper overlapping organic foliage crowns arching over Bosco Verde corridor
      const topX = t.x + t.leanX * 9.0 * t.sc;
      const topZ = t.z + t.leanZ * 9.0 * t.sc;
      dummy.position.set(topX, t.y + 8.6 * t.sc, topZ);
      dummy.rotation.set(0, t.yaw, 0);
      dummy.scale.set(t.sc * 1.24, t.sc * 0.98, t.sc * 1.24);
      dummy.updateMatrix();
      canopyInst.setMatrixAt(ci, dummy.matrix);
      tmpColor.setHSL(0.33 + (t.tint - 0.5) * 0.06, 0.30, 0.34 + t.tint * 0.12);
      canopyInst.setColorAt(ci++, tmpColor);

      dummy.position.set(topX + t.leanX * 3.8, t.y + 11.6 * t.sc, topZ + t.leanZ * 3.8);
      dummy.rotation.set(0, t.yaw + 1.1, 0);
      dummy.scale.set(t.sc * 0.96, t.sc * 0.86, t.sc * 0.96);
      dummy.updateMatrix();
      canopyInst.setMatrixAt(ci, dummy.matrix);
      tmpColor.setHSL(0.31 + (t.tint - 0.5) * 0.06, 0.32, 0.40 + t.tint * 0.12);
      canopyInst.setColorAt(ci++, tmpColor);
    });
    trunkInst.instanceMatrix.needsUpdate = true;
    canopyInst.instanceMatrix.needsUpdate = true;
    if (canopyInst.instanceColor) canopyInst.instanceColor.needsUpdate = true;
    group.add(trunkInst, canopyInst);
    disposables.push(trunkInst, canopyInst);
  }

  // Mount White European Birch Instanced Forest (2 draw calls total!)
  if (birchSpots.length > 0) {
    const trunkInst = new THREE.InstancedMesh(birchTrunkGeo, birchTrunkMat, birchSpots.length);
    const canopyInst = new THREE.InstancedMesh(birchCanopyGeo, birchCanopyMat, birchSpots.length * 2);
    trunkInst.castShadow = !isSoftwareGl;
    let ci = 0;
    birchSpots.forEach((t, idx) => {
      dummy.position.set(t.x, t.y, t.z);
      dummy.rotation.set(t.leanZ, t.yaw, -t.leanX);
      dummy.scale.set(t.sc, t.sc, t.sc);
      dummy.updateMatrix();
      trunkInst.setMatrixAt(idx, dummy.matrix);

      const topX = t.x + t.leanX * 10.0 * t.sc;
      const topZ = t.z + t.leanZ * 10.0 * t.sc;
      dummy.position.set(topX, t.y + 9.2 * t.sc, topZ);
      dummy.rotation.set(0, t.yaw, 0);
      dummy.scale.set(t.sc * 1.14, t.sc * 1.06, t.sc * 1.14);
      dummy.updateMatrix();
      canopyInst.setMatrixAt(ci, dummy.matrix);
      tmpColor.setHSL(0.29 + (t.tint - 0.5) * 0.05, 0.34, 0.40 + t.tint * 0.12);
      canopyInst.setColorAt(ci++, tmpColor);

      dummy.position.set(topX, t.y + 12.2 * t.sc, topZ);
      dummy.rotation.set(0, t.yaw + 0.9, 0);
      dummy.scale.set(t.sc * 0.86, t.sc * 0.9, t.sc * 0.86);
      dummy.updateMatrix();
      canopyInst.setMatrixAt(ci, dummy.matrix);
      tmpColor.setHSL(0.26 + (t.tint - 0.5) * 0.05, 0.36, 0.46 + t.tint * 0.11);
      canopyInst.setColorAt(ci++, tmpColor);
    });
    trunkInst.instanceMatrix.needsUpdate = true;
    canopyInst.instanceMatrix.needsUpdate = true;
    if (canopyInst.instanceColor) canopyInst.instanceColor.needsUpdate = true;
    group.add(trunkInst, canopyInst);
    disposables.push(trunkInst, canopyInst);
  }

  // Mount Upper-Ridge Alpine Pines (1 draw call!)
  if (pineSpots.length > 0) {
    const pineInst = new THREE.InstancedMesh(pineCrownGeo, pineCanopyMat, pineSpots.length);
    pineSpots.forEach((p, idx) => {
      dummy.position.set(p.x, p.y + 5.5 * p.sc, p.z);
      dummy.rotation.set(0, p.yaw, 0);
      dummy.scale.set(p.sc, p.sc, p.sc);
      dummy.updateMatrix();
      pineInst.setMatrixAt(idx, dummy.matrix);
      tmpColor.setHSL(0.38 + (p.tint - 0.5) * 0.04, 0.26, 0.18 + p.tint * 0.08);
      pineInst.setColorAt(idx, tmpColor);
    });
    pineInst.instanceMatrix.needsUpdate = true;
    if (pineInst.instanceColor) pineInst.instanceColor.needsUpdate = true;
    group.add(pineInst);
    disposables.push(pineInst);
  }

  // Mount Mossy Cliff Boulders & Roadside Undergrowth Ferns (2 draw calls total!)
  if (boulderSpots.length > 0) {
    const bInst = new THREE.InstancedMesh(boulderGeo, boulderMat, boulderSpots.length);
    boulderSpots.forEach((b, idx) => {
      dummy.position.set(b.x, b.y, b.z);
      dummy.rotation.set(b.yaw * 0.3, b.yaw, b.yaw * 0.2);
      dummy.scale.set(b.sx, b.sy, b.sz);
      dummy.updateMatrix();
      bInst.setMatrixAt(idx, dummy.matrix);
      const v = 0.72 + ((idx * 19) % 28) / 100;
      tmpColor.setRGB(v * 0.92, v * 0.98, v * 0.88);
      bInst.setColorAt(idx, tmpColor);
    });
    bInst.instanceMatrix.needsUpdate = true;
    if (bInst.instanceColor) bInst.instanceColor.needsUpdate = true;
    group.add(bInst);
    disposables.push(bInst);
  }

  if (fernSpots.length > 0) {
    const fInst = new THREE.InstancedMesh(fernGeo, fernMat, fernSpots.length);
    fernSpots.forEach((f, idx) => {
      dummy.position.set(f.x, f.y, f.z);
      dummy.rotation.set(0, f.yaw, 0);
      dummy.scale.set(f.sc, f.sc * 0.75, f.sc);
      dummy.updateMatrix();
      fInst.setMatrixAt(idx, dummy.matrix);
      tmpColor.setHSL(0.33 + ((idx * 13) % 10) * 0.006, 0.32, 0.32 + ((idx * 7) % 15) * 0.008);
      fInst.setColorAt(idx, tmpColor);
    });
    fInst.instanceMatrix.needsUpdate = true;
    if (fInst.instanceColor) fInst.instanceColor.needsUpdate = true;
    group.add(fInst);
    disposables.push(fInst);
  }

  // 8. Volumetric Golden-Hour Forest God-Ray Sunbeams streaming through Bosco Verde canopy (matches hq1.jpg!)
  const godRayTex = createGodRayTexture();
  const godRayMat = new THREE.MeshBasicMaterial({
    map: godRayTex,
    color: '#ffe6ad',
    transparent: true,
    opacity: 0.14,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  const godRayGeo = new THREE.PlaneGeometry(11, 28);
  const godRayGroup = new THREE.Group();
  for (let i = 10; i < N; i += 14) {
    const sp = samples[i];
    if (sp.zone !== 'bosco') continue;
    const shaft = new THREE.Mesh(godRayGeo, godRayMat);
    shaft.position.set(sp.x - sp.lx * 0.6, sp.y + 8.5, sp.z - sp.lz * 0.6);
    shaft.rotation.set(0.24, Math.atan2(sp.tx, sp.tz) + 0.28, 0.32);
    godRayGroup.add(shaft);
  }
  group.add(godRayGroup);
  disposables.push(godRayTex, godRayMat, godRayGeo);

  // 9. Contact Shadows + Subtle Damp-Asphalt Dual-Taillight Red Reflection!
  const tailGlowTex = createTaillightBounceTexture();
  disposables.push(tailGlowTex);

  const makeContactShadow = (withTailGlow: boolean) => {
    const g = new THREE.Group();
    const sGeo = new THREE.PlaneGeometry(3.4, 6.2);
    sGeo.rotateX(-Math.PI / 2);
    const sMat = new THREE.MeshBasicMaterial({
      map: textures.contactShadow,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const m = new THREE.Mesh(sGeo, sMat);
    m.position.y = 0.042;
    g.add(m);
    disposables.push(sGeo, sMat);

    let tailMat: THREE.MeshBasicMaterial | null = null;
    if (withTailGlow) {
      const tGeo = new THREE.PlaneGeometry(2.65, 2.85);
      tGeo.rotateX(-Math.PI / 2);
      tailMat = new THREE.MeshBasicMaterial({
        map: tailGlowTex,
        color: '#ff2c1c',
        transparent: true,
        opacity: 0.08,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      });
      const tm = new THREE.Mesh(tGeo, tailMat);
      // Hugged directly beneath the rear diffuser/taillights on damp tarmac (-Z in car frame!)
      tm.position.set(0, 0.048, -2.42);
      g.add(tm);
      disposables.push(tGeo, tailMat);
    }

    group.add(g);
    return { g, m, sMat, tailMat };
  };

  const primaryShadow = makeContactShadow(true);

  // Per-tire contact patches: dark flattened footprint under each tire so the
  // car stays anchored now that the whole-car blob is only contact AO (0.45).
  const wheelPatchGeo = new THREE.PlaneGeometry(0.66, 1.04);
  wheelPatchGeo.rotateX(-Math.PI / 2);
  const wheelPatchMat = new THREE.MeshBasicMaterial({
    map: textures.wheelShadow,
    transparent: true,
    opacity: 0.58,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
  });
  const wheelPatchMeshes: THREE.Mesh[] = [];
  for (let i = 0; i < 4; i++) {
    const wm = new THREE.Mesh(wheelPatchGeo, wheelPatchMat);
    wm.position.y = 0.052;
    wm.visible = false;
    primaryShadow.g.add(wm);
    wheelPatchMeshes.push(wm);
  }
  disposables.push(wheelPatchGeo, wheelPatchMat);
  const secondShadow = makeContactShadow(false);
  secondShadow.g.visible = false;
  const extraShadows = [
    makeContactShadow(false),
    makeContactShadow(false),
    makeContactShadow(false),
    makeContactShadow(false),
  ];
  for (const s of extraShadows) s.g.visible = false;

  // 10. Golden-Hour 3-Point Alpine Lighting Rig + 2 Recycled Warm Lakeside Lamp PointLights
  const keyLightOffset = new THREE.Vector3(-24, 15, 48);
  const keyLight = new THREE.DirectionalLight('#ffe4b5', 3.0);
  keyLight.position.set(
    LAGO_SPEC.spawnX + keyLightOffset.x,
    LAGO_SPEC.spawnY + keyLightOffset.y,
    LAGO_SPEC.spawnZ + keyLightOffset.z
  );
  keyLight.target.position.set(LAGO_SPEC.spawnX, LAGO_SPEC.spawnY + 0.5, LAGO_SPEC.spawnZ);
  keyLight.castShadow = !isSoftwareGl;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.near = 6;
  keyLight.shadow.camera.far = 140;
  // +-22 m (~2.1 cm/texel at 2048), covers the car plus near trees/guardrails.
  keyLight.shadow.camera.left = -22;
  keyLight.shadow.camera.right = 22;
  keyLight.shadow.camera.top = 22;
  keyLight.shadow.camera.bottom = -22;
  keyLight.shadow.bias = -0.00028;
  keyLight.shadow.normalBias = 0.016;
  keyLight.shadow.radius = 1.65;
  scene.add(keyLight);
  scene.add(keyLight.target);

  const hemiLight = new THREE.HemisphereLight('#8494a8', '#3b4931', 0.70);
  scene.add(hemiLight);

  const rimLight = new THREE.DirectionalLight('#c8def6', 0.20);
  rimLight.position.set(34, 22, -32);
  scene.add(rimLight);

  // 2 moving warm vintage lakeside PointLights (ALWAYS visible=true -> ZERO shader recompile freeze!)
  const lakePointLights: THREE.PointLight[] = [];
  for (let i = 0; i < 2; i++) {
    const pl = new THREE.PointLight('#ffb85c', 0, 32, 1.6);
    pl.position.set(LAGO_SPEC.spawnX, LAGO_SPEC.spawnY + 4.5, LAGO_SPEC.spawnZ + i * 28);
    scene.add(pl);
    lakePointLights.push(pl);
  }
  // 8 real PointLights recycled onto the nearest 8 curve chevron signs each frame
  const signPointLights = createSignLightPool(scene, 8, 18, 1.8);

  let blobBaseOpacity = 0.45;
  let currentNight = false;
  let currentWeather: WeatherId = 'clear';
  let lastRenderer: THREE.WebGLRenderer | null = null;
  // Rain env/exposure: grey sky reflects and lights far less than clear day.
  const envBase = () =>
    currentNight
      ? currentWeather === 'snow'
        ? 0.72
        : 0.60
      : currentWeather === 'rain'
        ? 1.15
        : currentWeather === 'snow'
          ? 1.40
          : 1.85;
  const exposureFor = () =>
    currentNight
      ? currentWeather === 'snow'
        ? 1.0
        : 0.92
      : currentWeather === 'rain'
        ? 0.94
        : currentWeather === 'snow'
          ? 0.98
          : 1.07; // blue-hour dusk, still readable
  let lastSnapX = Number.NaN;
  let lastSnapZ = Number.NaN;
  let skyElapsed = 0;

  // Animated transitions: persistent background/fog objects (mutated in
  // place, never replaced) + every value updateAtmosphere writes is
  // registered with the blender below.
  const bgColor = new THREE.Color('#c2d0da');
  const fogObj = new THREE.FogExp2('#c2d0da', 0.00165);
  const atmosphere = new AtmosphereBlender();
  let displayedExposure = 1.07;
  let displayedEnvBase = 1.05;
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
  atmosphere.registerNumber(() => fogObj.density, (v) => { fogObj.density = v; });
  for (const c of [
    skyUniforms.uZenith.value, skyUniforms.uMidSky.value, skyUniforms.uHorizon.value,
    skyUniforms.uGround.value, skyUniforms.uCloudLit.value, skyUniforms.uCloudShade.value,
    skyUniforms.uSunColor.value, roadUniforms.uSkyHorizon.value,
    roadUniforms.uSkyZenith.value, waterUniforms.uDeepColor.value,
    waterUniforms.uShallowColor.value, waterUniforms.uSkyColor.value,
    waterUniforms.uSunColor.value, waterUniforms.uFogColor.value,
    leafUniforms.uLeafSunColor.value, roadMat.color,
    keyLight.color, hemiLight.color, hemiLight.groundColor, rimLight.color,
  ]) atmosphere.registerColor(c);
  const regNum = (get: () => number, set: (v: number) => void) =>
    atmosphere.registerNumber(get, set);
  regNum(() => skyUniforms.uSunStrength.value, (v) => { skyUniforms.uSunStrength.value = v; });
  regNum(() => skyUniforms.uCloudCoverage.value, (v) => { skyUniforms.uCloudCoverage.value = v; });
  regNum(() => skyUniforms.uStarStrength.value, (v) => { skyUniforms.uStarStrength.value = v; });
  regNum(() => roadUniforms.uWetness.value, (v) => { roadUniforms.uWetness.value = v; });
  regNum(() => roadUniforms.uIsNight.value, (v) => { roadUniforms.uIsNight.value = v; });
  regNum(() => roadMat.envMapIntensity, (v) => { roadMat.envMapIntensity = v; });
  regNum(() => roadMat.roughness, (v) => { roadMat.roughness = v; });
  regNum(() => waterUniforms.uFogDensity.value, (v) => { waterUniforms.uFogDensity.value = v; });
  regNum(() => keyLight.intensity, (v) => { keyLight.intensity = v; });
  regNum(() => hemiLight.intensity, (v) => { hemiLight.intensity = v; });
  regNum(() => rimLight.intensity, (v) => { rimLight.intensity = v; });
  regNum(() => warmLanternMat.emissiveIntensity, (v) => { warmLanternMat.emissiveIntensity = v; });
  regNum(() => chevLeftMat.emissiveIntensity, (v) => { chevLeftMat.emissiveIntensity = v; });
  regNum(() => chevRightMat.emissiveIntensity, (v) => { chevRightMat.emissiveIntensity = v; });
  regNum(() => villaWinMat.emissiveIntensity, (v) => { villaWinMat.emissiveIntensity = v; });
  regNum(() => reflRedMat.emissiveIntensity, (v) => { reflRedMat.emissiveIntensity = v; });
  regNum(() => reflWhiteMat.emissiveIntensity, (v) => { reflWhiteMat.emissiveIntensity = v; });
  regNum(() => leafUniforms.uLeafStrength.value, (v) => { leafUniforms.uLeafStrength.value = v; });
  regNum(() => wheelPatchMat.opacity, (v) => { wheelPatchMat.opacity = v; });
  regNum(() => godRayMat.opacity, (v) => { godRayMat.opacity = v; });
  regNum(() => blobBaseOpacity, (v) => { blobBaseOpacity = v; });
  regNum(() => primaryShadow.sMat.opacity, (v) => { primaryShadow.sMat.opacity = v; });
  if (primaryShadow.tailMat) {
    const tailMat = primaryShadow.tailMat;
    regNum(() => tailMat.opacity, (v) => { tailMat.opacity = v; });
  }
  for (const pl of lakePointLights) {
    regNum(() => pl.intensity, (v) => { pl.intensity = v; });
  }
  regNum(() => displayedExposure, setDisplayedExposure);
  regNum(() => displayedEnvBase, setDisplayedEnvBase);
  atmosphere.registerTwilightWarm(skyUniforms.uSunColor.value, { r: 1, g: 0.3, b: 0.06 }, 0.45);
  atmosphere.registerTwilightWarm(keyLight.color, { r: 1, g: 0.34, b: 0.08 }, 0.4);
  let atmosphereReady = false;
  let transitionWarm = false;
  // Full instant apply (atmosphere + env base + exposure). The blender
  // wraps this; first call at boot is instant.
  const applyAtmosphereInstant = () => {
    updateAtmosphere();
    setDisplayedEnvBase(envBase());
    setDisplayedExposure(exposureFor());
  };
  const beginAtmosphereTransition = (warm: boolean) => {
    transitionWarm = warm;
    atmosphere.begin(applyAtmosphereInstant, ATMOSPHERE_TRANSITION_SEC, {
      twilightWarm: warm,
    });
  };

  const updateAtmosphere = () => {
    const isRain = currentWeather === 'rain';
    const isSnow = currentWeather === 'snow';
    // Clear day reads dry (0.16); full wet mirror is reserved for rain,
    // damp sheen at night; snow cover replaces the wet look entirely.
    roadUniforms.uWetness.value = isSnow ? 0.10 : isRain ? 1.0 : currentNight ? 0.68 : 0.34;
    roadMat.envMapIntensity = isSnow ? 0.32 : isRain ? 0.95 : currentNight ? 0.70 : 0.68;
    roadMat.color.set(isSnow ? (currentNight ? '#a7b4c0' : '#e2e8ec') : '#9ca2a8');
    roadUniforms.uIsNight.value = currentNight ? 1.0 : 0.0;

    if (currentNight) {
      skyUniforms.uZenith.value.set(isSnow ? '#0a1220' : isRain ? '#04070d' : '#060c19');
      skyUniforms.uMidSky.value.set(isSnow ? '#16233a' : isRain ? '#090e18' : '#0c182c');
      skyUniforms.uHorizon.value.set(isSnow ? '#2e425c' : isRain ? '#121824' : '#18253a');
      skyUniforms.uGround.value.set(isSnow ? '#232f3c' : '#05070b');
      skyUniforms.uCloudLit.value.set(isSnow ? '#354c68' : '#1f2a3c');
      skyUniforms.uCloudShade.value.set(isSnow ? '#101a29' : '#0b1019');
      skyUniforms.uSunColor.value.set('#5b76a0');
      skyUniforms.uSunStrength.value = 0.0;
      skyUniforms.uStarStrength.value = isRain || isSnow ? 0.0 : 0.92;
      skyUniforms.uCloudCoverage.value = isSnow ? 0.95 : isRain ? 0.86 : 0.36;

      roadUniforms.uSkyHorizon.value.set('#22324c');
      roadUniforms.uSkyZenith.value.set('#0a101d');
      waterUniforms.uDeepColor.value.set('#071720');
      waterUniforms.uShallowColor.value.set('#0f2830');
      waterUniforms.uSkyColor.value.set('#1c2a40');
      waterUniforms.uSunColor.value.set('#334766');
      waterUniforms.uFogColor.value.set(isSnow ? '#16222f' : '#0b111c');
      waterUniforms.uFogDensity.value = isSnow ? 0.0042 : isRain ? 0.0046 : 0.0028;

      bgColor.set(isSnow ? '#131e2b' : '#0a101b');
      fogObj.color.set(isSnow ? '#16222f' : '#0b111c');
      fogObj.density = isSnow ? 0.0042 : isRain ? 0.0046 : 0.0028;
      scene.background = bgColor;
      scene.fog = fogObj;

      keyLight.color.set('#6482b8');
      keyLight.intensity = isSnow ? 0.42 : isRain ? 0.34 : 0.48;
      hemiLight.color.set(isSnow ? '#33496e' : '#1c2c4a');
      hemiLight.groundColor.set(isSnow ? '#333e49' : '#080b10');
      hemiLight.intensity = isSnow ? 0.44 : isRain ? 0.24 : 0.32;
      rimLight.color.set('#7d94bd');
      rimLight.intensity = 0.16;

      warmLanternMat.emissiveIntensity = 4.2;
      chevLeftMat.emissiveIntensity = 1.28;
      chevRightMat.emissiveIntensity = 1.28;
      villaWinMat.emissiveIntensity = 2.3;
      reflRedMat.emissiveIntensity = 2.4;
      reflWhiteMat.emissiveIntensity = 2.0;
      leafUniforms.uLeafStrength.value = 0.0;
      wheelPatchMat.opacity = 0.50;
      godRayMat.opacity = 0;
      for (const pl of lakePointLights) pl.intensity = isSoftwareGl ? 0 : 18.0;
      blobBaseOpacity = 0.76;
      if (primaryShadow.tailMat) primaryShadow.tailMat.opacity = 0.72;
    } else if (isSnow) {
      // Pale snow day over the lake: white-grey deck, cold diffuse
      // light, lanterns on, fog closing over the water.
      skyUniforms.uZenith.value.set('#6d7f8f');
      skyUniforms.uMidSky.value.set('#9db0bd');
      skyUniforms.uHorizon.value.set('#dde5e8');
      skyUniforms.uGround.value.set('#c3ced4');
      skyUniforms.uCloudLit.value.set('#edf0f2');
      skyUniforms.uCloudShade.value.set('#7f90a0');
      skyUniforms.uSunColor.value.set('#dfe9f2');
      skyUniforms.uSunStrength.value = 0.04;
      skyUniforms.uStarStrength.value = 0.0;
      skyUniforms.uCloudCoverage.value = 0.97;

      roadUniforms.uSkyHorizon.value.set('#dde5e8');
      roadUniforms.uSkyZenith.value.set('#71808f');
      waterUniforms.uDeepColor.value.set('#22383f');
      waterUniforms.uShallowColor.value.set('#3d5a5e');
      waterUniforms.uSkyColor.value.set('#aebbc2');
      waterUniforms.uSunColor.value.set('#c3d2dc');
      waterUniforms.uFogColor.value.set('#c0cad1');
      waterUniforms.uFogDensity.value = 0.0040;

      bgColor.set('#c0cad1');
      fogObj.color.set('#c0cad1');
      fogObj.density = 0.0040;
      scene.background = bgColor;
      scene.fog = fogObj;

      keyLight.color.set('#d9e6f2');
      keyLight.intensity = 1.30;
      hemiLight.color.set('#b4c6d4');
      hemiLight.groundColor.set('#e2e8ec');
      hemiLight.intensity = 0.90;
      rimLight.color.set('#c2d4e2');
      rimLight.intensity = 0.14;

      warmLanternMat.emissiveIntensity = 2.6;
      leafUniforms.uLeafStrength.value = 0.04;
      wheelPatchMat.opacity = 0.52;
      godRayMat.opacity = 0;
      for (const pl of lakePointLights) pl.intensity = isSoftwareGl ? 0 : 5.0;
      blobBaseOpacity = 0.72;
      if (primaryShadow.tailMat) primaryShadow.tailMat.opacity = 0.50;
    } else if (isRain) {
      skyUniforms.uZenith.value.set('#3d4a58');
      skyUniforms.uMidSky.value.set('#5f6c79');
      skyUniforms.uHorizon.value.set('#939ea9');
      skyUniforms.uGround.value.set('#38403c');
      skyUniforms.uCloudLit.value.set('#9fa9b3');
      skyUniforms.uCloudShade.value.set('#49535e');
      skyUniforms.uSunColor.value.set('#c8d6e6');
      skyUniforms.uSunStrength.value = 0.05;
      skyUniforms.uStarStrength.value = 0.0;
      skyUniforms.uCloudCoverage.value = 0.96;

      roadUniforms.uSkyHorizon.value.set('#a0acb6');
      roadUniforms.uSkyZenith.value.set('#4e5c68');
      waterUniforms.uDeepColor.value.set('#183c44');
      waterUniforms.uShallowColor.value.set('#2c595c');
      waterUniforms.uSkyColor.value.set('#8f9ca6');
      waterUniforms.uSunColor.value.set('#b8c4ce');
      waterUniforms.uFogColor.value.set('#8b98a3');
      waterUniforms.uFogDensity.value = 0.0042;

      bgColor.set('#8b98a3');
      fogObj.color.set('#8b98a3');
      fogObj.density = 0.0042;
      scene.background = bgColor;
      scene.fog = fogObj;

      keyLight.color.set('#c8d6e6');
      keyLight.intensity = 1.15;
      hemiLight.color.set('#788a9e');
      hemiLight.groundColor.set('#394338');
      hemiLight.intensity = 0.62;
      rimLight.color.set('#aebfd2');
      rimLight.intensity = 0.15;

      warmLanternMat.emissiveIntensity = 2.0;
      leafUniforms.uLeafStrength.value = 0.06;
      wheelPatchMat.opacity = 0.62;
      godRayMat.opacity = 0;
      for (const pl of lakePointLights) pl.intensity = 0;
      blobBaseOpacity = 0.74;
      if (primaryShadow.tailMat) primaryShadow.tailMat.opacity = 0.56;
    } else {
      // Blue-hour dusk forest (Hugo's Shorts reference): overcast cyan-grey
      // sky, diffuse cold light, no hard sun; warm lanterns/lights carry
      // the amber side. Day stays readable and transitions to Night/Rain
      // through the same blender values.
      skyUniforms.uZenith.value.set('#2c4f66');
      skyUniforms.uMidSky.value.set('#5f8496');
      skyUniforms.uHorizon.value.set('#c3d6d8');
      skyUniforms.uGround.value.set('#22302c');
      skyUniforms.uCloudLit.value.set('#cfdde0');
      skyUniforms.uCloudShade.value.set('#465e6a');
      skyUniforms.uSunColor.value.set('#ffd9a8');
      skyUniforms.uSunStrength.value = 0.45;
      skyUniforms.uStarStrength.value = 0.0;
      skyUniforms.uCloudCoverage.value = 0.64;

      roadUniforms.uSkyHorizon.value.set('#c3d6d8');
      roadUniforms.uSkyZenith.value.set('#33504e');
      waterUniforms.uDeepColor.value.set('#0e323c');
      waterUniforms.uShallowColor.value.set('#1d4f52');
      waterUniforms.uSkyColor.value.set('#7d9aa8');
      waterUniforms.uSunColor.value.set('#e8c898');
      waterUniforms.uFogColor.value.set('#93aeb6');
      waterUniforms.uFogDensity.value = 0.00215;

      bgColor.set('#93aeb6');
      fogObj.color.set('#93aeb6');
      fogObj.density = 0.00215; // aerial perspective, blue-grey distance
      scene.background = bgColor;
      scene.fog = fogObj;

      // Diffuse cold key (overcast dusk): soft shadows, no hard sun disc
      // glare; hemi sky fill carries the blue-grey ambient.
      keyLight.color.set('#cfe0ea');
      keyLight.intensity = 2.35;
      hemiLight.color.set('#7d99ac');
      hemiLight.groundColor.set('#26332a');
      hemiLight.intensity = 0.88;
      rimLight.color.set('#a8c8d8');
      rimLight.intensity = 0.24;

      warmLanternMat.emissiveIntensity = 2.6; // amber lanterns already on at dusk
      chevLeftMat.emissiveIntensity = 0.16;
      chevRightMat.emissiveIntensity = 0.16;
      villaWinMat.emissiveIntensity = 0.0;
      reflRedMat.emissiveIntensity = 0.9;
      reflWhiteMat.emissiveIntensity = 0.65;
      leafUniforms.uLeafStrength.value = 0.16;
      wheelPatchMat.opacity = 0.72;
      godRayMat.opacity = 0.04;
      for (const pl of lakePointLights) pl.intensity = isSoftwareGl ? 0 : 7.0;
      blobBaseOpacity = 0.80;
      if (primaryShadow.tailMat) primaryShadow.tailMat.opacity = 0.08;
    }
  };

  updateAtmosphere();

  let contactAoEnabled = true;
  let terrainRealisticPatched = false;
  const updateSingleShadow = (
    sh: ReturnType<typeof makeContactShadow>,
    visible: boolean,
    x: number,
    z: number,
    scaleZ: number,
    liftRatio: number,
    yawRad: number
  ) => {
    sh.g.visible = visible;
    if (!visible) return;
    const roadY = queryLagoRoad(x, z).roadY;
    sh.g.position.set(x, roadY, z);
    sh.g.rotation.y = yawRad;
    sh.m.scale.set(1, 1, Math.max(0.65, scaleZ));
    sh.sMat.opacity = contactAoEnabled
      ? Math.max(0.12, blobBaseOpacity * (1 - liftRatio * 0.7))
      : 0;
  };

  return {
    group,
    applyTheme: (theme: StudioTheme, targetScene: THREE.Scene, renderer: THREE.WebGLRenderer) => {
      const wasNight = currentNight;
      currentNight = theme.id !== 'daylight';
      lastRenderer = renderer;
      void targetScene;
      if (!atmosphereReady) {
        atmosphereReady = true;
        applyAtmosphereInstant();
        return;
      }
      const warm = wasNight !== currentNight || (atmosphere.active && transitionWarm);
      beginAtmosphereTransition(warm);
    },
    atmosphereActive: () => atmosphere.active,
    setEnvironmentQualityFactor: (factor: number) => {
      envQualityFactor = factor;
      scene.environmentIntensity = displayedEnvBase * factor;
    },
    // Controller multiplies this base by the quality factor instead of
    // overwriting it with the Grid theme intensity (was 1.05 -> 1.72, +64%).
    environmentIntensityBase: (theme: StudioTheme) =>
      theme.id === 'daylight'
        ? currentWeather === 'rain'
          ? 1.15
          : currentWeather === 'snow'
            ? 1.40
            : 1.85
        : currentWeather === 'snow'
          ? 0.72
          : 0.60,
    setSnowAmount: (amount: number) => {
      roadUniforms.uSnowAmount.value = Math.max(0, Math.min(1, amount));
    },
    setWeather: (weather: WeatherId) => {
      currentWeather = weather;
      if (!atmosphereReady) {
        applyAtmosphereInstant();
        return;
      }
      beginAtmosphereTransition(atmosphere.active && transitionWarm);
    },
    setShadowQuality: (enabled: boolean, mapSize: number) => {
      keyLight.castShadow = enabled && !isSoftwareGl;
      lastSnapX = Number.NaN;
      lastSnapZ = Number.NaN;
      if (keyLight.shadow.mapSize.width !== mapSize) {
        keyLight.shadow.mapSize.set(mapSize, mapSize);
        keyLight.shadow.map?.dispose();
        keyLight.shadow.map = null;
      }
    },
    setImpactType: (_type: ImpactType) => {
      // Open-world Lago di Sera circuit has no Grid Map crash barriers
    },
    updateMdbTrolley: (_state: MdbTrolleyState | null) => {},
    updateFloorRotation: (_deltaRad: number) => {},
    updateCarShadow: (
      centerX: number,
      centerZ: number,
      scaleZ = 1,
      liftRatio = 0,
      yawRad = 0
    ) => {
      const roadY = queryLagoRoad(centerX, centerZ).roadY;
      updateSingleShadow(primaryShadow, true, centerX, centerZ, scaleZ, liftRatio, yawRad);

      // Sky dome follows the car; the shadow frustum follows in texel steps so
      // shadow edges do not shimmer/swim while driving (44 m frustum width).
      skyDome.position.set(centerX, roadY, centerZ);
      const shadowTexelWorld = 44.0 / Math.max(512, keyLight.shadow.mapSize.width);
      const snapX = Math.round(centerX / shadowTexelWorld) * shadowTexelWorld;
      const snapZ = Math.round(centerZ / shadowTexelWorld) * shadowTexelWorld;
      if (snapX !== lastSnapX || snapZ !== lastSnapZ) {
        lastSnapX = snapX;
        lastSnapZ = snapZ;
        keyLight.position.set(
          snapX + keyLightOffset.x,
          roadY + keyLightOffset.y,
          snapZ + keyLightOffset.z
        );
        keyLight.target.position.set(snapX, roadY + 0.5, snapZ);
        keyLight.target.updateMatrixWorld();
      }

      // Move 2 warm lakeside PointLights to nearest vintage lamps at night
      if (currentNight && !isSoftwareGl && lakeLamps.length > 0) {
        let best1 = 0;
        let best2 = 0;
        let d1 = Infinity;
        let d2 = Infinity;
        for (let i = 0; i < lakeLamps.length; i++) {
          const lm = lakeLamps[i];
          const dx = lm.x - centerX;
          const dz = lm.z - centerZ;
          const d2v = dx * dx + dz * dz;
          if (d2v < d1) {
            d2 = d1;
            best2 = best1;
            d1 = d2v;
            best1 = i;
          } else if (d2v < d2) {
            d2 = d2v;
            best2 = i;
          }
        }
        const lm1 = lakeLamps[best1];
        const lm2 = lakeLamps[best2];
        lakePointLights[0].position.set(lm1.x, lm1.y + 4.4, lm1.z);
        lakePointLights[1].position.set(lm2.x, lm2.y + 4.4, lm2.z);
      }
      updateSignLightPool(
        signPointLights,
        curveSignLightSources,
        centerX,
        centerZ,
        currentNight && !isSoftwareGl ? 16 : 0
      );
    },
    updateCarWheelShadows: (wheels, scaleX = 1.0, scaleZ = 1.0) => {
      for (let i = 0; i < wheelPatchMeshes.length; i++) {
        const wm = wheelPatchMeshes[i];
        const w = wheels[i];
        if (!w || !w.grounded || !contactAoEnabled) {
          wm.visible = false;
          continue;
        }
        wm.visible = true;
        wm.position.set(w.x * scaleX, 0.052, w.z * scaleZ);
        wm.rotation.y = w.yaw;
        const rScale = Math.max(0.85, Math.min(1.38, w.radius / 0.34));
        wm.scale.set(rScale, 1, rScale);
      }
    },
    updateSecondCarShadow: (visible, cx, cz, sz = 1, lr = 0, yr = 0) => {
      updateSingleShadow(secondShadow, visible, cx, cz, sz, lr, yr);
    },
    updateExtraVehicleShadow: (slot, visible, cx, cz, sz = 1, lr = 0, yr = 0) => {
      const sh = extraShadows[slot];
      if (!sh) return;
      updateSingleShadow(sh, visible, cx, cz, sz, lr, yr);
    },
    updateSky: (dt: number) => {
      atmosphere.step(dt);
      skyElapsed += dt;
      skyUniforms.uTime.value = skyElapsed;
      leafUniforms.uLeafTime.value = skyElapsed;
      roadUniforms.uRainTime.value = skyElapsed;
      waterUniforms.uTime.value = skyElapsed;
      waterUniforms.uSunDir.value.copy(skyUniforms.uSunDir.value);
    },
    setSoftShadows: (soft: boolean) => {
      keyLight.shadow.radius = soft ? 1.65 : 0;
    },
    setContactAoEnabled: (enabled: boolean) => {
      contactAoEnabled = enabled;
      if (!enabled) {
        for (const wm of wheelPatchMeshes) wm.visible = false;
      }
    },
    setRealisticGraphics: (config, bundle, sharedUniforms) => {
      if (!terrainRealisticPatched) {
        terrainRealisticPatched = true;
        terrainMat.normalMap = bundle.normalMap;
        terrainMat.normalScale.set(0.85, 0.85);
        terrainMat.roughnessMap = bundle.roughnessMap;
        patchMaterialForRealism(terrainMat, sharedUniforms, {
          key: 'lago-terrain',
          noiseScale: 0.07,
          noiseAmp: 0.24,
          cavityAmp: 0.50,
          rimAmp: 0.22,
          rimPower: 3.2,
          causticsBelowY: LAGO_SPEC.waterLevelY + 0.75,
        });
      }
      if (config.normalMapping) {
        terrainMat.normalScale.set(0.85, 0.85);
      } else {
        terrainMat.normalScale.set(0, 0);
      }
      const desiredRough = config.roughnessMaps
        ? bundle.roughnessMap
        : bundle.neutralRoughnessMap;
      if (terrainMat.roughnessMap !== desiredRough) {
        terrainMat.roughnessMap = desiredRough;
      }
      // Subsurface scattering on Bosco Verde foliage
      leafUniforms.uSssMultiplier.value = config.subsurfaceScattering ? 1.0 : 0.0;
      // Planar reflection & caustics on Lago di Sera water
      waterUniforms.uPlanarReflectionStrength.value =
        config.planarReflection && !isSoftwareGl ? 1.0 : 0.0;
      waterUniforms.uCausticsStrength.value = config.waterCaustics ? 1.0 : 0.0;
    },
    getSunDirection: () => skyUniforms.uSunDir.value,
    getSunColor: () => keyLight.color,
    getFogColor: () =>
      (scene.fog as THREE.Fog | THREE.FogExp2 | undefined)?.color ??
      waterUniforms.uFogColor.value,
    getRoadReflectionObjects: () => [roadMesh],
    getRoadReflectionPlaneY: () => primaryShadow.g.position.y,
    bindRoadReflectionUniforms: (uniforms) => {
      roadUniforms.uRoadReflMap = uniforms.uRoadReflMap;
      roadUniforms.uRoadReflMatrix = uniforms.uRoadReflMatrix;
      roadUniforms.uRoadReflEnabled = uniforms.uRoadReflEnabled;
      roadUniforms.uRoadReflTexel = uniforms.uRoadReflTexel;
    },
    dispose: () => {
      scene.remove(
        group,
        keyLight,
        keyLight.target,
        hemiLight,
        rimLight,
        ...lakePointLights,
        ...signPointLights
      );
      for (const d of disposables) d.dispose();
    },
  };
}
