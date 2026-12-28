import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SimplifyModifier } from 'three/addons/modifiers/SimplifyModifier.js';
import {
  trafficBodyTier,
  trafficFarTier,
  TrafficBodyTier,
  TrafficLodTier,
} from './perfCulling';
import { CarModelId, CarModelVariant, getCarModel } from './carConfig';
import { TrafficAgent } from './trafficAI';

type TrafficMatTag =
  | 'paint'
  | 'glass'
  | 'tire'
  | 'wheel'
  | 'trimBlack'
  | 'carbon'
  | 'chrome'
  | 'drl'
  | 'optic'
  | 'taillight'
  | 'signalL'
  | 'signalR'
  | 'lensClear'
  | 'lensRed'
  | 'interior';

interface TrafficFarSlot {
  tag: TrafficMatTag;
  side: 'L' | 'R';
  /** Merged + meshopt-simplified geometry, mid range (~16% tris). */
  geoMid: THREE.BufferGeometry;
  /** Same slot at long range (~5.5% tris). */
  geoFar: THREE.BufferGeometry;
}

interface TrafficNearSlot {
  tag: TrafficMatTag;
  side: 'L' | 'R';
  /** Merged body slot at full triangle count (near tier). */
  geoFull: THREE.BufferGeometry;
  /** Same slot simplified to ~16% (mid tier). */
  geoMid: THREE.BufferGeometry;
}

interface TrafficWheelCorner {
  key: string;
  front: boolean;
  center: THREE.Vector3;
  parts: Array<{
    tag: TrafficMatTag;
    geoFull: THREE.BufferGeometry;
    geoMid: THREE.BufferGeometry;
  }>;
}

interface TrafficModelPrototype {
  modelId: CarModelId;
  variant: CarModelVariant;
  root: THREE.Group;
  length: number;
  width: number;
  height: number;
  /** Filled asynchronously after load (see buildTrafficFarSlots). */
  farSlots: TrafficFarSlot[] | null;
  /** Merged full/mid body slots + pivoted wheel corners (iter. 4). */
  nearSlots: TrafficNearSlot[] | null;
  wheelCorners: TrafficWheelCorner[] | null;
}

interface DeformableTrafficMesh {
  mesh: THREE.Mesh;
  origGeo: THREE.BufferGeometry;
  clonedGeo: THREE.BufferGeometry | null;
  restPos: Float32Array | null;
  localToCar: THREE.Matrix4;
  carToLocal: THREE.Matrix4;
  carBox: THREE.Box3;
  matricesReady: boolean;
}

interface TrafficCarVisual {
  agentId: number;
  modelId: CarModelId;
  root: THREE.Group;
  bodyTiltGroup: THREE.Group;
  modelHolder: THREE.Group;
  shadowMesh: THREE.Mesh;
  paintMat: THREE.MeshStandardMaterial;
  drlLMat: THREE.MeshStandardMaterial;
  drlRMat: THREE.MeshStandardMaterial;
  opticLMat: THREE.MeshStandardMaterial;
  opticRMat: THREE.MeshStandardMaterial;
  wheelPivots: Array<{ pivot: THREE.Group; front: boolean }>;
  opticCounts: { signalL: number; signalR: number; drl: number; optic: number };
  taillightLMat: THREE.MeshStandardMaterial;
  taillightRMat: THREE.MeshStandardMaterial;
  signalLMat: THREE.MeshStandardMaterial;
  signalRMat: THREE.MeshStandardMaterial;
  loadedRealModel: boolean;
  farHolder: THREE.Group;
  farMeshes: Array<{ mesh: THREE.Mesh; slot: TrafficFarSlot }>;
  farBuilt: boolean;
  nearHolder: THREE.Group;
  nearMeshes: Array<{ mesh: THREE.Mesh; slot: TrafficNearSlot }>;
  nearWheelPivots: Array<{
    pivot: THREE.Group;
    front: boolean;
    meshes: Array<{
      mesh: THREE.Mesh;
      part: TrafficWheelCorner['parts'][number];
    }>;
  }>;
  nearBuilt: boolean;
  nearGeoTier: 'near' | 'mid' | null;
  bodyTier: TrafficBodyTier;
  lodTier: TrafficLodTier;
  farTier: 1 | 2;
  deformCullingDisabled: boolean;
  deformableMeshes: DeformableTrafficMesh[];
  lastDeformSig: string;
  hasDeformedClones: boolean;
}

const SKIP_TRAFFIC_G82 = [
  // Stacked colour variants in the GLB (player loader strips these too):
  // keeping red+yellow+white LED sets tripled the signal optics.
  /^M4_2024_LED_[LR]_(red|yellow)$/,
  /^M4_2024_tire_michelin(\.\d+)?$/,
  /^M4_2024_bumper_F_2021$/,
  /^M4_2024_bumper_F_CSL$/,
  /^M4_2024_grille_2021$/,
  /^M4_2024_grille_CSL$/,
  /^M4_2024_headlight_L_2021$/,
  /^M4_2024_headlight_R_2021$/,
  /^M4_2024_headlight_L_CSL$/,
  /^M4_2024_headlight_R_CSL$/,
  /^M4_2024_taillight_L_2021$/,
  /^M4_2024_taillight_R_2021$/,
  /^M4_2024_taillight_L_CSL$/,
  /^M4_2024_taillight_R_CSL$/,
  /^M4_2024_LED_L_2021$/,
  /^M4_2024_LED_R_2021$/,
  /^M4_2024_LED_L_CSL$/,
  /^M4_2024_LED_R_CSL$/,
  /^M4_2024_hood_CS$/,
  /^M4_2024_trunk_CSL$/,
  /^M4_2024_spoiler_CSL$/,
  /^M4_2024_mirror_/,
  /^M4_2024_badge/,
  /^M4_2024_logo/,
  /^M4_2024_plate/,
  /^M4_2024_lettering/,
];

const SKIP_TRAFFIC_F82 = [
  /^ARm4_F_logo_M$/,
  /^ARm4_R_logo_M$/,
  /^ARm4_m4_badge_black$/,
  /^ARm4_interior_mirror/,
  /^ARm4_interior_console_trim/,
  /^ARm4_interior_upper_trim/,
  /^ARm4_interior_trim/,
  /^ARm4_fender_trim_R$/,
  /^ARm4_header_i6$/,
  /^ARm4_gts_pad$/,
];

const SKIP_TRAFFIC_X7 = [/^inmx7m60i_lettering$/];

// Hidden internal mechanical / underbody nodes never visible on passing traffic — stripping cuts GPU cost >55%!
const HIDDEN_INTERNAL_RX =
  /(engine|subframe|strut|lowerarm|upperarm|halfshaft|diff_|transfercase|transmission|driveshaft|steeringbox|swaybar|tierod|hub_|radsupport|radiator|intercooler|header_|undertray|heatshield|reinforcement|bumperbar|pedal|console|speaker|gauge|cluster|badge|logo|lettering|enginebay)/i;

function isTrafficTireNode(name: string, variant: CarModelVariant): boolean {
  if (variant === 'f82') return /^Object_4(\.?\d+)?$/.test(name);
  if (variant === 'x7') return /^m_m_tire_f(\.?\d+)?$/.test(name);
  return /^M4_2024_tire_pzero/.test(name);
}

function isTrafficWheelNode(name: string, variant: CarModelVariant): boolean {
  if (variant === 'f82') return /^(Object_4|ARm4_vt_wheel|amdb11_brakedisc_FR)(\.?\d+)?$/.test(name);
  if (variant === 'x7') return /^(m_m_tire_f|inmx7m60i_wheel)(\.?\d+)?$/.test(name);
  return /^M4_2024_(wheels_m_black|tire_pzero|brakedisc_F|caliper_FL_yellow)/.test(name);
}

function isTrafficBodyMeasureNode(name: string, variant: CarModelVariant): boolean {
  if (variant === 'f82') {
    return /^ARm4_(body|bumper_F|bumper_R|fender_L|fender_R|hood|roof|trunk)$/.test(name);
  }
  if (variant === 'x7') {
    return /^inmx7m60i_(bodyshell|f_bump1|r_bump1|fender_l|fender_r|hood|tailgate|misc_a)$/.test(name);
  }
  return /^M4_2024_(body|bumper_F|bumper_R|fender_|hood|roof_carbon)/.test(name);
}

