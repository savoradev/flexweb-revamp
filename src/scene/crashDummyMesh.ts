import * as THREE from 'three';
import { fetchBinaryAsset } from './b64Asset';
import {
  CrashDummySim, DUMMY_SCALE, dummyRestLocal,
  type DummyJoint, type Vec3,
} from './crashDummy';

/**
 * Renderer for the crash dummy: Hugo's seated dummy model (CC-BY-4.0,
 * GoldShip) segmented offline into 11 articulated parts
 * (tools/prepare_dummy.py). Each part mesh is posed between its
 * two joints every frame; ~6.8k triangles, 11 draw calls + belt.
 *
 * Source palette checked 2027-01-01: the zip has NO textures, just
 * two flat greys (0.686 / 0.217) — nothing was lost in preparation,
 * but grey-on-grey read as invisible in the cabin and white-flat in
 * cockpit (Hugo: "bug de rendu ?"). The mesh is therefore repainted
 * in classic crash-test colours via vertex colours: yellow vinyl
 * body, black joint bands, target roundels on head sides + chest,
 * black head band. A whisper of warm emissive keeps it readable
 * through tinted glass by day without glowing at night. Arms are
 * slimmed to credible proportions and explicit yellow hands grip
 * the rim at 9h-3h.
 */

interface PartMeta { name: string; a: DummyJoint; b: DummyJoint; offset: number; count: number }
interface PartsMeta { parts: PartMeta[] }

const PART_SIDE_HINT: Record<string, [DummyJoint, DummyJoint] | null> = {
  pelvis: ['hipL', 'hipR'],
  torso: ['shoulderL', 'shoulderR'],
  head: ['shoulderL', 'shoulderR'],
};

export class CrashDummyMesh {
  group = new THREE.Group();
  private parts: Array<{
    mesh: THREE.Mesh; meta: PartMeta;
    restDir: THREE.Vector3; restBasis: THREE.Matrix4;
  }> = [];
  private beltMeshes: THREE.Mesh[] = [];
  private handMeshes: THREE.Group[] = [];
  private headMesh: THREE.Mesh | null = null;
  loaded = false;
  private disposables: Array<{ dispose: () => void }> = [];

