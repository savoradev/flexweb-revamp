import * as THREE from 'three';
import {
  BMW_DIMS,
  ImpactType,
  StudioId,
  StudioTheme,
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

/**
 * Adds the 4 vertical facade walls of a box with real-world meter-accurate UV tiling
 * so building textures stay razor-sharp at any width/height (zero stretching!).
 */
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

  // +Z (South/Front)
  pushQuad(b, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], 0, 0, 1, 0, 0, uW, vH, r, g, bl);
  // -Z (North/Back)
  pushQuad(b, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], 0, 0, -1, 0, 0, uW, vH, r, g, bl);
  // +X (East/Left)
  pushQuad(b, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], 1, 0, 0, 0, 0, uD, vH, r, g, bl);
  // -X (West/Right)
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
 * Builds the complete "Belasco Downtown" City Map implementing `StudioRig`.
 * - 50+ multi-story skyscrapers & brick/stone mid-rises batched into ~8 draw calls
 * - Crisp meter-scaled procedural PBR textures (albedo + roughness + bump + night emissive)
 * - Instanced streetlamps, traffic signals, urban trees, and concrete highway barriers
 * - Exact 1:1 geometry parity with `CITY_LAYOUT` colliders used by `SoftBodyCarPhysics`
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

  // 1. Continuous City Asphalt Ground Plane (540m × 540m)
  const groundSize = 540;
  atlas.asphaltMap.repeat.set(groundSize / 9, groundSize / 9);
  atlas.asphaltRoughness.repeat.set(groundSize / 9, groundSize / 9);
  atlas.asphaltBump.repeat.set(groundSize / 9, groundSize / 9);

  const asphaltGeo = new THREE.PlaneGeometry(groundSize, groundSize);
  asphaltGeo.rotateX(-Math.PI / 2);
  const asphaltMat = new THREE.MeshStandardMaterial({
    map: atlas.asphaltMap,
    roughnessMap: atlas.asphaltRoughness,
    bumpMap: atlas.asphaltBump,
    bumpScale: 0.018,
    roughness: 0.90,
    metalness: 0.04,
    envMapIntensity: 0.42,
  });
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
      const hw = axis === 'x' && c === 0 ? CITY_SPEC.grandBlvdHalfW : CITY_SPEC.streetHalfW;
      if (Math.abs(coord - c) < hw + 4.4) return true;
    }
    return false;
  };

  for (const road of CITY_ROADS) {
    if (road.axis === 'z') {
      const x = road.coord;
      for (let z = -H + 4; z < H - 4; z += 4) {
        if (isInIntersection('z', z + 2)) continue;
        // Double yellow center line
        pushTopQuad(yellowMarkings, x - 0.14, markY, z + 2, 0.13, 3.9, 4);
        pushTopQuad(yellowMarkings, x + 0.14, markY, z + 2, 0.13, 3.9, 4);
        // Dashed white lane dividers on 4-lane Grand Boulevard
        if (road.isGrandBoulevard && Math.floor((z + 240) / 4) % 2 === 0) {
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
      }
    }
  }

  // Zebra crosswalks + stop bars at every intersection
  for (const ix of CITY_SPEC.avenueXs) {
    const hwX = ix === 0 ? CITY_SPEC.grandBlvdHalfW : CITY_SPEC.streetHalfW;
    for (const iz of CITY_SPEC.streetZs) {
      const hwZ = CITY_SPEC.streetHalfW;
      // North & South crosswalks across avenue
      for (const sgn of [-1, 1]) {
        const cz = iz + sgn * (hwZ + 1.85);
        for (let sx = ix - hwX + 1.1; sx <= ix + hwX - 1.1; sx += 1.45) {
          pushTopQuad(whiteMarkings, sx, markY, cz, 0.62, 2.8, 4);
        }
        // Stop bar
        pushTopQuad(whiteMarkings, ix + sgn * (hwX * 0.5), markY, iz + sgn * (hwZ + 3.85), hwX - 0.6, 0.42, 4);
      }
      // East & West crosswalks across cross street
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

  // 3. Raised Concrete Sidewalks (all 16 blocks merged into 1 draw call) + Civic Park Lawn & Fountain
  const sidewalkBuilder = createMergedBuilder();
  const curbH = CITY_SPEC.curbHeight;
  for (const blk of CITY_LAYOUT.blocks) {
    const cx = 0.5 * (blk.minX + blk.maxX);
    const cz = 0.5 * (blk.minZ + blk.maxZ);
    const w = blk.maxX - blk.minX;
    const d = blk.maxZ - blk.minZ;
    pushSolidBox(sidewalkBuilder, cx, 0, cz, w, curbH, d, 6.0, 6.0);

    if (blk.isPark) {
      // Lush Civic Park grass lawn inset inside the sidewalk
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

      // Stone central plaza fountain (matches exact 9m × 9m plaza collider!)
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
    bumpScale: 0.014,
    roughness: 0.88,
    metalness: 0.03,
  });
  const sidewalkMesh = new THREE.Mesh(sidewalkGeo, sidewalkMat);
  sidewalkMesh.receiveShadow = !isSoftwareGl;
  group.add(sidewalkMesh);
  disposables.push(sidewalkGeo, sidewalkMat);

  // 4. Batched Downtown Buildings (5 architectural PBR facade styles + Ground Storefronts + Roofs/HVAC)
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
  const tmpColor = new THREE.Color();

  for (const bld of CITY_LAYOUT.buildings) {
    tmpColor.set(bld.tint);
    const cr = tmpColor.r;
    const cg = tmpColor.g;
    const cb = tmpColor.b;
    const styleTex = atlas.facades[bld.style];
    const fb = facadeBuilders[bld.style];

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

    // Main upper tower facade
    const mainBottom = curbH + bld.plinthH;
    const mainTotalH = bld.h - bld.plinthH;
    if (bld.setbackFrac > 0) {
      const lowerH = Math.max(7.2, Math.round((mainTotalH * 0.65) / 3.6) * 3.6);
      const upperH = Math.max(7.2, mainTotalH - lowerH);
      pushFacadeBoxSides(fb, bld.x, mainBottom, bld.z, bld.w, lowerH, bld.d, styleTex.tileWidthM, styleTex.tileHeightM, cr, cg, cb);
      pushTopQuad(roofBuilder, bld.x, mainBottom + lowerH, bld.z, bld.w, bld.d, 8.0);
      // Parapet trim around lower setback terrace
      pushSolidBox(trimBuilder, bld.x, mainBottom + lowerH, bld.z, bld.w + 0.3, 0.55, bld.d + 0.3, 6, 6, 0.36, 0.39, 0.43);

      const uw = bld.w * bld.setbackFrac;
      const ud = bld.d * bld.setbackFrac;
      const upperTop = mainBottom + lowerH + upperH;
      pushFacadeBoxSides(fb, bld.x, mainBottom + lowerH, bld.z, uw, upperH, ud, styleTex.tileWidthM, styleTex.tileHeightM, cr, cg, cb);
      pushTopQuad(roofBuilder, bld.x, upperTop, bld.z, uw, ud, 8.0);
      pushSolidBox(trimBuilder, bld.x, upperTop, bld.z, uw + 0.3, 0.65, ud + 0.3, 6, 6, 0.32, 0.35, 0.40);

      if (bld.hasRooftopUnit) {
        pushSolidBox(trimBuilder, bld.x, upperTop + 0.65, bld.z, uw * 0.36, 2.4, ud * 0.34, 6, 6, 0.46, 0.49, 0.53);
      }
      if (bld.hasAntenna) {
        pushSolidBox(trimBuilder, bld.x, upperTop + 3.05, bld.z, 0.32, 8.5, 0.32, 4, 4, 0.65, 0.68, 0.72);
      }
    } else {
      const topY = curbH + bld.h;
      pushFacadeBoxSides(fb, bld.x, mainBottom, bld.z, bld.w, mainTotalH, bld.d, styleTex.tileWidthM, styleTex.tileHeightM, cr, cg, cb);
      pushTopQuad(roofBuilder, bld.x, topY, bld.z, bld.w, bld.d, 8.0);
      // Architectural parapet cornice band
      pushSolidBox(trimBuilder, bld.x, topY, bld.z, bld.w + 0.35, 0.62, bld.d + 0.35, 6, 6, 0.38, 0.40, 0.43);

      if (bld.hasRooftopUnit) {
        pushSolidBox(trimBuilder, bld.x - bld.w * 0.14, topY + 0.62, bld.z + bld.d * 0.1, bld.w * 0.28, 1.9, bld.d * 0.26, 6, 6, 0.50, 0.52, 0.55);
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
      bumpScale: isGlass ? 0.04 : 0.075,
      emissive: new THREE.Color('#ffdca8'),
      emissiveMap: pbr.emissiveMap,
      emissiveIntensity: 0.08,
      roughness: isGlass ? 0.48 : 0.86,
      metalness: isGlass ? 0.52 : 0.12,
      envMapIntensity: isGlass ? 1.35 : 0.65,
      vertexColors: true,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = !isSoftwareGl;
    mesh.receiveShadow = !isSoftwareGl;
    group.add(mesh);
    buildingEmissiveMats.push(mat);
    disposables.push(geo, mat);
  });

  // Ground-floor storefronts mesh
  const storefrontGeo = finalizeMergedGeometry(storefrontBuilder, false);
  const storefrontMat = new THREE.MeshStandardMaterial({
    map: atlas.storefront.map,
    roughnessMap: atlas.storefront.roughnessMap,
    bumpMap: atlas.storefront.bumpMap,
    bumpScale: 0.045,
    emissive: new THREE.Color('#ffdfa6'),
    emissiveMap: atlas.storefront.emissiveMap,
    emissiveIntensity: 0.16,
    roughness: 0.58,
    metalness: 0.22,
    envMapIntensity: 1.0,
  });
  const storefrontMesh = new THREE.Mesh(storefrontGeo, storefrontMat);
  storefrontMesh.castShadow = !isSoftwareGl;
  storefrontMesh.receiveShadow = !isSoftwareGl;
  group.add(storefrontMesh);
  buildingEmissiveMats.push(storefrontMat);
  disposables.push(storefrontGeo, storefrontMat);

  // Roof membrane + parapet/HVAC trim meshes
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

  // 5. Instanced Street Furniture (Streetlamps, Traffic Signals, Urban Trees, Perimeter Jersey Barriers)
  const lamps = CITY_LAYOUT.poleColliders.filter((p) => p.kind === 'lamp');
  const traffics = CITY_LAYOUT.poleColliders.filter((p) => p.kind === 'traffic');
  const trees = CITY_LAYOUT.poleColliders.filter((p) => p.kind === 'tree');

  const dummy = new THREE.Object3D();
  const darkSteelMat = new THREE.MeshStandardMaterial({
    color: '#2f353d',
    roughness: 0.42,
    metalness: 0.78,
  });
  const lampGlowMat = new THREE.MeshStandardMaterial({
    color: '#fff4d6',
    emissive: new THREE.Color('#ffcf78'),
    emissiveIntensity: 0.35,
    roughness: 0.2,
    metalness: 0.0,
  });
  disposables.push(darkSteelMat, lampGlowMat);

  if (lamps.length > 0) {
    const poleGeo = new THREE.CylinderGeometry(0.11, 0.16, 7.4, 8);
    const armGeo = new THREE.BoxGeometry(0.10, 0.10, 1.9);
    const headGeo = new THREE.BoxGeometry(0.32, 0.12, 0.56);
    const poleInst = new THREE.InstancedMesh(poleGeo, darkSteelMat, lamps.length);
    const armInst = new THREE.InstancedMesh(armGeo, darkSteelMat, lamps.length);
    const headInst = new THREE.InstancedMesh(headGeo, lampGlowMat, lamps.length);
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

      dummy.position.set(l.x + dx * 1.85, curbH + 7.26, l.z + dz * 1.85);
      dummy.updateMatrix();
      headInst.setMatrixAt(i, dummy.matrix);
    }
    poleInst.instanceMatrix.needsUpdate = true;
    armInst.instanceMatrix.needsUpdate = true;
    headInst.instanceMatrix.needsUpdate = true;
    group.add(poleInst, armInst, headInst);
    disposables.push(poleGeo, armGeo, headGeo);
  }

  if (traffics.length > 0) {
    const mastGeo = new THREE.CylinderGeometry(0.14, 0.19, 6.8, 8);
    const boomGeo = new THREE.BoxGeometry(5.6, 0.18, 0.18);
    const boxGeo = new THREE.BoxGeometry(0.36, 0.95, 0.34);
    const greenGeo = new THREE.CircleGeometry(0.11, 10);
    const greenMat = new THREE.MeshBasicMaterial({ color: '#22c55e', side: THREE.DoubleSide });
    const mastInst = new THREE.InstancedMesh(mastGeo, darkSteelMat, traffics.length);
    const boomInst = new THREE.InstancedMesh(boomGeo, darkSteelMat, traffics.length);
    const boxInst = new THREE.InstancedMesh(boxGeo, darkSteelMat, traffics.length);
    const greenInst = new THREE.InstancedMesh(greenGeo, greenMat, traffics.length);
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

      dummy.position.set(t.x + sgn * 3.8, curbH + 5.75, t.z + sgn * 0.18);
      dummy.updateMatrix();
      greenInst.setMatrixAt(i, dummy.matrix);
    }
    mastInst.instanceMatrix.needsUpdate = true;
    boomInst.instanceMatrix.needsUpdate = true;
    boxInst.instanceMatrix.needsUpdate = true;
    greenInst.instanceMatrix.needsUpdate = true;
    group.add(mastInst, boomInst, boxInst, greenInst);
    disposables.push(mastGeo, boomGeo, boxGeo, greenGeo, greenMat);
  }

  if (trees.length > 0) {
    const trunkGeo = new THREE.CylinderGeometry(0.17, 0.25, 2.8, 7);
    const trunkMat = new THREE.MeshStandardMaterial({ color: '#5c4331', roughness: 0.94, metalness: 0.0 });
    const canopyGeo = new THREE.IcosahedronGeometry(2.15, 1);
    const canopyMat = new THREE.MeshStandardMaterial({ color: '#3b6d33', roughness: 0.88, metalness: 0.0 });
    const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, trees.length);
    const canopyInst = new THREE.InstancedMesh(canopyGeo, canopyMat, trees.length);
    trunkInst.castShadow = !isSoftwareGl;
    canopyInst.castShadow = !isSoftwareGl;
    canopyInst.receiveShadow = !isSoftwareGl;
    for (let i = 0; i < trees.length; i++) {
      const tr = trees[i];
      const sc = 0.85 + (i % 5) * 0.09;
      dummy.position.set(tr.x, curbH + 1.4, tr.z);
      dummy.rotation.set(0, tr.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      trunkInst.setMatrixAt(i, dummy.matrix);

      dummy.position.set(tr.x, curbH + 4.1 * sc, tr.z);
      dummy.scale.set(sc, sc * 1.08, sc);
      dummy.updateMatrix();
      canopyInst.setMatrixAt(i, dummy.matrix);
    }
    trunkInst.instanceMatrix.needsUpdate = true;
    canopyInst.instanceMatrix.needsUpdate = true;
    group.add(trunkInst, canopyInst);
    disposables.push(trunkGeo, trunkMat, canopyGeo, canopyMat);
  }

  // Perimeter Concrete Jersey Barriers (exact match with boxColliders where kind === 'barrier')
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

  // 6. Contact Shadow Blobs (Primary BMW + 2nd Car + 4 Extra Fleet Slots)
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

  // 7. Volumetric Cloud Sky Dome (identical visual quality to Grid Map)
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

  // 8. 3-Light Outdoor City Rig (Texel-snapped directional sun + Sky/Ground Hemi + Cool Rim)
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

  scene.add(group);

  let shadowsAllowed = true;
  let currentThemeId: StudioId = 'daylight';
  let lastSnapX = Number.NaN;
  let lastSnapZ = Number.NaN;

  // Freeze matrices on all static city geometry so Three.js skips per-frame transforms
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
      targetScene.background = new THREE.Color(theme.bgHex);
      targetScene.fog =
        theme.id === 'daylight'
          ? new THREE.Fog(theme.fogHex, 155, 340)
          : new THREE.Fog(theme.fogHex, 95, 275);

      const isNight = theme.id === 'midnight';
      const isSunset = theme.id === 'dark';

      if (theme.id === 'daylight') {
        skyUniforms.uZenith.value.set('#1a52a8');
        skyUniforms.uMidSky.value.set('#5d9ce0');
        skyUniforms.uHorizon.value.set('#dce6f2');
        skyUniforms.uGround.value.set('#7f8994');
        skyUniforms.uCloudLit.value.set('#fffdf8');
        skyUniforms.uCloudShade.value.set('#7c93b2');
        skyUniforms.uSunColor.value.set('#ffe8be');
        skyUniforms.uSunStrength.value = 0.78;
        skyUniforms.uCloudCoverage.value = 0.56;
        skyUniforms.uStarStrength.value = 0.0;
      } else if (isSunset) {
        skyUniforms.uZenith.value.set('#142442');
        skyUniforms.uMidSky.value.set('#465b80');
        skyUniforms.uHorizon.value.set('#d98d59');
        skyUniforms.uGround.value.set('#35373d');
        skyUniforms.uCloudLit.value.set('#ffc285');
        skyUniforms.uCloudShade.value.set('#3d435a');
        skyUniforms.uSunColor.value.set('#ff9944');
        skyUniforms.uSunStrength.value = 0.92;
        skyUniforms.uCloudCoverage.value = 0.52;
        skyUniforms.uStarStrength.value = 0.08;
      } else {
        skyUniforms.uZenith.value.set('#050914');
        skyUniforms.uMidSky.value.set('#0c1528');
        skyUniforms.uHorizon.value.set('#1a253b');
        skyUniforms.uGround.value.set('#0d1118');
        skyUniforms.uCloudLit.value.set('#2b3b57');
        skyUniforms.uCloudShade.value.set('#0c1220');
        skyUniforms.uSunColor.value.set('#6888b8');
        skyUniforms.uSunStrength.value = 0.16;
        skyUniforms.uCloudCoverage.value = 0.44;
        skyUniforms.uStarStrength.value = 0.85;
      }

      // Dynamic downtown skyline window illumination & streetlamp glow!
      const winEmissive = isNight ? 1.25 : isSunset ? 0.52 : 0.06;
      for (const m of buildingEmissiveMats) {
        m.emissiveIntensity = m === storefrontMat ? Math.max(0.18, winEmissive * 1.15) : winEmissive;
      }
      lampGlowMat.emissiveIntensity = isNight ? 2.6 : isSunset ? 1.2 : 0.25;

      keyLight.color.set(theme.keyColor);
      keyLight.intensity = theme.keyIntensity;
      hemiLight.color.set(theme.fillColor);
      hemiLight.intensity = isNight ? 0.34 : isSunset ? 0.48 : 0.55;
      rimLight.color.set(theme.rimColor);
      rimLight.intensity = theme.rimIntensity * 0.68;

      currentThemeId = theme.id;
      keyLight.castShadow = !isSoftwareGl && shadowsAllowed && !isNight;
      renderer.toneMappingExposure = theme.exposure;
    },
    setShadowQuality(enabled: boolean, mapSize: number) {
      shadowsAllowed = enabled;
      keyLight.castShadow = !isSoftwareGl && shadowsAllowed && currentThemeId !== 'midnight';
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
    setImpactType(_type: ImpactType) {
      // City Map is an open-world urban environment; no Grid Map barrier switching needed.
    },
    updateFloorRotation(_deltaAngle: number) {},
    updateSky(dt: number) {
      skyUniforms.uTime.value += dt;
    },
    updateCarShadow(x: number, z: number, crushScaleZ: number, liftRatio: number, yawRad = 0) {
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
      for (const d of disposables) d.dispose();
    },
  };
}
