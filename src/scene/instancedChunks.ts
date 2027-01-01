import * as THREE from 'three';
import { mergeGeometries as mergeGeometriesImpl } from 'three/addons/utils/BufferGeometryUtils.js';
import { chunkVisible } from './perfCulling';

/**
 * Spatial chunking for whole-map InstancedMeshes (2026-12-28 perf).
 *
 * Problem: Lago's forest is a handful of InstancedMeshes whose
 * instances span the whole 500x650 m map. Their bounding sphere
 * covers the map, so frustum culling never rejects them: every tree
 * is vertex-processed in the main pass AND in the shadow pass (the
 * shadow camera is only +-22 m, yet ~203k tree tris were submitted
 * to it every frame). The same applied to road posts, lamps, ferns.
 *
 * Fix: split each large InstancedMesh into spatial cells (same
 * geometry, same material, same instance matrices/colors — the
 * rendered image is identical), each cell with a tight bounding
 * sphere so the renderer's own frustum culling (main + shadow)
 * rejects off-screen cells. A distance registry additionally hides
 * cells beyond the fully-fogged range.
 *
 * Only meshes flagged `userData.perfKeep` (referenced later for
 * weather visibility toggles, e.g. Grid lamp halos) are left alone.
 */

export interface CullChunk {
  object: THREE.Object3D;
  x: number;
  z: number;
  radius: number;
  /** True only while WE hid it; never resurrect objects other
   * systems (weather, impact type) hid for their own reasons. */
  culledByUs: boolean;
}

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _c = new THREE.Color();

/**
 * Replace every InstancedMesh under `root` with >= minCount instances
 * by per-cell InstancedMeshes. Returns the culling registry for the
 * created chunks (world-space centers; root must be at identity or
 * already positioned — centers are baked from world matrices).
 */
export function chunkInstancedMeshes(
  root: THREE.Object3D,
  cellSizeM: number,
  minCount: number
): CullChunk[] {
  root.updateMatrixWorld(true);
  const targets: THREE.InstancedMesh[] = [];
  root.traverse((obj) => {
    const inst = obj as THREE.InstancedMesh;
    if (
      inst.isInstancedMesh &&
      inst.count >= minCount &&
      // Never resurrect a hidden mesh as visible chunks (Forest
      // low-poly fallback pines, Hugo 2026-12-31).
      inst.visible &&
      !inst.userData.perfKeep &&
      inst.parent
    ) {
      targets.push(inst);
    }
  });

  const registry: CullChunk[] = [];
  for (const inst of targets) {
    const parent = inst.parent!;
    const cells = new Map<string, number[]>();
    const positions: THREE.Vector3[] = [];
    for (let i = 0; i < inst.count; i++) {
      inst.getMatrixAt(i, _m);
      _p.setFromMatrixPosition(_m).applyMatrix4(inst.matrixWorld);
      positions.push(_p.clone());
      const key = `${Math.floor(_p.x / cellSizeM)},${Math.floor(_p.z / cellSizeM)}`;
      const cell = cells.get(key);
      if (cell) cell.push(i);
      else cells.set(key, [i]);
    }
    if (cells.size <= 1) continue;

    for (const indices of cells.values()) {
      const chunk = new THREE.InstancedMesh(
        inst.geometry,
        inst.material,
        indices.length
      );
      chunk.name = inst.name;
      chunk.visible = inst.visible;
      chunk.castShadow = inst.castShadow;
      chunk.receiveShadow = inst.receiveShadow;
      chunk.frustumCulled = inst.frustumCulled;
      chunk.renderOrder = inst.renderOrder;
      // Chunk inherits the original local transform; instance
      // matrices are copied verbatim (same local space).
      chunk.position.copy(inst.position);
      chunk.quaternion.copy(inst.quaternion);
      chunk.scale.copy(inst.scale);
      chunk.matrixAutoUpdate = false;
      chunk.updateMatrix();
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let k = 0; k < indices.length; k++) {
        const i = indices[k];
        inst.getMatrixAt(i, _m);
        chunk.setMatrixAt(k, _m);
        if (inst.instanceColor) {
          inst.getColorAt(i, _c);
          chunk.setColorAt(k, _c);
        }
        const p = positions[i];
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.z < minZ) minZ = p.z;
        if (p.z > maxZ) maxZ = p.z;
      }
      chunk.instanceMatrix.needsUpdate = true;
      if (chunk.instanceColor) chunk.instanceColor.needsUpdate = true;
      chunk.computeBoundingSphere();
      parent.add(chunk);
      const cx = (minX + maxX) / 2;
      const cz = (minZ + maxZ) / 2;
      registry.push({
        object: chunk,
        x: cx,
        z: cz,
        // Cell diagonal + generous instance extent (tree crowns).
        radius: Math.hypot(maxX - minX, maxZ - minZ) / 2 + 14,
        culledByUs: false,
      });
    }
    parent.remove(inst);
    // Instance buffers of the original are freed; geometry/material
    // are shared with the chunks and must NOT be disposed here.
    inst.dispose();
  }
  return registry;
}