  constructor() {
    this.group.name = 'CrashDummy';
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [metaRes, bin] = await Promise.all([
        fetch('/models/crash_dummy/parts.json'),
        fetchBinaryAsset('/models/crash_dummy/parts.bin'),
      ]);
      if (!metaRes.ok) throw new Error(`parts.json ${metaRes.status}`);
      const meta = (await metaRes.json()) as PartsMeta;
      const data = new Float32Array(bin);
      const light = new THREE.MeshStandardMaterial({
        color: 0xffffff, roughness: 0.58, metalness: 0.02, vertexColors: true,
        emissive: 0x2a1c00, emissiveIntensity: 0.32, envMapIntensity: 1.15,
      });
      const dark = new THREE.MeshStandardMaterial({
        color: 0xffffff, roughness: 0.42, metalness: 0.08, vertexColors: true,
        emissive: 0x141005, emissiveIntensity: 0.25, envMapIntensity: 1.0,
      });
      this.disposables.push(light, dark);
      for (const part of meta.parts) {
        // two submeshes: light body / dark joint balls
        for (const darkFlag of [0, 1]) {
          const pos: number[] = [];
          const nrm: number[] = [];
          const col: number[] = [];
          const start = part.offset / 4;
          const restA0 = dummyRestLocal(part.a);
          const restB0 = dummyRestLocal(part.b);
          const bone = new THREE.Vector3(
            restB0.x - restA0.x, restB0.y - restA0.y, restB0.z - restA0.z
          );
          const boneLen = bone.length() || 1;
          const boneDir = bone.clone().divideScalar(boneLen);
          // Slim the arms to credible proportions (source arms read as
          // fat white cones in cockpit): shrink cross-section only.
          const slim = part.name.startsWith('upperArm') ? 0.74
            : part.name.startsWith('forearm') ? 0.6 : 1;
          for (let v = 0; v < part.count; v += 3) {
            const isDark = data[start + v * 7 + 6] > 0.5 ? 1 : 0;
            if (isDark !== darkFlag) continue;
            for (let k = 0; k < 3; k++) {
              const o = start + (v + k) * 7;
              // source axes (x back, y up, z lateral) -> car-local
              // (x lateral, y up, z forward), scaled, rel. joint A rest
              const px = data[o + 2] * DUMMY_SCALE;
              const py = data[o + 1] * DUMMY_SCALE;
              const pz = -data[o] * DUMMY_SCALE;
              const along = px * boneDir.x + py * boneDir.y + pz * boneDir.z;
              const qx = px - boneDir.x * along;
              const qy = py - boneDir.y * along;
              const qz = pz - boneDir.z * along;
              pos.push(
                boneDir.x * along + qx * slim,
                boneDir.y * along + qy * slim,
                boneDir.z * along + qz * slim
              );
              nrm.push(data[o + 5], data[o + 4], -data[o + 3]);
              const c = dummyVertexColour(part.name, darkFlag, px, py, pz, along / boneLen);
              col.push(c[0], c[1], c[2]);
            }
          }
          if (pos.length === 0) continue;
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
          geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
          geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
          geo.computeBoundingSphere();
          this.disposables.push(geo);
          const mesh = new THREE.Mesh(geo, darkFlag ? dark : light);
          mesh.castShadow = true;
          mesh.frustumCulled = false;
          this.group.add(mesh);
          const a = dummyRestLocal(part.a);
          const b = dummyRestLocal(part.b);
          const restDir = new THREE.Vector3(b.x - a.x, b.y - a.y, b.z - a.z).normalize();
          const restSide = PART_SIDE_HINT[part.name]
            ? new THREE.Vector3(1, 0, 0)
            : new THREE.Vector3().crossVectors(restDir, new THREE.Vector3(0, 0, 1));
          this.parts.push({ mesh, meta: part, restDir, restBasis: this.basis(restDir, restSide) });
          if (part.name === 'head' && !darkFlag) this.headMesh = mesh;
        }
      }
      // seatbelt: shoulder strap + lap strap (thin boxes re-posed)
      const beltMat = new THREE.MeshStandardMaterial({ color: 0x22242a, roughness: 0.85 });
      this.disposables.push(beltMat);
      for (let i = 0; i < 2; i++) {
        const geo = new THREE.BoxGeometry(0.055, 1, 0.012);
        geo.translate(0, 0.5, 0);
        this.disposables.push(geo);
        const mesh = new THREE.Mesh(geo, beltMat);
        mesh.frustumCulled = false;
        mesh.visible = false;
        this.group.add(mesh);
        this.beltMeshes.push(mesh);
      }
      // Explicit hands: yellow palm blob + thumb, posed at the hand
      // joints so the grip on the rim reads at 9h-3h (the source
      // forearm tapers to a point and never read as a hand).
      const handMat = new THREE.MeshStandardMaterial({
        color: 0xe8ac04, roughness: 0.58, metalness: 0.02,
        emissive: 0x2a1c00, emissiveIntensity: 0.18, envMapIntensity: 1.15,
      });
      this.disposables.push(handMat);
      for (let i = 0; i < 2; i++) {
        const palmGeo = new THREE.SphereGeometry(1, 20, 14);
        const thumbGeo = new THREE.SphereGeometry(1, 12, 10);
        this.disposables.push(palmGeo, thumbGeo);
        const palm = new THREE.Mesh(palmGeo, handMat);
        palm.scale.set(0.032, 0.026, 0.055);
        palm.castShadow = true;
        palm.frustumCulled = false;
        const thumb = new THREE.Mesh(thumbGeo, handMat);
        thumb.scale.set(0.012, 0.011, 0.03);
        thumb.frustumCulled = false;
        const grp = new THREE.Group();
        grp.add(palm, thumb);
        thumb.position.set(i === 0 ? -0.024 : 0.024, 0.008, 0.028);
        this.group.add(grp);
        this.handMeshes.push(grp);
      }
      this.loaded = true;
    } catch (err) {
      console.warn('[dummy] asset load failed', err);
    }
  }

  private basis(boneDir: THREE.Vector3, sideHint: THREE.Vector3): THREE.Matrix4 {
    const y = boneDir.clone().normalize();
    let x = sideHint.clone().addScaledVector(y, -sideHint.dot(y));
    if (x.lengthSq() < 1e-6) x = new THREE.Vector3(1, 0, 0).addScaledVector(y, -y.x);
    x.normalize();
    const z = new THREE.Vector3().crossVectors(x, y);
    const m = new THREE.Matrix4();
    m.makeBasis(x, y, z);
    return m;
  }

  private static toV3(v: Vec3): THREE.Vector3 {
    return new THREE.Vector3(v.x, v.y, v.z);
  }

  /** Pose all parts from the sim. hideHead for cockpit camera. */
  update(sim: CrashDummySim, hideHead: boolean): void {
    if (!this.loaded) return;
    const J = sim.joints;
    for (const part of this.parts) {
      const a = CrashDummyMesh.toV3(J[part.meta.a]);
      const b = CrashDummyMesh.toV3(J[part.meta.b]);
      const dir = b.clone().sub(a);
      if (dir.lengthSq() < 1e-8) dir.copy(part.restDir);
      dir.normalize();
      const hint = PART_SIDE_HINT[part.meta.name];
      let side: THREE.Vector3;
      if (hint) {
        side = CrashDummyMesh.toV3(J[hint[0]]).sub(CrashDummyMesh.toV3(J[hint[1]]));
      } else {
        // limbs: side = perpendicular keeping the part's rest twist
        side = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 0, 1));
        if (side.lengthSq() < 0.05) side = new THREE.Vector3(1, 0, 0);
      }
      const current = this.basis(dir, side);
      const rot = current.multiply(part.restBasis.clone().invert());
      // Bounded stretch along the bone so hands truly reach the rim
      // at full lock (arm parts only, max +28%): matrix = T * R * S
      // with S = I + (stretch-1) * restDir * restDir^T.
      const restA = dummyRestLocal(part.meta.a);
      const restB = dummyRestLocal(part.meta.b);
      const restLen = Math.hypot(restB.x - restA.x, restB.y - restA.y, restB.z - restA.z);
      const curLen = a.distanceTo(b);
      const isArm = part.meta.name.includes('Arm') || part.meta.name.includes('forearm');
      const stretch = isArm
        ? Math.max(0.85, Math.min(1.28, curLen / Math.max(restLen, 1e-6)))
        : 1;
      const d = part.restDir;
      const k = stretch - 1;
      const S = new THREE.Matrix4().set(
        1 + k * d.x * d.x, k * d.x * d.y, k * d.x * d.z, 0,
        k * d.y * d.x, 1 + k * d.y * d.y, k * d.y * d.z, 0,
        k * d.z * d.x, k * d.z * d.y, 1 + k * d.z * d.z, 0,
        0, 0, 0, 1
      );
      part.mesh.matrixAutoUpdate = false;
      part.mesh.matrix.copy(new THREE.Matrix4().makeTranslation(a.x, a.y, a.z).multiply(rot).multiply(S));
      part.mesh.matrixWorldNeedsUpdate = true;
      part.mesh.visible = !(hideHead && sim.mode !== 'ejected' && sim.mode !== 'settled' &&
        (part.meta.name === 'head' || part.meta.name === 'torso' || part.meta.name === 'pelvis'));
    }
    // hands follow hand joints, long axis along the forearm
    if (this.handMeshes.length === 2) {
      const sides: Array<[DummyJoint, DummyJoint]> = [['elbowL', 'handL'], ['elbowR', 'handR']];
      sides.forEach(([elbow, hand], i) => {
        const h = CrashDummyMesh.toV3(J[hand]);
        const e = CrashDummyMesh.toV3(J[elbow]);
        const dir = h.clone().sub(e);
        if (dir.lengthSq() < 1e-8) dir.set(0, 0, 1);
        dir.normalize();
        const grp = this.handMeshes[i];
        grp.position.copy(h).addScaledVector(dir, 0.02);
        grp.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
        grp.visible = true;
      });
    }
    // belt straps
    const showBelt = sim.beltOn && sim.mode !== 'ejected' && sim.mode !== 'settled';
    if (this.beltMeshes.length === 2) {
      const chest = CrashDummyMesh.toV3(J.chest);
      const shoulderAnchor = CrashDummyMesh.toV3(J.shoulderL).add(new THREE.Vector3(0.02, 0.05, -0.10));
      const buckle = CrashDummyMesh.toV3(J.hipR).add(new THREE.Vector3(-0.03, 0.03, 0.10));
      const pelvis = CrashDummyMesh.toV3(J.pelvis);
      this.poseStrap(this.beltMeshes[0], shoulderAnchor, buckle, showBelt);
      this.poseStrap(this.beltMeshes[1], buckle, pelvis.clone().add(new THREE.Vector3(0.10, 0.02, 0.08)), showBelt);
      void chest;
    }
  }

  private poseStrap(mesh: THREE.Mesh, from: THREE.Vector3, to: THREE.Vector3, visible: boolean): void {
    mesh.visible = visible;
    if (!visible) return;
    const dir = to.clone().sub(from);
    const length = dir.length();
    mesh.position.copy(from);
    mesh.scale.set(1, length, 1);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
  }
}

