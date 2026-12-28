import * as THREE from 'three';
import { BMW_DIMS, CRASH_EXTENSION_SPEC, GRID_MAP_SPEC, isCrashExtensionType } from './carConfig';
import { JBeamGpuSkinningState } from './jbeamGpuSkinning';
import { hoodOpenDisplacement, HoodPose } from './hoodPanel';
import { sampleLagoGroundHeight } from './lagoLayout';
import {
  driftSmokeIntensity,
  frontSmokeIntensity,
  skidAgeFade,
  skidMarkAlpha,
  tireSmokeProfile,
  visualRollPitch,
} from './driftRealism';
import { PanelKind, RigidAnchorRecord } from './loadGltfCar';
import {
  BreakGroupEvent,
  BreakGroupId,
  CrashTelemetry,
  GlassShatterEvent,
  ImpactBurstEvent,
  OBSTACLE_SPEC,
  RigidPose,
  ScrapeSparkEvent,
  SoftBodyCarPhysics,
  sampleWorldGroundHeight,
} from './softBodyPhysics';

import {
  applyGroundCoulombFriction,
  CarHullObb,
  computeExactGroundCentroidY,
  getDetachedPartRestAngles,
  resolveCarHullPushOut,
  resolvePoleCylinderBounce,
  sampleBoxHullPoints,
  sampleLocalHullPoints,
} from './debrisGrounding';
import {
  REPLAY_ANCHOR_OFFSET,
  REPLAY_ANCHOR_STRIDE,
  REPLAY_DAMAGE_OFFSET,
  REPLAY_DEBRIS_OFFSET,
  REPLAY_DEBRIS_STRIDE,
  REPLAY_DETACHED_OFFSET,
  REPLAY_DETACHED_STRIDE,
  REPLAY_MAX_ANCHORS,
  REPLAY_MAX_DEBRIS,
  REPLAY_MAX_DETACHED,
} from './replayBuffer';

/** Detached panel groups in replay visual-channel code order. */
export const REPLAY_DETACHED_GROUPS: BreakGroupId[] = [
  'bumper_F', 'bumper_R', 'grille_F', 'hood_hinge', 'fender_L', 'fender_R',
  'door_L_hinge', 'door_R_hinge', 'door_RL_hinge', 'door_RR_hinge',
  'trunk_hinge', 'headlight_L', 'headlight_R', 'mirror_L', 'mirror_R',
];

function fillCarHullObb(physics: SoftBodyCarPhysics, out: CarHullObb): void {
  const p = physics.livePose;
  out.cx = p.x;
  out.cy = Math.max(0.54, p.y);
  out.cz = p.z;
  out.rx = p.rx;
  out.ry = p.ry;
  out.rz = p.rz;
  out.ux = p.ux;
  out.uy = p.uy;
  out.uz = p.uz;
  out.fx = p.fx;
  out.fy = p.fy;
  out.fz = p.fz;
  out.halfW = BMW_DIMS.halfWidth * 0.90;
  out.halfH = 0.56;
  out.halfL = BMW_DIMS.halfLength * 0.88;
}

interface DetachedPartState {
  active: boolean;
  version: number;
  cx: number;
  cy: number;
  cz: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  vrz: number;
  extX: number;
  extY: number;
  extZ: number;
  hullPts: Float32Array;
  ageSec: number;
}

const PANEL_BODY = 0;
const PANEL_HOOD = 1;
const PANEL_FENDER_L = 2;
const PANEL_FENDER_R = 3;
const PANEL_BUMPER_F = 4;
const PANEL_GRILLE_F = 5;
const PANEL_RAD_SUPPORT = 6;
const PANEL_ENGINE = 7;
const PANEL_DOOR_L = 8;
const PANEL_DOOR_R = 9;
const PANEL_DOOR_GLASS_L = 10;
const PANEL_DOOR_GLASS_R = 11;
const PANEL_ROOF = 12;
const PANEL_TRUNK = 13;
const PANEL_BUMPER_R = 14;
const PANEL_OTHER = 15;
const PANEL_HEADLIGHT_L = 16;
const PANEL_HEADLIGHT_R = 17;
const PANEL_MIRROR_L = 18;
const PANEL_MIRROR_R = 19;
const PANEL_WINDSHIELD = 20;
const PANEL_REAR_GLASS = 21;
const PANEL_DOOR_RL = 22;
const PANEL_DOOR_RR = 23;

function panelToCode(panel: PanelKind): number {
  switch (panel) {
    case 'body': return PANEL_BODY;
    case 'hood': return PANEL_HOOD;
    case 'fenderL': return PANEL_FENDER_L;
    case 'fenderR': return PANEL_FENDER_R;
    case 'bumperF': return PANEL_BUMPER_F;
    case 'grilleF': return PANEL_GRILLE_F;
    case 'radSupport': return PANEL_RAD_SUPPORT;
    case 'engine': return PANEL_ENGINE;
    case 'doorL': return PANEL_DOOR_L;
    case 'doorR': return PANEL_DOOR_R;
    case 'doorRL': return PANEL_DOOR_RL;
    case 'doorRR': return PANEL_DOOR_RR;
    case 'doorGlassL': return PANEL_DOOR_GLASS_L;
    case 'doorGlassR': return PANEL_DOOR_GLASS_R;
    case 'roof': return PANEL_ROOF;
    case 'trunk': return PANEL_TRUNK;
    case 'bumperR': return PANEL_BUMPER_R;
    case 'headlightL': return PANEL_HEADLIGHT_L;
    case 'headlightR': return PANEL_HEADLIGHT_R;
    case 'mirrorL': return PANEL_MIRROR_L;
    case 'mirrorR': return PANEL_MIRROR_R;
    case 'windshield': return PANEL_WINDSHIELD;
    case 'rearGlass': return PANEL_REAR_GLASS;
    default: return PANEL_OTHER;
  }
}

interface DeformableMeshRecord {
  mesh: THREE.Mesh;
  panel: PanelKind;
  panelCode: number;
  breakGroup: BreakGroupId | null;
  posAttr: THREE.BufferAttribute;
  normAttr: THREE.BufferAttribute | null;
  colorAttr: THREE.BufferAttribute | null;
  damageAttr: THREE.BufferAttribute | null;
  restLocalPos: Float32Array;
  restLocalNorm: Float32Array | null;
  restCarPos: Float32Array;
  restMeshPos: THREE.Vector3;
  restMeshQuat: THREE.Quaternion;
  restMeshScale: THREE.Vector3;
  detachedLocalCarPos: Float32Array | null; // Crumpled vertices centered at detached centroid!
  detachedVersion: number;
  wasDetached: boolean;
  replayAttached: boolean;
  parentOffsetX: number;
  parentOffsetY: number;
  parentOffsetZ: number;
  nodeIdx3: Uint16Array; // 8 JBeam node indices pre-multiplied by 3 per vertex
  nodeW: Float32Array; // 8 trilinear weights per vertex
  dmgIdx: Uint8Array; // 2 nearest damage node indices per vertex
  creaseData: Float32Array; // Precomputed smooth C1 sheet-metal macro waves
  fromCarElements: Float32Array;
  hasFrontZone: boolean;
  isExteriorVisible: boolean;
  hadColorMod: boolean;
  hadSoot: boolean;
  restMinZ: number;
  restMaxZ: number;
}

function panelToBreakGroup(panel: PanelKind): BreakGroupId | null {
  if (panel === 'bumperF') return 'bumper_F';
  if (panel === 'bumperR') return 'bumper_R';
  if (panel === 'grilleF') return 'grille_F';
  if (panel === 'hood') return 'hood_hinge';
  if (panel === 'fenderL') return 'fender_L';
  if (panel === 'fenderR') return 'fender_R';
  if (panel === 'doorL') return 'door_L_hinge';
  if (panel === 'doorR') return 'door_R_hinge';
  if (panel === 'doorRL') return 'door_RL_hinge';
  if (panel === 'doorRR') return 'door_RR_hinge';
  if (panel === 'trunk') return 'trunk_hinge';
  if (panel === 'headlightL') return 'headlight_L';
  if (panel === 'headlightR') return 'headlight_R';
  if (panel === 'mirrorL') return 'mirror_L';
  if (panel === 'mirrorR') return 'mirror_R';
  return null;
}

export interface DeformationStats {
  totalMeshes: number;
  totalVertices: number;
  engineMeshes: number;
  engineVertices: number;
  engineAvgDispCm: number;
  engineMaxDispCm: number;
  engineZCompressionCm: number;
}

export interface PerfStats {
  skinnedMeshes: number;
  skinnedVertices: number;
  lastUpdateMs: number;
  avgUpdateMs: number;
  peakUpdateMs: number;
  updateCalls: number;
}

const _basisMat = new THREE.Matrix4();
const _poseQuat = new THREE.Quaternion();

function applyRigidPoseToGroup(group: THREE.Group, pose: RigidPose): void {
  group.position.set(pose.x, pose.y, pose.z);
  _basisMat.set(
    pose.rx, pose.ux, pose.fx, 0,
    pose.ry, pose.uy, pose.fy, 0,
    pose.rz, pose.uz, pose.fz, 0,
    0, 0, 0, 1
  );
  _poseQuat.setFromRotationMatrix(_basisMat);
  group.quaternion.copy(_poseQuat);
}

/**
 * High-speed precomputed 8-node JBeam cage vertex skinner covering 100% of vehicle parts
 * (body, hood, fenders, bumper, grille, engine, engine bay, radiator, intercooler, subframe,
 * struts, headlights, taillights, mirrors, doors, door panels, interior, seats, steering wheel):
 *  - O(1) rigid travel during pre-impact 100 m run-up (zero vertex writes before impact!)
 *  - Precomputed flat typed-array node weights for smooth 400k+ vertex full-car deformation
 *  - Dedicated mechanical crush for engine / radiator / intercooler (stays tucked under V-folded hood!)
 *  - Preserves mirror-smooth factory studio normals on undamaged rear/cabin panels
 */
export class CarMeshDeformer {
  private readonly records: DeformableMeshRecord[] = [];
  private readonly bodyAssembly: THREE.Group | null;
  // drft_realism display-pose scratch (visual roll/pitch gain, no alloc).
  private readonly displayPose: RigidPose = {
    x: 0, y: 0, z: 0,
    rx: 1, ry: 0, rz: 0,
    ux: 0, uy: 1, uz: 0,
    fx: 0, fy: 0, fz: 1,
    yawRad: 0, damage: 0,
  };
  private readonly gpuSkin: JBeamGpuSkinningState | null;
  private readonly nodeDisp: Float32Array;
  private readonly nodeDmg: Float32Array;
  private readonly nodeBend: Float32Array;
  private readonly nodeAbrasion: Float32Array;
  private readonly detachedStates = new Map<BreakGroupId, DetachedPartState>();
  private readonly rotEuler = new THREE.Euler();
  private readonly rotMat = new THREE.Matrix4();
  private normalCursor = 0;
  private impactFrameCounter = 0;
  private hasVertexDeformed = false;
  private settledFinalized = false;
  // Replay visual override: recorded damage state replaces live fields
  // (node damage/bend/abrasion, glass, hinges, chassis split, fire) and
  // recorded detached-panel poses replace live detached states, so the
  // approach replays intact instead of already deformed with parts on
  // the ground. Null outside replay.
  private replayVisual: Float32Array | null = null;
  private replayNodeState: Float32Array | null = null;
  private readonly replayDetachedPresent = new Set<BreakGroupId>();
  private totalSkinnedVertices = 0;
  private lastUpdateMs = 0;
  private totalUpdateMs = 0;
  private peakUpdateMs = 0;
  private updateCalls = 0;

  constructor(
    carRoot: THREE.Object3D,
    targetGroups: THREE.Object3D[],
    physics: SoftBodyCarPhysics,
    explicitPanelMeshes?: Array<{ mesh: THREE.Mesh; panel: PanelKind }>,
    bodyAssembly?: THREE.Group,
    gpuSkin?: JBeamGpuSkinningState,
    carPaintMaterial?: THREE.Material,
    carScale: { sx: number; sy: number; sz: number } = { sx: 1, sy: 1, sz: 1 }
  ) {
    this.bodyAssembly = bodyAssembly ?? null;
    this.gpuSkin = gpuSkin ?? null;
    this.nodeDisp = new Float32Array(physics.nodes.length * 3);
    this.nodeDmg = new Float32Array(physics.nodes.length);
    this.nodeBend = new Float32Array(physics.nodes.length);
    this.nodeAbrasion = new Float32Array(physics.nodes.length);

    carRoot.updateMatrixWorld(true);
    const invRootWorld = new THREE.Matrix4().copy(carRoot.matrixWorld).invert();
    const toCar = new THREE.Matrix4();
    const fromCar = new THREE.Matrix4();
    const v = new THREE.Vector3();

    const addMeshRecord = (obj: THREE.Mesh, panel: PanelKind) => {
      const geom = obj.geometry;
      const posAttr = geom.getAttribute('position');
      if (!(posAttr instanceof THREE.BufferAttribute)) return;

      toCar.multiplyMatrices(invRootWorld, obj.matrixWorld);
      fromCar.copy(toCar).invert();

      const count = posAttr.count;
      const restLocalPos = new Float32Array(count * 3);
      const restCarPos = new Float32Array(count * 3);
      const nodeIdx3 = new Uint16Array(count * 8);
      const nodeW = new Float32Array(count * 8);
      const dmgIdx = new Uint8Array(count * 2);
      const creaseData = new Float32Array(count * 4);

      const useGpu = this.gpuSkin !== null;
      const pCode = panelToCode(panel);

      let gpuIdx0: Float32Array | null = null;
      let gpuW0: Float32Array | null = null;
      let gpuIdx1: Float32Array | null = null;
      let gpuW1: Float32Array | null = null;
      let gpuMeta: Float32Array | null = null;
      if (useGpu) {
        gpuIdx0 = new Float32Array(count * 4);
        gpuW0 = new Float32Array(count * 4);
        gpuIdx1 = new Float32Array(count * 4);
        gpuW1 = new Float32Array(count * 4);
        gpuMeta = new Float32Array(count * 4);
      } else {
        posAttr.setUsage(THREE.DynamicDrawUsage);
      }

      let hasFrontZone = false;
      let restMinZ = Infinity;
      let restMaxZ = -Infinity;

      const isUnderhoodMech = panel === 'engine' || panel === 'radSupport';
      const isExteriorVisible = !isUnderhoodMech;
      const skinZone = isUnderhoodMech ? 'engineBay' : 'exterior';

      for (let i = 0; i < count; i++) {
        const lx = posAttr.getX(i);
        const ly = posAttr.getY(i);
        const lz = posAttr.getZ(i);
        const i3 = i * 3;
        restLocalPos[i3] = lx;
        restLocalPos[i3 + 1] = ly;
        restLocalPos[i3 + 2] = lz;

        v.set(lx, ly, lz).applyMatrix4(toCar);
        restCarPos[i3] = v.x;
        restCarPos[i3 + 1] = v.y;
        restCarPos[i3 + 2] = v.z;

        const cageX = v.x * carScale.sx;
        const cageY = v.y * carScale.sy;
        const cageZ = 2.397 - (2.397 - v.z) * carScale.sz;

        if (cageZ > -0.75) hasFrontZone = true;
        if (v.z < restMinZ) restMinZ = v.z;
        if (v.z > restMaxZ) restMaxZ = v.z;

        const broadA = Math.sin(cageX * 2.4 + cageZ * 2.9 + 0.35);
        const broadB = Math.cos(cageX * 3.1 - cageZ * 2.5 + cageY * 2.0);
        const i4 = i * 4;
        creaseData[i4] = broadA;
        creaseData[i4 + 1] = broadA * 0.65 + broadB * 0.35;
        creaseData[i4 + 2] = 0.5 + 0.5 * Math.sin(cageX * 2.8 + cageZ * 3.4 + cageY * 2.0);
        creaseData[i4 + 3] = Math.sin(cageX * 2.0 + 0.45);

        const binding = physics.computeSkinBinding(cageX, cageY, cageZ, skinZone);
        const i8 = i * 8;
        for (let k = 0; k < 8; k++) {
          nodeIdx3[i8 + k] = binding.idx[k] * 3;
          nodeW[i8 + k] = binding.w[k];
        }
        const i2 = i * 2;
        dmgIdx[i2] = binding.dmgA;
        dmgIdx[i2 + 1] = binding.dmgB;

        if (useGpu && gpuIdx0 && gpuW0 && gpuIdx1 && gpuW1 && gpuMeta) {
          gpuIdx0[i4] = binding.idx[0];
          gpuIdx0[i4 + 1] = binding.idx[1];
          gpuIdx0[i4 + 2] = binding.idx[2];
          gpuIdx0[i4 + 3] = binding.idx[3];
          gpuW0[i4] = binding.w[0];
          gpuW0[i4 + 1] = binding.w[1];
          gpuW0[i4 + 2] = binding.w[2];
          gpuW0[i4 + 3] = binding.w[3];

          gpuIdx1[i4] = binding.idx[4];
          gpuIdx1[i4 + 1] = binding.idx[5];
          gpuIdx1[i4 + 2] = binding.idx[6];
          gpuIdx1[i4 + 3] = binding.idx[7];
          gpuW1[i4] = binding.w[4];
          gpuW1[i4 + 1] = binding.w[5];
          gpuW1[i4 + 2] = binding.w[6];
          gpuW1[i4 + 3] = binding.w[7];

          gpuMeta[i4] = pCode;
          gpuMeta[i4 + 1] = binding.dmgA;
          gpuMeta[i4 + 2] = binding.dmgB;
          gpuMeta[i4 + 3] = 0;
        }
      }

      if (useGpu && this.gpuSkin && gpuIdx0 && gpuW0 && gpuIdx1 && gpuW1 && gpuMeta) {
        geom.setAttribute('aRestCarPos', new THREE.BufferAttribute(restCarPos, 3));
        geom.setAttribute('aNodeIdx0', new THREE.BufferAttribute(gpuIdx0, 4));
        geom.setAttribute('aNodeW0', new THREE.BufferAttribute(gpuW0, 4));
        geom.setAttribute('aNodeIdx1', new THREE.BufferAttribute(gpuIdx1, 4));
        geom.setAttribute('aNodeW1', new THREE.BufferAttribute(gpuW1, 4));
        geom.setAttribute('aJBeamMeta', new THREE.BufferAttribute(gpuMeta, 4));

        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m) {
            this.gpuSkin.patchMaterial(m, carPaintMaterial !== undefined && m === carPaintMaterial);
          }
        }
        if (obj.castShadow) {
          obj.customDepthMaterial = this.gpuSkin.shadowDepthMaterial;
        }
      }

      const normAttrRaw = geom.getAttribute('normal');
      const normAttr = normAttrRaw instanceof THREE.BufferAttribute ? normAttrRaw : null;
      if (normAttr && !useGpu) normAttr.setUsage(THREE.DynamicDrawUsage);
      const restLocalNorm = normAttr ? new Float32Array(normAttr.array as Float32Array) : null;

      let colorAttr: THREE.BufferAttribute | null = null;
      let damageAttr: THREE.BufferAttribute | null = null;
      const mat = obj.material as THREE.Material | undefined;
      if (!useGpu && mat && (mat as THREE.MeshPhysicalMaterial).vertexColors) {
        const colors = new Float32Array(count * 3);
        colors.fill(1.0);
        colorAttr = new THREE.BufferAttribute(colors, 3);
        colorAttr.setUsage(THREE.DynamicDrawUsage);
        geom.setAttribute('color', colorAttr);

        const existingDmg = geom.getAttribute('aDamage');
        if (existingDmg instanceof THREE.BufferAttribute && existingDmg.count === count) {
          damageAttr = existingDmg;
          (damageAttr.array as Float32Array).fill(0);
        } else {
          damageAttr = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
          geom.setAttribute('aDamage', damageAttr);
        }
        damageAttr.setUsage(THREE.DynamicDrawUsage);
        geom.setAttribute('aRestPos', new THREE.BufferAttribute(restCarPos, 3));
      }

      // Compute parent offset in car space (0 for deformableGroup; pivot pos for doorL/doorR)
      const parentOffsetX = toCar.elements[12];
      const parentOffsetY = toCar.elements[13];
      const parentOffsetZ = toCar.elements[14];

      obj.frustumCulled = false;
      this.totalSkinnedVertices += count;

