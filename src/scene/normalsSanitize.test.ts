import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { sanitizeGeometryNormals } from './loadGltfCar';

// Mac playtest 2026-12-28: Demon black screen in chase view only.
// mus_taillight_blade ships 4 exactly-zero normals; normalize(0) is
// NaN in GLSL and the rear pixels poisoned the bloom composite.

test('zero normals are repaired with the face normal', () => {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)
  );
  geom.setAttribute(
    'normal',
    new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 1, Number.NaN, 0, 0], 3)
  );
  assert.equal(sanitizeGeometryNormals(geom), 2);
  const n = geom.getAttribute('normal');
  for (let i = 0; i < n.count; i++) {
    const len = Math.hypot(n.getX(i), n.getY(i), n.getZ(i));
    assert.ok(Number.isFinite(len) && len > 0.99, `normal ${i} len ${len}`);
  }
  // Face is XY plane wound CCW from +Z.
  assert.deepEqual([n.getX(0), n.getY(0), n.getZ(0)], [0, 0, 1]);
});

test('clean geometry is untouched', () => {
  const geom = new THREE.BoxGeometry(1, 1, 1);
  const before = Float32Array.from(geom.getAttribute('normal').array);
  assert.equal(sanitizeGeometryNormals(geom), 0);
  assert.deepEqual(Float32Array.from(geom.getAttribute('normal').array), before);
});