const YELLOW: [number, number, number] = [0.98, 0.72, 0.05];
const YELLOW_DEEP: [number, number, number] = [0.85, 0.58, 0.04];
const BLACK: [number, number, number] = [0.07, 0.07, 0.08];

/**
 * Crash-test vertex paint. Local coords are car-local metres rel. to
 * joint A rest (x lateral, y up, z forward); t = 0..1 along the bone.
 * Dark source parts (joint balls) stay black; light parts go yellow
 * with black bands and target roundels (head sides, chest front).
 */
function dummyVertexColour(
  part: string,
  darkFlag: number,
  x: number,
  y: number,
  z: number,
  t: number
): [number, number, number] {
  if (darkFlag) return BLACK;
  if (part === 'head') {
    // black head band + side target roundels (concentric rings)
    if (t > 0.52 && t < 0.68) return BLACK;
    if (Math.abs(x) > 0.055) {
      const dy = y - 0.13;
      const dz = z - 0.01;
      const r = Math.hypot(dy, dz);
      if (r < 0.028) return BLACK;
      if (r < 0.05) return YELLOW;
      if (r < 0.072) return BLACK;
    }
    return YELLOW;
  }
  if (part === 'torso') {
    // chest target roundel on the front + black sternum band
    if (z > 0.06) {
      const r = Math.hypot(x, y - 0.3);
      if (r < 0.035) return BLACK;
      if (r < 0.065) return YELLOW;
      if (r < 0.095) return BLACK;
    }
    if (t > 0.86) return BLACK; // collar band
    return YELLOW;
  }
  if (part === 'pelvis') {
    if (t < 0.18) return BLACK; // belt/waist band
    return YELLOW_DEEP;
  }
  // limbs: black band at the distal joint, deep yellow otherwise
  if (t > 0.84) return BLACK;
  if (part.startsWith('forearm') && t < 0.12) return BLACK;
  return YELLOW;
}