      this.records.push({
        mesh: obj,
        panel,
        panelCode: pCode,
        breakGroup: panelToBreakGroup(panel),
        posAttr,
        normAttr,
        colorAttr,
        damageAttr,
        restLocalPos,
        restLocalNorm,
        restCarPos,
        restMeshPos: obj.position.clone(),
        restMeshQuat: obj.quaternion.clone(),
        restMeshScale: obj.scale.clone(),
        detachedLocalCarPos: null,
        detachedVersion: -1,
        wasDetached: false,
        replayAttached: false,
        parentOffsetX,
        parentOffsetY,
        parentOffsetZ,
        nodeIdx3,
        nodeW,
        dmgIdx,
        creaseData,
        fromCarElements: new Float32Array(fromCar.elements),
        hasFrontZone,
        isExteriorVisible,
        hadColorMod: false,
        hadSoot: false,
        restMinZ,
        restMaxZ,
      });
    };

    if (explicitPanelMeshes && explicitPanelMeshes.length > 0) {
      for (const item of explicitPanelMeshes) {
        addMeshRecord(item.mesh, item.panel);
      }
    } else {
      for (const rootGroup of targetGroups) {
        rootGroup.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh)) return;
          addMeshRecord(obj, 'body');
        });
      }
    }
  }

  public handleBreakGroupEvents(events: BreakGroupEvent[], physics: SoftBodyCarPhysics): void {
    if (events.length === 0) return;
    physics.fillNodeStateBuffers(this.nodeDisp, this.nodeDmg, this.nodeBend, this.nodeAbrasion);
    const nDisp = this.nodeDisp;

    for (const ev of events) {
      if (
        ev.group !== 'bumper_F' &&
        ev.group !== 'bumper_R' &&
        ev.group !== 'grille_F' &&
        ev.group !== 'hood_hinge' &&
        ev.group !== 'fender_L' &&
        ev.group !== 'fender_R' &&
        ev.group !== 'door_L_hinge' &&
        ev.group !== 'door_R_hinge' &&
        ev.group !== 'door_RL_hinge' &&
        ev.group !== 'door_RR_hinge' &&
        ev.group !== 'trunk_hinge' &&
        ev.group !== 'headlight_L' &&
        ev.group !== 'headlight_R' &&
        ev.group !== 'mirror_L' &&
        ev.group !== 'mirror_R'
      ) {
        continue;
      }
      if (this.detachedStates.has(ev.group)) continue;

      // Compute exact live deformed world centroid across all meshes belonging to this breakGroup
      let sumX = 0;
      let sumY = 0;
      let sumZ = 0;
      let totalSamples = 0;
      const groupRecs: DeformableMeshRecord[] = [];
      for (let r = 0; r < this.records.length; r++) {
        const rec = this.records[r];
        if (rec.breakGroup !== ev.group) continue;
        groupRecs.push(rec);
        const rest = rec.restCarPos;
        const idx3 = rec.nodeIdx3;
        const w = rec.nodeW;
        const count = rec.posAttr.count;
        const stride = Math.max(1, Math.floor(count / 64));
        for (let i = 0; i < count; i += stride) {
          const i3 = i * 3;
          const i8 = i * 8;
          let wx = rest[i3];
          let wy = rest[i3 + 1];
          let wz = rest[i3 + 2];
          for (let k = 0; k < 8; k++) {
            const ni = idx3[i8 + k];
            const wk = w[i8 + k];
            wx += nDisp[ni] * wk;
            wy += nDisp[ni + 1] * wk;
            wz += nDisp[ni + 2] * wk;
          }
          sumX += wx;
          sumY += wy;
          sumZ += wz;
          totalSamples++;
        }
      }
      if (groupRecs.length === 0 || totalSamples === 0) continue;

      const cx = sumX / totalSamples;
      const cy = sumY / totalSamples;
      const cz = sumZ / totalSamples;

      // Freeze each mesh's ALREADY-CRUMPLED deformed world vertices relative to (cx, cy, cz),
      // adding permanent crash-energy twist/buckling so detached bumpers look violently mangled, NEVER showroom-clean!
      let maxAbsX = 0.05;
      let maxAbsY = 0.05;
      let maxAbsZ = 0.05;
      const isFrontFascia = ev.group === 'bumper_F' || ev.group === 'grille_F';
      const crushAmp = Math.min(1.5, Math.max(0.55, ev.intensity));
      const detachedRelArrays: Float32Array[] = [];
      for (const rec of groupRecs) {
        const rest = rec.restCarPos;
        const idx3 = rec.nodeIdx3;
        const w = rec.nodeW;
        const cData = rec.creaseData;
        const count = rec.posAttr.count;
        const rel = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
          const i3 = i * 3;
          const i8 = i * 8;
          let wx = rest[i3];
          let wy = rest[i3 + 1];
          let wz = rest[i3 + 2];
          for (let k = 0; k < 8; k++) {
            const ni = idx3[i8 + k];
            const wk = w[i8 + k];
            wx += nDisp[ni] * wk;
            wy += nDisp[ni + 1] * wk;
            wz += nDisp[ni + 2] * wk;
          }
          let rx = wx - cx;
          let ry = wy - cy;
          let rz = wz - cz;
          if (isFrontFascia) {
            const i4 = i * 4;
            const smoothWave = cData[i4 + 1];
            // Smooth, continuous macro V-bend & corner twist (ZERO high-frequency sawtooth spikes!)
            const uCenter = Math.max(0, 1 - Math.abs(rx) / 0.88);
            const centerFold = uCenter * uCenter * (3 - 2 * uCenter);
            const cornerTwist = rx > 0.2 ? (rx - 0.2) * 0.22 * crushAmp : 0;
            rz -= centerFold * 0.14 * crushAmp;
            ry += (-cornerTwist * 0.42 + smoothWave * 0.012) * crushAmp;
            rx *= 1 - 0.08 * crushAmp;
          }
          rel[i3] = rx;
          rel[i3 + 1] = ry;
          rel[i3 + 2] = rz;
          if (Math.abs(rx) > maxAbsX) maxAbsX = Math.abs(rx);
          if (Math.abs(ry) > maxAbsY) maxAbsY = Math.abs(ry);
          if (Math.abs(rz) > maxAbsZ) maxAbsZ = Math.abs(rz);
        }
        detachedRelArrays.push(rel);
        rec.detachedLocalCarPos = rel;
        rec.detachedVersion = -1;
        rec.wasDetached = true;
        if (this.gpuSkin) {
          // Freeze once-crumpled centered geometry directly into posAttr so GPU leaves it alone & mesh moves O(1)!
          // Preserve authored vertex normals (never run computeVertexNormals on GLTF meshes that may have mirrored winding!)
          (rec.posAttr.array as Float32Array).set(rel);
          rec.posAttr.needsUpdate = true;
          this.gpuSkin.setPanelDetached(rec.panelCode, true);
        }
      }

      const hullPts = sampleLocalHullPoints(detachedRelArrays, 28);

      // Start detached part at its EXACT live crumpled world position & orientation (ZERO teleport pop!)
      // Keep detached front parts visibly in front of solid barrier wall face so they never vanish inside concrete
      const isOpenWorld =
        physics.enableWorldObstacles || physics.lagoMapMode || physics.highwayMapMode;
      const spawnCz =
        !isOpenWorld && physics.impactType === 'full'
          ? Math.min(cz, GRID_MAP_SPEC.wallFrontZ - Math.min(0.32, maxAbsZ * 0.72))
          : cz;
      const terrainAtSpawn = physics.lagoMapMode ? sampleLagoGroundHeight(cx, spawnCz) : 0;
      this.rotMat.identity();
      const minSpawnCy = computeExactGroundCentroidY(terrainAtSpawn, hullPts, this.rotMat.elements, 0.008);
      const detState: DetachedPartState = {
        active: true,
        version: 1,
        cx,
        cy: Math.max(minSpawnCy, cy),
        cz: spawnCz,
        vx: ev.vx,
        vy: ev.vy,
        vz: ev.vz,
        rx: 0,
        ry: 0,
        rz: 0,
        vrx: ev.angX,
        vry: ev.angY,
        vrz: ev.angZ,
        extX: Math.min(0.95, maxAbsX),
        extY: Math.min(0.45, maxAbsY),
        extZ: Math.min(0.45, maxAbsZ),
        hullPts,
        ageSec: 0,
      };
      this.detachedStates.set(ev.group, detState);

      if (this.gpuSkin) {
        for (const rec of groupRecs) {
          this.applyDetachedRecordTransform(rec, detState);
        }
      }
    }
  }

  public stepDetachedParts(dt: number, physics?: SoftBodyCarPhysics): boolean {
    if (this.detachedStates.size === 0) return false;
    const impactType = physics?.impactType ?? 'full';
    const isFreeDriveWorld =
      physics?.enableWorldObstacles === true ||
      physics?.lagoMapMode === true ||
      physics?.highwayMapMode === true;
    const backstopOff = isCrashExtensionType(impactType)
      ? CRASH_EXTENSION_SPEC[impactType].backstopOffset
      : impactType === 'ramp'
        ? OBSTACLE_SPEC.ramp.backstopOffset
        : impactType === 'pillars'
          ? OBSTACLE_SPEC.pillars.backstopOffset
          : impactType === 'blocks'
            ? OBSTACLE_SPEC.blocks.backstopOffset
            : impactType === 'wedge'
              ? OBSTACLE_SPEC.wedge.backstopOffset
              : impactType === 'bumps'
                ? OBSTACLE_SPEC.bumps.backstopOffset
                : impactType === 'pole' || impactType === 'side-pole'
                  ? 5.0
                  : impactType === 'side-mdb' || impactType === 'c2c-headon' || impactType === 'c2c-tbone'
                    ? 12.0
                    : impactType === 'full'
                      ? 0
                      : 4.5;
    // Never clamp detached parts to the isolated barrier wallZ when driving in the open Free-Drive proving ground!
    const wallZ = isFreeDriveWorld ? 1e6 : GRID_MAP_SPEC.wallFrontZ + backstopOff;
    let anyMoving = false;
    const clampedDt = Math.min(0.04, Math.max(0.0005, dt));
    const airDrag = Math.exp(-0.55 * clampedDt);

    const hasPole =
      !isFreeDriveWorld && (impactType === 'pole' || impactType === 'side-pole');
    const poleX = physics?.laneOffsetX ?? 0;
    const poleZ = GRID_MAP_SPEC.wallFrontZ + 0.20;
    const poleBounceBuf = { x: 0, z: 0, vx: 0, vz: 0 };
    const hullObb: CarHullObb = {
      cx: 0, cy: 0.65, cz: 0,
      rx: 1, ry: 0, rz: 0,
      ux: 0, uy: 1, uz: 0,
      fx: 0, fy: 0, fz: 1,
      halfW: 0.85, halfH: 0.56, halfL: 2.0,
    };
    const hasHull = Boolean(physics);
    if (physics) fillCarHullObb(physics, hullObb);
    const hullBuf = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
    const fricBuf = { vx: 0, vz: 0 };

    for (const [groupId, st] of this.detachedStates.entries()) {
      if (!st.active) continue;

      st.ageSec += clampedDt;
      // Late settle damping: a panel still airborne seconds after the
      // crash is usually trapped in a hull push-out / bounce loop against
      // the wreck (seen hovering at 7 s after a 160). Extra gravity +
      // velocity/angular damping after 2.5 s kills the loop so it lands
      // and flattens; the first seconds of flight are untouched.
      const lateSettle = st.ageSec > 2.5;
      st.vy -= 9.81 * (lateSettle ? 1.6 : 1.0) * clampedDt;
      if (lateSettle) {
        const damp = Math.exp(-2.2 * clampedDt);
        st.vx *= damp;
        st.vz *= damp;
        if (st.vy > 0) st.vy *= damp;
        st.vrx *= damp;
        st.vry *= damp;
        st.vrz *= damp;
      }
      st.vx *= airDrag;
      st.vz *= airDrag;
      st.cx += st.vx * clampedDt;
      st.cy += st.vy * clampedDt;
      st.cz += st.vz * clampedDt;

      // Rigid car-hull OBB deflection so detached hoods, trunks, bumpers, and doors NEVER clip through the car!
      if (hasHull) {
        hullBuf.x = st.cx;
        hullBuf.y = st.cy;
        hullBuf.z = st.cz;
        hullBuf.vx = st.vx;
        hullBuf.vy = st.vy;
        hullBuf.vz = st.vz;
        const partHullR = Math.min(0.28, Math.max(0.10, Math.min(st.extX, st.extZ) * 0.42));
        if (resolveCarHullPushOut(hullBuf, hullObb, partHullR, 0.22)) {
          st.cx = hullBuf.x;
          st.cy = hullBuf.y;
          st.cz = hullBuf.z;
          st.vx = hullBuf.vx;
          st.vy = hullBuf.vy;
          st.vz = hullBuf.vz;
          st.vry += (st.cx >= hullObb.cx ? 1 : -1) * 0.65;
        }
      }

      // Rigid steel pole cylindrical deflection so torn bumpers/grilles scatter around the pole
      if (hasPole) {
        poleBounceBuf.x = st.cx;
        poleBounceBuf.z = st.cz;
        poleBounceBuf.vx = st.vx;
        poleBounceBuf.vz = st.vz;
        const partPoleR = 0.22 + Math.min(0.28, Math.max(st.extX, st.extZ) * 0.32);
        if (resolvePoleCylinderBounce(poleBounceBuf, poleX, poleZ, partPoleR, 0.26)) {
          st.cx = poleBounceBuf.x;
          st.cz = poleBounceBuf.z;
          st.vx = poleBounceBuf.vx;
          st.vz = poleBounceBuf.vz;
          st.vry += (st.cx >= poleX ? 1 : -1) * 1.4;
        }
      }

      // Barrier wall bounce so detached bumpers/hoods bounce visibly IN FRONT OF the concrete wall (never hidden inside!)
      const wallFaceLimit = wallZ - Math.min(0.40, st.extZ * 0.80);
      if (st.cz > wallFaceLimit) {
        st.cz = wallFaceLimit;
        if (st.vz > 0) {
          st.vz = -st.vz * 0.24;
          st.vx *= 0.74;
        }
      }

      // Integrate rotation BEFORE computing exact rotated lowest hull vertex so contact is exact every frame
      st.rx += st.vrx * clampedDt;
      st.ry += st.vry * clampedDt;
      st.rz += st.vrz * clampedDt;

      this.rotEuler.set(st.rx, st.ry, st.rz, 'YXZ');
      this.rotMat.makeRotationFromEuler(this.rotEuler);
      const terrainY = physics?.lagoMapMode ? sampleLagoGroundHeight(st.cx, st.cz) : 0;
      let groundClearY = computeExactGroundCentroidY(terrainY, st.hullPts, this.rotMat.elements, 0.008);

      const { targetRx: targetFlatX, targetRz: targetFlatZ } = getDetachedPartRestAngles(
        groupId,
        st.rx,
        st.rz
      );

      // Heavy steel tarmac thud, Coulomb metal-on-concrete scraping friction & gravity flat-settling torque
      if (st.cy <= groundClearY) {
        st.cy = groundClearY;
        const isLargeFlatPanel =
          groupId === 'trunk_hinge' ||
          groupId === 'hood_hinge' ||
          groupId === 'door_L_hinge' ||
          groupId === 'door_R_hinge';
        if (Math.abs(st.vy) > 0.62) {
          st.vy = -st.vy * (isLargeFlatPanel ? 0.16 : 0.20);
          st.vx *= 0.56;
          st.vz *= 0.56;
          st.vrx *= 0.42;
          st.vry *= 0.52;
          st.vrz *= 0.42;
        } else {
          st.vy = 0;
          fricBuf.vx = st.vx;
          fricBuf.vz = st.vz;
          applyGroundCoulombFriction(fricBuf, isLargeFlatPanel ? 10.4 : 8.6, clampedDt);
          st.vx = fricBuf.vx;
          st.vz = fricBuf.vz;
          st.vry *= Math.exp(-8.5 * clampedDt);
          const flatLerp = 1 - Math.exp(-10.5 * clampedDt);
          st.rx += (targetFlatX - st.rx) * flatLerp;
          st.rz += (targetFlatZ - st.rz) * flatLerp;
          st.vrx *= Math.exp(-12.5 * clampedDt);
          st.vrz *= Math.exp(-12.5 * clampedDt);
          // Recompute exact ground height for the post-lerp orientation so lowest vertex stays flush
          this.rotEuler.set(st.rx, st.ry, st.rz, 'YXZ');
          this.rotMat.makeRotationFromEuler(this.rotEuler);
          groundClearY = computeExactGroundCentroidY(terrainY, st.hullPts, this.rotMat.elements, 0.008);
          st.cy = groundClearY;
        }
      }

      const flatErr = Math.abs(st.rx - targetFlatX) + Math.abs(st.rz - targetFlatZ);
      const speedSq =
        st.vx * st.vx +
        st.vy * st.vy +
        st.vz * st.vz +
        (st.vrx * st.vrx + st.vry * st.vry + st.vrz * st.vrz) * 0.04;
      const airborne = st.cy > groundClearY + 0.012;
      st.version++;
      // NEVER deactivate a detached part while it is still airborne or tilted!
      if (airborne || speedSq > 0.010 || flatErr > 0.025) {
        anyMoving = true;
      } else {
        st.rx = targetFlatX;
        st.rz = targetFlatZ;
        st.vx = st.vy = st.vz = 0;
        st.vrx = st.vry = st.vrz = 0;
        this.rotEuler.set(st.rx, st.ry, st.rz, 'YXZ');
        this.rotMat.makeRotationFromEuler(this.rotEuler);
        st.cy = computeExactGroundCentroidY(terrainY, st.hullPts, this.rotMat.elements, 0.008);
        st.active = false;
      }
    }

    // Write detached rigid-body transforms ONLY for detached parts whose state version changed!
    for (let r = 0; r < this.records.length; r++) {
      const rec = this.records[r];
      if (!rec.breakGroup || !rec.detachedLocalCarPos) continue;
      const st = this.detachedStates.get(rec.breakGroup);
      if (!st || rec.detachedVersion === st.version) continue;
      this.applyDetachedRecordTransform(rec, st);
    }

    return anyMoving;
  }

  private applyDetachedRecordTransform(rec: DeformableMeshRecord, st: DetachedPartState): void {
    const rel = rec.detachedLocalCarPos;
    if (!rel || rec.detachedVersion === st.version) return;
    rec.detachedVersion = st.version;

    // O(1) hardware rigid-body transform when GPU skinning is active (zero per-vertex CPU loop!)
    if (this.gpuSkin) {
      rec.mesh.position.set(
        st.cx - rec.parentOffsetX,
        st.cy - rec.parentOffsetY,
        st.cz - rec.parentOffsetZ
      );
      rec.mesh.rotation.order = 'YXZ';
      rec.mesh.rotation.set(st.rx, st.ry, st.rz);
      return;
    }

    this.rotEuler.set(st.rx, st.ry, st.rz, 'YXZ');
    this.rotMat.makeRotationFromEuler(this.rotEuler);
    const rm = this.rotMat.elements;
    const r0 = rm[0], r1 = rm[1], r2 = rm[2];
    const r4 = rm[4], r5 = rm[5], r6 = rm[6];
    const r8 = rm[8], r9 = rm[9], r10 = rm[10];

    const e = rec.fromCarElements;
    const m0 = e[0], m1 = e[1], m2 = e[2];
    const m4 = e[4], m5 = e[5], m6 = e[6];
    const m8 = e[8], m9 = e[9], m10 = e[10];
    const m12 = e[12], m13 = e[13], m14 = e[14];

    const c0 = m0 * r0 + m4 * r1 + m8 * r2;
    const c1 = m1 * r0 + m5 * r1 + m9 * r2;
    const c2 = m2 * r0 + m6 * r1 + m10 * r2;
    const c4 = m0 * r4 + m4 * r5 + m8 * r6;
    const c5 = m1 * r4 + m5 * r5 + m9 * r6;
    const c6 = m2 * r4 + m6 * r5 + m10 * r6;
    const c8 = m0 * r8 + m4 * r9 + m8 * r10;
    const c9 = m1 * r8 + m5 * r9 + m9 * r10;
    const c10 = m2 * r8 + m6 * r9 + m10 * r10;
    const cx = st.cx;
    const cy = st.cy;
    const cz = st.cz;
    const tx = m0 * cx + m4 * cy + m8 * cz + m12;
    const ty = m1 * cx + m5 * cy + m9 * cz + m13;
    const tz = m2 * cx + m6 * cy + m10 * cz + m14;

    const arr = rec.posAttr.array as Float32Array;
    const count = rec.posAttr.count;

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const lx = rel[i3];
      const ly = rel[i3 + 1];
      const lz = rel[i3 + 2];
      arr[i3] = c0 * lx + c4 * ly + c8 * lz + tx;
      arr[i3 + 1] = c1 * lx + c5 * ly + c9 * lz + ty;
      arr[i3 + 2] = c2 * lx + c6 * ly + c10 * lz + tz;
    }
    rec.posAttr.needsUpdate = true;
  }

  /**
   * @param force Replay playback / live-state restore: the node positions
   * were rewritten externally (recorded frames, then the live snapshot),
   * so neither the rigid-travel fast path nor the settled-finalized
   * early-out may skip the upload — otherwise only the wheels (positioned
   * separately per frame) replay while the body stays frozen as the wreck.
   */
  public update(physics: SoftBodyCarPhysics, recomputeNormals = true, force = false): void {
    // Fast O(1) rigid travel during idle, 100 m run-up, interactive Free-Drive, AND any pre-contact frames!
    if (
      this.bodyAssembly &&
      !(force && physics.hasImpacted) &&
      ((physics.phase !== 'impact' && physics.phase !== 'settled') || !physics.hasImpacted)
    ) {
      if (this.hasVertexDeformed) {
        this.reset();
      }
      this.gpuSkin?.setActive(false);
      this.gpuSkin?.setWallClampZ(1e6);
      this.gpuSkin?.setChassisSplit(false, -0.15, 0, 0, 0, 0, 0, 0);
      const pose = physics.livePose;
      // drft_realism: visual-only roll/pitch gain x1.3 on the sprung
      // body while driving (wheels stay planted, VF/nodes untouched,
      // gain fades to 1.0 at large angles so ramps/rollovers match).
      let displayPose = pose;
      if (physics.phase === 'driving' && !force) {
        const yaw = Math.atan2(pose.fx, pose.fz);
        const pitch = Math.asin(Math.max(-1, Math.min(1, -pose.fy)));
        const roll = Math.atan2(pose.ry, pose.uy);
        const vis = visualRollPitch(roll, pitch);
        if (vis.gain > 1.001) {
          const nfx = Math.sin(yaw);
          const nfz = Math.cos(yaw);
          const nlx = Math.cos(yaw);
          const nlz = -Math.sin(yaw);
          const cp = Math.cos(vis.pitch);
          const sp = Math.sin(vis.pitch);
          const cr = Math.cos(vis.roll);
          const sr = Math.sin(vis.roll);
          const bFx = nfx * cp;
          const bFy = -sp;
          const bFz = nfz * cp;
          let bLx = nlx * cr;
          let bLy = sr;
          let bLz = nlz * cr;
          const dotFL = bLx * bFx + bLy * bFy + bLz * bFz;
          bLx -= dotFL * bFx;
          bLy -= dotFL * bFy;
          bLz -= dotFL * bFz;
          const lLen = Math.hypot(bLx, bLy, bLz) || 1;
          bLx /= lLen; bLy /= lLen; bLz /= lLen;
          let bUx = bFy * bLz - bFz * bLy;
          let bUy = bFz * bLx - bFx * bLz;
          let bUz = bFx * bLy - bFy * bLx;
          const uLen = Math.hypot(bUx, bUy, bUz) || 1;
          bUx /= uLen; bUy /= uLen; bUz /= uLen;
          const dp = this.displayPose;
          dp.x = pose.x; dp.y = pose.y; dp.z = pose.z;
          dp.rx = bLx; dp.ry = bLy; dp.rz = bLz;
          dp.ux = bUx; dp.uy = bUy; dp.uz = bUz;
          dp.fx = bFx; dp.fy = bFy; dp.fz = bFz;
          dp.yawRad = pose.yawRad;
          dp.damage = pose.damage;
          displayPose = dp;
        }
      }
      applyRigidPoseToGroup(this.bodyAssembly, displayPose);
      // Shift from cabin origin (0, 0.65, 0) back to car ground origin (0, 0, 0) in rotated basis
      this.bodyAssembly.position.set(
        displayPose.x - 0.65 * displayPose.ux,
        displayPose.y - 0.65 * displayPose.uy,
        displayPose.z - 0.65 * displayPose.uz
      );
      return;
    }

    if (this.bodyAssembly) {
      this.bodyAssembly.position.set(0, 0, 0);
      this.bodyAssembly.quaternion.identity();
    }

    if (!force && physics.phase === 'settled' && this.settledFinalized) {
      return;
    }

    const t0 = performance.now();
    this.hasVertexDeformed = true;
    const isSettled = physics.phase === 'settled';
    const isImpactPhase = physics.phase === 'impact' || isSettled;
    this.impactFrameCounter++;
    // A forced upload (replay frame / restore) must not re-arm the
    // settled early-out: the next replay frame rewrites the nodes again,
    // and after restore one plain live update re-finalizes the wreck.
    this.settledFinalized = isSettled && !force;

    physics.fillNodeStateBuffers(this.nodeDisp, this.nodeDmg, this.nodeBend, this.nodeAbrasion);
    if (this.replayNodeState) {
      const ns = this.replayNodeState;
      const n = Math.min(this.nodeDmg.length, Math.floor(ns.length / 3));
      for (let i = 0; i < n; i++) {
        this.nodeDmg[i] = ns[i * 3];
        this.nodeBend[i] = ns[i * 3 + 1];
        this.nodeAbrasion[i] = ns[i * 3 + 2];
      }
    }
    const rv = this.replayVisual;
    const rd = rv ? REPLAY_DAMAGE_OFFSET : -1;

    // ULTRA-FAST GPU SKINNING PATH (~0.15 ms CPU/frame for 100% of car / 383k+ vertices!)
    if (this.gpuSkin) {
      const fireIntensity = rv ? rv[rd + 3] : physics.engineFireIntensity;
      const smokeIntensity = rv ? rv[rd + 4] : physics.engineSmokeIntensity;
      const globalSootActive = fireIntensity > 0.05 || smokeIntensity > 0.45;
      const sootBase = globalSootActive
        ? fireIntensity * 0.95 + Math.max(0, smokeIntensity - 0.45) * 0.35
        : 0;

      // NEVER clamp body vertices to the Grid Map's concrete wallZ (102.397 m) on Highway, Lago di Sera, or open-world traffic impacts!
      const clampToFrontWall =
        !physics.lagoMapMode &&
        !physics.highwayMapMode &&
        physics.impactType === 'full' &&
        (!physics.isFreeDriveActive ||
          (Math.abs(physics.cabinCenterX - physics.laneOffsetX) <= GRID_MAP_SPEC.wallWidth * 0.5 + 1.2 &&
            physics.cabinCenterZ <= GRID_MAP_SPEC.wallFrontZ + 1.5));
      this.gpuSkin.setWallClampZ(
        clampToFrontWall ? GRID_MAP_SPEC.wallFrontZ + 0.012 : 1e6
      );
      const cs = physics.chassisSplit;
      if (rv) {
        this.gpuSkin.setChassisSplit(
          rv[rd + 15] > 0.5, rv[rd + 16], rv[rd + 17], rv[rd + 18], rv[rd + 19],
          rv[rd + 20], rv[rd + 21], rv[rd + 22]
        );
      } else {
        this.gpuSkin.setChassisSplit(
          cs.active, cs.splitZRest, cs.rearOffsetX, cs.rearOffsetY, cs.rearOffsetZ,
          cs.rearPitch, cs.rearYaw, cs.rearRoll
        );
      }
      this.gpuSkin.uploadNodeState(
        this.nodeDisp,
        this.nodeDmg,
        this.nodeBend,
        this.nodeAbrasion,
        physics.livePose,
        rv ? rv[rd + 11] : physics.getHingedPanelAngle('hood'),
        rv ? rv[rd + 12] : physics.getHingedPanelAngle('doorL'),
        rv ? rv[rd + 13] : physics.getHingedPanelAngle('doorR'),
        rv ? rv[rd + 14] : physics.getHingedPanelAngle('trunk'),
        fireIntensity,
        sootBase
      );
      this.gpuSkin.setActive(true);

      // Update shattered glass visibility flags in O(meshes)
      const glassMask = rv ? rv[rd + 10] : -1;
      const glassDoorL = rv ? (glassMask & 2) !== 0 : physics.glassBroken.doorGlassL;
      const glassDoorR = rv ? (glassMask & 4) !== 0 : physics.glassBroken.doorGlassR;
      const glassRear = rv ? (glassMask & 8) !== 0 : physics.glassBroken.rearGlass;
      const hideWindshield = rv
        ? (glassMask & 1) !== 0 && (physics.maxRollDeg > 95 || physics.targetSpeedKmh >= 125)
        : physics.glassBroken.windshield &&
          (physics.maxRollDeg > 95 || physics.targetSpeedKmh >= 125);
      const doorDetachedL = rv
        ? this.replayDetachedPresent.has('door_L_hinge')
        : this.detachedStates.has('door_L_hinge');
      const doorDetachedR = rv
        ? this.replayDetachedPresent.has('door_R_hinge')
        : this.detachedStates.has('door_R_hinge');
      for (let r = 0; r < this.records.length; r++) {
        const rec = this.records[r];
        const pCode = rec.panelCode;
        if (pCode === PANEL_DOOR_GLASS_L && (glassDoorL || doorDetachedL)) {
          rec.mesh.visible = false;
        } else if (pCode === PANEL_DOOR_GLASS_R && (glassDoorR || doorDetachedR)) {
          rec.mesh.visible = false;
        } else if (pCode === PANEL_REAR_GLASS && glassRear) {
          rec.mesh.visible = false;
        } else if (pCode === PANEL_WINDSHIELD && hideWindshield) {
          rec.mesh.visible = false;
        } else if (
          pCode === PANEL_DOOR_GLASS_L || pCode === PANEL_DOOR_GLASS_R ||
          pCode === PANEL_REAR_GLASS || pCode === PANEL_WINDSHIELD
        ) {
          rec.mesh.visible = true;
        }
      }

      const elapsed = performance.now() - t0;
      this.lastUpdateMs = elapsed;
      this.totalUpdateMs += elapsed;
      if (elapsed > this.peakUpdateMs) this.peakUpdateMs = elapsed;
      this.updateCalls++;
      return;
    }
    const nDisp = this.nodeDisp;
    const nDmg = this.nodeDmg;
    const nBend = this.nodeBend;
    const nAbrasion = this.nodeAbrasion;

    const pose = physics.livePose;
    const prx = pose.rx, pry = pose.ry, prz = pose.rz;
    const pux = pose.ux, puy = pose.uy, puz = pose.uz;
    const pfx = pose.fx, pfy = pose.fy, pfz = pose.fz;

    const hoodAngle = rv ? rv[rd + 11] : physics.getHingedPanelAngle('hood');
    const sinHood = Math.sin(hoodAngle);
    const cosHood = Math.cos(hoodAngle);
    // Raised-hood rigid blend (CPU mirror of the GPU shader, hoodPanel.ts):
    // the panel rotates about its rear hinges keeping length + crown,
    // instead of the old additive lever that flattened it into a sheet.
    const hoodPose: HoodPose = {
      ox: pose.x, oy: pose.y, oz: pose.z,
      rx: prx, ry: pry, rz: prz,
      ux: pux, uy: puy, uz: puz,
      fx: pfx, fy: pfy, fz: pfz,
    };
    const hoodScratch = new Float64Array(3);

    const doorPopL = rv ? rv[rd + 12] : physics.getHingedPanelAngle('doorL');
    const doorPopR = rv ? rv[rd + 13] : physics.getHingedPanelAngle('doorR');
    const sinDoorL = Math.sin(doorPopL);
    const oneMinusCosDoorL = 1 - Math.cos(doorPopL);
    const sinDoorR = Math.sin(doorPopR);
    const oneMinusCosDoorR = 1 - Math.cos(doorPopR);

    const trunkAngle = rv ? rv[rd + 14] : physics.getHingedPanelAngle('trunk');
    const sinTrunk = Math.sin(trunkAngle);
    const oneMinusCosTrunk = 1 - Math.cos(trunkAngle);

    const fireIntensity = rv ? rv[rd + 3] : physics.engineFireIntensity;
    const smokeIntensity = rv ? rv[rd + 4] : physics.engineSmokeIntensity;
    const globalSootActive = fireIntensity > 0.05 || smokeIntensity > 0.45;
    const sootBase = globalSootActive
      ? fireIntensity * 0.95 + Math.max(0, smokeIntensity - 0.45) * 0.35
      : 0;

    // Select at most 1 exterior visible front panel every 2nd live frame for smooth zero-spike normal updates (full finalize on settled!)
    let normalSlotA = -1;
    if (
      recomputeNormals &&
      isImpactPhase &&
      !isSettled &&
      (this.impactFrameCounter & 1) === 0 &&
      this.records.length > 0
    ) {
      const len = this.records.length;
      for (let step = 0; step < len; step++) {
        const idxRec = (this.normalCursor + step) % len;
        const cand = this.records[idxRec];
        if (cand.hasFrontZone && cand.isExteriorVisible && cand.panel !== 'windshield') {
          normalSlotA = idxRec;
          this.normalCursor = (idxRec + 1) % len;
          break;
        }
      }
    }

    for (let r = 0; r < this.records.length; r++) {
      const rec = this.records[r];
      const panel = rec.panel;
      const pCode = rec.panelCode;

      // Hide shattered glass panes immediately once their shard explosion fires!
      const glassMaskCpu = rv ? rv[rd + 10] : -1;
      const gDoorL = rv ? (glassMaskCpu & 2) !== 0 : physics.glassBroken.doorGlassL;
      const gDoorR = rv ? (glassMaskCpu & 4) !== 0 : physics.glassBroken.doorGlassR;
      const gRear = rv ? (glassMaskCpu & 8) !== 0 : physics.glassBroken.rearGlass;
      const gShield = rv ? (glassMaskCpu & 1) !== 0 : physics.glassBroken.windshield;
      const dDoorL = rv ? this.replayDetachedPresent.has('door_L_hinge') : this.detachedStates.has('door_L_hinge');
      const dDoorR = rv ? this.replayDetachedPresent.has('door_R_hinge') : this.detachedStates.has('door_R_hinge');
      if (pCode === PANEL_DOOR_GLASS_L && (gDoorL || dDoorL)) {
        rec.mesh.visible = false;
        continue;
      }
      if (pCode === PANEL_DOOR_GLASS_R && (gDoorR || dDoorR)) {
        rec.mesh.visible = false;
        continue;
      }
      if (panel === 'rearGlass' && gRear) {
        rec.mesh.visible = false;
        continue;
      }
      if (
        panel === 'windshield' &&
        gShield &&
        (physics.maxRollDeg > 95 || physics.targetSpeedKmh >= 125)
      ) {
        rec.mesh.visible = false;
        continue;
      }
      if (
        pCode === PANEL_DOOR_GLASS_L || pCode === PANEL_DOOR_GLASS_R ||
        pCode === PANEL_REAR_GLASS || pCode === PANEL_WINDSHIELD
      ) {
        rec.mesh.visible = true;
      }

      // If this part snapped off via a BeamNG breakGroup, render its live detached 3D rigid body (version-cached!)
      // During replay, a part not yet detached at the recorded time skins
      // normally on the body (approach stays complete); a detached one was
      // already posed by applyReplayVisual.
      if (rv && rec.breakGroup) {
        if (this.replayDetachedPresent.has(rec.breakGroup)) continue;
      } else if (rec.breakGroup && rec.detachedLocalCarPos) {
        const st = this.detachedStates.get(rec.breakGroup);
        if (st) {
          if (rec.detachedVersion !== st.version) {
            this.applyDetachedRecordTransform(rec, st);
          }
          continue;
        }
      }

      const rest = rec.restCarPos;
      const idx3 = rec.nodeIdx3;
      const w = rec.nodeW;
      const dIdx = rec.dmgIdx;
      const cData = rec.creaseData;
      const arr = rec.posAttr.array as Float32Array;
      const cArr = rec.colorAttr ? (rec.colorAttr.array as Float32Array) : null;
      const dArr = rec.damageAttr ? (rec.damageAttr.array as Float32Array) : null;
      const e = rec.fromCarElements;
      const m0 = e[0], m1 = e[1], m2 = e[2];
      const m4 = e[4], m5 = e[5], m6 = e[6];
      const m8 = e[8], m9 = e[9], m10 = e[10];
      const m12 = e[12], m13 = e[13], m14 = e[14];
      const count = rec.posAttr.count;

      // Hoist per-mesh hinge & soot state OUTSIDE the vertex loop!
      let hingeKind = 0;
      if (isImpactPhase) {
        if (pCode === PANEL_HOOD && hoodAngle > 0.005) hingeKind = 1;
        else if ((pCode === PANEL_DOOR_L || pCode === PANEL_DOOR_GLASS_L) && doorPopL > 0.005) hingeKind = 2;
        else if ((pCode === PANEL_DOOR_R || pCode === PANEL_DOOR_GLASS_R) && doorPopR > 0.005) hingeKind = 3;
        else if (pCode === PANEL_TRUNK && trunkAngle > 0.005) hingeKind = 4;
      }
      const doSoot = isImpactPhase && dArr !== null && globalSootActive && rec.restMaxZ > 0.45;
      const needClearSoot = dArr !== null && !doSoot && rec.hadSoot;
      const sideSignPanel = pCode === PANEL_FENDER_L || pCode === PANEL_DOOR_L || pCode === PANEL_DOOR_RL ? 1 : -1;
      const hadColorPrev = rec.hadColorMod;
      let meshColorMod = false;
      let meshSootMod = false;

      for (let i = 0; i < count; i++) {
        const i3 = i * 3;
        const i8 = i * 8;

        const rx = rest[i3];
        const ry = rest[i3 + 1];
        const rz = rest[i3 + 2];

        const n0 = idx3[i8];
        const n1 = idx3[i8 + 1];
        const n2 = idx3[i8 + 2];
        const n3 = idx3[i8 + 3];
        const n4 = idx3[i8 + 4];
        const n5 = idx3[i8 + 5];
        const n6 = idx3[i8 + 6];
        const n7 = idx3[i8 + 7];

        const w0 = w[i8];
        const w1 = w[i8 + 1];
        const w2 = w[i8 + 2];
        const w3 = w[i8 + 3];
        const w4 = w[i8 + 4];
        const w5 = w[i8 + 5];
        const w6 = w[i8 + 6];
        const w7 = w[i8 + 7];

        let dx =
          rx +
          nDisp[n0] * w0 +
          nDisp[n1] * w1 +
          nDisp[n2] * w2 +
          nDisp[n3] * w3 +
          nDisp[n4] * w4 +
          nDisp[n5] * w5 +
          nDisp[n6] * w6 +
          nDisp[n7] * w7;
        let dy =
          ry +
          nDisp[n0 + 1] * w0 +
          nDisp[n1 + 1] * w1 +
          nDisp[n2 + 1] * w2 +
          nDisp[n3 + 1] * w3 +
          nDisp[n4 + 1] * w4 +
          nDisp[n5 + 1] * w5 +
          nDisp[n6 + 1] * w6 +
          nDisp[n7 + 1] * w7;
        let dz =
          rz +
          nDisp[n0 + 2] * w0 +
          nDisp[n1 + 2] * w1 +
          nDisp[n2 + 2] * w2 +
          nDisp[n3 + 2] * w3 +
          nDisp[n4 + 2] * w4 +
          nDisp[n5 + 2] * w5 +
          nDisp[n6 + 2] * w6 +
          nDisp[n7 + 2] * w7;

        let scuffFactor = 0;
        let shadeWave = 0.5;

        if (isImpactPhase) {
          const i2 = i * 2;
          const idA = dIdx[i2];
          const idB = dIdx[i2 + 1];
          const dmg = 0.5 * (nDmg[idA] + nDmg[idB]);
          const bend = nBend[idA] > nBend[idB] ? nBend[idA] : nBend[idB];
          const combined = Math.min(1.25, dmg + bend * 0.55);

          // Fire & thick engine smoke soot charring across the hood, front fenders, and cowl!
          if (doSoot) {
            if (rz > 0.45) {
              const sx = rx * 0.85;
              const sz = rz - 1.55;
              const engProx = Math.max(0, 1 - Math.sqrt(sx * sx + sz * sz) * 0.74074074);
              const vertSoot = Math.min(1, engProx * engProx * sootBase);
              dArr![i3 + 2] = vertSoot;
              if (vertSoot > 0.001) meshSootMod = true;
            } else {
              dArr![i3 + 2] = 0;
            }
          }

          // Full 3D hinged panel rotations in car-local livePose basis (works upright, yawed, and upside down!)
          if (hingeKind !== 0) {
            if (hingeKind === 1) {
              hoodOpenDisplacement(
                rx, ry, rz,
                dx - rx, dy - ry, dz - rz,
                hoodPose, hoodAngle, hoodScratch
              );
              dx = rx + hoodScratch[0];
              dy = ry + hoodScratch[1];
              dz = rz + hoodScratch[2];
            } else if (hingeKind === 2) {
              const lever = rz < 0.74 ? 0.74 - rz : 0;
              if (lever > 0) {
                const out = sinDoorL * lever;
                const fwd = oneMinusCosDoorL * lever * 0.5;
                dx += prx * out + pfx * fwd;
                dy += pry * out + pfy * fwd;
                dz += prz * out + pfz * fwd;
              }
            } else if (hingeKind === 3) {
              const lever = rz < 0.74 ? 0.74 - rz : 0;
              if (lever > 0) {
                const out = sinDoorR * lever;
                const fwd = oneMinusCosDoorR * lever * 0.5;
                dx += -prx * out + pfx * fwd;
                dy += -pry * out + pfy * fwd;
                dz += -prz * out + pfz * fwd;
              }
            } else {
              const lever = rz < -1.65 ? -1.65 - rz : 0;
              if (lever > 0) {
                const lift = sinTrunk * lever;
                const pullFwd = oneMinusCosTrunk * lever;
                dx += pux * lift + pfx * pullFwd;
                dy += puy * lift + pfy * pullFwd;
                dz += puz * lift + pfz * pullFwd;
              }
            }
          }

          if (combined > 0.035 && (rz > 0.25 || combined > 0.14 || pCode === PANEL_ROOF)) {
            const d2 = combined * Math.min(1.05, combined * 1.35);
            const i4 = i * 4;
            const broadWave = cData[i4 + 1] * d2;
            shadeWave = cData[i4 + 2];
            const asymWave = cData[i4 + 3];
            if (cArr) {
              const abrasion = nAbrasion[idA] > nAbrasion[idB] ? nAbrasion[idA] : nAbrasion[idB];
              const vertAbrasion = Math.min(1, Math.max(abrasion * 1.15, combined > 0.24 ? (combined - 0.20) * 0.85 : 0));
              scuffFactor = Math.min(1, d2 * 0.72 + vertAbrasion * 0.35);
            }

            if (pCode === PANEL_HOOD) {
              const uFront = Math.max(0, 1 - Math.abs(rz - 2.00) * 2.94117647);
              const frontCurl = uFront * uFront * (3 - 2 * uFront);
              const uRidge = Math.max(0, 1 - Math.abs(rz - 1.54) * 2.63157895);
              const midCrease = uRidge * uRidge * (3 - 2 * uRidge);
              // Mirror of the GPU hood creases (Hugo 2026-12-26): deeper
              // front curl + mid crest + lateral edge curl.
              const edgeCurlCpu =
                Math.min(1, Math.max(0, (Math.abs(rx) - 0.42) / 0.3)) *
                (1 - Math.min(1, Math.max(0, (Math.abs(rx) - 0.8) / 0.18))) *
                (d2 * 0.04 + bend * 0.04) *
                midCrease;
              const hoodLocalUp =
                -frontCurl * d2 * 0.085 +
                midCrease * (d2 * 0.09 + bend * 0.05) +
                edgeCurlCpu +
                broadWave * 0.008 +
                asymWave * 0.014 * d2;
              // Along the raised hood normal (up*cos - fwd*sin), matching
              // the GPU path; closed hood reduces to pose up.
              const hnx = hingeKind === 1 ? pux * cosHood - pfx * sinHood : pux;
              const hny = hingeKind === 1 ? puy * cosHood - pfy * sinHood : puy;
              const hnz = hingeKind === 1 ? puz * cosHood - pfz * sinHood : puz;
              dx += hnx * hoodLocalUp;
              dy += hny * hoodLocalUp;
              dz += hnz * hoodLocalUp;
            } else if (pCode === PANEL_FENDER_L || pCode === PANEL_FENDER_R) {
              const uArch = Math.max(0, 1 - Math.abs(rz - 1.44) * 1.78571429);
              const archFlare = uArch * uArch * (3 - 2 * uArch) * (d2 * 0.024 + bend * 0.028);
              const lat = sideSignPanel * archFlare + broadWave * 0.006;
              const bwUp = broadWave * 0.005;
              dx += prx * lat + pux * bwUp;
              dy += pry * lat + puy * bwUp;
              dz += prz * lat + puz * bwUp;
            } else if (pCode === PANEL_BUMPER_F || pCode === PANEL_GRILLE_F) {
              const lUp = -(d2 * 0.028 + asymWave * d2 * 0.016);
              const lFwd = -d2 * 0.052;
              const bwLat = broadWave * 0.008;
              dx += pux * lUp + pfx * lFwd + prx * bwLat;
              dy += puy * lUp + pfy * lFwd + pry * bwLat;
              dz += puz * lUp + pfz * lFwd + prz * bwLat;
            } else if (pCode === PANEL_RAD_SUPPORT) {
              const frontBias = Math.max(0, Math.min(1, (rz - 1.45) * 1.17647059));
              const sideSign = rx >= 0 ? 1 : -1;
              const lFwd = -d2 * (0.034 + 0.058 * frontBias);
              const lLat = -sideSign * d2 * 0.028 * frontBias;
              const lUp = -d2 * 0.024;
              dx += pfx * lFwd + prx * lLat + pux * lUp;
              dy += pfy * lFwd + pry * lLat + puy * lUp;
              dz += pfz * lFwd + prz * lLat + puz * lUp;
            } else if (pCode === PANEL_ENGINE) {
              const frontBias = Math.max(0, Math.min(1, (rz - 0.95) * 0.86956522));
              const twist = asymWave * d2 * 0.014;
              const lFwd = -d2 * (0.024 + 0.050 * frontBias);
              const lUp = -(d2 * (0.020 + 0.028 * frontBias) + twist * 0.4);
              const lLat = twist * 0.5;
              dx += pfx * lFwd + prx * lLat + pux * lUp;
              dy += pfy * lFwd + pry * lLat + puy * lUp;
              dz += pfz * lFwd + prz * lLat + puz * lUp;
            } else if (pCode === PANEL_DOOR_L || pCode === PANEL_DOOR_R || pCode === PANEL_DOOR_RL || pCode === PANEL_DOOR_RR) {
              const uSeam = Math.max(0, 1 - Math.abs(rz - 0.56) * 2.08333333);
              const doorBuckle = sideSignPanel * uSeam * uSeam * (3 - 2 * uSeam) * (bend * 0.038 + d2 * 0.020);
              dx += prx * doorBuckle;
              dy += pry * doorBuckle;
              dz += prz * doorBuckle;
            } else if (pCode === PANEL_ROOF) {
              const uRoof = Math.max(0, 1 - Math.abs(rz - 0.08) * 1.92307692);
              const headerKink = uRoof * uRoof * (3 - 2 * uRoof);
              const roofDelta = -headerKink * (bend * 0.055 + d2 * 0.038); // cave in, matching GPU path
              dx += pux * roofDelta;
              dy += puy * roofDelta;
              dz += puz * roofDelta;
            } else if (pCode === PANEL_BODY || pCode === PANEL_TRUNK || pCode === PANEL_BUMPER_R) {
              const bw4 = broadWave * 0.004;
              dx += (prx + pux) * bw4;
              dy += (pry + puy) * bw4;
              dz += (prz + puz) * bw4;
            }
          }
        }

        arr[i3] = m0 * dx + m4 * dy + m8 * dz + m12;
        arr[i3 + 1] = m1 * dx + m5 * dy + m9 * dz + m13;
        arr[i3 + 2] = m2 * dx + m6 * dy + m10 * dz + m14;

        // Smooth crease-valley paint darkening (skip writes & GPU uploads on undamaged meshes!)
        if (cArr) {
          if (scuffFactor > 0.04) {
            const creaseShadow = Math.max(0.50, 1.0 - scuffFactor * (0.30 + shadeWave * 0.12));
            cArr[i3] = creaseShadow;
            cArr[i3 + 1] = creaseShadow * 0.98;
            cArr[i3 + 2] = creaseShadow * 0.96;
            meshColorMod = true;
          } else if (hadColorPrev) {
            cArr[i3] = 1.0;
            cArr[i3 + 1] = 1.0;
            cArr[i3 + 2] = 1.0;
          }
        }
      }

      rec.posAttr.needsUpdate = true;
      if (rec.colorAttr && (meshColorMod || hadColorPrev)) {
        rec.colorAttr.needsUpdate = true;
        rec.hadColorMod = meshColorMod;
      }
      if (rec.damageAttr) {
        if (doSoot) {
          rec.damageAttr.needsUpdate = true;
          rec.hadSoot = meshSootMod;
        } else if (needClearSoot) {
          dArr!.fill(0);
          rec.damageAttr.needsUpdate = true;
          rec.hadSoot = false;
        }
      }

      const recomputeThisMesh =
        recomputeNormals &&
        isImpactPhase &&
        rec.hasFrontZone &&
        (isSettled || r === normalSlotA);

      if (recomputeThisMesh) {
        rec.mesh.geometry.computeVertexNormals();
        if (rec.normAttr && rec.restLocalNorm) {
          const nArr = rec.normAttr.array as Float32Array;
          const rNorm = rec.restLocalNorm;
          for (let i = 0; i < count; i++) {
            const i3 = i * 3;
            const rz = rest[i3 + 2];
            if (rz <= -1.25) {
              nArr[i3] = rNorm[i3];
              nArr[i3 + 1] = rNorm[i3 + 1];
              nArr[i3 + 2] = rNorm[i3 + 2];
            }
          }
          rec.normAttr.needsUpdate = true;
        }
      }
    }

    const elapsed = performance.now() - t0;
    this.lastUpdateMs = elapsed;
    this.totalUpdateMs += elapsed;
    if (elapsed > this.peakUpdateMs) this.peakUpdateMs = elapsed;
    this.updateCalls++;
  }

  public getPerfStats(): PerfStats {
    return {
      skinnedMeshes: this.records.length,
      skinnedVertices: this.totalSkinnedVertices,
      lastUpdateMs: Math.round(this.lastUpdateMs * 100) / 100,
      avgUpdateMs:
        this.updateCalls > 0 ? Math.round((this.totalUpdateMs / this.updateCalls) * 100) / 100 : 0,
      peakUpdateMs: Math.round(this.peakUpdateMs * 100) / 100,
      updateCalls: this.updateCalls,
    };
  }

  public getDeformationStats(physics: SoftBodyCarPhysics): DeformationStats {
    let totalVertices = 0;
    let engineMeshes = 0;
    let engineVertices = 0;
    let dispSum = 0;
    let maxDisp = 0;
    let engineRestLenSum = 0;
    let engineCurrLenSum = 0;
    const cabinZ = physics.cabinCenterZ;
    const cabinX = physics.cabinCenterX;
    const cosY = Math.cos(-physics.cabinYawRad);
    const sinY = Math.sin(-physics.cabinYawRad);

    const v = new THREE.Vector3();
    const useGpuSample =
      this.gpuSkin !== null && (physics.phase === 'impact' || physics.phase === 'settled');
    if (useGpuSample) {
      physics.fillNodeStateBuffers(this.nodeDisp, this.nodeDmg, this.nodeBend, this.nodeAbrasion);
    }
    const nDisp = this.nodeDisp;

    for (let r = 0; r < this.records.length; r++) {
      const rec = this.records[r];
      const count = rec.posAttr.count;
      totalVertices += count;

      if (rec.panel === 'engine' || rec.panel === 'radSupport') {
        engineMeshes++;
        engineVertices += count;
        rec.mesh.updateMatrixWorld(true);
        const mw = rec.mesh.matrixWorld;
        const arr = rec.posAttr.array as Float32Array;
        const rest = rec.restCarPos;
        const idx3 = rec.nodeIdx3;
        const w = rec.nodeW;
        let currMinZ = Infinity;
        let currMaxZ = -Infinity;

        const stride = Math.max(1, Math.floor(count / 256));
        let samples = 0;
        for (let i = 0; i < count; i += stride) {
          const i3 = i * 3;
          let worldX: number;
          let worldY: number;
          let worldZ: number;
          if (useGpuSample) {
            const i8 = i * 8;
            worldX = rest[i3];
            worldY = rest[i3 + 1];
            worldZ = rest[i3 + 2];
            for (let k = 0; k < 8; k++) {
              const ni = idx3[i8 + k];
              const wk = w[i8 + k];
              worldX += nDisp[ni] * wk;
              worldY += nDisp[ni + 1] * wk;
              worldZ += nDisp[ni + 2] * wk;
            }
          } else {
            v.set(arr[i3], arr[i3 + 1], arr[i3 + 2]).applyMatrix4(mw);
            worldX = v.x;
            worldY = v.y;
            worldZ = v.z;
          }
          const wx = worldX - cabinX;
          const wz = worldZ - cabinZ;
          const localX = wx * cosY + wz * sinY;
          const localZ = -wx * sinY + wz * cosY;
          if (localZ < currMinZ) currMinZ = localZ;
          if (localZ > currMaxZ) currMaxZ = localZ;

          const dd = Math.hypot(localX - rest[i3], worldY - rest[i3 + 1], localZ - rest[i3 + 2]);
          dispSum += dd;
          if (dd > maxDisp) maxDisp = dd;
          samples++;
        }
        if (samples > 0 && Number.isFinite(currMinZ) && Number.isFinite(rec.restMinZ)) {
          engineRestLenSum += Math.max(0, rec.restMaxZ - rec.restMinZ);
          engineCurrLenSum += Math.max(0, currMaxZ - currMinZ);
        }
      }
    }

    const totalSamples = engineMeshes > 0 ? Math.max(1, engineMeshes * 128) : 1;
    return {
      totalMeshes: this.records.length,
      totalVertices,
      engineMeshes,
      engineVertices,
      engineAvgDispCm: (dispSum / totalSamples) * 100,
      engineMaxDispCm: maxDisp * 100,
      engineZCompressionCm: Math.max(0, (engineRestLenSum - engineCurrLenSum) * 100) / Math.max(1, engineMeshes),
    };
  }


  /** Record live detached-panel poses into the replay visual channel. */
  public captureReplayDetached(out: Float32Array): void {
    for (let d = 0; d < REPLAY_MAX_DETACHED; d++) {
      const o = REPLAY_DETACHED_OFFSET + d * REPLAY_DETACHED_STRIDE;
      out[o + 7] = 0;
    }
    let slot = 0;
    for (const [group, st] of this.detachedStates.entries()) {
      if (slot >= REPLAY_MAX_DETACHED) break;
      const code = REPLAY_DETACHED_GROUPS.indexOf(group);
      if (code < 0) continue;
      const o = REPLAY_DETACHED_OFFSET + slot++ * REPLAY_DETACHED_STRIDE;
      out[o] = code;
      out[o + 1] = st.cx; out[o + 2] = st.cy; out[o + 3] = st.cz;
      out[o + 4] = st.rx; out[o + 5] = st.ry; out[o + 6] = st.rz;
      out[o + 7] = 1;
    }
  }

  /**
   * Apply one recorded visual frame: damage override for update(), plus
   * detached panels re-attached (before their recorded detachment) or
   * posed at their recorded rigid-body transform (after it).
   */
  public applyReplayVisual(visual: Float32Array, nodeState: Float32Array): void {
    this.replayVisual = visual;
    this.replayNodeState = nodeState;
    this.replayDetachedPresent.clear();
    const poses = new Map<BreakGroupId, number>();
    for (let d = 0; d < REPLAY_MAX_DETACHED; d++) {
      const o = REPLAY_DETACHED_OFFSET + d * REPLAY_DETACHED_STRIDE;
      if (visual[o + 7] < 0.5) continue;
      const group = REPLAY_DETACHED_GROUPS[Math.round(visual[o])];
      if (!group) continue;
      this.replayDetachedPresent.add(group);
      poses.set(group, o);
    }
    for (const rec of this.records) {
      if (!rec.breakGroup || !this.detachedStates.has(rec.breakGroup)) continue;
      const o = poses.get(rec.breakGroup);
      if (o === undefined) {
        // Not yet detached at this recorded time: back on the body.
        if (!rec.replayAttached) {
          rec.replayAttached = true;
          rec.mesh.visible = true;
          rec.mesh.position.copy(rec.restMeshPos);
          rec.mesh.quaternion.copy(rec.restMeshQuat);
          rec.mesh.scale.copy(rec.restMeshScale);
          if (this.gpuSkin) {
            this.gpuSkin.setPanelDetached(rec.panelCode, false);
            (rec.posAttr.array as Float32Array).set(rec.restLocalPos);
            rec.posAttr.needsUpdate = true;
          }
          rec.detachedVersion = -1;
        }
      } else {
        if (rec.replayAttached) {
          rec.replayAttached = false;
          if (this.gpuSkin && rec.detachedLocalCarPos) {
            this.gpuSkin.setPanelDetached(rec.panelCode, true);
            (rec.posAttr.array as Float32Array).set(rec.detachedLocalCarPos);
            rec.posAttr.needsUpdate = true;
          }
          rec.detachedVersion = -1;
        }
        rec.mesh.visible = true;
        const st = this.detachedStates.get(rec.breakGroup)!;
        // Pose via a scratch state copy so live detached physics is untouched.
        const scratch: DetachedPartState = {
          ...st,
          version: st.version + 1000000 + Math.round(visual[o + 1] * 1000) + Math.round(visual[o + 3] * 1000),
          cx: visual[o + 1], cy: visual[o + 2], cz: visual[o + 3],
          rx: visual[o + 4], ry: visual[o + 5], rz: visual[o + 6],
        };
        rec.detachedVersion = -1;
        this.applyDetachedRecordTransform(rec, scratch);
      }
    }
  }

  /** Exit replay: drop the override and restore live detached panels. */
  public clearReplayVisual(): void {
    this.replayVisual = null;
    this.replayNodeState = null;
    this.replayDetachedPresent.clear();
    for (const rec of this.records) {
      if (!rec.breakGroup) continue;
      const st = this.detachedStates.get(rec.breakGroup);
      if (rec.replayAttached) {
        rec.replayAttached = false;
        if (this.gpuSkin && rec.detachedLocalCarPos) {
          this.gpuSkin.setPanelDetached(rec.panelCode, true);
          (rec.posAttr.array as Float32Array).set(rec.detachedLocalCarPos);
          rec.posAttr.needsUpdate = true;
        }
      }
      if (st) {
        rec.mesh.visible = true;
        rec.detachedVersion = -1;
        this.applyDetachedRecordTransform(rec, st);
      }
    }
  }

  public getDetachedCount(): number {
    return this.detachedStates.size;
  }

  public getDetachedPartMinHeights(): Array<{ group: string; minY: number; active: boolean }> {
    const out: Array<{ group: string; minY: number; active: boolean }> = [];
    for (const [group, st] of this.detachedStates.entries()) {
      this.rotEuler.set(st.rx, st.ry, st.rz, 'YXZ');
      this.rotMat.makeRotationFromEuler(this.rotEuler);
      const minLocalY = -computeExactGroundCentroidY(0, st.hullPts, this.rotMat.elements, 0);
      out.push({
        group,
        minY: st.cy + minLocalY,
        active: st.active,
      });
    }
    return out;
  }

  public reset(): void {
    if (this.bodyAssembly) {
      this.bodyAssembly.position.set(0, 0, 0);
      this.bodyAssembly.quaternion.identity();
    }
    this.gpuSkin?.reset();
    this.detachedStates.clear();
    for (let r = 0; r < this.records.length; r++) {
      const rec = this.records[r];
      rec.mesh.visible = true;
      rec.mesh.position.copy(rec.restMeshPos);
      rec.mesh.quaternion.copy(rec.restMeshQuat);
      rec.mesh.scale.copy(rec.restMeshScale);
      rec.detachedLocalCarPos = null;
      rec.detachedVersion = -1;
      if (this.gpuSkin) {
        if (rec.wasDetached) {
          (rec.posAttr.array as Float32Array).set(rec.restLocalPos);
          rec.posAttr.needsUpdate = true;
          if (rec.normAttr && rec.restLocalNorm) {
            (rec.normAttr.array as Float32Array).set(rec.restLocalNorm);
            rec.normAttr.needsUpdate = true;
          }
          rec.mesh.geometry.computeBoundingSphere();
          rec.wasDetached = false;
        }
      } else {
        (rec.posAttr.array as Float32Array).set(rec.restLocalPos);
        rec.posAttr.needsUpdate = true;
        if (rec.normAttr && rec.restLocalNorm) {
          (rec.normAttr.array as Float32Array).set(rec.restLocalNorm);
          rec.normAttr.needsUpdate = true;
        }
        if (rec.colorAttr) {
          if (rec.hadColorMod) {
            (rec.colorAttr.array as Float32Array).fill(1.0);
            rec.colorAttr.needsUpdate = true;
            rec.hadColorMod = false;
          }
        }
        if (rec.damageAttr) {
          if (rec.hadSoot) {
            (rec.damageAttr.array as Float32Array).fill(0.0);
            rec.damageAttr.needsUpdate = true;
            rec.hadSoot = false;
          }
        }
        rec.mesh.geometry.computeBoundingSphere();
      }
    }
    this.normalCursor = 0;
    this.impactFrameCounter = 0;
    this.hasVertexDeformed = false;
    this.settledFinalized = false;
    this.lastUpdateMs = 0;
    this.totalUpdateMs = 0;
    this.peakUpdateMs = 0;
    this.updateCalls = 0;
  }
}