function shouldSkipTrafficNode(name: string, variant: CarModelVariant): boolean {
  if (HIDDEN_INTERNAL_RX.test(name)) return true;
  if (variant === 'f82') return SKIP_TRAFFIC_F82.some((rx) => rx.test(name));
  if (variant === 'x7') return SKIP_TRAFFIC_X7.some((rx) => rx.test(name));
  return SKIP_TRAFFIC_G82.some((rx) => rx.test(name));
}

/** Front indicator switchback per traffic model (same as player cars):
 * F82 has a dedicated front signal optic; X7 blinks its DRL bars amber;
 * G82 blinks its projector optic amber. Rear/mirror model optics always blink. */
export const TRAFFIC_SWITCHBACK: Record<CarModelId, 'drl' | 'optic' | null> = {
  'bmw-m4-gltf': 'optic',
  'bmw-m4-f82': null,
  'bmw-x7-m60i': 'drl',
  'apex-luxury-sedan': 'drl',
  'apex-muscle-demon': null,
  'apex-hyper-gt': 'drl',
};

export function classifyTrafficMaterialTag(
  mesh: THREE.Mesh,
  nodeName: string,
  variant: CarModelVariant,
  worldCenterX: number
): TrafficMatTag {
  const matName = ((mesh.material as THREE.Material | undefined)?.name ?? '').trim();
  const sideTag: 'signalL' | 'signalR' = worldCenterX >= 0 ? 'signalL' : 'signalR';

  if (variant === 'f82') {
    if (isTrafficWheelNode(nodeName, variant)) {
      if (/^Object_4/.test(nodeName) || matName === 'Scene_-_Root.002' || /michelin/i.test(matName)) {
        return 'tire';
      }
      return 'wheel';
    }
    if (matName === 'ARm4_main') return 'paint';
    if (nodeName === 'ARm4_roof' || matName === 'ARm4_common_carbon' || matName === 'ARm4_forged_carbon') {
      return 'carbon';
    }
    if (matName === 'ARm4_runninglight') return 'drl';
    if (matName === 'ARm4_lowbeam' || matName === 'ARm4_highbeam') return 'optic';
    if (/signal/i.test(matName)) {
      // Material names lie (headsignal_L exists in BOTH headlights):
      // side comes from the mesh position in the model.
      return sideTag;
    }
    if (matName === 'ARm4_taillight_alt.001' || matName === 'ARm4_chmsl') return 'taillight';
    if (/^ARm4_headlightglass/.test(nodeName) || matName === 'ARm4_glass_head_tinted') return 'lensClear';
    if (/^ARm4_(taillightglass|trunklight_.*tinted)/.test(nodeName)) return 'lensRed';
    if (
      nodeName === 'ARm4_windshield' ||
      matName === 'ARm4_glass' ||
      matName === 'ARm4_glass_tinted' ||
      /doorglass|sideglass|backlight/i.test(nodeName)
    ) {
      return 'glass';
    }
    if (matName === 'ARm4_common_chrome' || matName === 'ARm4_common_alum' || matName === 'ARm4_common_metal') {
      return 'chrome';
    }
    if (/^ARm4_common_black/.test(matName)) return 'trimBlack';
    return 'interior';
  }

  if (variant === 'x7') {
    if (isTrafficWheelNode(nodeName, variant)) {
      if (/^m_m_tire_f/.test(nodeName) || /mm_tire/i.test(matName)) return 'tire';
      return 'wheel';
    }
    if (matName === 'inmx7m60i_body') return 'paint';
    if (matName === 'inmx7m60i_running_l' || matName === 'inmx7m60i_running_r') {
      return 'drl'; // switchback: DRL bars blink amber as front indicator
    }
    if (
      matName === 'inmx7m60i_highbeam' ||
      matName === 'inmx7m60i_headlight' ||
      matName === 'inmx7m60i_headlight2' ||
      matName === 'inmx7m60i_fog'
    ) {
      return 'optic';
    }
    if (matName === 'inmx7m60i_signalL' || matName === 'inmx7m60i_signalR') {
      return sideTag;
    }
    if (
      matName === 'inmx7m60i_taillight' ||
      matName === 'inmx7m60i_taillight2' ||
      matName === 'inmx7m60i_taillight3' ||
      matName === 'inmx7m60i_rearlights' ||
      matName === 'inmx7m60i_chmsl' ||
      matName === 'inmx7m60i_red'
    ) {
      return 'taillight';
    }
    if (/^inmx7m60i_headlightglass/.test(nodeName)) return 'lensClear';
    if (/^inmx7m60i_(ltailglass|rtailglass|gateglass)$/.test(nodeName)) return 'lensRed';
    if (
      nodeName === 'inmx7m60i_windscreen' ||
      matName === 'inmx7m60i_glass' ||
      /^inmx7m60i_(window_lm|window_rm)$/.test(nodeName)
    ) {
      return 'glass';
    }
    if (matName === 'inmx7m60i_black') return 'trimBlack';
    return 'interior';
  }

  // Default G82 GT Coupe
  if (/intsignal/i.test(matName) || /intsignal/i.test(mesh.name)) return 'interior';
  if (matName === 'M4_2024_paint') return 'paint';
  if (nodeName === 'M4_2024_roof_carbon') return 'carbon';
  if (
    matName === 'M4_2024_fogred' ||
    /taillight/i.test(matName) ||
    /_taillight_2025_|_LS5_|_RS3_/i.test(mesh.name) ||
    (/^M4_2024_tail/i.test(nodeName) && /led|light|red|running|brake|glow/i.test(matName))
  ) {
    return 'taillight';
  }
  if (/signal/i.test(matName) || (/^M4_2024_LED_/.test(nodeName) && /signal/i.test(mesh.name))) {
    return sideTag;
  }
  if (/lowhighbeam/i.test(mesh.name)) return 'optic'; // switchback front indicator
  if (/^M4_2024_LED_/.test(nodeName) || /running/i.test(matName)) {
    return 'drl';
  }
  if (/^M4_2024_headlightglass/.test(nodeName)) return 'lensClear';
  if (matName === 'M4_2024_glass_red') return 'lensRed';
  if (nodeName === 'M4_2024_windshield' || matName === 'M4_2024_glass') return 'glass';
  if (/^M4_2024_tire_/.test(nodeName)) return 'tire';
  if (/^M4_2024_wheels_/.test(nodeName) || matName === 'M4_2024_brakedisc_front') return 'wheel';
  if (matName === 'M4_2024_Black') return 'trimBlack';
  if (matName === 'M4_2024_dark_silver') return 'chrome';
  return 'interior';
}

// Module-level prototype cache so each of the 3 user GLTF models is fetched and normalized ONCE per session!
const prototypeCache = new Map<CarModelId, Promise<TrafficModelPrototype | null>>();


/**
 * Build the merged far-LOD shell for one traffic prototype
 * (2026-12-28 perf). A detailed traffic car is 158-251 draws /
 * 426-466k tris; at 72 m+ it covers ~30 px, so one merged mesh per
 * material slot (~15 draws) simplified with meshoptimizer to ~16%
 * (mid) / ~5.5% (far) of the triangles is visually identical there.
 * Interior meshes are dropped (invisible through tinted glass at
 * that range); paint/lamp slots keep per-car materials so colours,
 * brake lights and indicators keep working in the far tier.
 * Runs slot-by-slot with yields so prototype loading never gels the
 * main thread; until it finishes, far cars keep the detailed model
 * (frustum-culled) and swap when ready.
 */
