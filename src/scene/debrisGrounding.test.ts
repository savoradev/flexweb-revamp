import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyGroundCoulombFriction,
  CarHullObb,
  computeExactGroundCentroidY,
  getDetachedPartRestAngles,
  resolveCarHullPushOut,
  resolvePoleCylinderBounce,
  sampleBoxHullPoints,
} from './debrisGrounding';

const BASE_HULL: CarHullObb = {
  cx: 0,
  cy: 0.65,
  cz: 10,
  rx: 1,
  ry: 0,
  rz: 0,
  ux: 0,
  uy: 1,
  uz: 0,
  fx: 0,
  fy: 0,
  fz: 1,
  halfW: 0.85,
  halfH: 0.56,
  halfL: 2.0,
};

test('resolveCarHullPushOut ejects overlapping detached panel cleanly outside car hull OBB', () => {
  const part = { x: 0.62, y: 0.48, z: 9.8, vx: -2.4, vy: 0.1, vz: 0.5 };
  const hit = resolveCarHullPushOut(part, BASE_HULL, 0.18, 0.25);
  assert.equal(hit, true);
  assert.ok(part.x >= BASE_HULL.halfW + 0.18 - 1e-6, `Expected part pushed outside +X flank, got x=${part.x}`);
  assert.ok(part.vx > 0, `Expected inward velocity reflected outward, got vx=${part.vx}`);
});

test('resolveCarHullPushOut handles rotated car hull OBB without false positives', () => {
  const yaw = Math.PI * 0.25;
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const rotatedHull: CarHullObb = {
    ...BASE_HULL,
    rx: c,
    ry: 0,
    rz: -s,
    fx: s,
    fy: 0,
    fz: c,
  };
  const outsidePart = { x: 3.0, y: 0.5, z: 10.0, vx: 0, vy: 0, vz: 0 };
  assert.equal(resolveCarHullPushOut(outsidePart, rotatedHull, 0.2, 0.25), false);

  const insidePart = { x: 0.1, y: 0.5, z: 10.1, vx: -1.0, vy: 0, vz: -1.0 };
  assert.equal(resolveCarHullPushOut(insidePart, rotatedHull, 0.2, 0.25), true);
  // Second check after push-out must be clear (zero residual penetration)
  assert.equal(resolveCarHullPushOut(insidePart, rotatedHull, 0.199, 0.25), false);
});

test('applyGroundCoulombFriction decelerates sliding panel to exact zero without skating', () => {
  const state = { vx: 3.0, vz: -4.0 }; // 5 m/s total
  applyGroundCoulombFriction(state, 10.0, 0.25); // drop 2.5 m/s -> 2.5 m/s left
  assert.ok(Math.abs(Math.hypot(state.vx, state.vz) - 2.5) < 1e-6);
  applyGroundCoulombFriction(state, 10.0, 0.30); // drop 3.0 m/s -> exact stop
  assert.equal(state.vx, 0);
  assert.equal(state.vz, 0);
});

test('computeExactGroundCentroidY seats rotated box hull flush on ground with zero penetration', () => {
  const hull = sampleBoxHullPoints(-0.4, -0.1, -0.3, 0.4, 0.1, 0.3);
  const identity = [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
  const cy = computeExactGroundCentroidY(0, hull, identity, 0.008);
  assert.ok(Math.abs(cy - 0.108) < 1e-6, `Expected 0.108m centroid Y, got ${cy}`);
});

test('resolvePoleCylinderBounce deflects detached parts radially around rigid pole', () => {
  const p = { x: 0.12, z: 18.0, vx: -1.0, vz: 4.0 };
  const hit = resolvePoleCylinderBounce(p, 0, 18.2, 0.42, 0.28);
  assert.equal(hit, true);
  assert.ok(Math.hypot(p.x - 0, p.z - 18.2) >= 0.42 - 1e-5);
});

test('getDetachedPartRestAngles keeps front/rear bumper painted faces upward and doors flat', () => {
  const f = getDetachedPartRestAngles('bumper_F', 0.2, 0.1);
  assert.ok(Math.abs(f.targetRx - -Math.PI * 0.5) < 1e-6);
  const r = getDetachedPartRestAngles('bumper_R', 0.2, 0.1);
  assert.ok(Math.abs(r.targetRx - Math.PI * 0.5) < 1e-6);
  const d = getDetachedPartRestAngles('door_L_hinge', 0.1, 0.6);
  assert.ok(Math.abs(d.targetRz - Math.PI * 0.5) < 1e-6);
});