/**
 * Syncs O(1) rigid sub-assemblies (cabin interior/rear/airbags + breakable 87k-vert headlights & wing mirrors)
 * so high-poly rigid assemblies never cause CPU skinning lag during wall impact!
 */
export class RigidAnchorSystem {
  private readonly anchors: RigidAnchorRecord[];
  private readonly anchorHulls = new WeakMap<RigidAnchorRecord, Float32Array>();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpBox = new THREE.Box3();
  private readonly tmpInvWorld = new THREE.Matrix4();
  private readonly tmpLocalMat = new THREE.Matrix4();
  private readonly tmpVec = new THREE.Vector3();

  constructor(anchors: RigidAnchorRecord[]) {
    this.anchors = anchors;
  }

  private getAnchorHull(a: RigidAnchorRecord): Float32Array {
    const cached = this.anchorHulls.get(a);
    if (cached) return cached;

    a.group.updateMatrixWorld(true);
    this.tmpInvWorld.copy(a.group.matrixWorld).invert();
    this.tmpBox.makeEmpty();
    a.group.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.visible) return;
      const pos = obj.geometry.getAttribute('position');
      if (!(pos instanceof THREE.BufferAttribute) || pos.count === 0) return;
      this.tmpLocalMat.multiplyMatrices(this.tmpInvWorld, obj.matrixWorld);
      const stride = pos.count > 1200 ? Math.max(1, Math.floor(pos.count / 600)) : 1;
      for (let i = 0; i < pos.count; i += stride) {
        this.tmpVec.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(this.tmpLocalMat);
        this.tmpBox.expandByPoint(this.tmpVec);
      }
    });

    const hull = this.tmpBox.isEmpty()
      ? sampleBoxHullPoints(-0.08, -0.05, -0.08, 0.08, 0.05, 0.08)
      : sampleBoxHullPoints(
          this.tmpBox.min.x,
          this.tmpBox.min.y,
          this.tmpBox.min.z,
          this.tmpBox.max.x,
          this.tmpBox.max.y,
          this.tmpBox.max.z
        );
    this.anchorHulls.set(a, hull);
    return hull;
  }

  public handleBreakGroupEvents(events: BreakGroupEvent[]): void {
    if (events.length === 0) return;
    for (const ev of events) {
      const targetZone =
        ev.group === 'headlight_L'
          ? 'headlightL'
          : ev.group === 'headlight_R'
            ? 'headlightR'
            : ev.group === 'mirror_L'
              ? 'mirrorL'
              : ev.group === 'mirror_R'
                ? 'mirrorR'
                : null;
      if (!targetZone) continue;

      for (const a of this.anchors) {
        if (a.zone === targetZone && a.breakable && !a.detached) {
          this.getAnchorHull(a);
          a.detached = true;
          a.vel.set(ev.vx, ev.vy, ev.vz);
          a.angVel.set(ev.angX, ev.angY, ev.angZ);
        }
      }
    }
  }

  public update(physics: SoftBodyCarPhysics, dt: number): boolean {
    const cabinPose = physics.livePose;
    const clampedDt = Math.min(0.04, Math.max(0.0005, dt));
    const backstopOff = isCrashExtensionType(physics.impactType)
      ? CRASH_EXTENSION_SPEC[physics.impactType].backstopOffset
      : physics.impactType === 'ramp'
        ? OBSTACLE_SPEC.ramp.backstopOffset
        : physics.impactType === 'pillars'
          ? OBSTACLE_SPEC.pillars.backstopOffset
          : physics.impactType === 'blocks'
            ? OBSTACLE_SPEC.blocks.backstopOffset
            : physics.impactType === 'wedge'
              ? OBSTACLE_SPEC.wedge.backstopOffset
              : physics.impactType === 'bumps'
                ? OBSTACLE_SPEC.bumps.backstopOffset
                : physics.impactType === 'pole' || physics.impactType === 'side-pole'
                  ? 5.0
                  : physics.impactType === 'side-mdb' ||
                      physics.impactType === 'c2c-headon' ||
                      physics.impactType === 'c2c-tbone'
                    ? 12.0
                    : 0;
    const isFreeDriveWorld =
      physics.enableWorldObstacles || physics.lagoMapMode || physics.highwayMapMode;
    const wallLimitZ = isFreeDriveWorld
      ? 1e6
      : GRID_MAP_SPEC.wallFrontZ + backstopOff - 0.14;
    const hasPole =
      !isFreeDriveWorld &&
      (physics.impactType === 'pole' || physics.impactType === 'side-pole');
    const poleX = physics.laneOffsetX;
    const poleZ = GRID_MAP_SPEC.wallFrontZ + 0.20;
    const poleBuf = { x: 0, z: 0, vx: 0, vz: 0 };
    const hullObb: CarHullObb = {
      cx: 0, cy: 0.65, cz: 0,
      rx: 1, ry: 0, rz: 0,
      ux: 0, uy: 1, uz: 0,
      fx: 0, fy: 0, fz: 1,
      halfW: 0.85, halfH: 0.56, halfL: 2.0,
    };
    fillCarHullObb(physics, hullObb);
    const hullBuf = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
    const fricBuf = { vx: 0, vz: 0 };
    let anyMoving = false;

    for (const a of this.anchors) {
      if (a.zone === 'cabin') {
        applyRigidPoseToGroup(a.group, cabinPose);
        continue;
      }

      if (!a.detached) {
        const pose = physics.getCornerAnchorPose(a.zone, a.restPos.x, a.restPos.y, a.restPos.z);
        a.group.position.set(pose.x, pose.y, pose.z);
        a.group.rotation.order = 'YXZ';
        a.group.rotation.set(pose.pitch, pose.yaw, pose.roll);
        continue;
      }

      // Detached headlight / wing mirror 3D rigid-body tumble + car-hull/pole/wall bounce + EXACT hull ground contact!
      const hull = this.getAnchorHull(a);
      const terrainY = physics.lagoMapMode ? sampleLagoGroundHeight(a.group.position.x, a.group.position.z) : 0;
      this.tmpEuler.set(a.group.rotation.x, a.group.rotation.y, a.group.rotation.z, 'YXZ');
      this.tmpMat.makeRotationFromEuler(this.tmpEuler);
      let groundY = computeExactGroundCentroidY(terrainY, hull, this.tmpMat.elements, 0.006);

      const targetRx = Math.round(a.group.rotation.x / Math.PI) * Math.PI;
      const targetRz = Math.round(a.group.rotation.z / Math.PI) * Math.PI;
      const flatErrPre = Math.abs(a.group.rotation.x - targetRx) + Math.abs(a.group.rotation.z - targetRz);
      const speedSq = a.vel.lengthSq() + a.angVel.lengthSq() * 0.03;
      if (speedSq <= 0.01 && a.group.position.y <= groundY + 0.01 && flatErrPre <= 0.025) {
        a.group.position.y = groundY;
        continue;
      }

      a.vel.y -= 9.81 * clampedDt;
      a.group.position.x += a.vel.x * clampedDt;
      a.group.position.y += a.vel.y * clampedDt;
      a.group.position.z += a.vel.z * clampedDt;

      hullBuf.x = a.group.position.x;
      hullBuf.y = a.group.position.y;
      hullBuf.z = a.group.position.z;
      hullBuf.vx = a.vel.x;
      hullBuf.vy = a.vel.y;
      hullBuf.vz = a.vel.z;
      if (resolveCarHullPushOut(hullBuf, hullObb, 0.14, 0.24)) {
        a.group.position.set(hullBuf.x, hullBuf.y, hullBuf.z);
        a.vel.set(hullBuf.vx, hullBuf.vy, hullBuf.vz);
      }

      if (hasPole) {
        poleBuf.x = a.group.position.x;
        poleBuf.z = a.group.position.z;
        poleBuf.vx = a.vel.x;
        poleBuf.vz = a.vel.z;
        if (resolvePoleCylinderBounce(poleBuf, poleX, poleZ, 0.34, 0.30)) {
          a.group.position.x = poleBuf.x;
          a.group.position.z = poleBuf.z;
          a.vel.x = poleBuf.vx;
          a.vel.z = poleBuf.vz;
        }
      }

      if (a.group.position.z > wallLimitZ) {
        a.group.position.z = wallLimitZ;
        if (a.vel.z > 0) {
          a.vel.z = -a.vel.z * 0.30;
          a.vel.x *= 0.78;
        }
      }

      a.group.rotation.order = 'YXZ';
      a.group.rotation.x += a.angVel.x * clampedDt;
      a.group.rotation.y += a.angVel.y * clampedDt;
      a.group.rotation.z += a.angVel.z * clampedDt;

      this.tmpEuler.set(a.group.rotation.x, a.group.rotation.y, a.group.rotation.z, 'YXZ');
      this.tmpMat.makeRotationFromEuler(this.tmpEuler);
      groundY = computeExactGroundCentroidY(terrainY, hull, this.tmpMat.elements, 0.006);

      if (a.group.position.y <= groundY) {
        a.group.position.y = groundY;
        if (Math.abs(a.vel.y) > 0.60) {
          a.vel.y = -a.vel.y * 0.22;
          a.vel.x *= 0.62;
          a.vel.z *= 0.62;
          a.angVel.multiplyScalar(0.52);
        } else {
          a.vel.y = 0;
          fricBuf.vx = a.vel.x;
          fricBuf.vz = a.vel.z;
          applyGroundCoulombFriction(fricBuf, 9.2, clampedDt);
          a.vel.x = fricBuf.vx;
          a.vel.z = fricBuf.vz;
          a.angVel.multiplyScalar(Math.exp(-8.5 * clampedDt));
          const flatLerp = 1 - Math.exp(-10.5 * clampedDt);
          a.group.rotation.x += (targetRx - a.group.rotation.x) * flatLerp;
          a.group.rotation.z += (targetRz - a.group.rotation.z) * flatLerp;
          this.tmpEuler.set(a.group.rotation.x, a.group.rotation.y, a.group.rotation.z, 'YXZ');
          this.tmpMat.makeRotationFromEuler(this.tmpEuler);
          groundY = computeExactGroundCentroidY(terrainY, hull, this.tmpMat.elements, 0.006);
          a.group.position.y = groundY;
        }
      }

      const flatErr = Math.abs(a.group.rotation.x - targetRx) + Math.abs(a.group.rotation.z - targetRz);
      const isAirborne = a.group.position.y > groundY + 0.01;
      if (isAirborne || a.vel.lengthSq() + a.angVel.lengthSq() * 0.03 > 0.01 || flatErr > 0.025) {
        anyMoving = true;
      } else {
        a.group.rotation.x = targetRx;
        a.group.rotation.z = targetRz;
        this.tmpEuler.set(a.group.rotation.x, a.group.rotation.y, a.group.rotation.z, 'YXZ');
        this.tmpMat.makeRotationFromEuler(this.tmpEuler);
        a.group.position.y = computeExactGroundCentroidY(terrainY, hull, this.tmpMat.elements, 0.006);
        a.vel.set(0, 0, 0);
        a.angVel.set(0, 0, 0);
      }
    }

    return anyMoving;
  }

  public getDetachedCount(): number {
    let count = 0;
    for (const a of this.anchors) {
      if (a.detached) count++;
    }
    return count;
  }

  public getDetachedAnchorMinHeights(): number[] {
    const out: number[] = [];
    for (const a of this.anchors) {
      if (!a.detached) continue;
      const hull = this.getAnchorHull(a);
      this.tmpEuler.set(a.group.rotation.x, a.group.rotation.y, a.group.rotation.z, 'YXZ');
      this.tmpMat.makeRotationFromEuler(this.tmpEuler);
      const minLocalY =
        computeExactGroundCentroidY(0, hull, this.tmpMat.elements, 0) * -1;
      out.push(a.group.position.y + minLocalY);
    }
    return out;
  }


  /** Record anchor group transforms (attached pose or detached tumble). */
  public captureReplayAnchors(out: Float32Array): void {
    for (let a = 0; a < REPLAY_MAX_ANCHORS; a++) {
      const o = REPLAY_ANCHOR_OFFSET + a * REPLAY_ANCHOR_STRIDE;
      const rec = this.anchors[a];
      if (!rec) { out[o + 7] = 0; continue; }
      out[o] = rec.group.position.x;
      out[o + 1] = rec.group.position.y;
      out[o + 2] = rec.group.position.z;
      out[o + 3] = rec.group.rotation.x;
      out[o + 4] = rec.group.rotation.y;
      out[o + 5] = rec.group.rotation.z;
      out[o + 6] = rec.detached ? 1 : 0;
      out[o + 7] = 1;
    }
  }

  /** Pose anchors from a recorded frame (no live integration). */
  public applyReplayAnchors(visual: Float32Array): void {
    for (let a = 0; a < Math.min(REPLAY_MAX_ANCHORS, this.anchors.length); a++) {
      const o = REPLAY_ANCHOR_OFFSET + a * REPLAY_ANCHOR_STRIDE;
      if (visual[o + 7] < 0.5) continue;
      const rec = this.anchors[a];
      rec.group.visible = true;
      rec.group.position.set(visual[o], visual[o + 1], visual[o + 2]);
      rec.group.rotation.order = 'YXZ';
      rec.group.rotation.set(visual[o + 3], visual[o + 4], visual[o + 5]);
    }
  }

  public reset(): void {
    for (const a of this.anchors) {
      a.detached = false;
      a.vel.set(0, 0, 0);
      a.angVel.set(0, 0, 0);
      a.group.visible = true;
      a.group.position.copy(a.restPos);
      a.group.quaternion.identity();
      a.group.rotation.set(0, 0, 0);
    }
  }
}