async function buildTrafficFarSlots(
  protoRoot: THREE.Group
): Promise<{
  farSlots: TrafficFarSlot[];
  nearSlots: TrafficNearSlot[];
  wheelCorners: TrafficWheelCorner[];
}> {
  protoRoot.updateMatrixWorld(true);
  const rootInverse = new THREE.Matrix4().copy(protoRoot.matrixWorld).invert();
  const bySlot = new Map<string, { tag: TrafficMatTag; side: 'L' | 'R'; geos: THREE.BufferGeometry[] }>();
  const byNearSlot = new Map<string, { tag: TrafficMatTag; side: 'L' | 'R'; geos: THREE.BufferGeometry[] }>();
  const wheelByCorner = new Map<
    string,
    {
      front: boolean;
      tireCenter: THREE.Vector3;
      tireN: number;
      anyCenter: THREE.Vector3;
      anyN: number;
      byTag: Map<TrafficMatTag, THREE.BufferGeometry[]>;
    }
  >();
  const m = new THREE.Matrix4();
  const tmpBox = new THREE.Box3();
  const tmpCenter = new THREE.Vector3();
  protoRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.visible) return;
    const tag = (obj.userData.trafficMatTag as TrafficMatTag | undefined) ?? 'interior';
    const side = (obj.userData.trafficSide as 'L' | 'R' | undefined) ?? 'L';
    const src = obj.geometry as THREE.BufferGeometry;
    if (!src.getAttribute('position')) return;
    const bake = (): THREE.BufferGeometry => {
      const geo = src.clone();
      for (const name of Object.keys(geo.attributes)) {
        if (name !== 'position' && name !== 'normal' && name !== 'uv') {
          geo.deleteAttribute(name);
        }
      }
      if (!geo.getAttribute('normal')) geo.computeVertexNormals();
      if (!geo.getAttribute('uv')) {
        const count = geo.getAttribute('position').count;
        geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
      }
      if (!geo.index) {
        const count = geo.getAttribute('position').count;
        const idx = new Uint32Array(count);
        for (let i = 0; i < count; i++) idx[i] = i;
        geo.setIndex(new THREE.BufferAttribute(idx, 1));
      }
      m.multiplyMatrices(rootInverse, obj.matrixWorld);
      geo.applyMatrix4(m);
      return geo;
    };
    const lampSlot =
      tag === 'drl' || tag === 'optic' || tag === 'taillight' ||
      tag === 'signalL' || tag === 'signalR';
    const key = lampSlot ? `${tag}:${side}` : tag;
    if (tag !== 'interior') {
      let slot = bySlot.get(key);
      if (!slot) {
        slot = { tag, side, geos: [] };
        bySlot.set(key, slot);
      }
      slot.geos.push(bake());
    }
    if (tag === 'tire' || tag === 'wheel') {
      // Wheel corner for the pivoted near/mid shell (iteration 4).
      tmpBox.setFromObject(obj);
      if (!tmpBox.isEmpty()) {
        tmpBox.getCenter(tmpCenter).applyMatrix4(rootInverse);
        const cornerKey = `${tmpCenter.x >= 0 ? 'L' : 'R'}${tmpCenter.z >= 0 ? 'F' : 'R'}`;
        let corner = wheelByCorner.get(cornerKey);
        if (!corner) {
          corner = {
            front: cornerKey.endsWith('F'),
            tireCenter: new THREE.Vector3(),
            tireN: 0,
            anyCenter: new THREE.Vector3(),
            anyN: 0,
            byTag: new Map(),
          };
          wheelByCorner.set(cornerKey, corner);
        }
        corner.anyCenter.add(tmpCenter);
        corner.anyN++;
        if (tag === 'tire') {
          corner.tireCenter.add(tmpCenter);
          corner.tireN++;
        }
        let geos = corner.byTag.get(tag);
        if (!geos) {
          geos = [];
          corner.byTag.set(tag, geos);
        }
        geos.push(bake());
      }
    } else {
      // Near/mid body slot: everything but wheels, interior included
      // (visible through glass at near range, simplified at mid).
      let slot = byNearSlot.get(key);
      if (!slot) {
        slot = { tag, side, geos: [] };
        byNearSlot.set(key, slot);
      }
      slot.geos.push(bake());
    }
  });

  const modifier = new SimplifyModifier();
  const simplify = async (
    merged: THREE.BufferGeometry,
    ratio: number
  ): Promise<THREE.BufferGeometry> => {
    const verts = merged.getAttribute('position').count;
    try {
      return await modifier.modify(
        merged,
        Math.max(0, Math.floor(verts * (1 - ratio)))
      );
    } catch {
      return merged.clone();
    }
  };
  const yieldFrame = () => new Promise((r) => setTimeout(r, 0));

  const slots: TrafficFarSlot[] = [];
  for (const slot of bySlot.values()) {
    const merged = mergeGeometries(slot.geos, false);
    for (const g of slot.geos) g.dispose();
    if (!merged) continue;
    const geoMid = await simplify(merged, 0.16);
    // Yield between slots: meshopt on a full car is ~1 s of CPU in
    // total; spread it so loading Lago/Highway never freezes.
    await yieldFrame();
    const geoFar = await simplify(merged, 0.055);
    merged.dispose();
    geoMid.computeBoundingSphere();
    geoFar.computeBoundingSphere();
    slots.push({ tag: slot.tag, side: slot.side, geoMid, geoFar });
    await yieldFrame();
  }

  const nearSlots: TrafficNearSlot[] = [];
  for (const slot of byNearSlot.values()) {
    const merged = mergeGeometries(slot.geos, false);
    for (const g of slot.geos) g.dispose();
    if (!merged) continue;
    const geoMid = await simplify(merged, 0.16);
    merged.computeBoundingSphere();
    geoMid.computeBoundingSphere();
    nearSlots.push({ tag: slot.tag, side: slot.side, geoFull: merged, geoMid });
    await yieldFrame();
  }

  const wheelCorners: TrafficWheelCorner[] = [];
  for (const [key, corner] of wheelByCorner) {
    const center =
      corner.tireN > 0
        ? corner.tireCenter.divideScalar(corner.tireN)
        : corner.anyCenter.divideScalar(Math.max(1, corner.anyN));
    const parts: TrafficWheelCorner['parts'] = [];
    for (const [tag, geos] of corner.byTag) {
      const merged = mergeGeometries(geos, false);
      for (const g of geos) g.dispose();
      if (!merged) continue;
      // Pivot-local geometry: rotate/steer about the tyre centre.
      merged.translate(-center.x, -center.y, -center.z);
      const geoMid = await simplify(merged, 0.4);
      merged.computeBoundingSphere();
      geoMid.computeBoundingSphere();
      parts.push({ tag, geoFull: merged, geoMid });
      await yieldFrame();
    }
    if (parts.length > 0) {
      wheelCorners.push({ key, front: corner.front, center, parts });
    }
  }
  return { farSlots: slots, nearSlots, wheelCorners };
}