/**
 * Register static (non-instanced) meshes under `root` for distance
 * culling. Skips anything that moves or is toggled by other systems:
 * frustumCulled=false objects (sky dome, halos), subtrees whose name
 * marks them as shadows/trolley, and meshes already invisible.
 * World centers/radii are baked now; call before first render.
 */
export function registerStaticMeshes(root: THREE.Object3D): CullChunk[] {
  root.updateMatrixWorld(true);
  const registry: CullChunk[] = [];
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const visit = (obj: THREE.Object3D, excluded: boolean) => {
    const name = obj.name || '';
    const ex =
      excluded ||
      /shadow|trolley|sky|halo|pool/i.test(name) ||
      obj.userData.perfKeep === true;
    const mesh = obj as THREE.Mesh;
    if (
      !ex &&
      mesh.isMesh &&
      !(mesh as THREE.InstancedMesh).isInstancedMesh &&
      mesh.frustumCulled &&
      mesh.visible
    ) {
      const geo = mesh.geometry as THREE.BufferGeometry;
      if (geo && !geo.boundingBox) geo.computeBoundingBox();
      if (geo?.boundingBox && Number.isFinite(geo.boundingBox.min.x)) {
        geo.boundingBox.getCenter(center).applyMatrix4(mesh.matrixWorld);
        geo.boundingBox.getSize(size);
        mesh.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), scale);
        const radius =
          (Math.hypot(size.x * Math.abs(scale.x), size.z * Math.abs(scale.z)) / 2);
        // Huge ground/terrain slabs span the map: distance culling
        // them would pop the world. Only register local props.
        if (radius < 175) {
          registry.push({
            object: mesh,
            x: center.x,
            z: center.z,
            radius,
            culledByUs: false,
          });
        }
      }
    }
    for (const child of obj.children) visit(child, ex);
  };
  visit(root, false);
  return registry;
}

/** Hide registry entries beyond the fully-fogged range of (x, z). */
export function updateCullRegistry(
  registry: readonly CullChunk[],
  x: number,
  z: number,
  hideDistanceM: number
): void {
  for (const entry of registry) {
    const dist = Math.hypot(entry.x - x, entry.z - z);
    const visible = chunkVisible(
      dist,
      entry.radius,
      hideDistanceM,
      !entry.culledByUs
    );
    if (!visible && !entry.culledByUs) {
      entry.object.visible = false;
      entry.culledByUs = true;
    } else if (visible && entry.culledByUs) {
      entry.object.visible = true;
      entry.culledByUs = false;
    }
  }
}

/**
 * Merge static meshes sharing a material within spatial cells
 * (2026-12-28 perf). Grid has 650 non-instanced meshes over only
 * ~105 materials (top material: 93 meshes); each is a draw call in
 * the main pass and, for casters, another in the shadow pass.
 * Merging by (material, castShadow, receiveShadow, cell) renders
 * identically — same geometry, same material, world transforms
 * baked — while cutting hundreds of draws. Cells keep frustum and
 * distance culling effective (a whole-map merge would defeat both).
 *
 * Excluded, conservatively: transparent (sort order), multi-material,
 * custom onBeforeCompile / ShaderMaterial (local-space shader
 * effects), frustumCulled=false, invisible, shadow/trolley/sky
 * subtrees, and groups of <4 meshes (not worth the geometry copy).
 * Returns the number of meshes removed.
 */
