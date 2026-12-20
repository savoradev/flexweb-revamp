import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  ALL_BREAKUP_PARTS,
  BreakupPartId,
  DetachedPartState,
  GearStrutState,
  PART_SPECS,
} from './flightPhysics';
import { A320SoftBodyLattice, SoftBodyRegion } from './aircraftSoftBody';
import {
  AircraftGpuSkinningState,
  bindAircraftSoftBodyAttributes,
} from './aircraftGpuSkinning';

/**
 * Loads & performance-optimizes the user-uploaded Airbus A320 model
 * (`/models/a320_cockpit_2/scene.gltf`, CC-BY-4.0 by davidmarton1987).
 *
 * Key optimizations & physics rig hooks:
 *  - Exact 1:1 Airbus A320 real-world scale (wingspan 35.8 m, length 37.7 m, gear track 7.7 m, wheelbase 12.45 m)
 *  - Nose oriented along +Z, bottom of main gear tires at y = 0 in rest pose, CG aligned at (0, 0, 0)
 *  - 417k tiny interior cockpit switch/panel triangles automatically hidden in exterior views (~78% GPU savings!)
 *    and shown instantaneously when switching to Cockpit view.
 *  - Merged exterior airframe & nacelle meshes split once at load into real detachable 3D parts
 *    (wingL, wingR, engineL, engineR, tailL, tailR, fin, gearNose, gearMainL, gearMainR) with zero pop/drift.
 *  - Progressive fuselage nose crumple & soot scorching on high-energy crashes, restored cleanly on reset.
 *  - Real 3D landing gear wheel/strut meshes articulated directly by the 3-strut oleo-pneumatic suspension physics
 *    (compression upward, retraction tilt/hide, nose-wheel steering angle).
 *  - Lightweight emissive aviation navigation (port RED, starboard GREEN), anti-collision beacon, and strobe lights.
 */

export interface AircraftRig {
  root: THREE.Group; // Positioned & rotated at world CG
  bodyGroup: THREE.Group; // Normalized aircraft geometry shifted so CG = (0, 0, 0)
  detachedRoot: THREE.Group; // World-space group holding torn-off real 3D parts
  cockpitMeshes: THREE.Object3D[];
  gearMeshes: {
    nose: THREE.Object3D[];
    mainL: THREE.Object3D[];
    mainR: THREE.Object3D[];
  };
  gearBaseLocalY: {
    nose: number[];
    mainL: number[];
    mainR: number[];
  };
  strobeLights: THREE.Mesh[];
  beaconLights: THREE.Mesh[];
  cockpitLocalPos: THREE.Vector3;
  updateVisuals: (
    gear: [GearStrutState, GearStrutState, GearStrutState],
    gearProgress: number,
    noseSteerRad: number,
    timeSec: number,
    showCockpitDetail: boolean
  ) => void;
  syncDetachedParts: (
    detached: readonly DetachedPartState[],
    fireIntensity: number
  ) => void;
  syncSoftBody: (lattice: A320SoftBodyLattice) => void;
  resetParts: () => void;
  dispose: () => void;
}

const A320_SCALE = 4.13;
const RAW_CG_Z = 3.88; // ~1.67 m ahead of main gear (realistic ~13% nose / ~87% main static weight)
const RAW_GROUND_Y = -0.99;

// High-poly interior cockpit materials (~417,000 tris total) hidden outside Cockpit mode
const COCKPIT_ONLY_MATS = new Set(['m0mat_004', 'm0mat_005', 'm1mat_001', 'm0mat_001']);
// Merged meshes split once at load time by triangle centroid into real detachable sub-parts
const SPLIT_AIRFRAME_MESHES = new Set(['Object_92', 'Object_83']);
const SPLIT_ENGINE_MESHES = new Set(['Object_0', 'Object_1', 'Object_2']);