function loadTrafficPrototype(modelId: CarModelId): Promise<TrafficModelPrototype | null> {
  const existing = prototypeCache.get(modelId);
  if (existing) return existing;

  const spec = getCarModel(modelId);
  const variant = spec.variant;

  const promise = new Promise<TrafficModelPrototype | null>((resolve) => {
    // Traffic materials are fully replaced by shared plain PBR (see
    // attachRealModel): the GLB's own textures are never sampled.
    // Stub image requests to a 1px PNG so loading Lago/Highway does
    // not download/decode/upload tens of MB of unused textures
    // (a large part of the 23-27 s loading gel on the Mac playtest).
    const manager = new THREE.LoadingManager();
    manager.setURLModifier((url) =>
      /\.(png|jpe?g|webp)(\?|$)/i.test(url)
        ? 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII='
        : url
    );
    const loader = new GLTFLoader(manager);
    loader.load(
      spec.modelUrl,
      (gltf) => {
        try {
          const rawScene = gltf.scene;
          rawScene.updateMatrixWorld(true);
          const rootNode = rawScene.getObjectByName('RootNode') ?? rawScene;

          // Promote X7 sub-groups out of chassis container (identical to loadGltfCar)
          if (variant === 'x7') {
            const chassisNode = rootNode.getObjectByName('inmx7m60i_chassis');
            if (chassisNode) {
              chassisNode.updateMatrixWorld(true);
              rootNode.updateMatrixWorld(true);
              for (const ch of [...chassisNode.children]) {
                if (!(ch instanceof THREE.Mesh)) {
                  rootNode.attach(ch);
                }
              }
            }
          }

          // Prune skipped & hidden internal nodes for crisp FPS
          const toRemove: THREE.Object3D[] = [];
          for (const child of [...rootNode.children]) {
            if (shouldSkipTrafficNode(child.name, variant)) {
              toRemove.push(child);
            }
          }
          for (const rem of toRemove) {
            rem.parent?.remove(rem);
            rem.traverse((o) => {
              if (o instanceof THREE.Mesh) {
                o.geometry?.dispose();
              }
            });
          }

          // Measure exact bounds so traffic sits flush on asphalt (y=0) & centered at (0, 0)
          rawScene.updateMatrixWorld(true);
          const tireBox = new THREE.Box3();
          const bodyBox = new THREE.Box3();
          const tmpBox = new THREE.Box3();

          for (const child of rootNode.children) {
            tmpBox.setFromObject(child);
            if (tmpBox.isEmpty()) continue;
            if (isTrafficTireNode(child.name, variant)) {
              tireBox.union(tmpBox);
            }
            if (isTrafficBodyMeasureNode(child.name, variant)) {
              bodyBox.union(tmpBox);
            }
          }
          if (bodyBox.isEmpty()) {
            bodyBox.setFromObject(rootNode);
          }

          const targetLengthM = variant === 'x7' ? 5.15 : variant === 'f82' ? 4.68 : 4.794;
          const rawLenZ = Math.max(0.1, bodyBox.max.z - bodyBox.min.z);
          const uniformScale = targetLengthM / rawLenZ;
          const rawCenterX = (bodyBox.min.x + bodyBox.max.x) * 0.5;
          const rawCenterZ = (bodyBox.min.z + bodyBox.max.z) * 0.5;
          const rawMinY = Number.isFinite(tireBox.min.y) ? tireBox.min.y : bodyBox.min.y;

          rawScene.scale.multiplyScalar(uniformScale);
          rawScene.position.set(
            -rawCenterX * uniformScale,
            -rawMinY * uniformScale,
            -rawCenterZ * uniformScale
          );
          rawScene.updateMatrixWorld(true);

          const finalBox = new THREE.Box3().setFromObject(rawScene);
          const centerTmp = new THREE.Vector3();

          // Tag every kept mesh with its TrafficMatTag and dispose unused GLTF source materials
          const disposedSourceMats = new Set<THREE.Material>();
          for (const child of rootNode.children) {
            const topName = child.name;
            child.traverse((obj) => {
              if (!(obj instanceof THREE.Mesh)) return;
              // Debadged traffic too: logo/badge/lettering sub-meshes
              // (head-node skips alone left wheel/steering/trunk logos).
              const objMatName =
                (obj.material as THREE.Material | undefined)?.name ?? '';
              if (
                !/^ARm4_interior_.*badge/i.test(obj.name) &&
                (/badge|logo|lettering/i.test(obj.name) ||
                  /badge|logo/i.test(objMatName) ||
                  obj.name === 'M4_2024_grille_F_competi_M4_2024_silver_0' ||
                  obj.name === 'ARm4_steer_carbon_ARm4_common_chrome_0')
              ) {
                obj.visible = false;
              }
              tmpBox.setFromObject(obj);
              tmpBox.getCenter(centerTmp);
              const tag = classifyTrafficMaterialTag(obj, topName, variant, centerTmp.x);
              obj.userData.trafficMatTag = tag;
              obj.userData.trafficSide = centerTmp.x >= 0 ? 'L' : 'R';
              obj.castShadow = false;
              obj.receiveShadow = false;
              obj.matrixAutoUpdate = false;
              obj.updateMatrix();
              const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
              for (const m of mats) {
                if (m) disposedSourceMats.add(m);
              }
            });
          }
          for (const m of disposedSourceMats) {
            m.dispose();
          }

          const protoRoot = new THREE.Group();
          protoRoot.name = `TrafficProto_${modelId}`;
          protoRoot.add(rawScene);

          const proto: TrafficModelPrototype = {
            modelId,
            variant,
            root: protoRoot,
            length: finalBox.max.z - finalBox.min.z,
            width: finalBox.max.x - finalBox.min.x,
            height: finalBox.max.y - finalBox.min.y,
            farSlots: null,
            nearSlots: null,
            wheelCorners: null,
          };
          resolve(proto);
          void buildTrafficFarSlots(protoRoot)
            .then((built) => {
              proto.farSlots = built.farSlots;
              proto.nearSlots = built.nearSlots;
              proto.wheelCorners = built.wheelCorners;
            })
            .catch(() => {
              proto.farSlots = [];
              proto.nearSlots = [];
              proto.wheelCorners = [];
            });
        } catch {
          resolve(null);
        }
      },
      undefined,
      () => resolve(null)
    );
  });

  prototypeCache.set(modelId, promise);
  return promise;
}

/**
 * High-performance Real-Model Traffic Renderer.
 * Renders every AI traffic car using the exact user vehicles (GT Coupe, CS Coupe, V8 SUV)
 * with shared BufferGeometries, zero dynamic Three.js lights, zero JBeam shader overhead,
 * live ruby brake lights, blinking amber turn indicators, and crisp contact shadows.
 */
export class TrafficCarRenderer {
  private readonly parentScene: THREE.Scene;
  private readonly container = new THREE.Group();
  private readonly visuals = new Map<number, TrafficCarVisual>();
  private readonly prototypes = new Map<CarModelId, TrafficModelPrototype>();
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly sharedMats: Record<
    Exclude<TrafficMatTag, 'paint' | 'drl' | 'optic' | 'taillight' | 'signalL' | 'signalR'>,
    THREE.MeshStandardMaterial
  >;
  private readonly shadowGeo: THREE.PlaneGeometry;
  private readonly shadowMat: THREE.MeshBasicMaterial;
  private readonly proxyBodyGeo: THREE.BoxGeometry;
  private readonly proxyCabinGeo: THREE.BoxGeometry;
  private isNight = false;
  private disposed = false;