/**
 * Authentic BeamNG.drive-style live 3D JBeam Nodes & Beams structural stress visualizer.
 * Color-codes every structural beam in real time:
 *   Cyan/Green = Intact elastic | Yellow = High load | Orange/Red = Permanently buckled/yielded
 */
export class JBeamDebugVisualizer {
  public readonly group: THREE.Group;
  private readonly beamPositions: Float32Array;
  private readonly beamColors: Float32Array;
  private readonly beamGeo: THREE.BufferGeometry;
  private readonly beamMat: THREE.LineBasicMaterial;
  private readonly nodePositions: Float32Array;
  private readonly nodeColors: Float32Array;
  private readonly nodeGeo: THREE.BufferGeometry;
  private readonly nodeMat: THREE.PointsMaterial;

  constructor(physics: SoftBodyCarPhysics) {
    this.group = new THREE.Group();
    this.group.name = 'BeamNG_JBeam_Wireframe';
    this.group.visible = false;

    const beamCount = physics.beams.length;
    this.beamPositions = new Float32Array(beamCount * 6);
    this.beamColors = new Float32Array(beamCount * 6);

    this.beamGeo = new THREE.BufferGeometry();
    this.beamGeo.setAttribute('position', new THREE.BufferAttribute(this.beamPositions, 3));
    this.beamGeo.setAttribute('color', new THREE.BufferAttribute(this.beamColors, 3));

    this.beamMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      depthTest: false,
      depthWrite: false,
    });
    const lines = new THREE.LineSegments(this.beamGeo, this.beamMat);
    lines.frustumCulled = false;
    lines.renderOrder = 20;
    this.group.add(lines);

    const nodeCount = physics.nodes.length;
    this.nodePositions = new Float32Array(nodeCount * 3);
    this.nodeColors = new Float32Array(nodeCount * 3);

    this.nodeGeo = new THREE.BufferGeometry();
    this.nodeGeo.setAttribute('position', new THREE.BufferAttribute(this.nodePositions, 3));
    this.nodeGeo.setAttribute('color', new THREE.BufferAttribute(this.nodeColors, 3));

    this.nodeMat = new THREE.PointsMaterial({
      size: 0.085,
      sizeAttenuation: true,
      vertexColors: true,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      depthWrite: false,
    });
    const points = new THREE.Points(this.nodeGeo, this.nodeMat);
    points.frustumCulled = false;
    points.renderOrder = 21;
    this.group.add(points);

    this.update(physics);
  }

  public setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  public update(physics: SoftBodyCarPhysics): void {
    const nodes = physics.nodes;
    const beams = physics.beams;

    for (let i = 0; i < beams.length; i++) {
      const b = beams[i];
      const i6 = i * 6;
      if (b.broken) {
        this.beamPositions[i6] = 0;
        this.beamPositions[i6 + 1] = -99;
        this.beamPositions[i6 + 2] = 0;
        this.beamPositions[i6 + 3] = 0;
        this.beamPositions[i6 + 4] = -99;
        this.beamPositions[i6 + 5] = 0;
        continue;
      }

      const na = nodes[b.a];
      const nb = nodes[b.b];
      this.beamPositions[i6] = na.x;
      this.beamPositions[i6 + 1] = na.y;
      this.beamPositions[i6 + 2] = na.z;
      this.beamPositions[i6 + 3] = nb.x;
      this.beamPositions[i6 + 4] = nb.y;
      this.beamPositions[i6 + 5] = nb.z;

      // True BeamNG MPa stress heatmap: Cyan/Teal (elastic) -> Green -> Yellow (yield) -> Orange/Crimson (plastic)
      const stress = Math.min(1.4, b.stressRatio * 0.85 + b.plasticDeform * 1.1);
      let cr = 0.12;
      let cg = 0.82;
      let cb = 0.78;
      if (stress < 0.32) {
        const t = stress / 0.32;
        cr = 0.12 + t * 0.18;
        cg = 0.82 + t * 0.12;
        cb = 0.78 * (1 - t * 0.72);
      } else if (stress < 0.75) {
        const t = (stress - 0.32) / 0.43;
        cr = 0.30 + t * 0.68;
        cg = 0.94 - t * 0.08;
        cb = 0.22 * (1 - t);
      } else {
        const t = Math.min(1, (stress - 0.75) / 0.65);
        cr = 0.98;
        cg = 0.86 * (1 - t * 0.86);
        cb = 0.05 + t * 0.12;
      }

      this.beamColors[i6] = cr;
      this.beamColors[i6 + 1] = cg;
      this.beamColors[i6 + 2] = cb;
      this.beamColors[i6 + 3] = cr;
      this.beamColors[i6 + 4] = cg;
      this.beamColors[i6 + 5] = cb;
    }

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const i3 = i * 3;
      this.nodePositions[i3] = n.x;
      this.nodePositions[i3 + 1] = n.y;
      this.nodePositions[i3 + 2] = n.z;

      const d = Math.min(1, n.damage * 1.15 + n.bendPlasticRad * 1.8);
      this.nodeColors[i3] = 0.98;
      this.nodeColors[i3 + 1] = 0.94 - d * 0.78;
      this.nodeColors[i3 + 2] = 0.78 - d * 0.72;
    }

    this.beamGeo.attributes.position.needsUpdate = true;
    this.beamGeo.attributes.color.needsUpdate = true;
    this.nodeGeo.attributes.position.needsUpdate = true;
    this.nodeGeo.attributes.color.needsUpdate = true;
  }

  public dispose(): void {
    this.beamGeo.dispose();
    this.beamMat.dispose();
    this.nodeGeo.dispose();
    this.nodeMat.dispose();
  }
}

const _HIDDEN_MATRIX = new THREE.Matrix4()
  .makeScale(0.0001, 0.0001, 0.0001)
  .setPosition(0, -100, 0);

/**
 * Partial GPU uploads (2026-12-28, invisible optimisation): instead of
 * re-uploading a whole instanced/vertex buffer every frame (skid
 * ribbons alone are ~230 KB), record the written span as an update
 * range. Three merges ranges and clears them after upload; ranges
 * recorded across several steps before one render stay correct
 * because they index into the same CPU array. Any FULL rewrite must
 * go through markAttributeFull, which drops stale ranges first —
 * otherwise only the stale span would upload and ghosts would remain.
 */
function markInstanceSpan(
  mesh: THREE.InstancedMesh,
  minIndex: number,
  maxIndex: number
): void {
  mesh.instanceMatrix.addUpdateRange(minIndex * 16, (maxIndex - minIndex + 1) * 16);
  mesh.instanceMatrix.needsUpdate = true;
}

function markAttributeFull(attr: THREE.BufferAttribute): void {
  attr.needsUpdate = true;
}

interface DebrisPiece {
  active: boolean;
  settled: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  vrz: number;
  sx: number;
  sy: number;
  sz: number;
  age: number;
  life: number;
}

interface SteamParticle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
  rot: number;
  vrot: number;
  age: number;
  life: number;
}

