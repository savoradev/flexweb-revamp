import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { fetchBinaryAsset, loadBinaryTexture } from './b64Asset';
import { trafficBodyTier, TrafficBodyTier } from './perfCulling';
import { TrafficAgent } from './trafficAI';

/**
 * Generic-only traffic renderer (Hugo, 2026-12-31: "generic cars
 * traffic only"). The fleet no longer clones the detailed player cars
 * (158-251 draws / 426-466k tris each before the merged-shell tiers,
 * ~23 draws merged near). Every traffic car is now one of the two
 * generic models Hugo supplied, prepared offline by
 * tools/prepare_traffic_generic.py into
 * public/models/traffic_generic/ (near/mid/far GLB per model, each
 * file < 3.4 MB, plus a neutralised WebP atlas for generic_car):
 *
 *   generic-car    100,768 source tris -> 61,392 near / 39,805 mid /
 *                  18,938 far, 15 draws near (14 slots + contact
 *                  shadow), 12 far. Textured atlas, red paint
 *                  neutralised to grey so the paint material tint
 *                  repaints the body any colour. Dedicated orange
 *                  signal optics front AND rear in the model.
 *   generic-sedan  129,862 source tris -> 54,702 near / 32,763 mid /
 *                  15,970 far, 16 draws near, 13 far. Untextured,
 *                  paint slot repainted by material colour. Dedicated
 *                  orange front signal optic; no rear orange optic in
 *                  the model, so the rear taillight switchbacks amber
 *                  on the signalling side (inside the model lamp).
 *
 * Both source models had all four wheels fused into one mesh
 * (50,876 / 88,136 tris); the preparation split them per corner by
 * quadrant (dropping the fused axle/inner hardware) so the wheels
 * really roll and the front pair really steers, exactly like before.
 * Indicators/brake lights are the models' own optics only — zero
 * external rectangles. trafficAI.ts is unchanged: agents still carry
 * their spec modelId/length/width/paint, the renderer maps each
 * agent deterministically onto one of the two generic models and
 * scales it to the agent length. Crash deformation, broken lamps,
 * hazards, night mode, distance LOD tiers and the loading proxy all
 * behave as before. Paint is opaque (collision reads solid).
 */

export type TrafficGenericModelId = 'generic-car' | 'generic-sedan';
export type TrafficTier = 'near' | 'mid' | 'far';

export interface TrafficGenericModel {
  id: TrafficGenericModelId;
  /** Canonical model length (m) the GLBs are baked at. */
  lengthM: number;
  /** Canonical model width incl. mirrors (m), for reference/audit. */
  widthM: number;
  tiers: Record<TrafficTier, string>;
  /** Neutralised atlas (WebP), sampled by trim/wheel. */
  atlasUrl: string | null;
  /** Shadow-lifted variant sampled by the repainted paint slot. */
  paintAtlasUrl: string | null;
}

export const TRAFFIC_GENERIC_MODELS: readonly TrafficGenericModel[] = [
  {
    id: 'generic-car',
    lengthM: 4.509,
    widthM: 2.179,
    tiers: {
      near: '/models/traffic_generic/generic_car_near.glb',
      mid: '/models/traffic_generic/generic_car_mid.glb',
      far: '/models/traffic_generic/generic_car_far.glb',
    },
    atlasUrl: '/models/traffic_generic/generic_car_atlas.webp',
    paintAtlasUrl: '/models/traffic_generic/generic_car_paint.webp',
  },
  {
    id: 'generic-sedan',
    lengthM: 4.539,
    widthM: 2.1,
    tiers: {
      near: '/models/traffic_generic/generic_sedan_near.glb',
      mid: '/models/traffic_generic/generic_sedan_mid.glb',
      far: '/models/traffic_generic/generic_sedan_far.glb',
    },
    atlasUrl: null,
    paintAtlasUrl: null,
  },
] as const;

/** Rear indicator behaviour per generic model: generic-car has a
 * dedicated rear orange optic in the model; generic-sedan has none,
 * so its taillight optic switchbacks amber while signalling. Front
 * indicators are dedicated model optics on both. */
export const TRAFFIC_SWITCHBACK: Record<
  TrafficGenericModelId,
  'taillight' | null
> = {
  'generic-car': null,
  'generic-sedan': 'taillight',
};