export function mergeStaticMeshes(
  root: THREE.Object3D,
  cellSizeM: number,
  disposables?: Array<{ dispose: () => void }>
): number {
  root.updateMatrixWorld(true);
  const rootInverse = new THREE.Matrix4().copy(root.matrixWorld).invert();
  interface Candidate {
    mesh: THREE.Mesh;
    key: string;
  }
  const candidates: Candidate[] = [];
  const matIds = new Map<THREE.Material, number>();
  const visit = (obj: THREE.Object3D, excluded: boolean) => {
    const name = obj.name || '';
    const ex =
      excluded ||
      /shadow|trolley|sky|halo|pool/i.test(name) ||
      obj.userData.perfKeep === true;
    const mesh = obj as THREE.Mesh;
    if (
      !ex &&
      mesh.isMesh &&
      !(mesh as THREE.InstancedMesh).isInstancedMesh &&
      mesh.frustumCulled &&
      mesh.visible &&
      mesh.renderOrder === 0 &&
      !Array.isArray(mesh.material)
    ) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      const geo = mesh.geometry as THREE.BufferGeometry;
      const mergeable =
        mat &&
        (mat.type === 'MeshStandardMaterial' ||
          mat.type === 'MeshBasicMaterial' ||
          mat.type === 'MeshPhysicalMaterial') &&
        !mat.transparent &&
        !Object.prototype.hasOwnProperty.call(mat, 'onBeforeCompile') &&
        geo &&
        geo.getAttribute('position') &&
        Object.keys(geo.morphAttributes).length === 0;
      if (mergeable) {
        if (!matIds.has(mat)) matIds.set(mat, matIds.size);
        const p = new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld);
        const cell = `${Math.floor(p.x / cellSizeM)},${Math.floor(p.z / cellSizeM)}`;
        candidates.push({
          mesh,
          key: `${matIds.get(mat)}|${mesh.castShadow ? 1 : 0}|${cell}`,
        });
      }
    }
    for (const child of obj.children) visit(child, ex);
  };
  visit(root, false);

  const groups = new Map<string, THREE.Mesh[]>();
  for (const c of candidates) {
    const g = groups.get(c.key);
    if (g) g.push(c.mesh);
    else groups.set(c.key, [c.mesh]);
  }

  let removed = 0;
  const m = new THREE.Matrix4();
  for (const meshes of groups.values()) {
    if (meshes.length < 2) continue;
    const geos: THREE.BufferGeometry[] = [];
    for (const mesh of meshes) {
      const geo = (mesh.geometry as THREE.BufferGeometry).clone();
      // Single-material meshes render as ONE draw regardless of
      // geometry groups (BoxGeometry carries 6); merging is safe.
      geo.clearGroups();
      for (const name of Object.keys(geo.attributes)) {
        if (name !== 'position' && name !== 'normal' && name !== 'uv') {
          geo.deleteAttribute(name);
        }
      }
      if (!geo.getAttribute('normal')) geo.computeVertexNormals();
      if (!geo.getAttribute('uv')) {
        const count = geo.getAttribute('position').count;
        geo.setAttribute(
          'uv',
          new THREE.BufferAttribute(new Float32Array(count * 2), 2)
        );
      }
      if (!geo.index) {
        const count = geo.getAttribute('position').count;
        const idx = new Uint32Array(count);
        for (let i = 0; i < count; i++) idx[i] = i;
        geo.setIndex(new THREE.BufferAttribute(idx, 1));
      }
      m.multiplyMatrices(rootInverse, mesh.matrixWorld);
      geo.applyMatrix4(m);
      geos.push(geo);
    }
    const merged = mergeGeometriesImpl(geos, false);
    for (const g of geos) g.dispose();
    if (!merged) continue;
    merged.computeBoundingSphere();
    const first = meshes[0];
    const mergedMesh = new THREE.Mesh(merged, first.material);
    mergedMesh.name = 'PerfMergedStatic';
    mergedMesh.castShadow = first.castShadow;
    mergedMesh.receiveShadow = meshes.some((mm) => mm.receiveShadow);
    mergedMesh.matrixAutoUpdate = false;
    root.add(mergedMesh);
    disposables?.push(merged);
    for (const mesh of meshes) {
      mesh.parent?.remove(mesh);
      removed++;
    }
  }
  return removed;
}

/**
 * Freeze local matrices of a static subtree (iteration 4). With the
 * scene root's matrixAutoUpdate off, frozen nodes skip both the
 * local compose and the world multiply unless an ancestor moves.
 * Excluded: subtrees other systems move or toggle by transform
 * (sky domes follow the car, contact shadows, trolley, halos,
 * light pools), lights/sprites, and anything flagged perfKeep.
 * Call AFTER final placement; visibility toggles still work.
 */
export function freezeStaticSubtree(root: THREE.Object3D): void {
  root.updateMatrixWorld(true);
  const visit = (obj: THREE.Object3D, excluded: boolean) => {
    const name = obj.name || '';
    const ex =
      excluded ||
      /shadow|trolley|sky|halo|pool/i.test(name) ||
      obj.userData.perfKeep === true ||
      // frustumCulled=false marks followers (sky dome) and overlays.
      ((obj as THREE.Mesh).isMesh === true && obj.frustumCulled === false) ||
      (obj as THREE.Light).isLight === true ||
      (obj as THREE.Sprite).isSprite === true;
    if (!ex && obj !== root) {
      obj.matrixAutoUpdate = false;
      obj.updateMatrix();
    }
    for (const child of obj.children) visit(child, ex);
  };
  visit(root, false);
}