function createVolumetricCloudMaterial(
  tex: THREE.CanvasTexture,
  colorHex: string,
  additive = false,
  maxPointPx = 190.0
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: tex },
      uColor: { value: new THREE.Color(colorHex) },
      uScale: { value: 420.0 },
      uMaxPx: { value: maxPointPx },
    },
    vertexShader: /* glsl */ `
      attribute float aSize;
      attribute float aAlpha;
      attribute float aRot;
      varying float vAlpha;
      varying float vRot;
      uniform float uScale;
      uniform float uMaxPx;
      void main() {
        vAlpha = aAlpha;
        vRot = aRot;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        float dist = max(0.5, -mvPosition.z);
        gl_PointSize = aAlpha > 0.002 ? clamp(aSize * (uScale / dist), 2.0, uMaxPx) : 0.0;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform vec3 uColor;
      varying float vAlpha;
      varying float vRot;
      void main() {
        if (vAlpha <= 0.002) discard;
        vec2 uv = gl_PointCoord - 0.5;
        float c = cos(vRot);
        float s = sin(vRot);
        vec2 ruv = vec2(uv.x * c - uv.y * s, uv.x * s + uv.y * c) + 0.5;
        vec4 texel = texture2D(uMap, ruv);
        float alpha = texel.a * vAlpha;
        if (alpha <= 0.004) discard;
        gl_FragColor = vec4(uColor * texel.rgb, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  });
}

/**
 * Builds a thin (~3mm) curved stamped painted automotive sheet-metal flake (replaces chunky rock primitives!).
 */
function buildSheetMetalShardGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.075, -0.032);
  shape.lineTo(-0.018, -0.052);
  shape.lineTo(0.064, -0.026);
  shape.lineTo(0.082, 0.018);
  shape.lineTo(0.022, 0.056);
  shape.lineTo(-0.058, 0.042);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.0032,
    bevelEnabled: false,
    curveSegments: 2,
  });
  geo.rotateX(-Math.PI / 2);
  geo.center();
  // Subtle stamped panel curvature & crease twist so reflections gleam like torn aluminum bodywork
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const bendY = (x * x * 1.45 - z * z * 0.9 + x * z * 1.15);
    pos.setY(i, y + bendY);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a thin curved carbon-fiber / ABS grille slat or bumper trim strip fragment.
 */
function buildTrimStripGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.11, -0.016);
  shape.lineTo(0.095, -0.019);
  shape.lineTo(0.115, 0.008);
  shape.lineTo(0.025, 0.022);
  shape.lineTo(-0.092, 0.014);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.004,
    bevelEnabled: false,
    curveSegments: 2,
  });
  geo.rotateX(-Math.PI / 2);
  geo.center();
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    pos.setY(i, y + x * x * 0.85 + x * z * 0.65);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a razor-thin (~2mm) jagged flat tempered-glass splinter (replaces low-poly octahedron gems!).
 */
function buildGlassSplinterGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.036, -0.012);
  shape.lineTo(0.008, -0.028);
  shape.lineTo(0.042, 0.004);
  shape.lineTo(0.014, 0.032);
  shape.lineTo(-0.028, 0.022);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.0022,
    bevelEnabled: false,
    curveSegments: 1,
  });
  geo.rotateX(-Math.PI / 2);
  geo.center();
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds an irregular L-folded bare-aluminum / primer-grey radiator or crash-rail bracket fragment
 * so ground debris mixes painted skin, black trim, structural aluminum, and glass naturally.
 */
function buildMetalBracketGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.082, -0.024);
  shape.lineTo(0.056, -0.036);
  shape.lineTo(0.094, 0.005);
  shape.lineTo(0.038, 0.032);
  shape.lineTo(-0.044, 0.042);
  shape.lineTo(-0.092, 0.012);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.0055,
    bevelEnabled: false,
    curveSegments: 1,
  });
  geo.rotateX(-Math.PI / 2);
  geo.center();
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    // Sharp bent flange fold along x > 0.015
    const fold = x > 0.012 ? (x - 0.012) * 0.42 : -Math.abs(z) * 0.16;
    pos.setY(i, y + fold);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a jagged curved polycarbonate headlight / taillight lens shard.
 */
function buildLensShardGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.054, -0.022);
  shape.lineTo(0.012, -0.042);
  shape.lineTo(0.062, -0.006);
  shape.lineTo(0.026, 0.036);
  shape.lineTo(-0.042, 0.028);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.004,
    bevelEnabled: false,
    curveSegments: 1,
  });
  geo.rotateX(-Math.PI / 2);
  geo.center();
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    pos.setY(i, y + (x * x + z * z) * 1.35);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Photorealistic instanced BeamNG-grade crash FX:
 *  - Thin curved stamped clearcoated sheet-metal bodywork flakes
 *  - Thin dark carbon/ABS bumper & kidney grille trim strips
 *  - Folded bare-aluminum & primer chassis bracket fragments
 *  - Translucent clear/amber/ruby-red polycarbonate headlamp & taillight lens shards
 *  - Razor-thin jagged tempered-glass splinters
 *  - Fine velocity-stretched additive incandescent spark streaks
 *  - Organic multi-lobe turbulent steam, dark oil smoke, flames & dynamic firelight
 */
export class CrashEffectsSystem {
  public readonly group: THREE.Group;

  /** drft_realism gating, written by the controller: snow cover 0..1
   *  (tire smoke fades toward pale snow spray, skidmarks suppressed)
   *  and quality scale (0 = low/software GL: no tire-smoke emission,
   *  0.55 medium, 1 high/ultra/auto). */
  public driftFxSnowAmount = 0;
  /** Wet road 0..1 (rain): DRFT smoke nearly cut to fine spray. */
  public driftFxWetAmount = 0;
  public driftFxQualityScale = 1;

  private readonly debrisCount = 170;
  private readonly debrisPieces: DebrisPiece[] = [];
  private readonly debrisMesh: THREE.InstancedMesh;
  private readonly debrisGeo: THREE.BufferGeometry;
  private readonly debrisMat: THREE.MeshStandardMaterial;

  private readonly trimCount = 110;
  private readonly trimPieces: DebrisPiece[] = [];
  private readonly trimMesh: THREE.InstancedMesh;
  private readonly trimGeo: THREE.BufferGeometry;
  private readonly trimMat: THREE.MeshStandardMaterial;

  private readonly metalChunkCount = 72;
  private readonly metalChunks: DebrisPiece[] = [];
  private readonly metalChunkMesh: THREE.InstancedMesh;
  private readonly metalChunkGeo: THREE.BufferGeometry;
  private readonly metalChunkMat: THREE.MeshStandardMaterial;

  private readonly lensCount = 56;
  private readonly lensShards: DebrisPiece[] = [];
  private readonly lensMesh: THREE.InstancedMesh;
  private readonly lensGeo: THREE.BufferGeometry;
  private readonly lensMat: THREE.MeshStandardMaterial;

  private readonly sparkCount = 260;
  private readonly sparks: DebrisPiece[] = [];
  private readonly sparkMesh: THREE.InstancedMesh;
  private readonly sparkGeo: THREE.BufferGeometry;
  private readonly sparkMat: THREE.MeshBasicMaterial;

  private readonly glassCount = 160;
  private readonly glassShards: DebrisPiece[] = [];
  private readonly glassMesh: THREE.InstancedMesh;
  private readonly glassGeo: THREE.BufferGeometry;
  private readonly glassMat: THREE.MeshStandardMaterial;

  private readonly steamCount = 48;
  private readonly steamParticles: SteamParticle[] = [];
  private readonly steamPositions: Float32Array;
  private readonly steamSizes: Float32Array;
  private readonly steamAlphas: Float32Array;
  private readonly steamRots: Float32Array;
  private readonly steamGeo: THREE.BufferGeometry;
  private readonly steamMat: THREE.ShaderMaterial;
  private readonly steamPoints: THREE.Points;
  private steamSpawnAccum = 0;

  private readonly smokeCount = 56;
  private readonly smokeParticles: SteamParticle[] = [];
  private readonly smokePositions: Float32Array;
  private readonly smokeSizes: Float32Array;
  private readonly smokeAlphas: Float32Array;
  private readonly smokeRots: Float32Array;
  private readonly smokeGeo: THREE.BufferGeometry;
  private readonly smokeMat: THREE.ShaderMaterial;
  private readonly smokePoints: THREE.Points;
  private smokeSpawnAccum = 0;

  private readonly fireCount = 44;
  private readonly fireParticles: SteamParticle[] = [];
  private readonly firePositions: Float32Array;
  private readonly fireSizes: Float32Array;
  private readonly fireAlphas: Float32Array;
  private readonly fireRots: Float32Array;
  private readonly fireGeo: THREE.BufferGeometry;
  private readonly fireMat: THREE.ShaderMaterial;
  private readonly firePoints: THREE.Points;
  private readonly fireLight: THREE.PointLight;
  private fireSpawnAccum = 0;
  private fireFlickerPhase = 0;

  private readonly dustCount = 46;
  private readonly dustParticles: SteamParticle[] = [];
  private readonly dustPositions: Float32Array;
  private readonly dustSizes: Float32Array;
  private readonly dustAlphas: Float32Array;
  private readonly dustRots: Float32Array;
  private readonly dustGeo: THREE.BufferGeometry;
  private readonly dustMat: THREE.ShaderMaterial;
  private readonly dustPoints: THREE.Points;

  // drft_realism: DEDICATED tire-smoke pool (192 particles, 1 draw call).
  // Tire smoke used to steal the 48-particle radiator-steam pool, so a
  // drift and a steaming wreck fought over the same particles.
  private readonly tireSmokeCount = 192;
  private readonly tireSmokeParticles: SteamParticle[] = [];
  private readonly tireSmokePeak = new Float32Array(this.tireSmokeCount);
  private readonly tireSmokeGrowth = new Float32Array(this.tireSmokeCount);
  private readonly tireSmokePositions: Float32Array;
  private readonly tireSmokeSizes: Float32Array;
  private readonly tireSmokeAlphas: Float32Array;
  private readonly tireSmokeRots: Float32Array;
  private readonly tireSmokeGeo: THREE.BufferGeometry;
  private readonly tireSmokeMat: THREE.ShaderMaterial;
  private readonly tireSmokePoints: THREE.Points;
  private readonly tireSmokeSpawnAccum = [0, 0, 0, 0];
  private tireSmokeCursor = 0;

  // drft_realism: 600 segments/wheel (was 220) so a long Assetto-style
  // drift keeps its full ribbon; still 1 draw call, 9600 verts total.
  private readonly maxSkidSegsPerWheel = 600;
  private readonly skidPositions: Float32Array;
  private readonly skidUvs: Float32Array;
  private readonly skidAlphas: Float32Array;
  private readonly skidBaseAlphas = new Float32Array(4 * this.maxSkidSegsPerWheel * 4);
  private readonly skidBirth = new Float32Array(4 * this.maxSkidSegsPerWheel).fill(-1e9);
  private skidClock = 0;
  private skidFadeTimer = 0;
  private readonly skidGeo: THREE.BufferGeometry;
  private readonly skidTex: THREE.CanvasTexture;
  private readonly skidMat: THREE.ShaderMaterial;
  private readonly skidMesh: THREE.Mesh;
  private readonly wheelRibbons: Array<{
    skidding: boolean;
    hasEdges: boolean;
    prevX: number;
    prevZ: number;
    prevDirX: number;
    prevDirZ: number;
    prevLX: number;
    prevLZ: number;
    prevRX: number;
    prevRZ: number;
    prevAlpha: number;
    uvV: number;
    writeSlot: number;
  }> = [0, 1, 2, 3].map(() => ({
    skidding: false,
    hasEdges: false,
    prevX: 0,
    prevZ: 0,
    prevDirX: 0,
    prevDirZ: 1,
    prevLX: 0,
    prevLZ: 0,
    prevRX: 0,
    prevRZ: 0,
    prevAlpha: 0,
    uvV: 0,
    writeSlot: 0,
  }));

  private readonly fluidDropCount = 56;
  private readonly fluidDrops: Array<{
    active: boolean;
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    scale: number;
  }> = [];
  private readonly fluidDropGeo: THREE.BufferGeometry;
  private readonly fluidDropMat: THREE.MeshStandardMaterial;
  private readonly fluidDropMesh: THREE.InstancedMesh;
  private fluidDropSpawnAccum = 0;
  private puddleAnchored = false;
  private puddleAnchorX = 0;
  private puddleAnchorZ = 0;

  private readonly puddleMesh: THREE.Mesh;
  private readonly puddleGeo: THREE.BufferGeometry;
  private readonly puddleMat: THREE.MeshPhysicalMaterial;
  private puddleRadius = 0;
  private puddleTargetBoost = 0;

  private readonly dummy = new THREE.Object3D();
  private readonly tempColor = new THREE.Color();
  private rngSeed = 4817;
  // Per-frame scratch (zero allocation in step/stepFlatShardPool).
  private readonly poleScratch = { x: 0, z: 0, vx: 0, vz: 0 };
  private readonly fricScratch = { vx: 0, vz: 0 };
  private readonly slipScratch = {
    driftAngleDeg: 0, tireSlip: 0, rearWheelSpin: 0, speedKmh: 0,
  };
  private replayPoolsCache: Array<{
    pieces: DebrisPiece[];
    mesh: THREE.InstancedMesh;
  }> | null = null;
  // Skid-ribbon frame state (was three closures allocated per step).
  private skidDirtyFrame = false;
  private skidLagoMode = false;
  private skidWorldObstacles = false;

  constructor(steamTexture: THREE.CanvasTexture, maxAniso = 4) {
    this.group = new THREE.Group();
    this.group.name = 'Crash_Impact_FX';

    // 1A. Thin curved clearcoated painted sheet-metal flakes
    this.debrisGeo = buildSheetMetalShardGeometry();
    this.debrisMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ffffff'),
      roughness: 0.16,
      metalness: 0.76,
      envMapIntensity: 1.55,
      side: THREE.DoubleSide,
    });
    this.debrisMesh = new THREE.InstancedMesh(this.debrisGeo, this.debrisMat, this.debrisCount);
    this.debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.debrisMesh.frustumCulled = false;
    this.debrisMesh.visible = false;
    this.group.add(this.debrisMesh);

    const paintPalette = ['#0b5c42', '#0a523b', '#0d684b', '#141922', '#0b5c42'];
    for (let i = 0; i < this.debrisCount; i++) {
      this.debrisPieces.push({
        active: false,
        settled: false,
        x: 0, y: -10, z: 0,
        vx: 0, vy: 0, vz: 0,
        rx: 0, ry: 0, rz: 0,
        vrx: 0, vry: 0, vrz: 0,
        sx: 1, sy: 1, sz: 1,
        age: 0, life: 5,
      });
      this.debrisMesh.setMatrixAt(i, _HIDDEN_MATRIX);
      this.tempColor.set(paintPalette[i % paintPalette.length]);
      this.debrisMesh.setColorAt(i, this.tempColor);
    }
    this.debrisMesh.instanceMatrix.needsUpdate = true;
    if (this.debrisMesh.instanceColor) this.debrisMesh.instanceColor.needsUpdate = true;

    // 1B. Thin curved dark carbon-fiber / ABS bumper & kidney grille trim strips
    this.trimGeo = buildTrimStripGeometry();
    this.trimMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ffffff'),
      roughness: 0.34,
      metalness: 0.22,
      side: THREE.DoubleSide,
    });
    this.trimMesh = new THREE.InstancedMesh(this.trimGeo, this.trimMat, this.trimCount);
    this.trimMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.trimMesh.frustumCulled = false;
    this.trimMesh.visible = false;
    this.group.add(this.trimMesh);

    const trimPalette = ['#0d1016', '#161b24', '#1f2632', '#0a0d12', '#262d38'];
    for (let i = 0; i < this.trimCount; i++) {
      this.trimPieces.push({
        active: false,
        settled: false,
        x: 0, y: -10, z: 0,
        vx: 0, vy: 0, vz: 0,
        rx: 0, ry: 0, rz: 0,
        vrx: 0, vry: 0, vrz: 0,
        sx: 1, sy: 1, sz: 1,
        age: 0, life: 6,
      });
      this.trimMesh.setMatrixAt(i, _HIDDEN_MATRIX);
      this.tempColor.set(trimPalette[i % trimPalette.length]);
      this.trimMesh.setColorAt(i, this.tempColor);
    }
    this.trimMesh.instanceMatrix.needsUpdate = true;
    if (this.trimMesh.instanceColor) this.trimMesh.instanceColor.needsUpdate = true;

    // 1C. Folded bare-aluminum & primer-grey radiator / crash-bar bracket fragments
    this.metalChunkGeo = buildMetalBracketGeometry();
    this.metalChunkMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ffffff'),
      roughness: 0.42,
      metalness: 0.84,
      envMapIntensity: 1.35,
      side: THREE.DoubleSide,
    });
    this.metalChunkMesh = new THREE.InstancedMesh(this.metalChunkGeo, this.metalChunkMat, this.metalChunkCount);
    this.metalChunkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.metalChunkMesh.frustumCulled = false;
    this.metalChunkMesh.visible = false;
    this.group.add(this.metalChunkMesh);

    const metalPalette = ['#8f97a3', '#6b7280', '#a9b2be', '#525866', '#b8c0cc'];
    for (let i = 0; i < this.metalChunkCount; i++) {
      this.metalChunks.push({
        active: false,
        settled: false,
        x: 0, y: -10, z: 0,
        vx: 0, vy: 0, vz: 0,
        rx: 0, ry: 0, rz: 0,
        vrx: 0, vry: 0, vrz: 0,
        sx: 1, sy: 1, sz: 1,
        age: 0, life: 6,
      });
      this.metalChunkMesh.setMatrixAt(i, _HIDDEN_MATRIX);
      this.tempColor.set(metalPalette[i % metalPalette.length]);
      this.metalChunkMesh.setColorAt(i, this.tempColor);
    }
    this.metalChunkMesh.instanceMatrix.needsUpdate = true;
    if (this.metalChunkMesh.instanceColor) this.metalChunkMesh.instanceColor.needsUpdate = true;

    // 1D. Translucent polycarbonate headlamp (clear/amber) & taillight (ruby red) lens fragments
    this.lensGeo = buildLensShardGeometry();
    this.lensMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ffffff'),
      roughness: 0.08,
      metalness: 0.16,
      envMapIntensity: 1.75,
      transparent: true,
      opacity: 0.82,
      side: THREE.DoubleSide,
    });
    this.lensMesh = new THREE.InstancedMesh(this.lensGeo, this.lensMat, this.lensCount);
    this.lensMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.lensMesh.frustumCulled = false;
    this.lensMesh.visible = false;
    this.group.add(this.lensMesh);

    const lensPalette = ['#f2f8ff', '#d8ecff', '#f59e0b', '#dc2626', '#eef6ff'];
    for (let i = 0; i < this.lensCount; i++) {
      this.lensShards.push({
        active: false,
        settled: false,
        x: 0, y: -10, z: 0,
        vx: 0, vy: 0, vz: 0,
        rx: 0, ry: 0, rz: 0,
        vrx: 0, vry: 0, vrz: 0,
        sx: 1, sy: 1, sz: 1,
        age: 0, life: 6,
      });
      this.lensMesh.setMatrixAt(i, _HIDDEN_MATRIX);
      this.tempColor.set(lensPalette[i % lensPalette.length]);
      this.lensMesh.setColorAt(i, this.tempColor);
    }
    this.lensMesh.instanceMatrix.needsUpdate = true;
    if (this.lensMesh.instanceColor) this.lensMesh.instanceColor.needsUpdate = true;

    // 2. High-energy incandescent white-gold & hot-amber additive spark streaks aligned to velocity vector
    this.sparkGeo = new THREE.BoxGeometry(0.013, 0.013, 0.44);
    this.sparkMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#ffffff'),
      transparent: true,
      opacity: 1.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.sparkMesh = new THREE.InstancedMesh(this.sparkGeo, this.sparkMat, this.sparkCount);
    this.sparkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.sparkMesh.frustumCulled = false;
    this.sparkMesh.visible = false;
    this.group.add(this.sparkMesh);

    const sparkPalette = ['#ffffff', '#fff3a8', '#ffd166', '#ffaa33', '#ff7e1a'];
    for (let i = 0; i < this.sparkCount; i++) {
      this.sparks.push({
        active: false,
        settled: false,
        x: 0, y: -10, z: 0,
        vx: 0, vy: 0, vz: 0,
        rx: 0, ry: 0, rz: 0,
        vrx: 0, vry: 0, vrz: 0,
        sx: 1, sy: 1, sz: 1,
        age: 0, life: 0.7,
      });
      this.sparkMesh.setMatrixAt(i, _HIDDEN_MATRIX);
      this.tempColor.set(sparkPalette[i % sparkPalette.length]);
      this.sparkMesh.setColorAt(i, this.tempColor);
    }
    this.sparkMesh.instanceMatrix.needsUpdate = true;
    if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;

    // 2B. Razor-thin flat jagged tempered-glass splinters
    this.glassGeo = buildGlassSplinterGeometry();
    this.glassMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#e2f2ff'),
      roughness: 0.05,
      metalness: 0.22,
      envMapIntensity: 1.8,
      transparent: true,
      opacity: 0.74,
      side: THREE.DoubleSide,
    });
    this.glassMesh = new THREE.InstancedMesh(this.glassGeo, this.glassMat, this.glassCount);
    this.glassMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.glassMesh.frustumCulled = false;
    this.glassMesh.visible = false;
    this.group.add(this.glassMesh);

    const glassTint = ['#e6f4ff', '#c6ddf2', '#f0f8ff', '#a8c2d8'];
    for (let i = 0; i < this.glassCount; i++) {
      this.glassShards.push({
        active: false,
        settled: false,
        x: 0, y: -10, z: 0,
        vx: 0, vy: 0, vz: 0,
        rx: 0, ry: 0, rz: 0,
        vrx: 0, vry: 0, vrz: 0,
        sx: 1, sy: 1, sz: 1,
        age: 0, life: 6.5,
      });
      this.glassMesh.setMatrixAt(i, _HIDDEN_MATRIX);
      this.tempColor.set(glassTint[i % glassTint.length]);
      this.glassMesh.setColorAt(i, this.tempColor);
    }
    this.glassMesh.instanceMatrix.needsUpdate = true;
    if (this.glassMesh.instanceColor) this.glassMesh.instanceColor.needsUpdate = true;

    // 3. Wispy volumetric white radiator steam cloud venting from buckled hood crease
    this.steamPositions = new Float32Array(this.steamCount * 3);
    this.steamSizes = new Float32Array(this.steamCount);
    this.steamAlphas = new Float32Array(this.steamCount);
    this.steamRots = new Float32Array(this.steamCount);
    for (let i = 0; i < this.steamCount; i++) {
      this.steamParticles.push({
        active: false,
        x: 0, y: -50, z: 0,
        vx: 0, vy: 0, vz: 0,
        size: 0.6, rot: 0, vrot: 0,
        age: 0, life: 1.8,
      });
      this.steamPositions[i * 3 + 1] = -50;
    }
    this.steamGeo = new THREE.BufferGeometry();
    const steamPosAttr = new THREE.BufferAttribute(this.steamPositions, 3);
    const steamSizeAttr = new THREE.BufferAttribute(this.steamSizes, 1);
    const steamAlphaAttr = new THREE.BufferAttribute(this.steamAlphas, 1);
    const steamRotAttr = new THREE.BufferAttribute(this.steamRots, 1);
    steamPosAttr.setUsage(THREE.DynamicDrawUsage);
    steamSizeAttr.setUsage(THREE.DynamicDrawUsage);
    steamAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    steamRotAttr.setUsage(THREE.DynamicDrawUsage);
    this.steamGeo.setAttribute('position', steamPosAttr);
    this.steamGeo.setAttribute('aSize', steamSizeAttr);
    this.steamGeo.setAttribute('aAlpha', steamAlphaAttr);
    this.steamGeo.setAttribute('aRot', steamRotAttr);
    this.steamMat = createVolumetricCloudMaterial(steamTexture, '#d8e3ee', false);
    this.steamPoints = new THREE.Points(this.steamGeo, this.steamMat);
    this.steamPoints.frustumCulled = false;
    this.steamPoints.renderOrder = 12;
    this.steamPoints.visible = false;
    this.group.add(this.steamPoints);

    // 3B. Volumetric dark oil & engine-bay smoke plume
    this.smokePositions = new Float32Array(this.smokeCount * 3);
    this.smokeSizes = new Float32Array(this.smokeCount);
    this.smokeAlphas = new Float32Array(this.smokeCount);
    this.smokeRots = new Float32Array(this.smokeCount);
    for (let i = 0; i < this.smokeCount; i++) {
      this.smokeParticles.push({
        active: false,
        x: 0, y: -50, z: 0,
        vx: 0, vy: 0, vz: 0,
        size: 0.7, rot: 0, vrot: 0,
        age: 0, life: 2.2,
      });
      this.smokePositions[i * 3 + 1] = -50;
    }
    this.smokeGeo = new THREE.BufferGeometry();
    const smokePosAttr = new THREE.BufferAttribute(this.smokePositions, 3);
    const smokeSizeAttr = new THREE.BufferAttribute(this.smokeSizes, 1);
    const smokeAlphaAttr = new THREE.BufferAttribute(this.smokeAlphas, 1);
    const smokeRotAttr = new THREE.BufferAttribute(this.smokeRots, 1);
    smokePosAttr.setUsage(THREE.DynamicDrawUsage);
    smokeSizeAttr.setUsage(THREE.DynamicDrawUsage);
    smokeAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    smokeRotAttr.setUsage(THREE.DynamicDrawUsage);
    this.smokeGeo.setAttribute('position', smokePosAttr);
    this.smokeGeo.setAttribute('aSize', smokeSizeAttr);
    this.smokeGeo.setAttribute('aAlpha', smokeAlphaAttr);
    this.smokeGeo.setAttribute('aRot', smokeRotAttr);
    this.smokeMat = createVolumetricCloudMaterial(steamTexture, '#2d323a', false);
    this.smokePoints = new THREE.Points(this.smokeGeo, this.smokeMat);
    this.smokePoints.frustumCulled = false;
    this.smokePoints.renderOrder = 13;
    this.smokePoints.visible = false;
    this.group.add(this.smokePoints);

    // 3C. Compact high-speed engine-bay fire tongues + flickering dynamic orange PointLight
    this.firePositions = new Float32Array(this.fireCount * 3);
    this.fireSizes = new Float32Array(this.fireCount);
    this.fireAlphas = new Float32Array(this.fireCount);
    this.fireRots = new Float32Array(this.fireCount);
    for (let i = 0; i < this.fireCount; i++) {
      this.fireParticles.push({
        active: false,
        x: 0, y: -50, z: 0,
        vx: 0, vy: 0, vz: 0,
        size: 0.42, rot: 0, vrot: 0,
        age: 0, life: 0.55,
      });
      this.firePositions[i * 3 + 1] = -50;
    }
    this.fireGeo = new THREE.BufferGeometry();
    const firePosAttr = new THREE.BufferAttribute(this.firePositions, 3);
    const fireSizeAttr = new THREE.BufferAttribute(this.fireSizes, 1);
    const fireAlphaAttr = new THREE.BufferAttribute(this.fireAlphas, 1);
    const fireRotAttr = new THREE.BufferAttribute(this.fireRots, 1);
    firePosAttr.setUsage(THREE.DynamicDrawUsage);
    fireSizeAttr.setUsage(THREE.DynamicDrawUsage);
    fireAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    fireRotAttr.setUsage(THREE.DynamicDrawUsage);
    this.fireGeo.setAttribute('position', firePosAttr);
    this.fireGeo.setAttribute('aSize', fireSizeAttr);
    this.fireGeo.setAttribute('aAlpha', fireAlphaAttr);
    this.fireGeo.setAttribute('aRot', fireRotAttr);
    this.fireMat = createVolumetricCloudMaterial(steamTexture, '#ff5a12', true);
    this.firePoints = new THREE.Points(this.fireGeo, this.fireMat);
    this.firePoints.frustumCulled = false;
    this.firePoints.renderOrder = 14;
    this.firePoints.visible = false;
    this.group.add(this.firePoints);

    this.fireLight = new THREE.PointLight('#ff6a18', 0, 8.5, 1.8);
    this.fireLight.visible = false;
    this.group.add(this.fireLight);

    // 4. Organic irregular glossy dark coolant & engine-oil puddle texture
    const puddleCanvas = document.createElement('canvas');
    puddleCanvas.width = 256;
    puddleCanvas.height = 256;
    const pCtx = puddleCanvas.getContext('2d');
    if (pCtx) {
      pCtx.clearRect(0, 0, 256, 256);
      const lobes = [
        { x: 128, y: 128, rx: 92, ry: 74, a: 0.92 },
        { x: 96, y: 108, rx: 68, ry: 54, a: 0.82 },
        { x: 162, y: 146, rx: 64, ry: 48, a: 0.78 },
        { x: 142, y: 92, rx: 52, ry: 40, a: 0.72 },
        { x: 84, y: 158, rx: 46, ry: 34, a: 0.68 },
      ];
      for (const l of lobes) {
        const g = pCtx.createRadialGradient(l.x, l.y, l.rx * 0.12, l.x, l.y, l.rx);
        g.addColorStop(0, `rgba(6, 12, 11, ${l.a})`);
        g.addColorStop(0.55, `rgba(10, 24, 20, ${l.a * 0.85})`);
        g.addColorStop(0.82, `rgba(14, 34, 28, ${l.a * 0.42})`);
        g.addColorStop(1, 'rgba(14, 34, 28, 0)');
        pCtx.fillStyle = g;
        pCtx.beginPath();
        pCtx.ellipse(l.x, l.y, l.rx, l.ry, 0.35, 0, Math.PI * 2);
        pCtx.fill();
      }
    }
    const puddleTex = new THREE.CanvasTexture(puddleCanvas);
    puddleTex.colorSpace = THREE.SRGBColorSpace;
    this.puddleGeo = new THREE.PlaneGeometry(2.1, 2.1);
    this.puddleGeo.rotateX(-Math.PI / 2);
    this.puddleMat = new THREE.MeshPhysicalMaterial({
      map: puddleTex,
      roughness: 0.06,
      metalness: 0.18,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    this.puddleMesh = new THREE.Mesh(this.puddleGeo, this.puddleMat);
    this.puddleMesh.position.set(0, 0.015, 0);
    this.puddleMesh.visible = false;
    this.puddleMesh.renderOrder = 4;
    this.group.add(this.puddleMesh);

    // 5. Concrete impact dust & coolant mist plume bursting sideways on wall contact
    this.dustPositions = new Float32Array(this.dustCount * 3);
    this.dustSizes = new Float32Array(this.dustCount);
    this.dustAlphas = new Float32Array(this.dustCount);
    this.dustRots = new Float32Array(this.dustCount);
    for (let i = 0; i < this.dustCount; i++) {
      this.dustParticles.push({
        active: false,
        x: 0, y: -50, z: 0,
        vx: 0, vy: 0, vz: 0,
        size: 0.75, rot: 0, vrot: 0,
        age: 0, life: 1.6,
      });
      this.dustPositions[i * 3 + 1] = -50;
    }
    this.dustGeo = new THREE.BufferGeometry();
    const dustPosAttr = new THREE.BufferAttribute(this.dustPositions, 3);
    const dustSizeAttr = new THREE.BufferAttribute(this.dustSizes, 1);
    const dustAlphaAttr = new THREE.BufferAttribute(this.dustAlphas, 1);
    const dustRotAttr = new THREE.BufferAttribute(this.dustRots, 1);
    dustPosAttr.setUsage(THREE.DynamicDrawUsage);
    dustSizeAttr.setUsage(THREE.DynamicDrawUsage);
    dustAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    dustRotAttr.setUsage(THREE.DynamicDrawUsage);
    this.dustGeo.setAttribute('position', dustPosAttr);
    this.dustGeo.setAttribute('aSize', dustSizeAttr);
    this.dustGeo.setAttribute('aAlpha', dustAlphaAttr);
    this.dustGeo.setAttribute('aRot', dustRotAttr);
    this.dustMat = createVolumetricCloudMaterial(steamTexture, '#e6dfd2', false);
    this.dustPoints = new THREE.Points(this.dustGeo, this.dustMat);
    this.dustPoints.frustumCulled = false;
    this.dustPoints.renderOrder = 11;
    this.dustPoints.visible = false;
    this.group.add(this.dustPoints);

    // 5B. Dedicated tire smoke / spray (white-grey rubber smoke,
    // screen size clamped 150-205px by quality so close chase views
    // never fill the frame with one giant sprite: fill bounded).
    this.tireSmokePositions = new Float32Array(this.tireSmokeCount * 3);
    this.tireSmokeSizes = new Float32Array(this.tireSmokeCount);
    this.tireSmokeAlphas = new Float32Array(this.tireSmokeCount);
    this.tireSmokeRots = new Float32Array(this.tireSmokeCount);
    for (let i = 0; i < this.tireSmokeCount; i++) {
      this.tireSmokeParticles.push({
        active: false,
        x: 0, y: -50, z: 0,
        vx: 0, vy: 0, vz: 0,
        size: 0.4, rot: 0, vrot: 0,
        age: 0, life: 1.8,
      });
      this.tireSmokePositions[i * 3 + 1] = -50;
    }
    this.tireSmokeGeo = new THREE.BufferGeometry();
    const tsPosAttr = new THREE.BufferAttribute(this.tireSmokePositions, 3);
    const tsSizeAttr = new THREE.BufferAttribute(this.tireSmokeSizes, 1);
    const tsAlphaAttr = new THREE.BufferAttribute(this.tireSmokeAlphas, 1);
    const tsRotAttr = new THREE.BufferAttribute(this.tireSmokeRots, 1);
    tsPosAttr.setUsage(THREE.DynamicDrawUsage);
    tsSizeAttr.setUsage(THREE.DynamicDrawUsage);
    tsAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    tsRotAttr.setUsage(THREE.DynamicDrawUsage);
    this.tireSmokeGeo.setAttribute('position', tsPosAttr);
    this.tireSmokeGeo.setAttribute('aSize', tsSizeAttr);
    this.tireSmokeGeo.setAttribute('aAlpha', tsAlphaAttr);
    this.tireSmokeGeo.setAttribute('aRot', tsRotAttr);
    this.tireSmokeMat = createVolumetricCloudMaterial(steamTexture, '#e9e7e2', false, 205.0);
    this.tireSmokePoints = new THREE.Points(this.tireSmokeGeo, this.tireSmokeMat);
    this.tireSmokePoints.frustumCulled = false;
    this.tireSmokePoints.renderOrder = 11;
    this.tireSmokePoints.visible = false;
    this.group.add(this.tireSmokePoints);

    // 6. High-res anisotropic 4-wheel continuous feathered Michelin Pilot Sport 4S rubber skid ribbons (1 draw call!)
    const skidCanvas = document.createElement('canvas');
    skidCanvas.width = 256;
    skidCanvas.height = 256;
    const sCtx = skidCanvas.getContext('2d');
    if (sCtx) {
      const img = sCtx.createImageData(256, 256);
      const data = img.data;
      const smoothstep = (e0: number, e1: number, x: number) => {
        const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
        return t * t * (3 - 2 * t);
      };
      // Authentic Michelin Pilot Sport 4S 4-groove asymmetric tread profile with soft feathered shoulders
      const grooves = [
        { c: 0.245, hw: 0.025 },
        { c: 0.420, hw: 0.030 },
        { c: 0.580, hw: 0.030 },
        { c: 0.755, hw: 0.025 },
      ];
      for (let y = 0; y < 256; y++) {
        const v = y / 256;
        // Seamless vertical rubber streak modulation (period = 1, 3, 7, 13 cycles)
        const streakWave =
          0.5 +
          0.22 * Math.sin(v * Math.PI * 2 * 3) +
          0.16 * Math.sin(v * Math.PI * 2 * 7 + 1.1) +
          0.12 * Math.cos(v * Math.PI * 2 * 13 + 0.4);
        for (let x = 0; x < 256; x++) {
          const u = x / 255;
          // Soft feathered outer tire shoulders (zero harsh rectangular sticker edge!)
          const edgeMask = smoothstep(0.02, 0.13, u) * smoothstep(0.98, 0.87, u);
          // Slight shoulder pressure accent + realistic contact patch crown
          const shoulderPressure = 0.82 + 0.18 * Math.pow(Math.abs(u - 0.5) * 2.0, 1.4);

          // 4 longitudinal circumferential drainage grooves with soft antialiased walls
          let grooveFactor = 1.0;
          for (let g = 0; g < grooves.length; g++) {
            const dist = Math.abs(u - grooves[g].c);
            const gMask = smoothstep(grooves[g].hw * 0.55, grooves[g].hw * 1.45, dist);
            grooveFactor = Math.min(grooveFactor, 0.16 + 0.84 * gMask);
          }

          // Subtle diagonal shoulder sipes (seamless vertically)
          let sipeFactor = 1.0;
          if (u < 0.21 || u > 0.79) {
            const diag = ((v * 10 + (u < 0.5 ? u * 2.4 : (1 - u) * 2.4)) % 1 + 1) % 1;
            const sipeDist = Math.abs(diag - 0.5);
            sipeFactor = 0.68 + 0.32 * smoothstep(0.03, 0.11, sipeDist);
          }

          // Deterministic fine micro-rubber asphalt texture grain
          const hash = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
          const grain = hash - Math.floor(hash);
          const rubberAlpha =
            edgeMask *
            shoulderPressure *
            grooveFactor *
            sipeFactor *
            (0.76 + 0.14 * streakWave + 0.10 * grain);

          const idx = (y * 256 + x) * 4;
          const shade = Math.round(13 + grain * 10);
          data[idx] = shade;
          data[idx + 1] = shade + 1;
          data[idx + 2] = shade + 3;
          data[idx + 3] = Math.round(Math.max(0, Math.min(1, rubberAlpha)) * 255);
        }
      }
      sCtx.putImageData(img, 0, 0);
    }
    this.skidTex = new THREE.CanvasTexture(skidCanvas);
    this.skidTex.colorSpace = THREE.SRGBColorSpace;
    this.skidTex.wrapS = THREE.ClampToEdgeWrapping;
    this.skidTex.wrapT = THREE.RepeatWrapping;
    this.skidTex.anisotropy = Math.min(8, Math.max(1, maxAniso));
    this.skidTex.needsUpdate = true;

    const totalSkidQuads = 4 * this.maxSkidSegsPerWheel;
    const totalSkidVerts = totalSkidQuads * 4;
    this.skidPositions = new Float32Array(totalSkidVerts * 3);
    this.skidUvs = new Float32Array(totalSkidVerts * 2);
    this.skidAlphas = new Float32Array(totalSkidVerts);
    const skidIndices = new Uint16Array(totalSkidQuads * 6);
    for (let q = 0; q < totalSkidQuads; q++) {
      const v = q * 4;
      const i = q * 6;
      skidIndices[i] = v;
      skidIndices[i + 1] = v + 2;
      skidIndices[i + 2] = v + 1;
      skidIndices[i + 3] = v + 1;
      skidIndices[i + 4] = v + 2;
      skidIndices[i + 5] = v + 3;
    }
    this.skidGeo = new THREE.BufferGeometry();
    const skidPosAttr = new THREE.BufferAttribute(this.skidPositions, 3);
    const skidUvAttr = new THREE.BufferAttribute(this.skidUvs, 2);
    const skidAlphaAttr = new THREE.BufferAttribute(this.skidAlphas, 1);
    skidPosAttr.setUsage(THREE.DynamicDrawUsage);
    skidUvAttr.setUsage(THREE.DynamicDrawUsage);
    skidAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.skidGeo.setAttribute('position', skidPosAttr);
    this.skidGeo.setAttribute('uv', skidUvAttr);
    this.skidGeo.setAttribute('aAlpha', skidAlphaAttr);
    this.skidGeo.setIndex(new THREE.BufferAttribute(skidIndices, 1));

    this.skidMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: this.skidTex },
      },
      vertexShader: `
        attribute float aAlpha;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          vUv = uv;
          vAlpha = aAlpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D uMap;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.004) discard;
          vec4 tex = texture2D(uMap, vUv);
          float alpha = tex.a * vAlpha;
          if (alpha <= 0.004) discard;
          // Darker vulcanized rubber tone at higher slip intensity
          vec3 col = mix(vec3(0.11, 0.12, 0.14), tex.rgb, clamp(vAlpha * 1.35, 0.0, 1.0));
          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
    });
    this.skidMesh = new THREE.Mesh(this.skidGeo, this.skidMat);
    this.skidMesh.frustumCulled = false;
    this.skidMesh.renderOrder = 3;
    this.skidMesh.visible = false;
    this.group.add(this.skidMesh);

    // 7. Glossy dripping coolant & motor-oil droplets falling from punctured engine bay to feed the puddle progressively
    this.fluidDropGeo = new THREE.SphereGeometry(0.022, 6, 5);
    this.fluidDropMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ffffff'),
      roughness: 0.08,
      metalness: 0.22,
      envMapIntensity: 1.65,
    });
    this.fluidDropMesh = new THREE.InstancedMesh(this.fluidDropGeo, this.fluidDropMat, this.fluidDropCount);
    this.fluidDropMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.fluidDropMesh.frustumCulled = false;
    this.fluidDropMesh.renderOrder = 9;
    this.fluidDropMesh.visible = false;
    const oilCol = new THREE.Color('#101518');
    const coolantCol = new THREE.Color('#10b981');
    for (let i = 0; i < this.fluidDropCount; i++) {
      this.fluidDrops.push({ active: false, x: 0, y: -50, z: 0, vx: 0, vy: 0, vz: 0, scale: 1 });
      this.fluidDropMesh.setMatrixAt(i, _HIDDEN_MATRIX);
      this.fluidDropMesh.setColorAt(i, i % 3 === 0 ? coolantCol : oilCol);
    }
    this.fluidDropMesh.instanceMatrix.needsUpdate = true;
    if (this.fluidDropMesh.instanceColor) this.fluidDropMesh.instanceColor.needsUpdate = true;
    this.group.add(this.fluidDropMesh);
  }

  private rand(): number {
    this.rngSeed = (this.rngSeed * 16807) % 2147483647;
    return (this.rngSeed - 1) / 2147483646;
  }

  public setPaintTint(paintHex: string): void {
    const base = new THREE.Color(paintHex);
    const dark = base.clone().multiplyScalar(0.82);
    const bright = base.clone().lerp(new THREE.Color('#ffffff'), 0.08);
    const trim = new THREE.Color('#141922');
    const palette = [base, dark, bright, base, trim];
    for (let i = 0; i < this.debrisCount; i++) {
      this.debrisMesh.setColorAt(i, palette[i % palette.length]);
    }
    if (this.debrisMesh.instanceColor) this.debrisMesh.instanceColor.needsUpdate = true;
  }

  public triggerBurst(event: ImpactBurstEvent): void {
    const scale = Math.max(0.45, Math.min(1.5, event.intensity));
    const paintCount = Math.min(44, Math.round(20 + scale * 18));
    const trimTarget = Math.min(34, Math.round(16 + scale * 14));
    const metalTarget = Math.min(24, Math.round(10 + scale * 10));
    const lensTarget = Math.min(20, Math.round(8 + scale * 8));
    this.debrisMesh.visible = true;
    this.trimMesh.visible = true;
    this.metalChunkMesh.visible = true;
    this.lensMesh.visible = true;

    const spreadX = event.impactType === 'pole' ? 0.65 : event.impactType === 'small25' ? 0.75 : 1.55;

    // 1A. Thin curved clearcoated painted sheet-metal flakes (varied aspect ratios, natural fall arc ~0.8-1.3s!)
    let spawned = 0;
    for (let i = 0; i < this.debrisCount && spawned < paintCount; i++) {
      const p = this.debrisPieces[i];
      if (p.active) continue;
      spawned++;
      p.active = true;
      p.settled = false;
      p.x = event.x + (this.rand() - 0.5) * spreadX;
      p.y = Math.max(0.14, event.y + (this.rand() - 0.45) * 0.48);
      p.z = event.z - this.rand() * 0.28;
      const sideSign = p.x >= event.x ? 1 : -1;
      p.vx = sideSign * (1.4 + this.rand() * 5.8 * scale) + (this.rand() - 0.5) * 2.2;
      p.vy = 0.85 + this.rand() * 2.55 * scale;
      p.vz = -(0.9 + this.rand() * 4.4 * scale);
      p.rx = this.rand() * Math.PI * 2;
      p.ry = this.rand() * Math.PI * 2;
      p.rz = this.rand() * Math.PI * 2;
      p.vrx = (this.rand() - 0.5) * 14;
      p.vry = (this.rand() - 0.5) * 14;
      p.vrz = (this.rand() - 0.5) * 14;
      const isLargePanel = spawned % 5 === 0;
      const isStrip = spawned % 3 === 1;
      p.sx = isLargePanel ? 1.05 + this.rand() * 0.85 : isStrip ? 0.85 + this.rand() * 0.95 : 0.34 + this.rand() * 0.68;
      p.sy = 0.72 + this.rand() * 0.48;
      p.sz = isLargePanel ? 0.88 + this.rand() * 0.78 : isStrip ? 0.28 + this.rand() * 0.36 : 0.36 + this.rand() * 0.72;
      p.age = 0;
      p.life = 6.5 + this.rand() * 3.0;
    }

    // 1B. Thin curved carbon/ABS bumper & grille trim strips
    let tSpawned = 0;
    for (let i = 0; i < this.trimCount && tSpawned < trimTarget; i++) {
      const t = this.trimPieces[i];
      if (t.active) continue;
      tSpawned++;
      t.active = true;
      t.settled = false;
      t.x = event.x + (this.rand() - 0.5) * spreadX;
      t.y = Math.max(0.10, event.y - 0.12 + (this.rand() - 0.45) * 0.36);
      t.z = event.z - this.rand() * 0.24;
      const sideSign = t.x >= event.x ? 1 : -1;
      t.vx = sideSign * (1.6 + this.rand() * 6.0 * scale) + (this.rand() - 0.5) * 2.1;
      t.vy = 0.70 + this.rand() * 2.25 * scale;
      t.vz = -(1.0 + this.rand() * 4.8 * scale);
      t.rx = this.rand() * Math.PI * 2;
      t.ry = this.rand() * Math.PI * 2;
      t.rz = this.rand() * Math.PI * 2;
      t.vrx = (this.rand() - 0.5) * 16;
      t.vry = (this.rand() - 0.5) * 16;
      t.vrz = (this.rand() - 0.5) * 16;
      t.sx = 0.52 + this.rand() * 1.25;
      t.sy = 0.70 + this.rand() * 0.45;
      t.sz = 0.38 + this.rand() * 0.88;
      t.age = 0;
      t.life = 6.5 + this.rand() * 3.0;
    }

    // 1C. Folded bare-aluminum & primer radiator/bracket fragments
    let mSpawned = 0;
    for (let i = 0; i < this.metalChunkCount && mSpawned < metalTarget; i++) {
      const m = this.metalChunks[i];
      if (m.active) continue;
      mSpawned++;
      m.active = true;
      m.settled = false;
      m.x = event.x + (this.rand() - 0.5) * spreadX * 0.85;
      m.y = Math.max(0.12, event.y - 0.08 + (this.rand() - 0.4) * 0.34);
      m.z = event.z - this.rand() * 0.22;
      const sideSign = m.x >= event.x ? 1 : -1;
      m.vx = sideSign * (1.1 + this.rand() * 4.6 * scale) + (this.rand() - 0.5) * 1.8;
      m.vy = 0.65 + this.rand() * 2.05 * scale;
      m.vz = -(0.8 + this.rand() * 3.8 * scale);
      m.rx = this.rand() * Math.PI * 2;
      m.ry = this.rand() * Math.PI * 2;
      m.rz = this.rand() * Math.PI * 2;
      m.vrx = (this.rand() - 0.5) * 15;
      m.vry = (this.rand() - 0.5) * 15;
      m.vrz = (this.rand() - 0.5) * 15;
      m.sx = 0.48 + this.rand() * 0.95;
      m.sy = 0.75 + this.rand() * 0.60;
      m.sz = 0.44 + this.rand() * 0.88;
      m.age = 0;
      m.life = 6.5 + this.rand() * 3.0;
    }

    // 1D. Translucent polycarbonate headlamp/turn-signal/taillight lens shards
    let lSpawned = 0;
    for (let i = 0; i < this.lensCount && lSpawned < lensTarget; i++) {
      const l = this.lensShards[i];
      if (l.active) continue;
      lSpawned++;
      l.active = true;
      l.settled = false;
      const lampSide = lSpawned % 2 === 0 ? 1 : -1;
      l.x = event.x + lampSide * (0.48 + this.rand() * 0.28);
      l.y = Math.max(0.18, event.y + 0.04 + (this.rand() - 0.5) * 0.24);
      l.z = event.z - this.rand() * 0.22;
      l.vx = lampSide * (1.4 + this.rand() * 4.8 * scale) + (this.rand() - 0.5) * 1.6;
      l.vy = 0.75 + this.rand() * 2.20 * scale;
      l.vz = -(0.8 + this.rand() * 4.2 * scale);
      l.rx = this.rand() * Math.PI * 2;
      l.ry = this.rand() * Math.PI * 2;
      l.rz = this.rand() * Math.PI * 2;
      l.vrx = (this.rand() - 0.5) * 18;
      l.vry = (this.rand() - 0.5) * 18;
      l.vrz = (this.rand() - 0.5) * 18;
      l.sx = 0.42 + this.rand() * 0.85;
      l.sy = 0.85 + this.rand() * 0.35;
      l.sz = 0.38 + this.rand() * 0.78;
      l.age = 0;
      l.life = 6.5 + this.rand() * 3.0;
    }

    // Sparks are intentionally NOT burst on direct impacts — they are emitted strictly during high-speed scraping.

    // 3. Warm sunlit volumetric concrete impact dust & coolant vapor plume billowing low along ground
    let dSpawned = 0;
    const dTarget = Math.min(28, Math.round(10 + scale * 13));
    this.dustPoints.visible = true;
    for (let i = 0; i < this.dustCount && dSpawned < dTarget; i++) {
      const dp = this.dustParticles[i];
      if (dp.active) continue;
      dSpawned++;
      dp.active = true;
      dp.x = event.x + (this.rand() - 0.5) * 1.65;
      dp.y = 0.16 + this.rand() * 0.58;
      dp.z = event.z - 0.12 - this.rand() * 0.42;
      const sideSign = dp.x >= event.x ? 1 : -1;
      dp.vx = sideSign * (1.4 + this.rand() * 4.0 * scale);
      dp.vy = 0.28 + this.rand() * 1.25 * scale;
      dp.vz = -(0.6 + this.rand() * 2.2 * scale);
      dp.size = 0.74 + this.rand() * (0.36 + scale * 0.18);
      dp.rot = this.rand() * Math.PI * 2;
      dp.vrot = (this.rand() - 0.5) * 1.2;
      dp.age = 0;
      dp.life = 1.25 + this.rand() * 0.95;
    }

    // 3B. Airbag talc dust cloud inside the cabin (Euro NCAP signature:
    // pale powder burst at peak crush, drifting behind the windshield).
    // Reuses the dust pool; slower, higher and longer-lived than ground dust.
    let aSpawned = 0;
    const aTarget = Math.min(14, Math.round(6 + scale * 6));
    for (let i = 0; i < this.dustCount && aSpawned < aTarget; i++) {
      const dp = this.dustParticles[i];
      if (dp.active) continue;
      aSpawned++;
      dp.active = true;
      dp.x = event.x + (this.rand() - 0.5) * 1.15;
      dp.y = 0.92 + this.rand() * 0.42;
      dp.z = event.z - 1.55 - this.rand() * 0.85;
      dp.vx = (this.rand() - 0.5) * 0.9;
      dp.vy = 0.10 + this.rand() * 0.35;
      dp.vz = -(0.25 + this.rand() * 0.7);
      dp.size = 0.46 + this.rand() * 0.42;
      dp.rot = this.rand() * Math.PI * 2;
      dp.vrot = (this.rand() - 0.5) * 0.7;
      dp.age = 0;
      dp.life = 2.1 + this.rand() * 1.1;
    }
  }

  public triggerGlassShatter(event: GlassShatterEvent): void {
    const scale = Math.max(0.55, Math.min(1.5, event.intensity));
    const targetCount = event.pane === 'windshield' ? 48 : 34;
    this.glassMesh.visible = true;

    let spawned = 0;
    for (let i = 0; i < this.glassCount && spawned < targetCount; i++) {
      const g = this.glassShards[i];
      if (g.active) continue;
      spawned++;
      g.active = true;
      g.settled = false;
      g.x = event.x + (this.rand() - 0.5) * (event.pane === 'windshield' ? 1.1 : 0.65);
      g.y = Math.max(0.18, event.y + (this.rand() - 0.5) * 0.34);
      g.z = event.z + (this.rand() - 0.5) * (event.pane === 'doorGlassL' || event.pane === 'doorGlassR' ? 0.85 : 0.35);
      g.vx = event.vx * 0.65 + (this.rand() - 0.5) * 4.6 * scale;
      g.vy = Math.max(0.45, Math.min(1.8, event.vy * 0.45)) + this.rand() * 1.85 * scale;
      g.vz = event.vz * 0.65 + (this.rand() - 0.5) * 4.2 * scale;
      g.rx = this.rand() * Math.PI * 2;
      g.ry = this.rand() * Math.PI * 2;
      g.rz = this.rand() * Math.PI * 2;
      g.vrx = (this.rand() - 0.5) * 22;
      g.vry = (this.rand() - 0.5) * 22;
      g.vrz = (this.rand() - 0.5) * 22;
      // Tempered safety glass: varied small crystalline cubes & sharp irregular splinters
      const isDice = spawned % 3 === 0;
      g.sx = isDice ? 0.26 + this.rand() * 0.34 : 0.42 + this.rand() * 0.92;
      g.sy = 0.85;
      g.sz = isDice ? 0.26 + this.rand() * 0.36 : 0.32 + this.rand() * 0.86;
      g.age = 0;
      g.life = 5.5 + this.rand() * 3.0;
    }
  }

  /**
   * Emits secondary debris flakes/trim strips/metal brackets/lens shards sized proportionally to the torn-off part.
   */
  public triggerPartDebrisBurst(event: BreakGroupEvent): void {
    const g = event.group;
    const isLatch = g.endsWith('_latch');
    const isSmall = g === 'mirror_L' || g === 'mirror_R' || g === 'headlight_L' || g === 'headlight_R';
    const isWheel = g === 'wheel_FL' || g === 'wheel_FR' || g === 'wheel_RL' || g === 'wheel_RR';
    const isLargePanel =
      g === 'hood_hinge' ||
      g === 'door_L_hinge' ||
      g === 'door_R_hinge' ||
      g === 'door_RL_hinge' ||
      g === 'door_RR_hinge' ||
      g === 'trunk_hinge';

    const scale = Math.max(0.35, Math.min(1.4, event.intensity));
    const paintTarget = isLatch ? 2 : isSmall ? 3 : isWheel ? 2 : isLargePanel ? 8 : 6;
    const trimTarget = isLatch ? 1 : isSmall ? 3 : isWheel ? 4 : isLargePanel ? 5 : 6;
    const metalTarget = isLatch ? 1 : isSmall ? 2 : isWheel ? 4 : isLargePanel ? 5 : 4;
    const sizeMin = isLatch ? 0.22 : isSmall ? 0.32 : isWheel ? 0.40 : isLargePanel ? 0.72 : 0.52;
    const sizeSpan = isLatch ? 0.18 : isSmall ? 0.26 : isWheel ? 0.34 : isLargePanel ? 0.65 : 0.48;
    const spread = isLatch ? 0.18 : isSmall ? 0.26 : isWheel ? 0.34 : isLargePanel ? 0.68 : 0.50;

    if (paintTarget > 0) this.debrisMesh.visible = true;
    if (trimTarget > 0) this.trimMesh.visible = true;
    if (metalTarget > 0) this.metalChunkMesh.visible = true;

    let pSpawned = 0;
    for (let i = 0; i < this.debrisCount && pSpawned < paintTarget; i++) {
      const p = this.debrisPieces[i];
      if (p.active) continue;
      pSpawned++;
      p.active = true;
      p.settled = false;
      p.x = event.x + (this.rand() - 0.5) * spread;
      p.y = Math.max(0.12, event.y + (this.rand() - 0.35) * spread * 0.55);
      p.z = event.z + (this.rand() - 0.5) * spread;
      p.vx = event.vx * 0.65 + (this.rand() - 0.5) * 3.4 * scale;
      p.vy = Math.max(0.45, Math.min(1.6, event.vy * 0.55)) + this.rand() * 1.75 * scale;
      p.vz = event.vz * 0.65 + (this.rand() - 0.5) * 3.4 * scale;
      p.rx = this.rand() * Math.PI * 2;
      p.ry = this.rand() * Math.PI * 2;
      p.rz = this.rand() * Math.PI * 2;
      p.vrx = (this.rand() - 0.5) * 14;
      p.vry = (this.rand() - 0.5) * 14;
      p.vrz = (this.rand() - 0.5) * 14;
      p.sx = sizeMin + this.rand() * sizeSpan;
      p.sy = 0.75 + this.rand() * 0.35;
      p.sz = sizeMin * 0.72 + this.rand() * sizeSpan;
      p.age = 0;
      p.life = 8.0 + this.rand() * 3.0;
    }

    let tSpawned = 0;
    for (let i = 0; i < this.trimCount && tSpawned < trimTarget; i++) {
      const t = this.trimPieces[i];
      if (t.active) continue;
      tSpawned++;
      t.active = true;
      t.settled = false;
      t.x = event.x + (this.rand() - 0.5) * spread;
      t.y = Math.max(0.10, event.y + (this.rand() - 0.4) * spread * 0.5);
      t.z = event.z + (this.rand() - 0.5) * spread;
      t.vx = event.vx * 0.68 + (this.rand() - 0.5) * 3.6 * scale;
      t.vy = Math.max(0.40, Math.min(1.5, event.vy * 0.50)) + this.rand() * 1.65 * scale;
      t.vz = event.vz * 0.68 + (this.rand() - 0.5) * 3.6 * scale;
      t.rx = this.rand() * Math.PI * 2;
      t.ry = this.rand() * Math.PI * 2;
      t.rz = this.rand() * Math.PI * 2;
      t.vrx = (this.rand() - 0.5) * 16;
      t.vry = (this.rand() - 0.5) * 16;
      t.vrz = (this.rand() - 0.5) * 16;
      t.sx = sizeMin + this.rand() * sizeSpan;
      t.sy = 0.75 + this.rand() * 0.32;
      t.sz = (sizeMin + this.rand() * sizeSpan) * 0.75;
      t.age = 0;
      t.life = 8.0 + this.rand() * 3.0;
    }

    let mSpawned = 0;
    for (let i = 0; i < this.metalChunkCount && mSpawned < metalTarget; i++) {
      const m = this.metalChunks[i];
      if (m.active) continue;
      mSpawned++;
      m.active = true;
      m.settled = false;
      m.x = event.x + (this.rand() - 0.5) * spread;
      m.y = Math.max(0.12, event.y + (this.rand() - 0.4) * spread * 0.45);
      m.z = event.z + (this.rand() - 0.5) * spread;
      m.vx = event.vx * 0.60 + (this.rand() - 0.5) * 3.0 * scale;
      m.vy = Math.max(0.40, Math.min(1.4, event.vy * 0.45)) + this.rand() * 1.45 * scale;
      m.vz = event.vz * 0.60 + (this.rand() - 0.5) * 3.0 * scale;
      m.rx = this.rand() * Math.PI * 2;
      m.ry = this.rand() * Math.PI * 2;
      m.rz = this.rand() * Math.PI * 2;
      m.vrx = (this.rand() - 0.5) * 15;
      m.vry = (this.rand() - 0.5) * 15;
      m.vrz = (this.rand() - 0.5) * 15;
      m.sx = 0.46 + this.rand() * 0.84;
      m.sy = 0.78 + this.rand() * 0.45;
      m.sz = 0.40 + this.rand() * 0.76;
      m.age = 0;
      m.life = 8.0 + this.rand() * 3.0;
    }

    // Broken headlights, bumpers & trunk lids also burst polycarbonate lens shards
    if (
      g === 'headlight_L' ||
      g === 'headlight_R' ||
      g === 'bumper_F' ||
      g === 'bumper_R' ||
      g === 'trunk_hinge'
    ) {
      this.lensMesh.visible = true;
      const lensQuota = g === 'headlight_L' || g === 'headlight_R' ? 10 : 6;
      let lSpawned = 0;
      for (let i = 0; i < this.lensCount && lSpawned < lensQuota; i++) {
        const ls = this.lensShards[i];
        if (ls.active) continue;
        lSpawned++;
        ls.active = true;
        ls.settled = false;
        ls.x = event.x + (this.rand() - 0.5) * 0.28;
        ls.y = Math.max(0.15, event.y + (this.rand() - 0.5) * 0.18);
        ls.z = event.z + (this.rand() - 0.5) * 0.28;
        ls.vx = event.vx * 0.68 + (this.rand() - 0.5) * 3.5 * scale;
        ls.vy = Math.max(0.45, Math.min(1.5, event.vy * 0.50)) + this.rand() * 1.65 * scale;
        ls.vz = event.vz * 0.68 + (this.rand() - 0.5) * 3.5 * scale;
        ls.rx = this.rand() * Math.PI * 2;
        ls.ry = this.rand() * Math.PI * 2;
        ls.rz = this.rand() * Math.PI * 2;
        ls.vrx = (this.rand() - 0.5) * 20;
        ls.vry = (this.rand() - 0.5) * 20;
        ls.vrz = (this.rand() - 0.5) * 20;
        ls.sx = 0.36 + this.rand() * 0.68;
        ls.sy = 0.85;
        ls.sz = 0.32 + this.rand() * 0.62;
        ls.age = 0;
        ls.life = 6.5 + this.rand() * 2.5;
      }
    }
  }

  public triggerScrapeSpark(event: ScrapeSparkEvent): void {
    const scale = Math.max(0.15, Math.min(1.5, event.intensity));
    // Smoothly proportional to scrape violence & speed: tiny 2-3 sparks at low speed, intense 12-17 streak showers at high speed!
    const count = Math.max(2, Math.round(1 + scale * 11));
    this.sparkMesh.visible = true;
    let spawned = 0;
    for (let i = 0; i < this.sparkCount && spawned < count; i++) {
      const s = this.sparks[i];
      if (s.active) continue;
      spawned++;
      s.active = true;
      s.settled = false;
      s.x = event.x + (this.rand() - 0.5) * (0.14 + scale * 0.14);
      s.y = Math.max(0.05, event.y + this.rand() * 0.10);
      s.z = event.z + (this.rand() - 0.5) * (0.14 + scale * 0.14);
      s.vx = event.vx + (this.rand() - 0.5) * (2.6 + 4.4 * scale);
      s.vy = Math.max(0.65, event.vy) + this.rand() * (1.6 + 3.2 * scale);
      s.vz = event.vz + (this.rand() - 0.5) * (2.6 + 4.4 * scale);
      s.age = 0;
      s.life = 0.20 + scale * 0.22 + this.rand() * 0.24;
    }
  }

  private stepFlatShardPool(
    pool: DebrisPiece[],
    mesh: THREE.InstancedMesh,
    dt: number,
    floorOffsetY: number,
    bounceFactor: number,
    dragRate: number,
    useLagoTerrain: boolean,
    hasPole: boolean,
    poleX: number,
    poleZ: number
  ): boolean {
    if (!mesh.visible) return false;
    let anyActive = false;
    let dirtyMin = -1;
    let dirtyMax = -1;
    const drag = Math.exp(-dragRate * dt);
    const flatLerp = 1 - Math.exp(-15 * dt);
    const poleBuf = this.poleScratch;

    for (let i = 0; i < pool.length; i++) {
      const p = pool[i];
      if (!p.active || p.settled) continue;

      // CRITICAL: NEVER abandon an unsettled or airborne shard! Keep stepping until it physically hits the ground and rests!
      p.age += dt;
      anyActive = true;

      p.vy -= 9.81 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;

      if (hasPole) {
        poleBuf.x = p.x;
        poleBuf.z = p.z;
        poleBuf.vx = p.vx;
        poleBuf.vz = p.vz;
        if (resolvePoleCylinderBounce(poleBuf, poleX, poleZ, 0.24, 0.32)) {
          p.x = poleBuf.x;
          p.z = poleBuf.z;
          p.vx = poleBuf.vx;
          p.vz = poleBuf.vz;
        }
      }

      // Integrate rotation BEFORE ground contact so flat-settling never gets undone on the same step
      p.rx += p.vrx * dt;
      p.ry += p.vry * dt;
      p.rz += p.vrz * dt;

      const localFloorY = (useLagoTerrain ? sampleLagoGroundHeight(p.x, p.z) : 0) + floorOffsetY;

      if (p.y <= localFloorY) {
        p.y = localFloorY;
        if (Math.abs(p.vy) > 0.44) {
          p.vy = -p.vy * bounceFactor;
          p.vx *= 0.62;
          p.vz *= 0.62;
          p.vrx *= 0.48;
          p.vry *= 0.55;
          p.vrz *= 0.48;
        } else {
          p.vy = 0;
          const fric = this.fricScratch;
          fric.vx = p.vx;
          fric.vz = p.vz;
          applyGroundCoulombFriction(fric, 9.2, dt);
          p.vx = fric.vx;
          p.vz = fric.vz;
          p.vrx *= drag;
          p.vry *= drag;
          p.vrz *= drag;
          // Gravity lays flat thin metal/trim/glass shards flush onto the floor instead of balancing on edge!
          const targetRx = Math.round(p.rx / Math.PI) * Math.PI;
          const targetRz = Math.round(p.rz / Math.PI) * Math.PI;
          p.rx += (targetRx - p.rx) * flatLerp;
          p.rz += (targetRz - p.rz) * flatLerp;

          const flatErr = Math.abs(p.rx - targetRx) + Math.abs(p.rz - targetRz);
          if (
            p.vx * p.vx + p.vz * p.vz < 0.003 &&
            p.vrx * p.vrx + p.vry * p.vry + p.vrz * p.vrz < 0.02 &&
            flatErr < 0.03
          ) {
            p.rx = targetRx;
            p.rz = targetRz;
            p.vx = p.vz = p.vrx = p.vry = p.vrz = 0;
            p.settled = true;
          }
        }
      }

      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.order = 'YXZ';
      this.dummy.rotation.set(p.rx, p.ry, p.rz);
      this.dummy.scale.set(p.sx, p.sy, p.sz);
      this.dummy.updateMatrix();
      mesh.setMatrixAt(i, this.dummy.matrix);
      if (dirtyMin < 0) dirtyMin = i;
      dirtyMax = i;
    }

    if (dirtyMin >= 0) {
      markInstanceSpan(mesh, dirtyMin, dirtyMax);
    }
    return anyActive;
  }


  /** Instanced debris pools recorded by replay (sparks/steam/smoke excluded).
   *  Built once and reused: capture runs per recorded frame. */
  private replayDebrisPools(): Array<{ pieces: DebrisPiece[]; mesh: THREE.InstancedMesh }> {
    if (!this.replayPoolsCache) {
      this.replayPoolsCache = [
        { pieces: this.debrisPieces, mesh: this.debrisMesh },
        { pieces: this.trimPieces, mesh: this.trimMesh },
        { pieces: this.metalChunks, mesh: this.metalChunkMesh },
        { pieces: this.lensShards, mesh: this.lensMesh },
        { pieces: this.glassShards, mesh: this.glassMesh },
      ];
    }
    return this.replayPoolsCache;
  }

  /** Record active debris transforms (capped) into the replay visual channel. */
  public captureReplayDebris(out: Float32Array): void {
    for (let d = 0; d < REPLAY_MAX_DEBRIS; d++) {
      out[REPLAY_DEBRIS_OFFSET + d * REPLAY_DEBRIS_STRIDE] = -1;
    }
    let slot = 0;
    const pools = this.replayDebrisPools();
    for (let pool = 0; pool < pools.length && slot < REPLAY_MAX_DEBRIS; pool++) {
      const pieces = pools[pool].pieces;
      for (let i = 0; i < pieces.length && slot < REPLAY_MAX_DEBRIS; i++) {
        const pc = pieces[i];
        if (!pc.active) continue;
        const o = REPLAY_DEBRIS_OFFSET + slot++ * REPLAY_DEBRIS_STRIDE;
        out[o] = pool; out[o + 1] = i;
        out[o + 2] = pc.x; out[o + 3] = pc.y; out[o + 4] = pc.z;
        out[o + 5] = pc.rx; out[o + 6] = pc.ry; out[o + 7] = pc.rz;
        out[o + 8] = pc.sx; out[o + 9] = pc.sy; out[o + 10] = pc.sz;
      }
    }
  }

  /**
   * Pose debris from a recorded frame: everything hidden first, then the
   * recorded pieces shown — clean ground during the approach, pieces
   * appear and fall from their detachment moment.
   */
  public applyReplayDebris(visual: Float32Array): void {
    const pools = this.replayDebrisPools();
    for (const { pieces, mesh } of pools) {
      for (let i = 0; i < pieces.length; i++) mesh.setMatrixAt(i, _HIDDEN_MATRIX);
      mesh.visible = false;
      markAttributeFull(mesh.instanceMatrix);
    }
    for (let d = 0; d < REPLAY_MAX_DEBRIS; d++) {
      const o = REPLAY_DEBRIS_OFFSET + d * REPLAY_DEBRIS_STRIDE;
      const pool = Math.round(visual[o]);
      if (pool < 0 || pool >= pools.length) continue;
      const index = Math.round(visual[o + 1]);
      const { pieces, mesh } = pools[pool];
      if (index < 0 || index >= pieces.length) continue;
      this.dummy.position.set(visual[o + 2], visual[o + 3], visual[o + 4]);
      this.dummy.rotation.order = 'YXZ';
      this.dummy.rotation.set(visual[o + 5], visual[o + 6], visual[o + 7]);
      this.dummy.scale.set(visual[o + 8], visual[o + 9], visual[o + 10]);
      this.dummy.updateMatrix();
      mesh.setMatrixAt(index, this.dummy.matrix);
      mesh.visible = true;
      // No update range here: the full hide above must upload whole,
      // a range would restrict the upload to the shown span only.
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  /** Full live debris instance snapshot for exact restore after replay. */
  public snapshotReplayDebris(): { matrices: Float32Array[]; visible: boolean[] } {
    const pools = this.replayDebrisPools();
    return {
      matrices: pools.map(({ mesh }) => new Float32Array(mesh.instanceMatrix.array as Float32Array)),
      visible: pools.map(({ mesh }) => mesh.visible),
    };
  }

  public restoreReplayDebris(snap: { matrices: Float32Array[]; visible: boolean[] }): void {
    const pools = this.replayDebrisPools();
    for (let i = 0; i < pools.length; i++) {
      (pools[i].mesh.instanceMatrix.array as Float32Array).set(snap.matrices[i]);
      markAttributeFull(pools[i].mesh.instanceMatrix);
      pools[i].mesh.visible = snap.visible[i];
    }
  }

  /** Per-vertex skid ground height (Lago terrain + Grid suspension
   *  lanes), ribbons hug the surface instead of floating at a fixed Y. */
  private skidGroundYAt(x: number, z: number): number {
    return (
      (this.skidLagoMode
        ? sampleLagoGroundHeight(x, z)
        : this.skidWorldObstacles
          ? sampleWorldGroundHeight(x, z)
          : 0) + 0.009
    );
  }

  private emitSkidQuad(
    wheelIdx: number,
    slot: number,
    pLX: number,
    pLZ: number,
    pRX: number,
    pRZ: number,
    cLX: number,
    cLZ: number,
    cRX: number,
    cRZ: number,
    v0: number,
    v1: number,
    a0: number,
    a1: number
  ): void {
    const q = wheelIdx * this.maxSkidSegsPerWheel + slot;
    const vb = q * 4;
    const p = this.skidPositions;
    const u = this.skidUvs;
    const a = this.skidAlphas;

    p[vb * 3] = pLX;
    p[vb * 3 + 1] = this.skidGroundYAt(pLX, pLZ);
    p[vb * 3 + 2] = pLZ;
    p[(vb + 1) * 3] = pRX;
    p[(vb + 1) * 3 + 1] = this.skidGroundYAt(pRX, pRZ);
    p[(vb + 1) * 3 + 2] = pRZ;
    p[(vb + 2) * 3] = cLX;
    p[(vb + 2) * 3 + 1] = this.skidGroundYAt(cLX, cLZ);
    p[(vb + 2) * 3 + 2] = cLZ;
    p[(vb + 3) * 3] = cRX;
    p[(vb + 3) * 3 + 1] = this.skidGroundYAt(cRX, cRZ);
    p[(vb + 3) * 3 + 2] = cRZ;

    u[vb * 2] = 0;
    u[vb * 2 + 1] = v0;
    u[(vb + 1) * 2] = 1;
    u[(vb + 1) * 2 + 1] = v0;
    u[(vb + 2) * 2] = 0;
    u[(vb + 2) * 2 + 1] = v1;
    u[(vb + 3) * 2] = 1;
    u[(vb + 3) * 2 + 1] = v1;

    a[vb] = a0;
    a[vb + 1] = a0;
    a[vb + 2] = a1;
    a[vb + 3] = a1;
    this.skidBaseAlphas[vb] = a0;
    this.skidBaseAlphas[vb + 1] = a0;
    this.skidBaseAlphas[vb + 2] = a1;
    this.skidBaseAlphas[vb + 3] = a1;
    this.skidBirth[q] = this.skidClock;
    // Partial upload: only this quad's 4 vertices, not the whole
    // 9600-vertex ribbon buffer (~230 KB/frame before).
    (this.skidGeo.attributes.position as THREE.BufferAttribute).addUpdateRange(vb * 3, 12);
    (this.skidGeo.attributes.uv as THREE.BufferAttribute).addUpdateRange(vb * 2, 8);
    (this.skidGeo.attributes.aAlpha as THREE.BufferAttribute).addUpdateRange(vb, 4);
    this.skidDirtyFrame = true;
  }

  private finishWheelRibbon(w: number): void {
    const rb = this.wheelRibbons[w];
    if (rb.hasEdges && rb.prevAlpha > 0.04) {
      // Taper the final edge smoothly down to 0 alpha so skid marks never end in a chopped square!
      const tailLen = 0.22;
      const cLX = rb.prevLX + rb.prevDirX * tailLen;
      const cLZ = rb.prevLZ + rb.prevDirZ * tailLen;
      const cRX = rb.prevRX + rb.prevDirX * tailLen;
      const cRZ = rb.prevRZ + rb.prevDirZ * tailLen;
      const nextV = rb.uvV + tailLen / 0.85;
      this.emitSkidQuad(
        w,
        rb.writeSlot,
        rb.prevLX,
        rb.prevLZ,
        rb.prevRX,
        rb.prevRZ,
        cLX,
        cLZ,
        cRX,
        cRZ,
        rb.uvV,
        nextV,
        rb.prevAlpha,
        0
      );
      rb.writeSlot = (rb.writeSlot + 1) % this.maxSkidSegsPerWheel;
    }
    rb.skidding = false;
    rb.hasEdges = false;
    rb.prevAlpha = 0;
  }

  public step(dt: number, physics: SoftBodyCarPhysics, cachedTelemetry?: CrashTelemetry): boolean {
    let anyActive = false;
    const useLago = physics.lagoMapMode;
    const isFreeDriveWorld =
      physics.enableWorldObstacles || physics.lagoMapMode || physics.highwayMapMode;
    const hasPole =
      !isFreeDriveWorld &&
      (physics.impactType === 'pole' || physics.impactType === 'side-pole');
    const poleX = physics.laneOffsetX;
    const poleZ = GRID_MAP_SPEC.wallFrontZ + 0.20;

    // 1A. Thin curved sheet-metal flakes
    if (
      this.stepFlatShardPool(
        this.debrisPieces,
        this.debrisMesh,
        dt,
        0.010,
        0.24,
        9.0,
        useLago,
        hasPole,
        poleX,
        poleZ
      )
    ) {
      anyActive = true;
    }

    // 1B. Thin curved carbon/ABS trim strips
    if (
      this.stepFlatShardPool(
        this.trimPieces,
        this.trimMesh,
        dt,
        0.009,
        0.26,
        9.2,
        useLago,
        hasPole,
        poleX,
        poleZ
      )
    ) {
      anyActive = true;
    }

    // 1C. Folded bare-aluminum / primer bracket chunks
    if (
      this.stepFlatShardPool(
        this.metalChunks,
        this.metalChunkMesh,
        dt,
        0.012,
        0.22,
        9.8,
        useLago,
        hasPole,
        poleX,
        poleZ
      )
    ) {
      anyActive = true;
    }

    // 1D. Translucent polycarbonate headlamp/taillight lens shards
    if (
      this.stepFlatShardPool(
        this.lensShards,
        this.lensMesh,
        dt,
        0.009,
        0.24,
        9.4,
        useLago,
        hasPole,
        poleX,
        poleZ
      )
    ) {
      anyActive = true;
    }

    // 2. Incandescent additive sparks
    let anySpark = false;
    let sparkDirtyMin = -1;
    let sparkDirtyMax = -1;
    if (this.sparkMesh.visible) {
      for (let i = 0; i < this.sparkCount; i++) {
        const s = this.sparks[i];
        if (!s.active) continue;
        s.age += dt;
        if (s.age >= s.life) {
          s.active = false;
          this.sparkMesh.setMatrixAt(i, _HIDDEN_MATRIX);
          if (sparkDirtyMin < 0) sparkDirtyMin = i;
          sparkDirtyMax = i;
          continue;
        }
        anySpark = true;
        anyActive = true;
        if (sparkDirtyMin < 0) sparkDirtyMin = i;
        sparkDirtyMax = i;
        s.vy -= 11.2 * dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        const sparkFloorY = (useLago ? sampleLagoGroundHeight(s.x, s.z) : 0) + 0.018;
        if (s.y < sparkFloorY) {
          s.y = sparkFloorY;
          if (s.vy < -0.6) {
            s.vy = -s.vy * 0.44;
            s.vx *= 0.82;
            s.vz *= 0.82;
          } else {
            s.vy = 0;
          }
        }
        s.z += s.vz * dt;

        const fade = 1 - s.age / s.life;
        const horiz = Math.sqrt(s.vx * s.vx + s.vz * s.vz);
        const pitch = -Math.atan2(s.vy, Math.max(0.08, horiz));
        const spd = Math.sqrt(horiz * horiz + s.vy * s.vy);
        this.dummy.position.set(s.x, s.y, s.z);
        this.dummy.rotation.order = 'YXZ';
        this.dummy.rotation.set(pitch, Math.atan2(s.vx, s.vz), 0);
        this.dummy.scale.set(
          Math.max(0.25, fade) * 1.15,
          Math.max(0.25, fade) * 1.15,
          0.75 + Math.min(2.6, spd * 0.18) * fade
        );
        this.dummy.updateMatrix();
        this.sparkMesh.setMatrixAt(i, this.dummy.matrix);
      }
      this.sparkMesh.visible = anySpark;
      if (sparkDirtyMin >= 0) {
        markInstanceSpan(this.sparkMesh, sparkDirtyMin, sparkDirtyMax);
      }
    }

    // 2B. Razor-thin flat glass splinters
    if (
      this.stepFlatShardPool(
        this.glassShards,
        this.glassMesh,
        dt,
        0.008,
        0.30,
        9.2,
        useLago,
        hasPole,
        poleX,
        poleZ
      )
    ) {
      anyActive = true;
    }

    // 3. Radiator steam (post-impact only; tire smoke has its own
    // dedicated pool below and never steals these 48 particles).
    const isImpactOrSettled = physics.phase === 'impact' || physics.phase === 'settled';
    const telemetry = cachedTelemetry ?? (isImpactOrSettled ? physics.getTelemetry() : null);
    const frontalCrushCm = telemetry ? telemetry.frontalCrushCm : 0;
    const engSmoke = physics.engineSmokeIntensity;
    const engFire = physics.engineFireIntensity;
    const shouldEmitSteam =
      isImpactOrSettled && (frontalCrushCm > 28 || engSmoke > 0.18);

    if (shouldEmitSteam) {
      this.steamSpawnAccum += dt * (physics.phase === 'impact' ? 14 : 6);
      const hoodNode = physics.getNode(1, 1, 2);
      while (this.steamSpawnAccum >= 1) {
        this.steamSpawnAccum -= 1;
        for (let i = 0; i < this.steamCount; i++) {
          const sp = this.steamParticles[i];
          if (!sp.active) {
            sp.active = true;
            sp.x = hoodNode.x + (this.rand() - 0.5) * 0.65;
            sp.y = Math.max(0.2, hoodNode.y + 0.06);
            sp.z = hoodNode.z + (this.rand() - 0.5) * 0.25;
            sp.vx = (this.rand() - 0.5) * 0.52;
            sp.vy = 0.95 + this.rand() * 0.85;
            sp.vz = (this.rand() - 0.5) * 0.42;
            sp.size = 0.42 + this.rand() * 0.24;
            sp.rot = this.rand() * Math.PI * 2;
            sp.vrot = (this.rand() - 0.5) * 0.85;
            sp.age = 0;
            sp.life = 1.45 + this.rand() * 1.1;
            break;
          }
        }
      }
    }

    let anySteam = false;
    let steamDirty = false;
    if (shouldEmitSteam || this.steamPoints.visible) {
      const steamDecay = Math.exp(-0.55 * dt);
      for (let i = 0; i < this.steamCount; i++) {
        const sp = this.steamParticles[i];
        if (!sp.active) continue;
        const i3 = i * 3;
        sp.age += dt;
        if (sp.age >= sp.life) {
          sp.active = false;
          this.steamPositions[i3 + 1] = -50;
          this.steamAlphas[i] = 0;
          steamDirty = true;
          continue;
        }
        anySteam = true;
        steamDirty = true;
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        sp.z += sp.vz * dt;
        sp.vy *= steamDecay;
        sp.rot += sp.vrot * dt;
        const t = sp.age / sp.life;
        const fadeIn = Math.min(1, t / 0.18);
        const fadeOut = (1 - t) * (1 - t);
        this.steamPositions[i3] = sp.x;
        this.steamPositions[i3 + 1] = sp.y;
        this.steamPositions[i3 + 2] = sp.z;
        this.steamSizes[i] = sp.size + t * 1.15;
        this.steamAlphas[i] = fadeIn * fadeOut * 0.54;
        this.steamRots[i] = sp.rot;
      }
      this.steamPoints.visible = anySteam;
      if (steamDirty) {
        this.steamGeo.attributes.position.needsUpdate = true;
        this.steamGeo.attributes.aSize.needsUpdate = true;
        this.steamGeo.attributes.aAlpha.needsUpdate = true;
        this.steamGeo.attributes.aRot.needsUpdate = true;
      }
    }

    // 3A. drft_realism dedicated tire smoke / snow spray (192 pool,
    // 1 draw call). Low onset (~10 deg drift / 0.15 slip), rear wheels
    // always, front wheels scrub-smoke only past ~22 deg. Emission at
    // the real hub contact patch, velocity inherits ~0.35x car velocity
    // so the cloud trails like Assetto footage instead of teleporting
    // with the car. Snow cover fades it toward pale, shorter-lived
    // spray; low/software quality emits nothing (pool just fades out).
    {
      const snowAmt = Math.max(0, Math.min(1, this.driftFxSnowAmount));
      const wetAmt = Math.max(0, Math.min(1, this.driftFxWetAmount));
      const qualityScale = Math.max(0, Math.min(1, this.driftFxQualityScale));
      const slipInput = this.slipScratch;
      slipInput.driftAngleDeg = physics.driveDriftAngleDeg;
      slipInput.tireSlip = physics.driveTireSlip;
      slipInput.rearWheelSpin = physics.driveRearWheelSpin;
      slipInput.speedKmh = Math.hypot(physics.driveVx, physics.driveVz) * 3.6;
      const rearIntensity =
        physics.phase === 'driving' ? driftSmokeIntensity(slipInput) : 0;
      const frontIntensity =
        physics.phase === 'driving' ? frontSmokeIntensity(slipInput) : 0;
      // Fill budget: point clamp by quality tier (medium smaller).
      this.tireSmokeMat.uniforms.uMaxPx.value =
        qualityScale >= 1 ? 205.0 : qualityScale > 0 ? 150.0 : 0.0;
      // Colour: white-grey rubber smoke -> near-white spray.
      const tsCol = this.tireSmokeMat.uniforms.uColor.value as THREE.Color;
      tsCol.setRGB(
        0.914 + snowAmt * 0.06,
        0.906 + snowAmt * 0.07,
        0.886 + snowAmt * 0.10
      );
      if (qualityScale > 0 && (rearIntensity > 0.02 || frontIntensity > 0.02)) {
        const pose = physics.livePose;
        for (let wi = 0; wi < 4; wi++) {
          const isFront = wi < 2;
          const side: 1 | -1 = wi === 0 || wi === 2 ? 1 : -1;
          const intensity = isFront ? frontIntensity : rearIntensity;
          if (intensity <= 0.02 || physics.isWheelDetached(wi as 0 | 1 | 2 | 3)) {
            this.tireSmokeSpawnAccum[wi] = 0;
            continue;
          }
          // DRFT pass 2 profile: dry = huge dense persistent cloud
          // (rear 34/s x ~2.6 s life, pool-budgeted), wet/snow =
          // smoke nearly cut to fine short spray.
          const prof = tireSmokeProfile(intensity, isFront, wetAmt, snowAmt, qualityScale);
          const rate = prof.ratePerSec;
          this.tireSmokeSpawnAccum[wi] += dt * rate;
          const hub = physics.getWheelHubState(isFront, side);
          const groundY = physics.wheelGroundY[wi];
          while (this.tireSmokeSpawnAccum[wi] >= 1) {
            this.tireSmokeSpawnAccum[wi] -= 1;
            // Round-robin cursor: at saturation the oldest slot recycles
            // instead of scanning 192 particles per spawn.
            const i = this.tireSmokeCursor;
            this.tireSmokeCursor = (this.tireSmokeCursor + 1) % this.tireSmokeCount;
            const sp = this.tireSmokeParticles[i];
            sp.active = true;
            sp.x = hub.worldX + (this.rand() - 0.5) * 0.24 - pose.fx * 0.12;
            sp.y = groundY + 0.10 + this.rand() * 0.10;
            sp.z = hub.worldZ + (this.rand() - 0.5) * 0.24 - pose.fz * 0.12;
            sp.vx =
              physics.driveVx * 0.35 -
              pose.fx * (0.6 + this.rand() * 1.1) +
              (this.rand() - 0.5) * 0.8;
            sp.vy = prof.riseMs * (0.7 + this.rand() * 0.6);
            sp.vz =
              physics.driveVz * 0.35 -
              pose.fz * (0.6 + this.rand() * 1.1) +
              (this.rand() - 0.5) * 0.8;
            sp.size = prof.sizeM * (0.85 + this.rand() * 0.35);
            sp.rot = this.rand() * Math.PI * 2;
            sp.vrot = (this.rand() - 0.5) * 1.3;
            sp.age = 0;
            sp.life = prof.lifeSec * (0.8 + this.rand() * 0.45);
            this.tireSmokePeak[i] = prof.peakAlpha;
            this.tireSmokeGrowth[i] = prof.growthM;
          }
        }
      }
      let anyTireSmoke = false;
      let tireSmokeDirty = false;
      if (this.tireSmokePoints.visible || rearIntensity > 0.02 || frontIntensity > 0.02) {
        const drag = Math.exp(-0.55 * dt);
        for (let i = 0; i < this.tireSmokeCount; i++) {
          const sp = this.tireSmokeParticles[i];
          if (!sp.active) continue;
          const i3 = i * 3;
          sp.age += dt;
          if (sp.age >= sp.life) {
            sp.active = false;
            this.tireSmokePositions[i3 + 1] = -50;
            this.tireSmokeAlphas[i] = 0;
            tireSmokeDirty = true;
            continue;
          }
          anyTireSmoke = true;
          tireSmokeDirty = true;
          sp.vx *= drag;
          sp.vz *= drag;
          sp.vy *= Math.exp(-0.55 * dt);
          sp.x += sp.vx * dt;
          sp.y += sp.vy * dt;
          sp.z += sp.vz * dt;
          sp.rot += sp.vrot * dt;
          const t = sp.age / sp.life;
          const fadeIn = Math.min(1, t / 0.14);
          const fadeOut = (1 - t) * (1 - t);
          this.tireSmokePositions[i3] = sp.x;
          this.tireSmokePositions[i3 + 1] = sp.y;
          this.tireSmokePositions[i3 + 2] = sp.z;
          this.tireSmokeSizes[i] = sp.size + t * this.tireSmokeGrowth[i];
          this.tireSmokeAlphas[i] = fadeIn * fadeOut * this.tireSmokePeak[i];
          this.tireSmokeRots[i] = sp.rot;
        }
        this.tireSmokePoints.visible = anyTireSmoke;
        if (anyTireSmoke) anyActive = true;
        if (tireSmokeDirty) {
          this.tireSmokeGeo.attributes.position.needsUpdate = true;
          this.tireSmokeGeo.attributes.aSize.needsUpdate = true;
          this.tireSmokeGeo.attributes.aAlpha.needsUpdate = true;
          this.tireSmokeGeo.attributes.aRot.needsUpdate = true;
        }
      }
    }

    // 3B. Volumetric Dark Oil Smoke Plume rising from damaged/burning engine bay
    const engNode = physics.getNode(3, 1, 2);
    const engNodeRear = physics.getNode(3, 2, 2);
    const shouldEmitSmoke = isImpactOrSettled && engSmoke > 0.24;
    if (shouldEmitSmoke) {
      const smokeCol = this.smokeMat.uniforms.uColor.value as THREE.Color;
      smokeCol.setRGB(
        0.30 - engFire * 0.18,
        0.31 - engFire * 0.19,
        0.34 - engFire * 0.21
      );
      this.smokeSpawnAccum += dt * (6 + engSmoke * 11 + engFire * 10);
      while (this.smokeSpawnAccum >= 1) {
        this.smokeSpawnAccum -= 1;
        for (let i = 0; i < this.smokeCount; i++) {
          const sm = this.smokeParticles[i];
          if (!sm.active) {
            sm.active = true;
            sm.x = engNode.x + (this.rand() - 0.5) * 0.68;
            sm.y = Math.max(0.28, engNode.y + 0.16);
            sm.z = engNode.z + (this.rand() - 0.5) * 0.52;
            sm.vx = (this.rand() - 0.5) * 0.65 + 0.16;
            sm.vy = 1.25 + this.rand() * 1.25;
            sm.vz = (this.rand() - 0.5) * 0.58;
            sm.size = 0.52 + this.rand() * 0.26;
            sm.rot = this.rand() * Math.PI * 2;
            sm.vrot = (this.rand() - 0.5) * 0.7;
            sm.age = 0;
            sm.life = 1.7 + this.rand() * 1.3;
            break;
          }
        }
      }
    }

    let anySmoke = false;
    let smokeDirty = false;
    if (shouldEmitSmoke || this.smokePoints.visible) {
      const smokeDecay = Math.exp(-0.38 * dt);
      const smokePeakAlpha = Math.min(0.56, 0.24 + engSmoke * 0.24 + engFire * 0.16);
      for (let i = 0; i < this.smokeCount; i++) {
        const sm = this.smokeParticles[i];
        if (!sm.active) continue;
        const i3 = i * 3;
        sm.age += dt;
        if (sm.age >= sm.life) {
          sm.active = false;
          this.smokePositions[i3 + 1] = -50;
          this.smokeAlphas[i] = 0;
          smokeDirty = true;
          continue;
        }
        anySmoke = true;
        smokeDirty = true;
        sm.x += sm.vx * dt;
        sm.y += sm.vy * dt;
        sm.z += sm.vz * dt;
        sm.vy *= smokeDecay;
        sm.rot += sm.vrot * dt;
        const t = sm.age / sm.life;
        const fadeIn = Math.min(1, t / 0.20);
        const fadeOut = (1 - t) * (1 - t);
        this.smokePositions[i3] = sm.x;
        this.smokePositions[i3 + 1] = sm.y;
        this.smokePositions[i3 + 2] = sm.z;
        this.smokeSizes[i] = sm.size + t * 1.65;
        this.smokeAlphas[i] = fadeIn * fadeOut * smokePeakAlpha;
        this.smokeRots[i] = sm.rot;
      }
      this.smokePoints.visible = anySmoke;
      if (smokeDirty) {
        this.smokeGeo.attributes.position.needsUpdate = true;
        this.smokeGeo.attributes.aSize.needsUpdate = true;
        this.smokeGeo.attributes.aAlpha.needsUpdate = true;
        this.smokeGeo.attributes.aRot.needsUpdate = true;
      }
    }

    // 3C. Compact Engine-Bay Fire Tongues + Dynamic Flickering Orange Light (>=120 km/h severe hits)
    const fireActive = isImpactOrSettled && engFire > 0.12;
    if (fireActive) {
      this.fireFlickerPhase += dt * 19.5;
      const flicker = 0.78 + 0.22 * Math.sin(this.fireFlickerPhase) * Math.cos(this.fireFlickerPhase * 1.7);
      this.fireLight.visible = true;
      this.fireLight.position.set(
        0.5 * (engNode.x + engNodeRear.x),
        Math.max(0.55, 0.5 * (engNode.y + engNodeRear.y) + 0.42),
        0.5 * (engNode.z + engNodeRear.z)
      );
      this.fireLight.intensity = (2.4 + engFire * 4.4) * flicker;

      this.fireSpawnAccum += dt * (20 + engFire * 26);
      while (this.fireSpawnAccum >= 1) {
        this.fireSpawnAccum -= 1;
        for (let i = 0; i < this.fireCount; i++) {
          const fp = this.fireParticles[i];
          if (!fp.active) {
            fp.active = true;
            fp.x = engNode.x + (this.rand() - 0.5) * 0.55;
            fp.y = Math.max(0.24, engNode.y + 0.06);
            fp.z = 0.5 * (engNode.z + engNodeRear.z) + (this.rand() - 0.5) * 0.45;
            fp.vx = (this.rand() - 0.5) * 0.42;
            fp.vy = 1.45 + this.rand() * 1.45;
            fp.vz = (this.rand() - 0.5) * 0.42;
            fp.size = 0.34 + this.rand() * 0.18;
            fp.rot = this.rand() * Math.PI * 2;
            fp.vrot = (this.rand() - 0.5) * 1.8;
            fp.age = 0;
            fp.life = 0.24 + this.rand() * 0.28;
            break;
          }
        }
      }
    } else if (this.fireLight.visible) {
      this.fireLight.visible = false;
      this.fireLight.intensity = 0;
    }

    let anyFire = false;
    let fireDirty = false;
    if (fireActive || this.firePoints.visible) {
      for (let i = 0; i < this.fireCount; i++) {
        const fp = this.fireParticles[i];
        if (!fp.active) continue;
        const i3 = i * 3;
        fp.age += dt;
        if (fp.age >= fp.life) {
          fp.active = false;
          this.firePositions[i3 + 1] = -50;
          this.fireAlphas[i] = 0;
          fireDirty = true;
          continue;
        }
        anyFire = true;
        fireDirty = true;
        fp.x += fp.vx * dt;
        fp.y += fp.vy * dt;
        fp.z += fp.vz * dt;
        fp.rot += fp.vrot * dt;
        const t = fp.age / fp.life;
        const fadeIn = Math.min(1, t / 0.15);
        const fadeOut = (1 - t) * (1 - t);
        this.firePositions[i3] = fp.x;
        this.firePositions[i3 + 1] = fp.y;
        this.firePositions[i3 + 2] = fp.z;
        this.fireSizes[i] = fp.size + t * 0.36;
        this.fireAlphas[i] = fadeIn * fadeOut * 0.42;
        this.fireRots[i] = fp.rot;
      }
      this.firePoints.visible = anyFire;
      if (fireDirty) {
        this.fireGeo.attributes.position.needsUpdate = true;
        this.fireGeo.attributes.aSize.needsUpdate = true;
        this.fireGeo.attributes.aAlpha.needsUpdate = true;
        this.fireGeo.attributes.aRot.needsUpdate = true;
      }
    }

    // 4. Visibly dripping coolant & engine oil from ruptured engine bay -> progressively forms & spreads wet puddle!
    const fluidLeaking =
      isImpactOrSettled &&
      physics.hasImpacted &&
      (frontalCrushCm > 26 || engSmoke > 0.16);
    if (fluidLeaking) {
      const leakRate = Math.min(26, 8 + Math.max(0, frontalCrushCm - 24) * 0.14 + engSmoke * 10);
      this.fluidDropSpawnAccum += dt * leakRate;
      while (this.fluidDropSpawnAccum >= 1) {
        this.fluidDropSpawnAccum -= 1;
        for (let i = 0; i < this.fluidDropCount; i++) {
          const fd = this.fluidDrops[i];
          if (!fd.active) {
            fd.active = true;
            // Leak from 3 underside points (radiator bottom left/center/oil pan)
            const lane = (i % 3) - 1;
            fd.x = engNode.x + lane * 0.24 + (this.rand() - 0.5) * 0.16;
            fd.y = Math.max(0.20, Math.min(0.58, engNode.y - 0.05));
            fd.z = engNode.z - 0.12 + (this.rand() - 0.5) * 0.34;
            fd.vx = (this.rand() - 0.5) * 0.28;
            fd.vy = -(0.25 + this.rand() * 0.45);
            fd.vz = (this.rand() - 0.5) * 0.28;
            fd.scale = 0.75 + this.rand() * 0.65;
            break;
          }
        }
      }
    }

    let anyFluidDrops = false;
    let fluidDirtyMin = -1;
    let fluidDirtyMax = -1;
    if (fluidLeaking || this.fluidDropMesh.visible) {
      for (let i = 0; i < this.fluidDropCount; i++) {
        const fd = this.fluidDrops[i];
        if (!fd.active) continue;
        fd.vy -= 9.81 * dt;
        fd.x += fd.vx * dt;
        fd.y += fd.vy * dt;
        fd.z += fd.vz * dt;
        if (fd.y <= 0.014) {
          fd.active = false;
          this.fluidDropMesh.setMatrixAt(i, _HIDDEN_MATRIX);
          if (fluidDirtyMin < 0) fluidDirtyMin = i;
          fluidDirtyMax = i;
          // Each droplet hitting tarmac feeds the spreading puddle!
          const carSpdNow = Math.abs(physics.carForwardSpeedMs);
          if (carSpdNow < 3.8) {
            if (!this.puddleAnchored) {
              this.puddleAnchored = true;
              this.puddleAnchorX = fd.x;
              this.puddleAnchorZ = fd.z;
              this.puddleMesh.position.set(this.puddleAnchorX, 0.013, this.puddleAnchorZ);
              this.puddleMesh.scale.set(0.03, 1, 0.03);
              this.puddleMat.opacity = 0.05;
              this.puddleMesh.visible = true;
            }
            this.puddleTargetBoost = Math.min(1, this.puddleTargetBoost + 0.014);
          }
          continue;
        }
        anyFluidDrops = true;
        if (fluidDirtyMin < 0) fluidDirtyMin = i;
        fluidDirtyMax = i;
        const stretchY = Math.min(4.2, 1.35 + Math.abs(fd.vy) * 0.55);
        this.dummy.position.set(fd.x, fd.y, fd.z);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(fd.scale * 0.72, fd.scale * stretchY, fd.scale * 0.72);
        this.dummy.updateMatrix();
        this.fluidDropMesh.setMatrixAt(i, this.dummy.matrix);
      }
      this.fluidDropMesh.visible = anyFluidDrops;
      if (fluidDirtyMin >= 0) {
        markInstanceSpan(this.fluidDropMesh, fluidDirtyMin, fluidDirtyMax);
      }
    }

    if (this.puddleAnchored && this.puddleTargetBoost > 0) {
      const maxPuddleR = Math.min(1.52, 0.65 + Math.max(0, frontalCrushCm - 26) * 0.008);
      const targetR = maxPuddleR * this.puddleTargetBoost;
      if (targetR > this.puddleRadius + 0.001) {
        // Gradual realistic spreading (~7-10s to reach full pool diameter)
        this.puddleRadius += (targetR - this.puddleRadius) * (1 - Math.exp(-0.55 * dt));
        this.puddleMesh.scale.set(this.puddleRadius * 1.18, 1, this.puddleRadius * 0.90);
        this.puddleMat.opacity = Math.min(0.92, 0.14 + this.puddleRadius * 0.85);
        anyActive = true;
      }
    }

    // 5. Concrete impact dust & mist plume update
    let anyDust = false;
    let dustDirty = false;
    const airDrag = Math.exp(-2.1 * dt);
    const dustVyDrag = Math.exp(-1.4 * dt);
    for (let i = 0; i < this.dustCount; i++) {
      const dp = this.dustParticles[i];
      if (!dp.active) continue;
      const i3 = i * 3;
      dp.age += dt;
      if (dp.age >= dp.life) {
        dp.active = false;
        this.dustPositions[i3 + 1] = -50;
        this.dustAlphas[i] = 0;
        dustDirty = true;
        continue;
      }
      anyDust = true;
      anyActive = true;
      dustDirty = true;
      dp.vx *= airDrag;
      dp.vz *= airDrag;
      dp.vy *= dustVyDrag;
      dp.x += dp.vx * dt;
      dp.y += dp.vy * dt;
      dp.z += dp.vz * dt;
      dp.rot += dp.vrot * dt;
      const t = dp.age / dp.life;
      const fadeIn = Math.min(1, t / 0.14);
      const fadeOut = (1 - t) * (1 - t);
      this.dustPositions[i3] = dp.x;
      this.dustPositions[i3 + 1] = dp.y;
      this.dustPositions[i3 + 2] = dp.z;
      this.dustSizes[i] = dp.size + t * 1.65;
      this.dustAlphas[i] = fadeIn * fadeOut * 0.28;
      this.dustRots[i] = dp.rot;
    }
    this.dustPoints.visible = anyDust;
    if (dustDirty) {
      this.dustGeo.attributes.position.needsUpdate = true;
      this.dustGeo.attributes.aSize.needsUpdate = true;
      this.dustGeo.attributes.aAlpha.needsUpdate = true;
      this.dustGeo.attributes.aRot.needsUpdate = true;
    }

    // 6. Smooth continuous 4-wheel Michelin rubber tire skid ribbons (seamless connected curves, zero gaps/seams!)
    const tel = cachedTelemetry ?? physics.getTelemetry();
    // drft_realism: thresholds aligned with the tire-smoke onset
    // (~10 deg drift rear / ~22 deg front scrub), no black marks on snow.
    const skidSnow = Math.max(0, Math.min(1, this.driftFxSnowAmount));
    const isHardDrift = Math.abs(tel.driftAngleDeg) > 10 && tel.speedKmh > 18;
    const isFrontScrub = Math.abs(tel.driftAngleDeg) > 22 && tel.speedKmh > 25;
    const isHandbrakeSlide = tel.handbrake && tel.speedKmh > 16;
    const isEmergencyLockup = tel.absActive && tel.isBraking && tel.speedKmh > 70;
    const canSkidDrive =
      physics.phase === 'driving' &&
      skidSnow < 0.62 &&
      (isHandbrakeSlide || isHardDrift || tel.rearWheelSpin > 0.35 || isEmergencyLockup);
    const canSkidImpact =
      physics.phase === 'impact' &&
      physics.hasImpacted &&
      skidSnow < 0.62 &&
      physics.cabinCenterY < 1.15;

    this.skidDirtyFrame = false;
    this.skidLagoMode = physics.lagoMapMode;
    this.skidWorldObstacles = physics.enableWorldObstacles;
    this.skidClock += dt;
    if (canSkidDrive || canSkidImpact) {
      for (let wi = 0; wi < 4; wi++) {
        const w = wi as 0 | 1 | 2 | 3;
        const rb = this.wheelRibbons[w];
        if (physics.isWheelDetached(w)) {
          this.finishWheelRibbon(w);
          continue;
        }
        const isFront = w < 2;
        const side: 1 | -1 = w === 0 || w === 2 ? 1 : -1;
        if (canSkidDrive) {
          const wheelSlipping = isFront
            ? isEmergencyLockup || isFrontScrub
            : isHandbrakeSlide || isHardDrift || tel.rearWheelSpin > 0.35;
          if (!wheelSlipping) {
            this.finishWheelRibbon(w);
            continue;
          }
        }
        const hub = physics.getWheelHubState(isFront, side);
        const onTarmac =
          hub.worldY - this.skidGroundYAt(hub.worldX, hub.worldZ) <= (isFront ? 0.44 : 0.46);
        if (!onTarmac) {
          this.finishWheelRibbon(w);
          continue;
        }
        if (!rb.skidding) {
          rb.skidding = true;
          rb.hasEdges = false;
          rb.prevX = hub.worldX;
          rb.prevZ = hub.worldZ;
          rb.prevAlpha = 0;
          rb.uvV = 0;
          continue;
        }

        const dx = hub.worldX - rb.prevX;
        const dz = hub.worldZ - rb.prevZ;
        const segLen = Math.sqrt(dx * dx + dz * dz);
        if (segLen > 2.4) {
          // Teleport/reset guard
          rb.hasEdges = false;
          rb.prevX = hub.worldX;
          rb.prevZ = hub.worldZ;
          rb.prevAlpha = 0;
          continue;
        }

        const slideSpeed = segLen / Math.max(0.004, dt);
        if (segLen >= 0.095 && (canSkidDrive || slideSpeed > 1.25)) {
          const invLen = 1 / segLen;
          const dirX = dx * invLen;
          const dirZ = dz * invLen;
          const rightX = dirZ;
          const rightZ = -dirX;
          const halfW = isFront ? 0.136 : 0.146;

          if (!rb.hasEdges) {
            rb.prevLX = rb.prevX - rightX * halfW;
            rb.prevLZ = rb.prevZ - rightZ * halfW;
            rb.prevRX = rb.prevX + rightX * halfW;
            rb.prevRZ = rb.prevZ + rightZ * halfW;
            rb.prevAlpha = 0;
            rb.hasEdges = true;
          }

          const cLX = hub.worldX - rightX * halfW;
          const cLZ = hub.worldZ - rightZ * halfW;
          const cRX = hub.worldX + rightX * halfW;
          const cRZ = hub.worldZ + rightZ * halfW;

          const slipIntensity = canSkidDrive
            ? isFront
              ? Math.max(
                  isEmergencyLockup ? 0.7 : 0,
                  Math.min(1, (Math.abs(tel.driftAngleDeg) - 22) / 16)
                )
              : Math.max(
                  isHardDrift
                    ? Math.min(1, (Math.abs(tel.driftAngleDeg) - 10) / 16)
                    : 0,
                  Math.min(1, Math.max(0, (tel.tireSlip - 0.15) / 0.5)),
                  tel.rearWheelSpin > 0.35 ? tel.rearWheelSpin : 0,
                  isHandbrakeSlide ? 0.9 : 0
                )
            : Math.min(1, (slideSpeed - 1.0) * 0.2);

          const targetAlpha = skidMarkAlpha(Math.max(0.12, slipIntensity), skidSnow);
          const currAlpha = rb.prevAlpha + (targetAlpha - rb.prevAlpha) * 0.56;
          const nextV = rb.uvV + segLen / 0.85;

          this.emitSkidQuad(
            w,
            rb.writeSlot,
            rb.prevLX,
            rb.prevLZ,
            rb.prevRX,
            rb.prevRZ,
            cLX,
            cLZ,
            cRX,
            cRZ,
            rb.uvV,
            nextV,
            rb.prevAlpha,
            currAlpha
          );

          rb.writeSlot = (rb.writeSlot + 1) % this.maxSkidSegsPerWheel;
          rb.prevX = hub.worldX;
          rb.prevZ = hub.worldZ;
          rb.prevDirX = dirX;
          rb.prevDirZ = dirZ;
          rb.prevLX = cLX;
          rb.prevLZ = cLZ;
          rb.prevRX = cRX;
          rb.prevRZ = cRZ;
          rb.prevAlpha = currAlpha;
          rb.uvV = nextV;
        }
      }
    } else {
      for (let w = 0; w < 4; w++) {
        if (this.wheelRibbons[w].skidding) {
          this.finishWheelRibbon(w);
        }
      }
    }

    // Age fade: sweep twice a second, marks hold ~25 s then fade to 60 s.
    this.skidFadeTimer += dt;
    if (this.skidFadeTimer >= 0.5 && this.skidMesh.visible) {
      this.skidFadeTimer = 0;
      let fadeDirty = false;
      const alphaAttr = this.skidGeo.attributes.aAlpha as THREE.BufferAttribute;
      for (let q = 0; q < this.skidBirth.length; q++) {
        const age = this.skidClock - this.skidBirth[q];
        if (age < 25) continue;
        const f = skidAgeFade(age);
        const vb = q * 4;
        let quadDirty = false;
        for (let v = 0; v < 4; v++) {
          const next = this.skidBaseAlphas[vb + v] * f;
          if (Math.abs(next - this.skidAlphas[vb + v]) > 0.004) {
            this.skidAlphas[vb + v] = next;
            quadDirty = true;
          }
        }
        if (quadDirty) {
          alphaAttr.addUpdateRange(vb, 4);
          fadeDirty = true;
        }
      }
      if (fadeDirty) {
        this.skidGeo.attributes.aAlpha.needsUpdate = true;
      }
    }

    if (this.skidDirtyFrame) {
      this.skidMesh.visible = true;
      // Ranges recorded per quad in emitSkidQuad: upload spans only.
      this.skidGeo.attributes.position.needsUpdate = true;
      this.skidGeo.attributes.uv.needsUpdate = true;
      this.skidGeo.attributes.aAlpha.needsUpdate = true;
    }

    return anyActive || shouldEmitSteam || fireActive || anySmoke || anyFire || anyFluidDrops;
  }

  /** Replay does not record tire smoke: hide it instead of freezing a
   *  live cloud mid-air during playback. Re-emits fresh after replay. */
  public hideTireSmokeForReplay(): void {
    for (let i = 0; i < this.tireSmokeCount; i++) {
      this.tireSmokeParticles[i].active = false;
      this.tireSmokeAlphas[i] = 0;
    }
    this.tireSmokePoints.visible = false;
    this.tireSmokeGeo.attributes.aAlpha.needsUpdate = true;
  }

  public reset(): void {
    this.debrisMesh.visible = false;
    this.trimMesh.visible = false;
    this.sparkMesh.visible = false;
    this.glassMesh.visible = false;
    this.steamPoints.visible = false;
    this.smokePoints.visible = false;
    this.firePoints.visible = false;
    this.dustPoints.visible = false;
    this.tireSmokePoints.visible = false;
    this.puddleMesh.visible = false;
    this.skidMesh.visible = false;
    this.fluidDropMesh.visible = false;
    this.fireLight.visible = false;
    this.fireLight.intensity = 0;
    this.skidAlphas.fill(0);
    this.skidBaseAlphas.fill(0);
    this.skidBirth.fill(-1e9);
    this.skidClock = 0;
    this.skidFadeTimer = 0;
    this.skidPositions.fill(0);
    markAttributeFull(this.skidGeo.attributes.position as THREE.BufferAttribute);
    markAttributeFull(this.skidGeo.attributes.aAlpha as THREE.BufferAttribute);
    (this.skidGeo.attributes.uv as THREE.BufferAttribute).clearUpdateRanges();
    for (let w = 0; w < 4; w++) {
      const rb = this.wheelRibbons[w];
      rb.skidding = false;
      rb.hasEdges = false;
      rb.prevAlpha = 0;
      rb.uvV = 0;
      rb.writeSlot = 0;
    }
    for (let i = 0; i < this.fluidDropCount; i++) {
      this.fluidDrops[i].active = false;
      this.fluidDropMesh.setMatrixAt(i, _HIDDEN_MATRIX);
    }
    markAttributeFull(this.fluidDropMesh.instanceMatrix);
    this.fluidDropSpawnAccum = 0;
    this.puddleAnchored = false;
    this.puddleRadius = 0;
    this.puddleTargetBoost = 0;
    this.steamSpawnAccum = 0;
    this.smokeSpawnAccum = 0;
    this.fireSpawnAccum = 0;
    this.fireFlickerPhase = 0;
    for (let i = 0; i < this.debrisCount; i++) {
      this.debrisPieces[i].active = false;
      this.debrisPieces[i].settled = false;
      this.debrisMesh.setMatrixAt(i, _HIDDEN_MATRIX);
    }
    markAttributeFull(this.debrisMesh.instanceMatrix);
    for (let i = 0; i < this.trimCount; i++) {
      this.trimPieces[i].active = false;
      this.trimPieces[i].settled = false;
      this.trimMesh.setMatrixAt(i, _HIDDEN_MATRIX);
    }
    markAttributeFull(this.trimMesh.instanceMatrix);
    this.metalChunkMesh.visible = false;
    for (let i = 0; i < this.metalChunkCount; i++) {
      this.metalChunks[i].active = false;
      this.metalChunks[i].settled = false;
      this.metalChunkMesh.setMatrixAt(i, _HIDDEN_MATRIX);
    }
    markAttributeFull(this.metalChunkMesh.instanceMatrix);
    this.lensMesh.visible = false;
    for (let i = 0; i < this.lensCount; i++) {
      this.lensShards[i].active = false;
      this.lensShards[i].settled = false;
      this.lensMesh.setMatrixAt(i, _HIDDEN_MATRIX);
    }
    markAttributeFull(this.lensMesh.instanceMatrix);
    for (let i = 0; i < this.sparkCount; i++) {
      this.sparks[i].active = false;
      this.sparks[i].settled = false;
      this.sparkMesh.setMatrixAt(i, _HIDDEN_MATRIX);
    }
    markAttributeFull(this.sparkMesh.instanceMatrix);
    for (let i = 0; i < this.glassCount; i++) {
      this.glassShards[i].active = false;
      this.glassShards[i].settled = false;
      this.glassMesh.setMatrixAt(i, _HIDDEN_MATRIX);
    }
    markAttributeFull(this.glassMesh.instanceMatrix);
    for (let i = 0; i < this.steamCount; i++) {
      this.steamParticles[i].active = false;
      this.steamPositions[i * 3 + 1] = -50;
      this.steamAlphas[i] = 0;
    }
    for (let i = 0; i < this.smokeCount; i++) {
      this.smokeParticles[i].active = false;
      this.smokePositions[i * 3 + 1] = -50;
      this.smokeAlphas[i] = 0;
    }
    for (let i = 0; i < this.fireCount; i++) {
      this.fireParticles[i].active = false;
      this.firePositions[i * 3 + 1] = -50;
      this.fireAlphas[i] = 0;
    }
    for (let i = 0; i < this.dustCount; i++) {
      this.dustParticles[i].active = false;
      this.dustPositions[i * 3 + 1] = -50;
      this.dustAlphas[i] = 0;
    }
    for (let i = 0; i < this.tireSmokeCount; i++) {
      this.tireSmokeParticles[i].active = false;
      this.tireSmokePositions[i * 3 + 1] = -50;
      this.tireSmokeAlphas[i] = 0;
    }
    this.tireSmokeSpawnAccum[0] = 0;
    this.tireSmokeSpawnAccum[1] = 0;
    this.tireSmokeSpawnAccum[2] = 0;
    this.tireSmokeSpawnAccum[3] = 0;
    this.tireSmokeGeo.attributes.position.needsUpdate = true;
    this.tireSmokeGeo.attributes.aAlpha.needsUpdate = true;
    this.steamGeo.attributes.position.needsUpdate = true;
    this.steamGeo.attributes.aAlpha.needsUpdate = true;
    this.smokeGeo.attributes.position.needsUpdate = true;
    this.smokeGeo.attributes.aAlpha.needsUpdate = true;
    this.fireGeo.attributes.position.needsUpdate = true;
    this.fireGeo.attributes.aAlpha.needsUpdate = true;
    this.dustGeo.attributes.position.needsUpdate = true;
    this.dustGeo.attributes.aAlpha.needsUpdate = true;
  }

  public hasAirborneShards(): boolean {
    for (let i = 0; i < this.debrisCount; i++) if (this.debrisPieces[i].active && !this.debrisPieces[i].settled) return true;
    for (let i = 0; i < this.trimCount; i++) if (this.trimPieces[i].active && !this.trimPieces[i].settled) return true;
    for (let i = 0; i < this.metalChunkCount; i++) if (this.metalChunks[i].active && !this.metalChunks[i].settled) return true;
    for (let i = 0; i < this.lensCount; i++) if (this.lensShards[i].active && !this.lensShards[i].settled) return true;
    for (let i = 0; i < this.glassCount; i++) if (this.glassShards[i].active && !this.glassShards[i].settled) return true;
    return false;
  }

  public getActiveDebrisCount(): number {
    let count = 0;
    for (let i = 0; i < this.debrisCount; i++) if (this.debrisPieces[i].active) count++;
    for (let i = 0; i < this.trimCount; i++) if (this.trimPieces[i].active) count++;
    for (let i = 0; i < this.metalChunkCount; i++) if (this.metalChunks[i].active) count++;
    for (let i = 0; i < this.lensCount; i++) if (this.lensShards[i].active) count++;
    for (let i = 0; i < this.sparkCount; i++) if (this.sparks[i].active) count++;
    for (let i = 0; i < this.glassCount; i++) if (this.glassShards[i].active) count++;
    for (let i = 0; i < this.fluidDropCount; i++) if (this.fluidDrops[i].active) count++;
    for (let i = 0; i < this.steamCount; i++) if (this.steamParticles[i].active) count++;
    for (let i = 0; i < this.smokeCount; i++) if (this.smokeParticles[i].active) count++;
    for (let i = 0; i < this.fireCount; i++) if (this.fireParticles[i].active) count++;
    for (let i = 0; i < this.dustCount; i++) if (this.dustParticles[i].active) count++;
    for (let i = 0; i < this.tireSmokeCount; i++) if (this.tireSmokeParticles[i].active) count++;
    if (this.puddleMesh.visible) count++;
    if (this.skidMesh.visible) count++;
    return count;
  }

  public getShardHeightStats(): { activeShards: number; unsettledShards: number; maxShardY: number; minShardY: number } {
    let activeShards = 0;
    let unsettledShards = 0;
    let maxShardY = 0;
    let minShardY = Infinity;
    const scan = (pool: DebrisPiece[], count: number) => {
      for (let i = 0; i < count; i++) {
        const p = pool[i];
        if (!p.active) continue;
        activeShards++;
        if (!p.settled) unsettledShards++;
        if (p.y > maxShardY) maxShardY = p.y;
        if (p.y < minShardY) minShardY = p.y;
      }
    };
    scan(this.debrisPieces, this.debrisCount);
    scan(this.trimPieces, this.trimCount);
    scan(this.metalChunks, this.metalChunkCount);
    scan(this.lensShards, this.lensCount);
    scan(this.glassShards, this.glassCount);
    return {
      activeShards,
      unsettledShards,
      maxShardY,
      minShardY: Number.isFinite(minShardY) ? minShardY : 0,
    };
  }

  public dispose(): void {
    this.debrisGeo.dispose();
    this.debrisMat.dispose();
    this.trimGeo.dispose();
    this.trimMat.dispose();
    this.metalChunkGeo.dispose();
    this.metalChunkMat.dispose();
    this.lensGeo.dispose();
    this.lensMat.dispose();
    this.sparkGeo.dispose();
    this.sparkMat.dispose();
    this.glassGeo.dispose();
    this.glassMat.dispose();
    this.steamGeo.dispose();
    this.steamMat.dispose();
    this.smokeGeo.dispose();
    this.smokeMat.dispose();
    this.fireGeo.dispose();
    this.fireMat.dispose();
    this.dustGeo.dispose();
    this.dustMat.dispose();
    this.tireSmokeGeo.dispose();
    this.tireSmokeMat.dispose();
    this.skidGeo.dispose();
    this.skidTex.dispose();
    this.skidMat.dispose();
    this.fluidDropGeo.dispose();
    this.fluidDropMat.dispose();
    this.puddleGeo.dispose();
    this.puddleMat.map?.dispose();
    this.puddleMat.dispose();
  }
}