  constructor(scene: THREE.Scene, contactShadowTex: THREE.Texture) {
    this.parentScene = scene;
    this.container.name = 'SmartTrafficFleet';
    this.parentScene.add(this.container);

    // Shared lightweight PBR materials reused across EVERY traffic car (zero extra shader programs!)
    const glass = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#0c141d'),
      roughness: 0.08,
      metalness: 0.25,
      envMapIntensity: 1.85,
      side: THREE.DoubleSide,
    });
    const tire = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#13161a'),
      roughness: 0.84,
      metalness: 0.04,
      envMapIntensity: 0.35,
      side: THREE.DoubleSide,
    });
    const wheel = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#2a303a'),
      roughness: 0.28,
      metalness: 0.85,
      envMapIntensity: 1.25,
      side: THREE.DoubleSide,
    });
    const trimBlack = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#14171d'),
      roughness: 0.22,
      metalness: 0.35,
      envMapIntensity: 1.15,
      side: THREE.DoubleSide,
    });
    const carbon = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#1b1f26'),
      roughness: 0.26,
      metalness: 0.35,
      envMapIntensity: 1.15,
      side: THREE.DoubleSide,
    });
    const chrome = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#c6ced8'),
      roughness: 0.22,
      metalness: 0.88,
      envMapIntensity: 1.35,
      side: THREE.DoubleSide,
    });
    const lensClear = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#dce6f2'),
      roughness: 0.08,
      metalness: 0.15,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      envMapIntensity: 1.6,
    });
    const lensRed = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#42080d'),
      roughness: 0.14,
      metalness: 0.12,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
      envMapIntensity: 1.3,
    });
    const interior = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#14171c'),
      roughness: 0.86,
      metalness: 0.05,
      envMapIntensity: 0.25,
      side: THREE.DoubleSide,
    });

    this.sharedMats = {
      glass,
      tire,
      wheel,
      trimBlack,
      carbon,
      chrome,
      lensClear,
      lensRed,
      interior,
    };
    this.ownedMaterials.push(
      glass,
      tire,
      wheel,
      trimBlack,
      carbon,
      chrome,
      lensClear,
      lensRed,
      interior
    );

    this.shadowGeo = new THREE.PlaneGeometry(1, 1);
    this.shadowGeo.rotateX(-Math.PI / 2);
    this.shadowMat = new THREE.MeshBasicMaterial({
      map: contactShadowTex,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    this.proxyBodyGeo = new THREE.BoxGeometry(1, 1, 1);
    this.proxyCabinGeo = new THREE.BoxGeometry(1, 1, 1);
    this.ownedGeometries.push(this.shadowGeo, this.proxyBodyGeo, this.proxyCabinGeo);
    this.ownedMaterials.push(this.shadowMat);

    // Load the 3 traffic models SEQUENTIALLY with a yield between
    // each (2026-12-28): GLTF parsing is main-thread work, and three
    // parallel parses stacked into one multi-second freeze on map
    // entry. Cars show the proxy meanwhile and upgrade per model.
    const modelIds: CarModelId[] = ['bmw-m4-gltf', 'bmw-m4-f82', 'bmw-x7-m60i'];
    void (async () => {
      for (const id of modelIds) {
        const proto = await loadTrafficPrototype(id);
        if (this.disposed) return;
        if (proto) {
          this.prototypes.set(id, proto);
          this.upgradePendingVisuals(id, proto);
        }
        await new Promise((r) => setTimeout(r, 0));
      }
    })();
  }

  public setVisible(visible: boolean): void {
    this.container.visible = visible;
  }

  public setNightMode(isNight: boolean): void {
    this.isNight = isNight;
    this.shadowMat.opacity = isNight ? 0.55 : 0.72;
  }

  /**
   * @param viewX/viewZ camera (or player) anchor for distance LOD.
   * Omitted = every car detailed (tests, audits).
   * @param hideDistanceM fully-fogged range of the map (Highway
   * 520 m; Lago Infinity — exponential fog never fully closes, far
   * cars remain merged silhouettes across the lake).
   */
  public sync(
    agents: readonly TrafficAgent[],
    timeSec: number,
    viewX?: number,
    viewZ?: number,
    hideDistanceM = 520
  ): void {
    if (!this.container.visible) return;
    const blinkOn = Math.floor(timeSec * 4.2) % 2 === 0;
    const activeIds = new Set<number>();

    for (let i = 0; i < agents.length; i++) {
      const a = agents[i];
      activeIds.add(a.id);

      let vis = this.visuals.get(a.id);
      if (!vis) {
        vis = this.createVisual(a);
        this.visuals.set(a.id, vis);
      }

      // Position & realistic kinematic chassis roll/pitch
      vis.root.position.set(a.x, a.y, a.z);
      vis.root.rotation.y = a.yaw;
      vis.bodyTiltGroup.rotation.x = a.pitchRad;
      vis.bodyTiltGroup.rotation.z = a.rollRad;

      // Distance LOD / culling (2026-12-28, near-merge iteration 4):
      // merged body shell near/mid/far, detailed clone only for
      // crashed cars (deformation) or while shells still build.
      // Before iteration 4 every car inside 72 m was 158-251 draws.
      if (viewX !== undefined && viewZ !== undefined && vis.loadedRealModel) {
        const dist = Math.hypot(a.x - viewX, a.z - viewZ);
        const hasImpacts = a.impacts.length > 0;
        const tier = trafficBodyTier(dist, vis.bodyTier, hideDistanceM, hasImpacts);
        vis.bodyTier = tier;
        vis.lodTier =
          tier === 'near' ? 'near' : tier === 'hidden' ? 'hidden' : 'far';
        vis.root.visible = tier !== 'hidden';
        const proto = this.prototypes.get(vis.modelId);
        if (hasImpacts || tier === 'hidden') {
          vis.modelHolder.visible = hasImpacts;
          vis.farHolder.visible = false;
          vis.nearHolder.visible = false;
        } else if (tier === 'far') {
          if (proto?.farSlots && proto.farSlots.length > 0) {
            if (!vis.farBuilt) this.buildFarShell(vis, proto);
            const ft = trafficFarTier(dist, vis.farTier);
            if (ft !== vis.farTier) {
              vis.farTier = ft;
              for (const fm of vis.farMeshes) {
                fm.mesh.geometry = ft === 1 ? fm.slot.geoMid : fm.slot.geoFar;
              }
            }
            vis.modelHolder.visible = false;
            vis.nearHolder.visible = false;
            vis.farHolder.visible = true;
          } else {
            vis.modelHolder.visible = true;
            vis.nearHolder.visible = false;
            vis.farHolder.visible = false;
          }
        } else if (proto?.nearSlots && proto.nearSlots.length > 0) {
          if (!vis.nearBuilt) this.buildNearShell(vis, proto);
          if (vis.nearGeoTier !== tier) {
            vis.nearGeoTier = tier;
            for (const nm of vis.nearMeshes) {
              nm.mesh.geometry =
                tier === 'near' ? nm.slot.geoFull : nm.slot.geoMid;
            }
            for (const wp of vis.nearWheelPivots) {
              for (const wm of wp.meshes) {
                wm.mesh.geometry =
                  tier === 'near' ? wm.part.geoFull : wm.part.geoMid;
              }
            }
          }
          vis.modelHolder.visible = false;
          vis.farHolder.visible = false;
          vis.nearHolder.visible = true;
        } else {
          // Shells still building: detailed model, frustum-culled.
          vis.modelHolder.visible = true;
          vis.nearHolder.visible = false;
          vis.farHolder.visible = false;
        }
      } else {
        vis.root.visible = true;
        vis.modelHolder.visible = true;
        vis.farHolder.visible = false;
        vis.nearHolder.visible = false;
      }
      if (a.impacts.length > 0 && !vis.deformCullingDisabled) {
        // Deformation rewrites vertices in place; stale bounding
        // spheres would cull crushed panels (transparent-car bug).
        vis.deformCullingDisabled = true;
        for (const rec of vis.deformableMeshes) rec.mesh.frustumCulled = false;
      }

      // Wheels really roll and the front pair really steers (Hugo
      // 2026-12-27: "sa roue doit bouger" during a lane change).
      for (const w of vis.wheelPivots) {
        w.pivot.rotation.y = w.front ? a.steerAngleRad : 0;
        w.pivot.rotation.x = a.wheelSpinRad;
      }
      for (const w of vis.nearWheelPivots) {
        w.pivot.rotation.y = w.front ? a.steerAngleRad : 0;
        w.pivot.rotation.x = a.wheelSpinRad;
      }

      // Live vivid ruby-red brake & running taillights (independent L/R so smashed corner goes dark!)
      const baseTail = this.isNight ? 1.85 : 0.35;
      const brakeBoost = a.brakeIntensity * (this.isNight ? 5.6 : 4.2);
      const tlIntensity = baseTail + brakeBoost;
      // G82 model has no rear signal optic: its taillight blade switchbacks
      // amber on the signaling side (inside the model lamp, no rectangle).
      const rearSwitchback = a.modelId === 'bmw-m4-gltf';
      const applyTail = (
        mat: THREE.MeshStandardMaterial,
        signalOn: boolean,
        broken: boolean
      ) => {
        if (rearSwitchback && signalOn && !broken) {
          mat.emissive.set('#ff8c00');
          mat.emissiveIntensity = 6.2;
        } else {
          mat.emissive.set('#ff141c');
          mat.emissiveIntensity = broken ? 0.02 : tlIntensity;
        }
      };

      // Indicators are the MODEL's own optics only (no external rectangle
      // blades — Hugo 2026-12-27). Dedicated signal optics blink amber;
      // models without a front signal optic switchback inside the headlight
      // (X7 DRL bars, G82 projector), exactly like the player cars.
      const leftOn = (a.signalLeft || a.hazardsOn) && blinkOn;
      const rightOn = (a.signalRight || a.hazardsOn) && blinkOn;
      vis.signalLMat.emissiveIntensity = leftOn ? 6.2 : 0.04;
      vis.signalRMat.emissiveIntensity = rightOn ? 6.2 : 0.04;
      applyTail(vis.taillightLMat, leftOn, a.brokenTaillightL);
      applyTail(vis.taillightRMat, rightOn, a.brokenTaillightR);
      const switchback = TRAFFIC_SWITCHBACK[a.modelId];
      const drlIntensity = this.isNight ? 4.4 : 1.6;
      const opticIntensity = this.isNight ? 5.2 : 1.15;
      const applyFront = (
        drlMat: THREE.MeshStandardMaterial,
        opticMat: THREE.MeshStandardMaterial,
        signalOn: boolean,
        broken: boolean
      ) => {
        const alive = broken ? 0.02 : 1;
        if (switchback === 'drl' && signalOn) {
          drlMat.emissive.set('#ff8c00');
          drlMat.emissiveIntensity = 6.2 * alive;
        } else {
          drlMat.emissive.set('#eef5ff');
          drlMat.emissiveIntensity = drlIntensity * alive;
        }
        if (switchback === 'optic' && signalOn) {
          opticMat.emissive.set('#ff8c00');
          opticMat.emissiveIntensity = 6.2 * alive;
        } else {
          opticMat.emissive.set('#eef5ff');
          opticMat.emissiveIntensity = opticIntensity * alive;
        }
      };
      applyFront(vis.drlLMat, vis.opticLMat, leftOn, a.brokenHeadlightL);
      applyFront(vis.drlRMat, vis.opticRMat, rightOn, a.brokenHeadlightR);

      // On-demand progressive 3D crash deformation (0 CPU cost on undamaged traffic!)
      if (a.impacts.length > 0) {
        let sig = '';
        for (let m = 0; m < a.impacts.length; m++) {
          const imp = a.impacts[m];
          sig += `${imp.severity.toFixed(2)}:${Math.round(imp.progress * 4)}|`;
        }
        if (sig !== vis.lastDeformSig) {
          vis.lastDeformSig = sig;
          this.applyProgressiveDeformation(vis, a);
        }
      } else if (vis.hasDeformedClones) {
        this.restorePristineGeometry(vis);
      }
    }

    // Remove visuals for any agents no longer present
    for (const [id, vis] of this.visuals) {
      if (!activeIds.has(id)) {
        this.removeVisual(id, vis);
      }
    }
  }

  /**
   * Lazily clones ONLY the struck traffic car's impacted exterior panels (bounding-box culled!)
   * and applies progressive localized 3D plastic crumpling (bumper/door cave-in, hood/trunk
   * V-buckle, fender flare, stamped steel crease waves, and smooth recomputed normals).
   * Zero cost on undamaged cars and <1 ms on struck cars!
   */
  private applyProgressiveDeformation(vis: TrafficCarVisual, agent: TrafficAgent): void {
    const impacts = agent.impacts;
    if (impacts.length === 0 || vis.deformableMeshes.length === 0) return;

    // Slightly dull/scuff clearcoat roughness on heavily damaged cars
    vis.paintMat.roughness = 0.16 + Math.min(0.24, agent.damageLevel * 0.24);

    let holderInv: THREE.Matrix4 | null = null;
    const halfL = agent.length * 0.5;
    const impCount = impacts.length;

    for (let i = 0; i < vis.deformableMeshes.length; i++) {
      const rec = vis.deformableMeshes[i];

      if (!rec.matricesReady) {
        if (!holderInv) {
          vis.modelHolder.updateMatrixWorld(true);
          holderInv = new THREE.Matrix4().copy(vis.modelHolder.matrixWorld).invert();
        }
        rec.localToCar.multiplyMatrices(holderInv, rec.mesh.matrixWorld);
        rec.carToLocal.copy(rec.localToCar).invert();
        if (!rec.origGeo.boundingBox) {
          rec.origGeo.computeBoundingBox();
        }
        if (rec.origGeo.boundingBox) {
          rec.carBox.copy(rec.origGeo.boundingBox).applyMatrix4(rec.localToCar);
        }
        rec.matricesReady = true;
      }

      // Fast AABB rejection: skip panels completely outside every active impact sphere!
      let hitsMesh = false;
      for (let k = 0; k < impCount; k++) {
        const imp = impacts[k];
        const effSev = imp.severity * imp.progress;
        if (effSev <= 0.01) continue;
        const radius = 1.15 + effSev * 0.50;
        const b = rec.carBox;
        if (
          imp.localX + radius >= b.min.x &&
          imp.localX - radius <= b.max.x &&
          imp.localZ + radius >= b.min.z &&
          imp.localZ - radius <= b.max.z
        ) {
          hitsMesh = true;
          break;
        }
      }
      if (!hitsMesh) continue;

      if (!rec.clonedGeo) {
        const cloned = rec.origGeo.clone();
        const posAttr = cloned.getAttribute('position') as THREE.BufferAttribute | undefined;
        if (posAttr) {
          rec.restPos = new Float32Array(posAttr.array as Float32Array);
          rec.clonedGeo = cloned;
          rec.mesh.geometry = cloned;
          vis.hasDeformedClones = true;
        } else {
          cloned.dispose();
          continue;
        }
      }
      if (!rec.clonedGeo || !rec.restPos) continue;
      const posAttr = rec.clonedGeo.getAttribute('position') as THREE.BufferAttribute;
      const dst = posAttr.array as Float32Array;
      const src = rec.restPos;
      const vCount = posAttr.count;

      const m = rec.localToCar.elements;
      const m0 = m[0], m1 = m[1], m2 = m[2];
      const m4 = m[4], m5 = m[5], m6 = m[6];
      const m8 = m[8], m9 = m[9], m10 = m[10];
      const m12 = m[12], m13 = m[13], m14 = m[14];

      const inv = rec.carToLocal.elements;
      const i0 = inv[0], i1 = inv[1], i2 = inv[2];
      const i4 = inv[4], i5 = inv[5], i6 = inv[6];
      const i8 = inv[8], i9 = inv[9], i10 = inv[10];
      const i12 = inv[12], i13 = inv[13], i14 = inv[14];

      let anyMoved = false;

      for (let v = 0; v < vCount; v++) {
        const v3 = v * 3;
        const lx = src[v3];
        const ly = src[v3 + 1];
        const lz = src[v3 + 2];

        // Transform vertex to car-local coordinates (+X left, +Y up, +Z front)
        const cx0 = m0 * lx + m4 * ly + m8 * lz + m12;
        const cy0 = m1 * lx + m5 * ly + m9 * lz + m13;
        const cz0 = m2 * lx + m6 * ly + m10 * lz + m14;

        let dxTotal = 0;
        let dyTotal = 0;
        let dzTotal = 0;

        for (let k = 0; k < impCount; k++) {
          const imp = impacts[k];
          const effSev = imp.severity * imp.progress;
          if (effSev <= 0.01) continue;

          const rx = cx0 - imp.localX;
          const ry = (cy0 - imp.localY) * 0.72;
          const rz = cz0 - imp.localZ;
          const radius = 1.12 + effSev * 0.48;
          const dSq = rx * rx + ry * ry + rz * rz;
          const rSq = radius * radius;
          if (dSq >= rSq) continue;

          const t = 1 - Math.sqrt(dSq) / radius;
          const w = t * t * (3 - 2 * t); // smooth C1 cubic falloff

          // Primary inward structural crush along collision impulse axis
          const crushDepth = (0.42 + effSev * 0.24) * effSev * w;
          dxTotal += imp.dirX * crushDepth;
          dzTotal += imp.dirZ * crushDepth;

          // Multi-scale stamped automotive sheet-metal crease wrinkles
          const crease =
            Math.sin(cx0 * 7.4 + cz0 * 8.2 + k * 1.7) * 0.55 +
            Math.cos(cx0 * 11.5 - cy0 * 8.4 + cz0 * 6.3) * 0.45;
          const creaseAmp = 0.048 * effSev * w;
          dxTotal += imp.dirX * crease * creaseAmp + Math.sign(cx0 || 1) * crease * creaseAmp * 0.45;
          dyTotal += crease * creaseAmp * 0.65;
          dzTotal += imp.dirZ * crease * creaseAmp;

          // Authentic upward hood V-buckle on front impacts
          if (cz0 > 0.45 && cy0 > 0.52 && imp.localZ > 0.25) {
            const hoodBell = Math.sin(Math.min(1, Math.max(0, (cz0 - 0.45) / (halfL - 0.45))) * Math.PI);
            dyTotal += hoodBell * 0.21 * effSev * w;
          }

          // Authentic trunk lid pop & upward crumple on rear-end impacts
          if (cz0 < -0.9 && cy0 > 0.55 && imp.localZ < -0.25) {
            const trunkBell = Math.sin(Math.min(1, Math.max(0, (-cz0 - 0.9) / (halfL - 0.9))) * Math.PI);
            dyTotal += trunkBell * 0.19 * effSev * w;
          }

          // Outward wheel-arch / fender flare when front or rear end crushes inward
          if (Math.abs(cx0) > 0.62 && Math.abs(imp.dirZ) > 0.45) {
            dxTotal += Math.sign(cx0) * 0.11 * effSev * w;
          }
        }

        if (dxTotal !== 0 || dyTotal !== 0 || dzTotal !== 0) {
          anyMoved = true;
          // Clamp total deformation so panels stay cohesive (no explosive vertex spikes!)
          const cx = cx0 + Math.max(-0.68, Math.min(0.68, dxTotal));
          const cy = Math.max(0.05, cy0 + Math.max(-0.32, Math.min(0.42, dyTotal)));
          const cz = cz0 + Math.max(-0.82, Math.min(0.82, dzTotal));

          dst[v3] = i0 * cx + i4 * cy + i8 * cz + i12;
          dst[v3 + 1] = i1 * cx + i5 * cy + i9 * cz + i13;
          dst[v3 + 2] = i2 * cx + i6 * cy + i10 * cz + i14;
        } else {
          dst[v3] = lx;
          dst[v3 + 1] = ly;
          dst[v3 + 2] = lz;
        }
      }

      if (anyMoved) {
        posAttr.needsUpdate = true;
        rec.clonedGeo.computeVertexNormals();
        rec.clonedGeo.computeBoundingSphere();
      }
    }
  }

  private restorePristineGeometry(vis: TrafficCarVisual): void {
    for (let i = 0; i < vis.deformableMeshes.length; i++) {
      const rec = vis.deformableMeshes[i];
      if (rec.clonedGeo) {
        rec.mesh.geometry = rec.origGeo;
        rec.clonedGeo.dispose();
        rec.clonedGeo = null;
        rec.restPos = null;
      }
    }
    vis.hasDeformedClones = false;
    vis.lastDeformSig = '';
    vis.paintMat.roughness = 0.16;
  }

  private createVisual(agent: TrafficAgent): TrafficCarVisual {
    const root = new THREE.Group();
    root.name = `TrafficCar_${agent.id}_${agent.modelId}`;

    const bodyTiltGroup = new THREE.Group();
    root.add(bodyTiltGroup);

    const modelHolder = new THREE.Group();
    bodyTiltGroup.add(modelHolder);

    const farHolder = new THREE.Group();
    farHolder.visible = false;
    farHolder.matrixAutoUpdate = false;
    bodyTiltGroup.add(farHolder);

    const nearHolder = new THREE.Group();
    nearHolder.visible = false;
    nearHolder.matrixAutoUpdate = false;
    bodyTiltGroup.add(nearHolder);
    modelHolder.matrixAutoUpdate = false;

    // Ground contact shadow disc
    const shadowMesh = new THREE.Mesh(this.shadowGeo, this.shadowMat);
    shadowMesh.scale.set(agent.width * 1.48, 1, agent.length * 1.24);
    shadowMesh.position.y = 0.022;
    shadowMesh.renderOrder = 1;
    root.add(shadowMesh);

    const paintMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(agent.paintHex),
      metalness: 0.12,
      roughness: 0.16,
      envMapIntensity: 1.05,
      // Crushed panels show their inner surface: a FrontSide shell reads
      // as transparent/hollow once the deformation caves it in.
      side: THREE.DoubleSide,
    });
    const makeFrontMat = () =>
      new THREE.MeshStandardMaterial({
        color: new THREE.Color('#f4f8ff'),
        emissive: new THREE.Color('#eef5ff'),
        emissiveIntensity: this.isNight ? 4.4 : 1.15,
        roughness: 0.15,
        metalness: 0.1,
      });
    const drlLMat = makeFrontMat();
    const drlRMat = makeFrontMat();
    const opticLMat = makeFrontMat();
    const opticRMat = makeFrontMat();
    const taillightLMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#4d080c'),
      emissive: new THREE.Color('#ff141c'),
      emissiveIntensity: this.isNight ? 1.85 : 0.35,
      roughness: 0.18,
      metalness: 0.1,
    });
    const taillightRMat = taillightLMat.clone();
    const signalLMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#5a3204'),
      emissive: new THREE.Color('#ff8c00'),
      emissiveIntensity: 0.04,
      roughness: 0.2,
      metalness: 0.1,
    });
    const signalRMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#5a3204'),
      emissive: new THREE.Color('#ff8c00'),
      emissiveIntensity: 0.04,
      roughness: 0.2,
      metalness: 0.1,
    });

    this.ownedMaterials.push(
      paintMat,
      drlLMat,
      drlRMat,
      opticLMat,
      opticRMat,
      taillightLMat,
      taillightRMat,
      signalLMat,
      signalRMat
    );

    const visual: TrafficCarVisual = {
      agentId: agent.id,
      modelId: agent.modelId,
      root,
      bodyTiltGroup,
      modelHolder,
      shadowMesh,
      paintMat,
      drlLMat,
      drlRMat,
      opticLMat,
      opticRMat,
      wheelPivots: [],
      opticCounts: { signalL: 0, signalR: 0, drl: 0, optic: 0 },
      taillightLMat,
      taillightRMat,
      signalLMat,
      signalRMat,
      loadedRealModel: false,
      farHolder,
      farMeshes: [],
      farBuilt: false,
      nearHolder,
      nearMeshes: [],
      nearWheelPivots: [],
      nearBuilt: false,
      nearGeoTier: null,
      bodyTier: 'near',
      lodTier: 'near',
      farTier: 1,
      deformCullingDisabled: false,
      deformableMeshes: [],
      lastDeformSig: '',
      hasDeformedClones: false,
    };

    const proto = this.prototypes.get(agent.modelId);
    if (proto) {
      this.attachRealModel(visual, proto);
    } else {
      this.attachProxyModel(visual, agent);
    }

    this.container.add(root);
    return visual;
  }

  private materialForSlot(
    visual: TrafficCarVisual,
    tag: TrafficMatTag,
    side: 'L' | 'R'
  ): THREE.Material {
    switch (tag) {
      case 'paint':
        return visual.paintMat;
      case 'drl':
        return side === 'L' ? visual.drlLMat : visual.drlRMat;
      case 'optic':
        return side === 'L' ? visual.opticLMat : visual.opticRMat;
      case 'taillight':
        return side === 'L' ? visual.taillightLMat : visual.taillightRMat;
      case 'signalL':
        return visual.signalLMat;
      case 'signalR':
        return visual.signalRMat;
      default:
        return this.sharedMats[tag];
    }
  }

  /** Near/mid shell (iteration 4): merged body slots (full tris
   * near, ~16% mid) + merged wheel corners on steering/rolling
   * pivots. ~23 draws vs 158-251 for the detailed clone, same
   * materials so paint/brake/indicator state is identical. */
  private buildNearShell(
    visual: TrafficCarVisual,
    proto: TrafficModelPrototype
  ): void {
    visual.nearHolder.clear();
    visual.nearMeshes = [];
    visual.nearWheelPivots = [];
    visual.nearGeoTier = null;
    for (const slot of proto.nearSlots ?? []) {
      const mesh = new THREE.Mesh(
        slot.geoFull,
        this.materialForSlot(visual, slot.tag, slot.side)
      );
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.matrixAutoUpdate = false;
      visual.nearHolder.add(mesh);
      visual.nearMeshes.push({ mesh, slot });
    }
    for (const corner of proto.wheelCorners ?? []) {
      const pivot = new THREE.Group();
      pivot.name = `TrafficNearWheelPivot_${corner.key}`;
      pivot.rotation.order = 'YXZ';
      pivot.position.copy(corner.center);
      const meshes: TrafficCarVisual['nearWheelPivots'][number]['meshes'] = [];
      for (const part of corner.parts) {
        const mesh = new THREE.Mesh(
          part.geoFull,
          this.materialForSlot(visual, part.tag, 'L')
        );
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.matrixAutoUpdate = false;
        pivot.add(mesh);
        meshes.push({ mesh, part });
      }
      visual.nearHolder.add(pivot);
      visual.nearWheelPivots.push({ pivot, front: corner.front, meshes });
    }
    visual.nearBuilt = true;
  }

  /** One merged mesh per material slot, sharing the car's own
   * paint/lamp materials so colour, brake and indicator state are
   * identical to the detailed tier. Geometries are shared across
   * every car of the model (built once per prototype). */
  private buildFarShell(
    visual: TrafficCarVisual,
    proto: TrafficModelPrototype
  ): void {
    visual.farHolder.clear();
    visual.farMeshes = [];
    for (const slot of proto.farSlots ?? []) {
      const mesh = new THREE.Mesh(
        visual.farTier === 1 ? slot.geoMid : slot.geoFar,
        this.materialForSlot(visual, slot.tag, slot.side)
      );
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.matrixAutoUpdate = false;
      visual.farHolder.add(mesh);
      visual.farMeshes.push({ mesh, slot });
    }
    visual.farBuilt = true;
  }

  private attachProxyModel(visual: TrafficCarVisual, agent: TrafficAgent): void {
    const isSuv = agent.modelId === 'bmw-x7-m60i';
    const bodyH = isSuv ? 0.92 : 0.68;
    const body = new THREE.Mesh(this.proxyBodyGeo, visual.paintMat);
    body.scale.set(agent.width * 0.94, bodyH, agent.length * 0.96);
    body.position.y = 0.28 + bodyH * 0.5;
    visual.modelHolder.add(body);

    const cabinH = isSuv ? 0.62 : 0.44;
    const cabin = new THREE.Mesh(this.proxyCabinGeo, this.sharedMats.glass);
    cabin.scale.set(agent.width * 0.80, cabinH, agent.length * (isSuv ? 0.62 : 0.48));
    cabin.position.set(0, 0.28 + bodyH + cabinH * 0.44, isSuv ? -0.25 : -0.18);
    visual.modelHolder.add(cabin);

    // Loading placeholder only: NO lamp rectangles — indicators appear with
    // the real model's own optics (never an external box, Hugo 2026-12-27).
  }

  private attachRealModel(visual: TrafficCarVisual, proto: TrafficModelPrototype): void {
    // Clean up any temporary deformed clones before swapping in real model
    this.restorePristineGeometry(visual);
    visual.deformableMeshes.length = 0;
    visual.modelHolder.clear();
    visual.farHolder.clear();
    visual.farMeshes = [];
    visual.farBuilt = false;
    visual.nearHolder.clear();
    visual.nearMeshes = [];
    visual.nearWheelPivots = [];
    visual.nearBuilt = false;
    visual.nearGeoTier = null;
    visual.bodyTier = 'near';
    visual.deformCullingDisabled = false;

    // Clone scene graph while SHARING all BufferGeometries across instances!
    const clone = proto.root.clone(true);
    visual.opticCounts = { signalL: 0, signalR: 0, drl: 0, optic: 0 };
    const wheelMeshes: Array<{ mesh: THREE.Mesh; tag: TrafficMatTag }> = [];
    clone.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const tag = (obj.userData.trafficMatTag as TrafficMatTag | undefined) ?? 'interior';
      const side = (obj.userData.trafficSide as 'L' | 'R' | undefined) ?? 'L';
      switch (tag) {
        case 'paint':
          obj.material = visual.paintMat;
          break;
        case 'drl':
          obj.material = side === 'L' ? visual.drlLMat : visual.drlRMat;
          visual.opticCounts.drl++;
          break;
        case 'optic':
          obj.material = side === 'L' ? visual.opticLMat : visual.opticRMat;
          visual.opticCounts.optic++;
          break;
        case 'taillight':
          obj.material = side === 'L' ? visual.taillightLMat : visual.taillightRMat;
          break;
        case 'signalL':
          obj.material = visual.signalLMat;
          visual.opticCounts.signalL++;
          break;
        case 'signalR':
          obj.material = visual.signalRMat;
          visual.opticCounts.signalR++;
          break;
        default:
          obj.material = this.sharedMats[tag];
          break;
      }
      obj.castShadow = false;
      obj.receiveShadow = false;
      // Frustum culling ON (2026-12-28): it was off for every traffic
      // mesh, so all 10-12 cars drew in full behind the camera too
      // (~2100 wasted draws on Lago). Geometry bounding spheres are
      // correct for the pristine model; sync() disables culling for
      // a car once crash deformation rewrites its vertices.
      obj.frustumCulled = true;

      if (tag === 'tire' || tag === 'wheel') wheelMeshes.push({ mesh: obj, tag });
      // Register exterior body/glass/trim/lamp meshes (skip tires & alloy wheels) for on-demand 3D crash deformation!
      if (tag !== 'tire' && tag !== 'wheel' && obj.geometry instanceof THREE.BufferGeometry) {
        visual.deformableMeshes.push({
          mesh: obj,
          origGeo: obj.geometry,
          clonedGeo: null,
          restPos: null,
          localToCar: new THREE.Matrix4(),
          carToLocal: new THREE.Matrix4(),
          carBox: new THREE.Box3(),
          matricesReady: false,
        });
      }
    });

    // NO external indicator rectangles: the model's own signal optics +
    // headlight switchback above are the only indicators (Hugo 2026-12-27).

    // Wheel pivots per corner so traffic wheels roll and front wheels
    // visibly steer during lane changes. Meshes keep their world transform.
    visual.wheelPivots = [];
    clone.updateMatrixWorld(true);
    const corners = new Map<string, { meshes: THREE.Mesh[]; center: THREE.Vector3; n: number }>();
    const tmpBox = new THREE.Box3();
    const tmpCenter = new THREE.Vector3();
    for (const { mesh, tag } of wheelMeshes) {
      tmpBox.setFromObject(mesh);
      if (tmpBox.isEmpty()) continue;
      tmpBox.getCenter(tmpCenter);
      const key = `${tmpCenter.x >= 0 ? 'L' : 'R'}${tmpCenter.z >= 0 ? 'F' : 'R'}`;
      let corner = corners.get(key);
      if (!corner) {
        corner = { meshes: [], center: new THREE.Vector3(), n: 0 };
        corners.set(key, corner);
      }
      corner.meshes.push(mesh);
      // Pivot centre from the tyre only (rim/disc/caliper centres are offset).
      if (tag === 'tire') {
        corner.center.add(tmpCenter);
        corner.n++;
      }
    }
    for (const [key, corner] of corners) {
      if (corner.n === 0) continue;
      corner.center.divideScalar(corner.n);
      const pivot = new THREE.Group();
      pivot.name = `TrafficWheelPivot_${key}`;
      pivot.rotation.order = 'YXZ'; // steer (Y) then roll (X)
      pivot.position.copy(corner.center);
      clone.add(pivot);
      clone.updateMatrixWorld(true);
      for (const mesh of corner.meshes) {
        pivot.attach(mesh);
        mesh.matrixAutoUpdate = true;
      }
      visual.wheelPivots.push({ pivot, front: key.endsWith('F') });
    }


    // Freeze static clone transforms (iteration 4): only wheel
    // pivots move inside the detailed clone; everything else is
    // baked. With the scene root frozen, hidden detailed clones
    // (near/mid/far cars) cost a traversal check, not matrix math.
    const freezeClone = (obj: THREE.Object3D) => {
      if (obj.name.startsWith('TrafficWheelPivot_')) return;
      obj.matrixAutoUpdate = false;
      obj.updateMatrix();
      for (const child of obj.children) freezeClone(child);
    };
    clone.updateMatrixWorld(true);
    freezeClone(clone);

    visual.modelHolder.add(clone);
    visual.loadedRealModel = true;
    visual.lastDeformSig = '';
  }

  private upgradePendingVisuals(modelId: CarModelId, proto: TrafficModelPrototype): void {
    for (const vis of this.visuals.values()) {
      if (vis.modelId === modelId && !vis.loadedRealModel) {
        this.attachRealModel(vis, proto);
      }
    }
  }

  private removeVisual(id: number, vis: TrafficCarVisual): void {
    this.restorePristineGeometry(vis);
    this.container.remove(vis.root);
    vis.paintMat.dispose();
    vis.drlLMat.dispose();
    vis.drlRMat.dispose();
    vis.opticLMat.dispose();
    vis.opticRMat.dispose();
    vis.taillightLMat.dispose();
    vis.taillightRMat.dispose();
    vis.signalLMat.dispose();
    vis.signalRMat.dispose();
    this.visuals.delete(id);
  }

  /** Verification audit: model-optic indicators, wheel pivots, opacity. */
  public getAudit(): Array<{
    agentId: number;
    modelId: CarModelId;
    loadedRealModel: boolean;
    switchback: 'drl' | 'optic' | null;
    signalL: number;
    signalR: number;
    drl: number;
    optic: number;
    wheelPivots: number;
    frontWheelPivots: number;
    paintTransparent: boolean;
    paintOpacity: number;
  }> {
    return [...this.visuals.values()].map((vis) => ({
      agentId: vis.agentId,
      modelId: vis.modelId,
      loadedRealModel: vis.loadedRealModel,
      switchback: TRAFFIC_SWITCHBACK[vis.modelId],
      signalL: vis.opticCounts.signalL,
      signalR: vis.opticCounts.signalR,
      drl: vis.opticCounts.drl,
      optic: vis.opticCounts.optic,
      wheelPivots: vis.wheelPivots.length,
      frontWheelPivots: vis.wheelPivots.filter((w) => w.front).length,
      paintTransparent: vis.paintMat.transparent,
      paintOpacity: vis.paintMat.opacity,
    }));
  }

  public dispose(): void {
    this.disposed = true;
    this.parentScene.remove(this.container);
    for (const vis of this.visuals.values()) {
      this.restorePristineGeometry(vis);
      vis.paintMat.dispose();
      vis.drlLMat.dispose();
      vis.drlRMat.dispose();
      vis.opticLMat.dispose();
      vis.opticRMat.dispose();
      vis.taillightLMat.dispose();
      vis.taillightRMat.dispose();
      vis.signalLMat.dispose();
      vis.signalRMat.dispose();
    }
    this.visuals.clear();
    for (const m of this.ownedMaterials) {
      m.dispose();
    }
    for (const g of this.ownedGeometries) {
      g.dispose();
    }
  }
}