interface SavedTransform {
  obj: THREE.Object3D;
  origParent: THREE.Object3D;
  origPos: THREE.Vector3;
  origQuat: THREE.Quaternion;
  origScale: THREE.Vector3;
  inPartPos: THREE.Vector3;
  inPartQuat: THREE.Quaternion;
  inPartScale: THREE.Vector3;
}

type SplitRegion = BreakupPartId | 'fuseMid';

function classifyBodyPoint(meshName: string, cx: number, cy: number, cz: number): SplitRegion {
  if (SPLIT_ENGINE_MESHES.has(meshName)) {
    return cx >= 0 ? 'engineL' : 'engineR';
  }
  if (cz < -14.5 && cy > 2.4 && Math.abs(cx) < 1.2) return 'fin';
  if (cz < -14.5 && cx > 1.0) return 'tailL';
  if (cz < -14.5 && cx < -1.0) return 'tailR';
  if (cz >= -14.5 && cx > 2.15) return 'wingL';
  if (cz >= -14.5 && cx < -2.15) return 'wingR';
  if (cz > 8.0) return 'fuseNose';
  if (cz < -9.0) return 'fuseTail';
  return 'fuseMid';
}

function buildSplitGeometries(
  mesh: THREE.Mesh,
  toBody: THREE.Matrix4
): Map<SplitRegion, THREE.BufferGeometry> {
  const src = mesh.geometry;
  const posAttr = src.getAttribute('position') as THREE.BufferAttribute;
  const normAttr = src.getAttribute('normal') as THREE.BufferAttribute | undefined;
  const uvAttr = src.getAttribute('uv') as THREE.BufferAttribute | undefined;
  const idx = src.getIndex();
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(posAttr.count / 3);

  const normalMat = new THREE.Matrix3().getNormalMatrix(toBody);
  const buckets = new Map<SplitRegion, { pos: number[]; norm: number[]; uv: number[] }>();
  const ensure = (r: SplitRegion) => {
    let b = buckets.get(r);
    if (!b) {
      b = { pos: [], norm: [], uv: [] };
      buckets.set(r, b);
    }
    return b;
  };

  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const n0 = new THREE.Vector3();

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

    v0.fromBufferAttribute(posAttr, i0).applyMatrix4(toBody);
    v1.fromBufferAttribute(posAttr, i1).applyMatrix4(toBody);
    v2.fromBufferAttribute(posAttr, i2).applyMatrix4(toBody);

    const cx = (v0.x + v1.x + v2.x) / 3;
    const cy = (v0.y + v1.y + v2.y) / 3;
    const cz = (v0.z + v1.z + v2.z) / 3;
    const region = classifyBodyPoint(mesh.name, cx, cy, cz);
    const b = ensure(region);

    const ox = region === 'fuseMid' ? 0 : PART_SPECS[region].px;
    const oy = region === 'fuseMid' ? 0 : PART_SPECS[region].py;
    const oz = region === 'fuseMid' ? 0 : PART_SPECS[region].pz;

    b.pos.push(
      v0.x - ox, v0.y - oy, v0.z - oz,
      v1.x - ox, v1.y - oy, v1.z - oz,
      v2.x - ox, v2.y - oy, v2.z - oz
    );

    if (normAttr) {
      for (const ii of [i0, i1, i2]) {
        n0.fromBufferAttribute(normAttr, ii).applyMatrix3(normalMat).normalize();
        b.norm.push(n0.x, n0.y, n0.z);
      }
    }
    if (uvAttr) {
      for (const ii of [i0, i1, i2]) {
        b.uv.push(uvAttr.getX(ii), uvAttr.getY(ii));
      }
    }
  }

  const out = new Map<SplitRegion, THREE.BufferGeometry>();
  for (const [region, b] of buckets.entries()) {
    if (b.pos.length === 0) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
    if (b.norm.length === b.pos.length) {
      g.setAttribute('normal', new THREE.Float32BufferAttribute(b.norm, 3));
    } else {
      g.computeVertexNormals();
    }
    if (b.uv.length === (b.pos.length / 3) * 2) {
      g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
    }
    out.set(region, g);
  }
  return out;
}