/**
 * Deterministic agent -> generic model mapping. trafficAI keeps its
 * three vehicle specs (lengths/widths/speeds unchanged); the visual
 * model is picked from the agent id + spec so the fleet mixes both
 * generic cars roughly 50/50 and a given agent never swaps model
 * mid-life. A recycled agent (new spec/paint) is re-mapped by sync().
 */
export function genericModelForAgent(
  agent: Pick<TrafficAgent, 'id' | 'modelId'>
): TrafficGenericModelId {
  // Math.imul keeps 32-bit precision (plain * loses the low bits and
  // mapped nearly every agent onto generic-car — caught in capture).
  let h = Math.imul(agent.id + 1, 2654435761);
  for (let i = 0; i < agent.modelId.length; i++) {
    h = Math.imul(h ^ agent.modelId.charCodeAt(i), 16777619);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 2246822519);
  h ^= h >>> 13;
  return (h >>> 0) % 2 === 0 ? 'generic-car' : 'generic-sedan';
}

export type TrafficSlot =
  | 'paint'
  | 'glass'
  | 'trim'
  | 'metal'
  | 'lens'
  | 'wheel'
  | 'opticL'
  | 'opticR'
  | 'signalL'
  | 'signalR'
  | 'taillightL'
  | 'taillightR';

const TRAFFIC_SLOTS: readonly TrafficSlot[] = [
  'paint', 'glass', 'trim', 'metal', 'lens', 'wheel',
  'opticL', 'opticR', 'signalL', 'signalR', 'taillightL', 'taillightR',
];

/** Slot of a prepared GLB mesh, from its baked material/mesh name
 * (tools/prepare_traffic_generic.py names both after the slot;
 * wheel_FL/FR/RL/RR corner meshes share the 'wheel' material). */
export function classifyTrafficSlot(
  materialName: string,
  meshName: string
): TrafficSlot | null {
  if (meshName.startsWith('wheel_')) return 'wheel';
  return (TRAFFIC_SLOTS as readonly string[]).includes(materialName)
    ? (materialName as TrafficSlot)
    : null;
}

interface TrafficSlotGeo {
  slot: TrafficSlot;
  /** Wheel corner key ('FL'|'FR'|'RL'|'RR') or null for body slots. */
  corner: string | null;
  geo: THREE.BufferGeometry;
  /** Wheel pivot centre in model space (near/mid tiers). */
  centre: THREE.Vector3 | null;
  tris: number;
}

interface TrafficTierProto {
  slots: TrafficSlotGeo[];
  tris: number;
  draws: number;
}

interface TrafficModelProto {
  def: TrafficGenericModel;
  tiers: Partial<Record<TrafficTier, TrafficTierProto>>;
  atlas: THREE.Texture | null;
  paintAtlas: THREE.Texture | null;
  shared: {
    glass: THREE.MeshStandardMaterial;
    trim: THREE.MeshStandardMaterial;
    metal: THREE.MeshStandardMaterial;
    lens: THREE.MeshStandardMaterial;
    wheel: THREE.MeshStandardMaterial;
  };
}

interface DeformableSlot {
  mesh: THREE.Mesh;
  origGeo: THREE.BufferGeometry;
  clonedGeo: THREE.BufferGeometry | null;
  restPos: Float32Array | null;
}

interface TrafficCarVisual {
  agentId: number;
  /** Agent spec id from trafficAI (unchanged), for audit/debug. */
  sourceModelId: TrafficAgent['modelId'];
  modelId: TrafficGenericModelId;
  paintHex: string;
  root: THREE.Group;
  bodyTiltGroup: THREE.Group;
  holder: THREE.Group;
  scale: number;
  shadowMesh: THREE.Mesh;
  proxyHolder: THREE.Group;
  tierHolders: Record<TrafficTier, THREE.Group>;
  tierBuilt: Record<TrafficTier, boolean>;
  wheelPivots: Array<{ pivot: THREE.Group; front: boolean; tier: TrafficTier }>;
  paintMat: THREE.MeshStandardMaterial;
  opticLMat: THREE.MeshStandardMaterial;
  opticRMat: THREE.MeshStandardMaterial;
  taillightLMat: THREE.MeshStandardMaterial;
  taillightRMat: THREE.MeshStandardMaterial;
  signalLMat: THREE.MeshStandardMaterial;
  signalRMat: THREE.MeshStandardMaterial;
  opticCounts: { signalL: number; signalR: number; drl: number; optic: number };
  loadedRealModel: boolean;
  bodyTier: TrafficBodyTier;
  deformable: DeformableSlot[];
  lastDeformSig: string;
  hasDeformedClones: boolean;
  deformCullingDisabled: boolean;
}

