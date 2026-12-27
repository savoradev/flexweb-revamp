import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  ROAD_PLANAR_REFL_DECLARATIONS,
  RoadPlanarReflection,
  computeMirroredCameraPose,
} from './roadPlanarReflection';

test('computeMirroredCameraPose mirrors position, target, and up vector across road plane', () => {
  const camPos = new THREE.Vector3(3.5, 2.2, -10);
  const camFwd = new THREE.Vector3(0, -0.15, 0.988).normalize();
  const camUp = new THREE.Vector3(0, 0.988, 0.15).normalize();

  const outPos = new THREE.Vector3();
  const outTarget = new THREE.Vector3();
  const outUp = new THREE.Vector3();

  computeMirroredCameraPose(camPos, camFwd, camUp, 0, outPos, outTarget, outUp);
  assert.equal(outPos.x, 3.5);
  assert.ok(Math.abs(outPos.y - -2.2) < 1e-6);
  assert.equal(outPos.z, -10);
  assert.ok(Math.abs(outTarget.y - (-(camPos.y + camFwd.y * 10))) < 1e-6);
  assert.ok(Math.abs(outUp.y - -camUp.y) < 1e-6);

  // Elevated road plane (e.g. Lago di Sera y = 4.0)
  computeMirroredCameraPose(new THREE.Vector3(0, 6.0, 0), camFwd, camUp, 4.0, outPos, outTarget, outUp);
  assert.ok(Math.abs(outPos.y - 2.0) < 1e-6);
});

test('ROAD_PLANAR_REFL_DECLARATIONS applies much stronger vertical blur than horizontal blur', () => {
  const vMatch = ROAD_PLANAR_REFL_DECLARATIONS.match(/vStep\s*=\s*uRoadReflTexel\.y\s*\*\s*([\d.]+)/);
  const hMatch = ROAD_PLANAR_REFL_DECLARATIONS.match(/hStep\s*=\s*uRoadReflTexel\.x\s*\*\s*([\d.]+)/);
  assert.ok(vMatch && hMatch, 'expected vertical and horizontal step multipliers');
  const vMul = Number(vMatch[1]);
  const hMul = Number(hMatch[1]);
  assert.ok(vMul >= hMul * 8, `expected vertical blur >= 8x horizontal, got v=${vMul} vs h=${hMul}`);
});

test('RoadPlanarReflection initializes HalfFloat target and disposes cleanly', () => {
  const refl = new RoadPlanarReflection(512, 288);
  try {
    assert.equal(refl.renderTarget.width, 512);
    assert.equal(refl.renderTarget.height, 288);
    assert.equal(refl.renderTarget.texture.type, THREE.HalfFloatType);
    assert.equal(refl.uniforms.uRoadReflEnabled.value, 0);
    assert.equal(refl.isRendering, false);
  } finally {
    refl.dispose();
  }
});