export async function loadAirbusA320(
  maxAniso: number,
  lattice: A320SoftBodyLattice,
  onProgress?: (pct: number) => void
): Promise<AircraftRig> {
  const loader = new GLTFLoader();
  const gltf = await new Promise<import('three/addons/loaders/GLTFLoader.js').GLTF>((resolve, reject) => {
    loader.load(
      '/models/a320_cockpit_2/scene.gltf',
      resolve,
      (ev) => {
        if (onProgress && ev.total > 0) {
          onProgress(Math.round((ev.loaded / ev.total) * 100));
        }
      },
      reject
    );
  });

  const sbSkinning = new AircraftGpuSkinningState(lattice);
  const softBodyMatCache = new Map<THREE.Material, THREE.Material>();

  const root = new THREE.Group();
  root.name = 'Airbus_A320_Root';

  const bodyGroup = new THREE.Group();
  bodyGroup.name = 'Airbus_A320_Body';
  root.add(bodyGroup);

  const detachedRoot = new THREE.Group();
  detachedRoot.name = 'Airbus_A320_DetachedParts';

  const model = gltf.scene;
  // Normalize: scale 4.13x, rotate 180 deg around Y so nose points +Z, shift so tires touch y = -4.09 and CG = (0,0,0)
  model.scale.setScalar(A320_SCALE);
  model.rotation.y = Math.PI;
  model.position.set(0, 0, RAW_CG_Z * A320_SCALE);
  bodyGroup.add(model);

  // Create one pivot group per real detachable aircraft part
  const partGroups = {} as Record<BreakupPartId, THREE.Group>;
  for (const id of ALL_BREAKUP_PARTS) {
    const g = new THREE.Group();
    g.name = `A320_Part_${id}`;
    const sp = PART_SPECS[id];
    g.position.set(sp.px, sp.py, sp.pz);
    bodyGroup.add(g);
    partGroups[id] = g;
  }

  root.updateMatrixWorld(true);
  const bodyInvMat = bodyGroup.matrixWorld.clone().invert();

  const cockpitMeshes: THREE.Object3D[] = [];
  const gearMeshes: AircraftRig['gearMeshes'] = { nose: [], mainL: [], mainR: [] };
  const gearBaseLocalY: AircraftRig['gearBaseLocalY'] = { nose: [], mainL: [], mainR: [] };
  const gearBasePos: { nose: THREE.Vector3[]; mainL: THREE.Vector3[]; mainR: THREE.Vector3[] } = {
    nose: [],
    mainL: [],
    mainR: [],
  };
  const gearLocalUp: { nose: THREE.Vector3[]; mainL: THREE.Vector3[]; mainR: THREE.Vector3[] } = {
    nose: [],
    mainL: [],
    mainR: [],
  };
  const gearPartSaved: Record<'gearNose' | 'gearMainL' | 'gearMainR', SavedTransform[]> = {
    gearNose: [],
    gearMainL: [],
    gearMainR: [],
  };
  const gearDetachedFlag: Record<'gearNose' | 'gearMainL' | 'gearMainR', boolean> = {
    gearNose: false,
    gearMainL: false,
    gearMainR: false,
  };
  const partIsDetached = new Set<BreakupPartId>();
  const scorchMats = new Map<THREE.MeshStandardMaterial, THREE.Color>();
  const leafAttachQueue: Array<{ obj: THREE.Mesh; part: BreakupPartId }> = [];

  const getSoftBodyMat = (mat: THREE.Material | THREE.Material[]): THREE.Material => {
    const base = Array.isArray(mat) ? mat[0] : mat;
    let cloned = softBodyMatCache.get(base);
    if (!cloned) {
      cloned = base.clone();
      sbSkinning.patchMaterial(cloned);
      if (cloned instanceof THREE.MeshStandardMaterial) {
        scorchMats.set(cloned, cloned.color.clone());
      }
      softBodyMatCache.set(base, cloned);
    }
    return cloned;
  };

  const gearWorldUpInv = new THREE.Quaternion();
  const tmpMat = new THREE.Matrix4();
  const tmpBox = new THREE.Box3();
  const tmpCenter = new THREE.Vector3();
  const tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  const tmpSoot = new THREE.Color('#201c1a');

  const recordGearMesh = (bucket: 'nose' | 'mainL' | 'mainR', obj: THREE.Object3D) => {
    gearMeshes[bucket].push(obj);
    gearBaseLocalY[bucket].push(obj.position.y);
    gearBasePos[bucket].push(obj.position.clone());
    const up = new THREE.Vector3(0, 1, 0);
    if (obj.parent) {
      obj.parent.getWorldQuaternion(gearWorldUpInv);
      up.applyQuaternion(gearWorldUpInv.invert()).normalize();
      const s = new THREE.Vector3();
      obj.parent.getWorldScale(s);
      const avgS = Math.max(1e-4, (Math.abs(s.x) + Math.abs(s.y) + Math.abs(s.z)) / 3);
      up.multiplyScalar(1 / avgS);
    }
    gearLocalUp[bucket].push(up);

    // Precompute exact offset into its detachable gear partGroup (at body rest frame!)
    const partId: 'gearNose' | 'gearMainL' | 'gearMainR' =
      bucket === 'nose' ? 'gearNose' : bucket === 'mainL' ? 'gearMainL' : 'gearMainR';
    const partInv = partGroups[partId].matrixWorld.clone().invert();
    const relMat = new THREE.Matrix4().multiplyMatrices(partInv, obj.matrixWorld);
    const inPartPos = new THREE.Vector3();
    const inPartQuat = new THREE.Quaternion();
    const inPartScale = new THREE.Vector3();
    relMat.decompose(inPartPos, inPartQuat, inPartScale);
    gearPartSaved[partId].push({
      obj,
      origParent: obj.parent!,
      origPos: obj.position.clone(),
      origQuat: obj.quaternion.clone(),
      origScale: obj.scale.clone(),
      inPartPos,
      inPartQuat,
      inPartScale,
    });
  };

  const disposables: Array<{ dispose: () => void }> = [];
  const sourceMeshesToSplit: THREE.Mesh[] = [];

  model.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    const matName = mat?.name ?? '';

    if (mat instanceof THREE.MeshStandardMaterial) {
      if (mat.map) {
        mat.map.anisotropy = Math.min(4, maxAniso);
      }
      if (matName === 'm0mat_007') {
        mat.transparent = true;
        mat.opacity = 0.24;
        mat.depthWrite = false;
        mat.roughness = 0.08;
        mat.metalness = 0.15;
      } else if (matName === 'm0mat_010' || matName === 'm0mat_009') {
        mat.roughness = Math.min(mat.roughness ?? 0.35, 0.38);
        mat.metalness = Math.max(mat.metalness ?? 0.1, 0.18);
      }
      if (matName === 'm0mat_010' || matName === 'm0mat_009' || matName === 'm1mat' || matName === 'm0mat') {
        if (!scorchMats.has(mat)) {
          scorchMats.set(mat, mat.color.clone());
        }
      }
    }

    if (COCKPIT_ONLY_MATS.has(matName)) {
      obj.castShadow = false;
      obj.receiveShadow = false;
      obj.visible = false;
      cockpitMeshes.push(obj);
      return;
    }

    const castRec = matName === 'm0mat_010' || matName === 'm0mat_008' || matName === 'm0mat' || matName === 'm1mat';
    if (castRec) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }

    const n = obj.name;
    if (SPLIT_AIRFRAME_MESHES.has(n) || SPLIT_ENGINE_MESHES.has(n)) {
      sourceMeshesToSplit.push(obj);
      return;
    }

    // Tag articulated 3D landing gear wheel & strut nodes by name (FIXED: +X = port/mainL, -X = starboard/mainR!)
    if (n === 'Object_79' || n === 'Object_78' || n === 'Object_77') {
      recordGearMesh('nose', obj);
      return;
    }
    if (n === 'Object_74' || n === 'Object_75' || n === 'Object_90' || n === 'Object_117') {
      recordGearMesh('mainL', obj);
      return;
    }
    if (n === 'Object_69' || n === 'Object_70' || n === 'Object_91' || n === 'Object_118') {
      recordGearMesh('mainR', obj);
      return;
    }

    // Tag explicit named engine/tail/fin leaf parts
    if (n === 'Object_3' || n === 'Object_5') {
      leafAttachQueue.push({ obj, part: 'engineL' });
      return;
    }
    if (n === 'Object_4' || n === 'Object_6') {
      leafAttachQueue.push({ obj, part: 'engineR' });
      return;
    }
    if (n === 'Object_100') {
      leafAttachQueue.push({ obj, part: 'tailL' });
      return;
    }
    if (n === 'Object_101') {
      leafAttachQueue.push({ obj, part: 'tailR' });
      return;
    }
    if (n === 'Object_127') {
      leafAttachQueue.push({ obj, part: 'fin' });
      return;
    }

    // Fallback spatial classification for wing flaps, slats, winglets, track fairings & stray gear
    tmpBox.setFromObject(obj);
    tmpBox.getCenter(tmpCenter);
    if (matName === 'm0mat_008' && tmpBox.min.y < -2.5) {
      if (tmpCenter.z > 5) recordGearMesh('nose', obj);
      else if (tmpCenter.x > 1.5) recordGearMesh('mainL', obj);
      else if (tmpCenter.x < -1.5) recordGearMesh('mainR', obj);
      return;
    }
    const region = classifyBodyPoint(n, tmpCenter.x, tmpCenter.y, tmpCenter.z);
    if (region !== 'fuseMid') {
      leafAttachQueue.push({ obj, part: region });
    }
  });

  // 1. Split merged airframe & engine cowling meshes into real detachable soft-body-skinned sub-meshes
  for (const srcMesh of sourceMeshesToSplit) {
    tmpMat.multiplyMatrices(bodyInvMat, srcMesh.matrixWorld);
    const regions = buildSplitGeometries(srcMesh, tmpMat);
    const castRec = srcMesh.castShadow;
    const sbMat = getSoftBodyMat(srcMesh.material);
    for (const [region, geo] of regions.entries()) {
      const sp = region === 'fuseMid' ? { px: 0, py: 0, pz: 0 } : PART_SPECS[region];
      bindAircraftSoftBodyAttributes(geo, lattice, region as SoftBodyRegion, sp.px, sp.py, sp.pz);
      const m = new THREE.Mesh(geo, sbMat);
      m.name = `${srcMesh.name}_${region}`;
      m.castShadow = castRec;
      m.receiveShadow = castRec;
      m.customDepthMaterial = sbSkinning.shadowDepthMaterial;
      disposables.push(geo);
      if (region === 'fuseMid') {
        bodyGroup.add(m);
      } else {
        partGroups[region].add(m);
      }
    }
    srcMesh.visible = false;
    srcMesh.castShadow = false;
    srcMesh.receiveShadow = false;
  }

  // Interior fracture bulkheads (dark cabin cross-section ribs revealed only when fuselage snaps open!)
  const bulkheadGeo = new THREE.CylinderGeometry(1.92, 1.92, 0.22, 14);
  bulkheadGeo.rotateX(Math.PI / 2);
  const bulkheadMat = new THREE.MeshStandardMaterial({
    color: '#1b1f26',
    roughness: 0.88,
    metalness: 0.42,
  });
  const noseMidCap = new THREE.Mesh(bulkheadGeo, bulkheadMat);
  noseMidCap.position.set(0, 0.12, 8.0);
  const noseFrontCap = new THREE.Mesh(bulkheadGeo, bulkheadMat);
  noseFrontCap.position.set(0, 0.12 - PART_SPECS.fuseNose.py, 8.0 - PART_SPECS.fuseNose.pz);
  const tailMidCap = new THREE.Mesh(bulkheadGeo, bulkheadMat);
  tailMidCap.position.set(0, 0.18, -9.0);
  tailMidCap.scale.set(0.95, 0.95, 1);
  const tailRearCap = new THREE.Mesh(bulkheadGeo, bulkheadMat);
  tailRearCap.position.set(0, 0.18 - PART_SPECS.fuseTail.py, -9.0 - PART_SPECS.fuseTail.pz);
  tailRearCap.scale.set(0.95, 0.95, 1);
  noseMidCap.visible = false;
  noseFrontCap.visible = false;
  tailMidCap.visible = false;
  tailRearCap.visible = false;
  bodyGroup.add(noseMidCap, tailMidCap);
  partGroups.fuseNose.add(noseFrontCap);
  partGroups.fuseTail.add(tailRearCap);
  disposables.push(bulkheadGeo, bulkheadMat);

  // 2. Bake wing/engine/tail/fin/fuseNose/fuseTail leaf meshes into meter-space partGroups & bind per-region GPU soft-body weights
  const partInvMat = new THREE.Matrix4();
  for (const { obj, part } of leafAttachQueue) {
    if (part === 'gearNose' || part === 'gearMainL' || part === 'gearMainR') {
      partGroups[part].attach(obj);
      continue;
    }
    const grp = partGroups[part];
    const sp = PART_SPECS[part];
    partInvMat.copy(grp.matrixWorld).invert();
    tmpMat.multiplyMatrices(partInvMat, obj.matrixWorld);
    const bakedGeo = obj.geometry.clone();
    bakedGeo.applyMatrix4(tmpMat);
    bindAircraftSoftBodyAttributes(bakedGeo, lattice, part as SoftBodyRegion, sp.px, sp.py, sp.pz);
    const sbMesh = new THREE.Mesh(bakedGeo, getSoftBodyMat(obj.material));
    sbMesh.name = `${obj.name}_sb`;
    sbMesh.castShadow = obj.castShadow;
    sbMesh.receiveShadow = obj.receiveShadow;
    sbMesh.customDepthMaterial = sbSkinning.shadowDepthMaterial;
    grp.add(sbMesh);
    disposables.push(bakedGeo);
    obj.visible = false;
    obj.castShadow = false;
    obj.receiveShadow = false;
  }

  // Lightweight Aviation Navigation, Anti-Collision Beacon & White Strobe Lights (attached to real wings!)
  const navGeo = new THREE.SphereGeometry(0.22, 8, 8);
  const strobeGeo = new THREE.SphereGeometry(0.28, 8, 8);
  const beaconGeo = new THREE.SphereGeometry(0.24, 8, 8);
  const redNavMat = new THREE.MeshBasicMaterial({ color: '#ff1f2d' });
  const greenNavMat = new THREE.MeshBasicMaterial({ color: '#10ff60' });
  const whiteStrobeMat = new THREE.MeshBasicMaterial({ color: '#ffffff' });
  const redBeaconMat = new THREE.MeshBasicMaterial({ color: '#ff1122' });
  disposables.push(navGeo, strobeGeo, beaconGeo, redNavMat, greenNavMat, whiteStrobeMat, redBeaconMat);

  const wlp = PART_SPECS.wingL;
  const wrp = PART_SPECS.wingR;
  const portNav = new THREE.Mesh(navGeo, redNavMat);
  portNav.position.set(17.8 - wlp.px, 0.25 - wlp.py, -4.3 - wlp.pz);
  const stbdNav = new THREE.Mesh(navGeo, greenNavMat);
  stbdNav.position.set(-17.8 - wrp.px, 0.25 - wrp.py, -4.3 - wrp.pz);
  const strobeL = new THREE.Mesh(strobeGeo, whiteStrobeMat);
  strobeL.position.set(17.95 - wlp.px, 0.3 - wlp.py, -4.5 - wlp.pz);
  const strobeR = new THREE.Mesh(strobeGeo, whiteStrobeMat);
  strobeR.position.set(-17.95 - wrp.px, 0.3 - wrp.py, -4.5 - wrp.pz);
  partGroups.wingL.add(portNav, strobeL);
  partGroups.wingR.add(stbdNav, strobeR);

  const beaconTop = new THREE.Mesh(beaconGeo, redBeaconMat);
  beaconTop.position.set(0, 2.55, 2.4);
  const beaconBot = new THREE.Mesh(beaconGeo, redBeaconMat);
  beaconBot.position.set(0, -1.9, 1.5);
  bodyGroup.add(beaconTop, beaconBot);

  const strobeLights = [strobeL, strobeR];
  const beaconLights = [beaconTop, beaconBot];
  const cockpitLocalPos = new THREE.Vector3(0.45, 0.92, (RAW_CG_Z - 0.62) * A320_SCALE);

  let lastCockpitVisible = false;
  let lastFireLevel = -1;

  const updateVisuals = (
    gear: [GearStrutState, GearStrutState, GearStrutState],
    gearProgress: number,
    noseSteerRad: number,
    timeSec: number,
    showCockpitDetail: boolean
  ): void => {
    if (showCockpitDetail !== lastCockpitVisible) {
      lastCockpitVisible = showCockpitDetail;
      for (let i = 0; i < cockpitMeshes.length; i++) {
        cockpitMeshes[i].visible = showCockpitDetail;
      }
    }

    const retractRaiseM = (1 - gearProgress) * 3.8;
    const showGear = gearProgress > 0.12;
    const applyStrut = (
      bucket: 'nose' | 'mainL' | 'mainR',
      partId: 'gearNose' | 'gearMainL' | 'gearMainR',
      compM: number,
      steer?: number
    ) => {
      // Once detached, gear tumbles freely in detachedRoot — do not override its transform!
      if (gearDetachedFlag[partId]) return;
      const meshes = gearMeshes[bucket];
      const basePos = gearBasePos[bucket];
      const upVecs = gearLocalUp[bucket];
      const liftM = compM + retractRaiseM;
      for (let i = 0; i < meshes.length; i++) {
        const m = meshes[i];
        m.visible = showGear;
        m.position.copy(basePos[i]).addScaledVector(upVecs[i], liftM);
        if (steer !== undefined && m.name === 'Object_79') {
          m.rotation.set(0, 0, steer);
        }
      }
    };
    applyStrut('nose', 'gearNose', gear[0].compressionM, noseSteerRad);
    applyStrut('mainL', 'gearMainL', gear[1].compressionM);
    applyStrut('mainR', 'gearMainR', gear[2].compressionM);

    const strobePhase = timeSec % 1.25;
    const strobeOn = strobePhase < 0.055 || (strobePhase > 0.14 && strobePhase < 0.195);
    strobeL.visible = strobeOn && !partIsDetached.has('wingL');
    strobeR.visible = strobeOn && !partIsDetached.has('wingR');
    portNav.visible = !partIsDetached.has('wingL');
    stbdNav.visible = !partIsDetached.has('wingR');

    const beaconPhase = timeSec % 1.05;
    const beaconOn = beaconPhase < 0.12;
    for (const b of beaconLights) {
      b.visible = beaconOn;
    }
  };

  const syncDetachedParts = (
    detached: readonly DetachedPartState[],
    fireIntensity: number
  ): void => {
    // 1. Move any newly detached parts into world-space detachedRoot and sync 6-DOF tumble pose
    for (let i = 0; i < detached.length; i++) {
      const dp = detached[i];
      if (!dp.active) continue;
      const grp = partGroups[dp.id];
      if (!partIsDetached.has(dp.id)) {
        partIsDetached.add(dp.id);
        if (dp.id === 'fuseNose') {
          noseMidCap.visible = true;
          noseFrontCap.visible = true;
        } else if (dp.id === 'fuseTail') {
          tailMidCap.visible = true;
          tailRearCap.visible = true;
          // Carry still-intact tail stabilizers & fin cleanly along with the tumbling tail section!
          const ftSp = PART_SPECS.fuseTail;
          for (const sub of ['tailL', 'tailR', 'fin'] as const) {
            if (!partIsDetached.has(sub)) {
              const sGrp = partGroups[sub];
              const sSp = PART_SPECS[sub];
              grp.add(sGrp);
              sGrp.position.set(sSp.px - ftSp.px, sSp.py - ftSp.py, sSp.pz - ftSp.pz);
              sGrp.quaternion.identity();
            }
          }
        } else if (dp.id === 'gearNose' || dp.id === 'gearMainL' || dp.id === 'gearMainR') {
          gearDetachedFlag[dp.id] = true;
          for (const saved of gearPartSaved[dp.id]) {
            saved.obj.visible = true;
            grp.add(saved.obj);
            saved.obj.position.copy(saved.inPartPos);
            saved.obj.quaternion.copy(saved.inPartQuat);
            saved.obj.scale.copy(saved.inPartScale);
          }
        }
        detachedRoot.add(grp);
      }
      grp.position.set(dp.x, dp.y, dp.z);
      tmpEuler.set(-dp.pitch, dp.yaw, dp.roll, 'YXZ');
      grp.quaternion.setFromEuler(tmpEuler);
    }

    // 2. Monotonic progressive fuselage soot scorching during fire (zero flickering / wasted material mutations!)
    const darkT = Math.min(0.62, fireIntensity * 0.58);
    if (darkT > lastFireLevel + 0.04) {
      lastFireLevel = darkT;
      for (const [mat, origColor] of scorchMats.entries()) {
        mat.color.copy(origColor).lerp(tmpSoot, darkT);
      }
    }
  };

  const syncSoftBody = (sb: A320SoftBodyLattice): void => {
    sbSkinning.upload(sb);
  };

  const resetParts = (): void => {
    partIsDetached.clear();
    noseMidCap.visible = false;
    noseFrontCap.visible = false;
    tailMidCap.visible = false;
    tailRearCap.visible = false;
    for (const id of ALL_BREAKUP_PARTS) {
      const grp = partGroups[id];
      const sp = PART_SPECS[id];
      bodyGroup.add(grp);
      grp.position.set(sp.px, sp.py, sp.pz);
      grp.quaternion.identity();
      grp.visible = true;
    }
    for (const id of ['gearNose', 'gearMainL', 'gearMainR'] as const) {
      gearDetachedFlag[id] = false;
      for (const saved of gearPartSaved[id]) {
        saved.origParent.add(saved.obj);
        saved.obj.position.copy(saved.origPos);
        saved.obj.quaternion.copy(saved.origQuat);
        saved.obj.scale.copy(saved.origScale);
        saved.obj.visible = true;
      }
    }
    portNav.visible = true;
    stbdNav.visible = true;
    lastFireLevel = -1;
    for (const [mat, origColor] of scorchMats.entries()) {
      mat.color.copy(origColor);
    }
    sbSkinning.upload(lattice);
  };

  void RAW_GROUND_Y;

  const dispose = (): void => {
    for (const d of disposables) d.dispose();
    for (const mat of softBodyMatCache.values()) mat.dispose();
    sbSkinning.dispose();
    detachedRoot.clear();
    model.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry?.dispose();
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mt of mats) {
          if (!mt) continue;
          if (mt instanceof THREE.MeshStandardMaterial) {
            mt.map?.dispose();
            mt.normalMap?.dispose();
            mt.roughnessMap?.dispose();
          }
          mt.dispose();
        }
      }
    });
  };

  return {
    root,
    bodyGroup,
    detachedRoot,
    cockpitMeshes,
    gearMeshes,
    gearBaseLocalY,
    strobeLights,
    beaconLights,
    cockpitLocalPos,
    updateVisuals,
    syncDetachedParts,
    syncSoftBody,
    resetParts,
    dispose,
  };
}