export class TrafficCarRenderer {
  private readonly parentScene: THREE.Scene;
  private readonly container = new THREE.Group();
  private readonly visuals = new Map<number, TrafficCarVisual>();
  private readonly protos = new Map<TrafficGenericModelId, TrafficModelProto>();
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedTextures: THREE.Texture[] = [];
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

    this.shadowGeo = new THREE.PlaneGeometry(1, 1);
    this.shadowGeo.rotateX(-Math.PI / 2);
    this.shadowMat = new THREE.MeshBasicMaterial({
      map: contactShadowTex,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this.proxyBodyGeo = new THREE.BoxGeometry(1, 1, 1);
    this.proxyCabinGeo = new THREE.BoxGeometry(1, 1, 1);
    this.ownedGeometries.push(this.shadowGeo, this.proxyBodyGeo, this.proxyCabinGeo);
    this.ownedMaterials.push(this.shadowMat);

    for (const def of TRAFFIC_GENERIC_MODELS) {
      const proto = this.makeProto(def);
      this.protos.set(def.id, proto);
      this.loadProto(proto);
    }
  }

  private makeProto(def: TrafficGenericModel): TrafficModelProto {
    const textured = def.atlasUrl !== null;
    const shared: TrafficModelProto['shared'] = {
      // Opaque dark glass: no interior to show, no sorting artefacts,
      // and the cabin reads solid in a collision.
      glass: new THREE.MeshStandardMaterial({
        color: new THREE.Color('#10161f'),
        roughness: 0.08,
        metalness: 0.25,
        envMapIntensity: 1.85,
        side: THREE.DoubleSide,
      }),
      trim: new THREE.MeshStandardMaterial({
        // generic-car trim samples the neutralised atlas (white tint);
        // generic-sedan trim is plain black plastic.
        color: new THREE.Color(textured ? '#ffffff' : '#14171d'),
        roughness: 0.55,
        metalness: 0.15,
        envMapIntensity: 0.9,
        side: THREE.DoubleSide,
      }),
      metal: new THREE.MeshStandardMaterial({
        color: new THREE.Color('#c6ced8'),
        roughness: 0.22,
        metalness: 0.88,
        envMapIntensity: 1.35,
        side: THREE.DoubleSide,
      }),
      lens: new THREE.MeshStandardMaterial({
        color: new THREE.Color('#dce6f2'),
        roughness: 0.08,
        metalness: 0.15,
        transparent: true,
        opacity: 0.18,
        depthWrite: false,
        envMapIntensity: 1.6,
        side: THREE.DoubleSide,
      }),
      wheel: new THREE.MeshStandardMaterial({
        // generic-car wheels sample the atlas (tyre/rim shading baked
        // in); generic-sedan wheels carry baked vertex colours.
        color: new THREE.Color('#ffffff'),
        vertexColors: !textured,
        roughness: 0.62,
        metalness: 0.3,
        envMapIntensity: 0.8,
        side: THREE.DoubleSide,
      }),
    };
    this.ownedMaterials.push(...Object.values(shared));
    return { def, tiers: {}, atlas: null, paintAtlas: null, shared };
  }

  private loadProto(proto: TrafficModelProto): void {
    const loader = new GLTFLoader();
    if (proto.def.atlasUrl) {
      loadBinaryTexture(proto.def.atlasUrl).then((tex) => {
        if (this.disposed) {
          tex.dispose();
          return;
        }
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        proto.atlas = tex;
        this.ownedTextures.push(tex);
        proto.shared.trim.map = tex;
        proto.shared.trim.needsUpdate = true;
        proto.shared.wheel.map = tex;
        proto.shared.wheel.needsUpdate = true;
      });
    }
    if (proto.def.paintAtlasUrl) {
      loadBinaryTexture(proto.def.paintAtlasUrl).then((tex) => {
        if (this.disposed) {
          tex.dispose();
          return;
        }
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        proto.paintAtlas = tex;
        this.ownedTextures.push(tex);
        for (const vis of this.visuals.values()) {
          if (vis.modelId === proto.def.id && !vis.paintMat.map) {
            vis.paintMat.map = tex;
            vis.paintMat.needsUpdate = true;
          }
        }
      });
    }
    (Object.keys(proto.def.tiers) as TrafficTier[]).forEach((tier) => {
      fetchBinaryAsset(proto.def.tiers[tier])
        .then((buf) => loader.parseAsync(buf, ''))
        .then((gltf) => {
          if (this.disposed) return;
          const slots: TrafficSlotGeo[] = [];
          gltf.scene.traverse((obj) => {
            if (!(obj instanceof THREE.Mesh)) return;
            const matName = (obj.material as THREE.Material | undefined)?.name ?? '';
            const slot = classifyTrafficSlot(matName, obj.name);
            if (!slot) return;
            const geo = obj.geometry as THREE.BufferGeometry;
            const index = geo.getIndex();
            const tris = Math.floor((index ? index.count : geo.getAttribute('position').count) / 3);
            const corner = obj.name.startsWith('wheel_')
              ? obj.name.slice('wheel_'.length)
              : null;
            slots.push({
              slot,
              corner,
              geo,
              centre: corner ? obj.position.clone() : null,
              tris,
            });
            this.ownedGeometries.push(geo);
          });
          proto.tiers[tier] = {
            slots,
            tris: slots.reduce((n, s) => n + s.tris, 0),
            draws: slots.length,
          };
          for (const vis of this.visuals.values()) {
            if (vis.modelId === proto.def.id) this.refreshVisualTiers(vis);
          }
        })
        .catch(() => {
          // Load failure keeps the opaque proxy; never a hole in traffic.
        });
    });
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
   * Omitted = every car near tier (tests, audits).
   * @param hideDistanceM fully-fogged range of the map (Highway
   * 520 m; Lago Infinity — exponential fog never fully closes, far
   * cars remain cheap silhouettes across the lake).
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
      const modelId = genericModelForAgent(a);
      if (vis && (vis.modelId !== modelId || vis.sourceModelId !== a.modelId)) {
        // Recycled agent with a new spec: rebuild on the new mapping.
        this.removeVisual(a.id, vis);
        vis = undefined;
      }
      if (!vis) {
        vis = this.createVisual(a, modelId);
        this.visuals.set(a.id, vis);
      }
      if (vis.paintHex !== a.paintHex) {
        vis.paintHex = a.paintHex;
        vis.paintMat.color.set(a.paintHex);
      }

      vis.root.position.set(a.x, a.y, a.z);
      vis.root.rotation.y = a.yaw;
      vis.bodyTiltGroup.rotation.x = a.pitchRad;
      vis.bodyTiltGroup.rotation.z = a.rollRad;

      // Distance LOD: same generic model at near/mid/far triangle
      // counts (pre-decimated GLBs), wheels pivoted near/mid and
      // baked into the shell far away, hidden past the fog range.
      // Crashed cars stay on the near tier so deformation shows.
      const hasImpacts = a.impacts.length > 0;
      let tier: TrafficBodyTier = 'near';
      if (viewX !== undefined && viewZ !== undefined && vis.loadedRealModel) {
        const dist = Math.hypot(a.x - viewX, a.z - viewZ);
        tier = trafficBodyTier(dist, vis.bodyTier, hideDistanceM, hasImpacts);
      }
      vis.bodyTier = tier;
      vis.root.visible = tier !== 'hidden';
      const showTier: TrafficTier = tier === 'hidden' ? 'far' : tier;
      vis.proxyHolder.visible = !vis.loadedRealModel;
      (Object.keys(vis.tierHolders) as TrafficTier[]).forEach((t) => {
        vis.tierHolders[t].visible = vis.loadedRealModel && t === showTier;
      });
      if (hasImpacts && !vis.deformCullingDisabled) {
        // Deformation rewrites vertices in place; stale bounding
        // spheres would cull crushed panels (transparent-car bug).
        vis.deformCullingDisabled = true;
        for (const rec of vis.deformable) rec.mesh.frustumCulled = false;
      }

      // Wheels really roll and the front pair really steers.
      for (const w of vis.wheelPivots) {
        w.pivot.rotation.y = w.front ? a.steerAngleRad : 0;
        w.pivot.rotation.x = a.wheelSpinRad;
      }

      // Indicators/brake are the model's own optics only (zero
      // rectangle). Dedicated orange signal optics blink amber;
      // generic-sedan's rear taillight switchbacks amber (it has no
      // rear orange optic in the model).
      const leftOn = (a.signalLeft || a.hazardsOn) && blinkOn;
      const rightOn = (a.signalRight || a.hazardsOn) && blinkOn;
      vis.signalLMat.emissiveIntensity = leftOn ? 3.8 : 0.04;
      vis.signalRMat.emissiveIntensity = rightOn ? 3.8 : 0.04;

      const baseTail = this.isNight ? 1.6 : 0.3;
      const brakeBoost = a.brakeIntensity * (this.isNight ? 3.4 : 2.6);
      const tlIntensity = baseTail + brakeBoost;
      const rearSwitchback = TRAFFIC_SWITCHBACK[vis.modelId] === 'taillight';
      const applyTail = (
        mat: THREE.MeshStandardMaterial,
        signalOn: boolean,
        broken: boolean
      ) => {
        if (rearSwitchback && signalOn && !broken) {
          mat.emissive.set('#ff7300');
          mat.emissiveIntensity = 3.8;
        } else {
          mat.emissive.set('#e30613');
          mat.emissiveIntensity = broken ? 0.02 : tlIntensity;
        }
      };
      applyTail(vis.taillightLMat, leftOn, a.brokenTaillightL);
      applyTail(vis.taillightRMat, rightOn, a.brokenTaillightR);

      const opticIntensity = this.isNight ? 5.2 : 1.35;
      vis.opticLMat.emissiveIntensity = a.brokenHeadlightL ? 0.02 : opticIntensity;
      vis.opticRMat.emissiveIntensity = a.brokenHeadlightR ? 0.02 : opticIntensity;

      // On-demand progressive 3D crash deformation of the near shell
      // (0 CPU cost on undamaged traffic).
      if (hasImpacts) {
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

    for (const [id, vis] of this.visuals) {
      if (!activeIds.has(id)) this.removeVisual(id, vis);
    }
  }

  /**
   * Lazily clones ONLY the struck car's near-tier body slots and
   * applies progressive localized 3D plastic crumpling (bumper/door
   * cave-in, hood/trunk V-buckle, fender flare, crease waves,
   * recomputed normals). Vertices are deformed in agent metres
   * (+X left, +Y up, +Z front) and written back in model space.
   */
  private applyProgressiveDeformation(vis: TrafficCarVisual, agent: TrafficAgent): void {
    const impacts = agent.impacts;
    if (impacts.length === 0 || vis.deformable.length === 0) return;
    vis.paintMat.roughness = 0.18 + Math.min(0.24, agent.damageLevel * 0.24);
    const s = vis.scale;
    const invS = 1 / s;
    const halfL = agent.length * 0.5;

    for (const rec of vis.deformable) {
      if (!rec.clonedGeo) {
        const cloned = rec.origGeo.clone();
        const posAttr = cloned.getAttribute('position') as THREE.BufferAttribute | undefined;
        if (!posAttr) {
          cloned.dispose();
          continue;
        }
        rec.restPos = new Float32Array(posAttr.array as Float32Array);
        rec.clonedGeo = cloned;
        rec.mesh.geometry = cloned;
        vis.hasDeformedClones = true;
      }
      if (!rec.clonedGeo || !rec.restPos) continue;
      const posAttr = rec.clonedGeo.getAttribute('position') as THREE.BufferAttribute;
      const dst = posAttr.array as Float32Array;
      const src = rec.restPos;
      const vCount = posAttr.count;
      let anyMoved = false;

      for (let v = 0; v < vCount; v++) {
        const v3 = v * 3;
        const cx0 = src[v3] * s;
        const cy0 = src[v3 + 1] * s;
        const cz0 = src[v3 + 2] * s;
        let dxTotal = 0;
        let dyTotal = 0;
        let dzTotal = 0;
        for (let k = 0; k < impacts.length; k++) {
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
          const w = t * t * (3 - 2 * t);
          const crushDepth = (0.42 + effSev * 0.24) * effSev * w;
          dxTotal += imp.dirX * crushDepth;
          dzTotal += imp.dirZ * crushDepth;
          const crease =
            Math.sin(cx0 * 7.4 + cz0 * 8.2 + k * 1.7) * 0.55 +
            Math.cos(cx0 * 11.5 - cy0 * 8.4 + cz0 * 6.3) * 0.45;
          const creaseAmp = 0.048 * effSev * w;
          dxTotal += imp.dirX * crease * creaseAmp + Math.sign(cx0 || 1) * crease * creaseAmp * 0.45;
          dyTotal += crease * creaseAmp * 0.65;
          dzTotal += imp.dirZ * crease * creaseAmp;
          if (cz0 > 0.45 && cy0 > 0.52 && imp.localZ > 0.25) {
            const hoodBell = Math.sin(
              Math.min(1, Math.max(0, (cz0 - 0.45) / (halfL - 0.45))) * Math.PI
            );
            dyTotal += hoodBell * 0.21 * effSev * w;
          }
          if (cz0 < -0.9 && cy0 > 0.55 && imp.localZ < -0.25) {
            const trunkBell = Math.sin(
              Math.min(1, Math.max(0, (-cz0 - 0.9) / (halfL - 0.9))) * Math.PI
            );
            dyTotal += trunkBell * 0.19 * effSev * w;
          }
          if (Math.abs(cx0) > 0.62 && Math.abs(imp.dirZ) > 0.45) {
            dxTotal += Math.sign(cx0) * 0.11 * effSev * w;
          }
        }
        if (dxTotal !== 0 || dyTotal !== 0 || dzTotal !== 0) {
          anyMoved = true;
          const cx = cx0 + Math.max(-0.68, Math.min(0.68, dxTotal));
          const cy = Math.max(0.05, cy0 + Math.max(-0.32, Math.min(0.42, dyTotal)));
          const cz = cz0 + Math.max(-0.82, Math.min(0.82, dzTotal));
          dst[v3] = cx * invS;
          dst[v3 + 1] = cy * invS;
          dst[v3 + 2] = cz * invS;
        } else {
          dst[v3] = src[v3];
          dst[v3 + 1] = src[v3 + 1];
          dst[v3 + 2] = src[v3 + 2];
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
    for (const rec of vis.deformable) {
      if (rec.clonedGeo) {
        rec.mesh.geometry = rec.origGeo;
        rec.clonedGeo.dispose();
        rec.clonedGeo = null;
        rec.restPos = null;
      }
    }
    vis.hasDeformedClones = false;
    vis.lastDeformSig = '';
    vis.paintMat.roughness = 0.18;
  }

  private createVisual(
    agent: TrafficAgent,
    modelId: TrafficGenericModelId
  ): TrafficCarVisual {
    const proto = this.protos.get(modelId)!;
    const root = new THREE.Group();
    root.name = `TrafficCar_${agent.id}_${modelId}`;
    const bodyTiltGroup = new THREE.Group();
    root.add(bodyTiltGroup);
    const holder = new THREE.Group();
    // Uniform scale to the agent's spec length (trafficAI unchanged);
    // width/height follow the generic model's own proportions.
    const scale = agent.length / proto.def.lengthM;
    holder.scale.setScalar(scale);
    bodyTiltGroup.add(holder);

    const proxyHolder = new THREE.Group();
    holder.add(proxyHolder);
    const tierHolders: Record<TrafficTier, THREE.Group> = {
      near: new THREE.Group(),
      mid: new THREE.Group(),
      far: new THREE.Group(),
    };
    (Object.keys(tierHolders) as TrafficTier[]).forEach((t) => {
      tierHolders[t].visible = false;
      holder.add(tierHolders[t]);
    });

    const shadowMesh = new THREE.Mesh(this.shadowGeo, this.shadowMat);
    shadowMesh.scale.set(agent.width * 1.48, 1, agent.length * 1.24);
    shadowMesh.position.y = 0.022;
    shadowMesh.renderOrder = 1;
    root.add(shadowMesh);

    const paintMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(agent.paintHex),
      ...(proto.paintAtlas ? { map: proto.paintAtlas } : {}),
      metalness: 0.12,
      roughness: 0.18,
      envMapIntensity: 1.05,
      // Opaque paint (solid collision read); DoubleSide so crushed
      // panels never read as a hollow/transparent shell.
      side: THREE.DoubleSide,
    });
    const makeOpticMat = () =>
      new THREE.MeshStandardMaterial({
        color: new THREE.Color('#f4f8ff'),
        emissive: new THREE.Color('#eef5ff'),
        emissiveIntensity: this.isNight ? 5.2 : 1.35,
        roughness: 0.15,
        metalness: 0.1,
        side: THREE.DoubleSide,
      });
    const makeTailMat = () =>
      new THREE.MeshStandardMaterial({
        color: new THREE.Color('#4d080c'),
        emissive: new THREE.Color('#e30613'),
        emissiveIntensity: this.isNight ? 1.85 : 0.35,
        roughness: 0.18,
        metalness: 0.1,
        side: THREE.DoubleSide,
      });
    const makeSignalMat = () =>
      new THREE.MeshStandardMaterial({
        color: new THREE.Color('#5a3204'),
        emissive: new THREE.Color('#ff7300'),
        emissiveIntensity: 0.04,
        roughness: 0.2,
        metalness: 0.1,
        side: THREE.DoubleSide,
      });

    const visual: TrafficCarVisual = {
      agentId: agent.id,
      sourceModelId: agent.modelId,
      modelId,
      paintHex: agent.paintHex,
      root,
      bodyTiltGroup,
      holder,
      scale,
      shadowMesh,
      proxyHolder,
      tierHolders,
      tierBuilt: { near: false, mid: false, far: false },
      wheelPivots: [],
      paintMat,
      opticLMat: makeOpticMat(),
      opticRMat: makeOpticMat(),
      taillightLMat: makeTailMat(),
      taillightRMat: makeTailMat(),
      signalLMat: makeSignalMat(),
      signalRMat: makeSignalMat(),
      opticCounts: { signalL: 0, signalR: 0, drl: 0, optic: 0 },
      loadedRealModel: false,
      bodyTier: 'near',
      deformable: [],
      lastDeformSig: '',
      hasDeformedClones: false,
      deformCullingDisabled: false,
    };
    this.ownedMaterials.push(
      paintMat,
      visual.opticLMat,
      visual.opticRMat,
      visual.taillightLMat,
      visual.taillightRMat,
      visual.signalLMat,
      visual.signalRMat
    );

    this.attachProxyModel(visual, agent);
    this.refreshVisualTiers(visual);
    this.container.add(root);
    return visual;
  }

  private attachProxyModel(visual: TrafficCarVisual, agent: TrafficAgent): void {
    // Loading placeholder only, in model space (holder scales it):
    // NO lamp rectangles — indicators appear with the real model's
    // own optics, never an external box.
    const proto = this.protos.get(visual.modelId)!;
    const bodyH = 0.68 / visual.scale;
    const body = new THREE.Mesh(this.proxyBodyGeo, visual.paintMat);
    body.scale.set(
      (agent.width * 0.94) / visual.scale,
      bodyH,
      proto.def.lengthM * 0.96
    );
    body.position.y = 0.28 / visual.scale + bodyH * 0.5;
    visual.proxyHolder.add(body);
    const cabinH = 0.44 / visual.scale;
    const cabin = new THREE.Mesh(this.proxyCabinGeo, proto.shared.glass);
    cabin.scale.set(
      (agent.width * 0.8) / visual.scale,
      cabinH,
      proto.def.lengthM * 0.48
    );
    cabin.position.set(0, 0.28 / visual.scale + bodyH + cabinH * 0.44, -0.18);
    visual.proxyHolder.add(cabin);
  }

  private materialForSlot(visual: TrafficCarVisual, slot: TrafficSlot): THREE.Material {
    const proto = this.protos.get(visual.modelId)!;
    switch (slot) {
      case 'paint':
        return visual.paintMat;
      case 'opticL':
        return visual.opticLMat;
      case 'opticR':
        return visual.opticRMat;
      case 'taillightL':
        return visual.taillightLMat;
      case 'taillightR':
        return visual.taillightRMat;
      case 'signalL':
        return visual.signalLMat;
      case 'signalR':
        return visual.signalRMat;
      default:
        return proto.shared[slot];
    }
  }

  /** Build any tier shells whose GLB has arrived; near tier also
   * registers deformable body slots and wheel pivots. */
  private refreshVisualTiers(vis: TrafficCarVisual): void {
    const proto = this.protos.get(vis.modelId)!;
    (Object.keys(vis.tierHolders) as TrafficTier[]).forEach((tier) => {
      const tierProto = proto.tiers[tier];
      if (!tierProto || vis.tierBuilt[tier]) return;
      vis.tierBuilt[tier] = true;
      const holder = vis.tierHolders[tier];
      for (const slotGeo of tierProto.slots) {
        const mesh = new THREE.Mesh(slotGeo.geo, this.materialForSlot(vis, slotGeo.slot));
        mesh.name = slotGeo.corner ? `wheel_${slotGeo.corner}` : slotGeo.slot;
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.frustumCulled = true;
        if (slotGeo.slot === 'lens') mesh.renderOrder = 2;
        if (slotGeo.corner && slotGeo.centre) {
          const pivot = new THREE.Group();
          pivot.name = `TrafficWheelPivot_${slotGeo.corner}`;
          pivot.rotation.order = 'YXZ'; // steer (Y) then roll (X)
          pivot.position.copy(slotGeo.centre);
          pivot.add(mesh);
          holder.add(pivot);
          vis.wheelPivots.push({ pivot, front: slotGeo.corner.startsWith('F'), tier });
        } else {
          mesh.matrixAutoUpdate = false;
          holder.add(mesh);
          if (tier === 'near' && slotGeo.slot !== 'wheel') {
            vis.deformable.push({
              mesh,
              origGeo: slotGeo.geo,
              clonedGeo: null,
              restPos: null,
            });
          }
        }
        if (tier === 'near') {
          if (slotGeo.slot === 'signalL') vis.opticCounts.signalL++;
          if (slotGeo.slot === 'signalR') vis.opticCounts.signalR++;
          if (slotGeo.slot === 'opticL' || slotGeo.slot === 'opticR') {
            vis.opticCounts.optic++;
          }
        }
      }
      if (tier === 'near') vis.loadedRealModel = true;
    });
  }

  private removeVisual(id: number, vis: TrafficCarVisual): void {
    this.restorePristineGeometry(vis);
    this.container.remove(vis.root);
    vis.paintMat.dispose();
    vis.opticLMat.dispose();
    vis.opticRMat.dispose();
    vis.taillightLMat.dispose();
    vis.taillightRMat.dispose();
    vis.signalLMat.dispose();
    vis.signalRMat.dispose();
    this.visuals.delete(id);
  }

  /** Verification audit: generic model, model-optic indicators,
   * wheel pivots, opacity, current tier draws/tris. */
  public getAudit(): Array<{
    agentId: number;
    modelId: TrafficGenericModelId;
    sourceModelId: TrafficAgent['modelId'];
    loadedRealModel: boolean;
    switchback: 'taillight' | null;
    signalL: number;
    signalR: number;
    drl: number;
    optic: number;
    wheelPivots: number;
    frontWheelPivots: number;
    paintTransparent: boolean;
    paintOpacity: number;
    tier: TrafficBodyTier;
    draws: number;
    tris: number;
  }> {
    return [...this.visuals.values()].map((vis) => {
      const proto = this.protos.get(vis.modelId)!;
      const tier: TrafficTier =
        vis.bodyTier === 'hidden' ? 'far' : vis.bodyTier;
      const tierProto = proto.tiers[tier];
      return {
        agentId: vis.agentId,
        modelId: vis.modelId,
        sourceModelId: vis.sourceModelId,
        loadedRealModel: vis.loadedRealModel,
        switchback: TRAFFIC_SWITCHBACK[vis.modelId],
        signalL: vis.opticCounts.signalL,
        signalR: vis.opticCounts.signalR,
        drl: vis.opticCounts.drl,
        optic: vis.opticCounts.optic,
        wheelPivots: vis.wheelPivots.filter((w) => w.tier === 'near').length,
        frontWheelPivots: vis.wheelPivots.filter((w) => w.tier === 'near' && w.front).length,
        paintTransparent: vis.paintMat.transparent,
        paintOpacity: vis.paintMat.opacity,
        tier: vis.bodyTier,
        // Slot draws + contact shadow; proxy is 2 + shadow.
        draws: vis.loadedRealModel && tierProto ? tierProto.draws + 1 : 3,
        tris: vis.loadedRealModel && tierProto ? tierProto.tris : 24,
      };
    });
  }

  public dispose(): void {
    this.disposed = true;
    this.parentScene.remove(this.container);
    for (const vis of this.visuals.values()) {
      this.restorePristineGeometry(vis);
      vis.paintMat.dispose();
      vis.opticLMat.dispose();
      vis.opticRMat.dispose();
      vis.taillightLMat.dispose();
      vis.taillightRMat.dispose();
      vis.signalLMat.dispose();
      vis.signalRMat.dispose();
    }
    this.visuals.clear();
    for (const m of this.ownedMaterials) m.dispose();
    for (const g of this.ownedGeometries) g.dispose();
    for (const t of this.ownedTextures) t.dispose();
  }
}
