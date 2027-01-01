import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CrashDummySim, EJECT_DELTA_V_MS, dummyRestLocal,
  type CarPose, type DummyAnchors, type Vec3,
} from './crashDummy';

const ANCHORS: DummyAnchors = {
  seat: { x: 0.34, y: 0.48, z: -0.17 },
  steer: { x: 0.34, y: 0.72, z: 0.24 },
  steerRadius: 0.185,
  dashZ: 0.54,
  roofY: 1.36,
  doorX: 0.80,
  tunnelX: -0.18,
};
const POSE: CarPose = {
  origin: { x: 0, y: 0, z: 0 },
  right: { x: 1, y: 0, z: 0 },
  up: { x: 0, y: 1, z: 0 },
  fwd: { x: 0, y: 0, z: 1 },
};
const ground = () => 0;
const dist = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Drive at v0 then decelerate to v1 over decelSec (barrier profile). */
function crashRun(belt: boolean, v0: number, v1: number, decelSec = 0.14, totalSec = 2.2) {
  const sim = new CrashDummySim();
  sim.setBelt(belt);
  const dt = 1 / 120;
  let carZ = 0;
  let ejectedAt = -1;
  let maxHeadZLocal = -Infinity;
  for (let t = 0; t < totalSec; t += dt) {
    let v = v0;
    if (t > 0.5) {
      const k = Math.min(1, (t - 0.5) / decelSec);
      v = v0 + (v1 - v0) * k;
    }
    carZ += v * dt;
    const pose: CarPose = { ...POSE, origin: { x: 0, y: 0, z: carZ } };
    sim.update(dt, pose, { x: 0, y: 0, z: v }, 0, ANCHORS, ground);
    if (sim.ejectedNow && ejectedAt < 0) ejectedAt = t;
    maxHeadZLocal = Math.max(maxHeadZLocal, sim.joints.head.z - carZ);
  }
  return { sim, ejectedAt, carZ, maxHeadZLocal };
}

test('hands stay on the rim at full lock, elbows keep bone lengths', () => {
  const sim = new CrashDummySim();
  for (const steer of [-0.55, -0.3, 0, 0.3, 0.55]) {
    const local = sim.seatedLocal(ANCHORS, steer);
    const targets = sim.handTargets(ANCHORS, steer);
    assert.ok(dist(local.handL, targets.handL) < 1e-9, `handL steer ${steer}`);
    assert.ok(dist(local.handR, targets.handR) < 1e-9, `handR steer ${steer}`);
    const upper = dist(dummyRestLocal('shoulderL'), dummyRestLocal('elbowL'));
    const fore = dist(dummyRestLocal('elbowL'), dummyRestLocal('handL'));
    assert.ok(Math.abs(dist(local.shoulderL, local.elbowL) - upper) < 0.03, 'upper arm length');
    // bounded arm stretch at full lock (mesh scales along bone, cap +28%)
    assert.ok(dist(local.elbowL, local.handL) < fore * 1.28, 'forearm stretch bounded');
    // hands on rim circle
    assert.ok(Math.abs(dist(local.handL, ANCHORS.steer) - ANCHORS.steerRadius) < 0.02, 'rim radius');
  }
});

test('offset-64 unbelted: ejected through windshield, lands on ground', () => {
  // 64 km/h = 17.8 m/s, barrier leaves ~2 m/s: delta-v 15.8 > threshold
  const { sim, ejectedAt, carZ } = crashRun(false, 17.8, 2.0);
  assert.ok(ejectedAt > 0, 'ejected');
  assert.ok(sim.mode === 'ejected' || sim.mode === 'settled', `mode ${sim.mode}`);
  assert.ok(sim.joints.head.z > carZ + 1.5, `head travelled past car: ${sim.joints.head.z - carZ}`);
  assert.ok(sim.joints.head.y < 0.8, `head near ground: ${sim.joints.head.y}`);
  assert.ok(sim.joints.pelvis.y > -0.05, 'no ground penetration');
});

test('offset-64 belted: no ejection, head stays off windshield', () => {
  const { sim, ejectedAt, maxHeadZLocal } = crashRun(true, 17.8, 2.0);
  assert.equal(ejectedAt, -1);
  assert.equal(sim.mode, 'ragdoll');
  // windshield plane at head height ~ dashZ+0.34-(y-0.82)*0.78
  assert.ok(maxHeadZLocal < 0.75, `head local z max ${maxHeadZLocal}`);
  assert.ok(dist(sim.joints.pelvis, { x: 0.34, y: 0.48, z: sim.joints.pelvis.z }) < 0.4, 'pelvis retained');
});

test('small hit unbelted (30 km/h): ragdoll in cabin, no ejection', () => {
  const { sim, ejectedAt, maxHeadZLocal } = crashRun(false, 8.3, 0.5);
  assert.equal(ejectedAt, -1);
  assert.equal(sim.mode, 'ragdoll');
  assert.ok(maxHeadZLocal < 0.95, `head stayed in cabin ${maxHeadZLocal}`);
});

test('moderate hit unbelted (45 km/h): projected to dash, stays inside', () => {
  // delta-v 11.5 m/s but pre-speed 12.5 < 13 m/s gate -> no ejection
  const { sim, ejectedAt, maxHeadZLocal } = crashRun(false, 12.5, 1.0);
  assert.equal(ejectedAt, -1);
  assert.ok(maxHeadZLocal > 0.22, `head thrown forward ${maxHeadZLocal}`);
});

test('ejection threshold documented and stable ragdoll (no explosion)', () => {
  assert.equal(EJECT_DELTA_V_MS, 10.5);
  const { sim } = crashRun(false, 17.8, 2.0, 0.14, 4);
  for (const j of Object.values(sim.joints)) {
    assert.ok(Number.isFinite(j.x + j.y + j.z));
    assert.ok(j.y > -0.1 && j.y < 2.5, `joint y ${j.y}`);
  }
  const spine = dist(sim.joints.pelvis, sim.joints.head);
  assert.ok(spine > 0.35 && spine < 1.0, `spine length sane ${spine}`);
});

test('reset restores seated pose, belt state preserved by caller', () => {
  const { sim } = crashRun(false, 17.8, 2.0);
  sim.setBelt(true);
  sim.reset();
  assert.equal(sim.mode, 'seated');
  assert.equal(sim.beltOn, true);
  sim.update(1 / 60, POSE, { x: 0, y: 0, z: 0 }, 0, ANCHORS, ground);
  assert.ok(Math.abs(sim.joints.pelvis.y - ANCHORS.seat.y) < 0.02);
});

test('ejected dummy ends sprawled: pelvis/chest/head on the ground', () => {
  const { sim, ejectedAt } = crashRun(false, 17.8, 2.0, 0.14, 6);
  assert.ok(ejectedAt > 0, 'ejected');
  assert.equal(sim.mode, 'settled');
  assert.ok(sim.joints.pelvis.y < 0.45, `pelvis down ${sim.joints.pelvis.y}`);
  assert.ok(sim.joints.chest.y < 0.52, `chest down ${sim.joints.chest.y}`);
  assert.ok(sim.joints.head.y < 0.58, `head down ${sim.joints.head.y}`);
});

test('dummy balanced upright on a barrier top slumps flat, never stays standing', () => {
  // Regression (capture dummy-ragdoll-ground, 2027-01-01): the ejected
  // dummy finished semi-upright on the barrier. Place it standing on a
  // 1 m barrier top and let the slump settle it.
  const sim = new CrashDummySim();
  const barrier = (_x: number, z: number) => (z > 9 && z < 11 ? 1.0 : 0);
  const stand: Record<string, [number, number, number]> = {
    pelvis: [0, 1.95, 10], chest: [0, 2.25, 10], neck: [0, 2.38, 10], head: [0, 2.52, 10],
    shoulderL: [0.19, 2.32, 10], elbowL: [0.24, 2.05, 10], handL: [0.26, 1.8, 10],
    shoulderR: [-0.19, 2.32, 10], elbowR: [-0.24, 2.05, 10], handR: [-0.26, 1.8, 10],
    hipL: [0.1, 1.92, 10], kneeL: [0.11, 1.5, 10], footL: [0.11, 1.06, 10.05],
    hipR: [-0.1, 1.92, 10], kneeR: [-0.11, 1.5, 10], footR: [-0.11, 1.06, 10.05],
  };
  const order = ['pelvis','chest','neck','head','shoulderL','elbowL','handL',
    'shoulderR','elbowR','handR','hipL','kneeL','footL','hipR','kneeR','footR'];
  sim.restore(new Float32Array(order.flatMap((j) => stand[j])));
  sim.mode = 'ejected';
  const dt = 1 / 120;
  for (let t = 0; t < 5; t += dt) {
    sim.update(dt, POSE, { x: 0, y: 0, z: 0 }, 0, ANCHORS, barrier);
  }
  const hOf = (j: keyof typeof stand) => {
    const p = (sim.joints as Record<string, Vec3>)[j];
    return p.y - barrier(p.x, p.z);
  };
  assert.ok(hOf('pelvis') < 0.45, `pelvis sprawled ${hOf('pelvis')}`);
  assert.ok(hOf('chest') < 0.52, `chest sprawled ${hOf('chest')}`);
  assert.ok(hOf('head') < 0.58, `head sprawled ${hOf('head')}`);
});

test('side impact low: lateral delta-v ragdolls the dummy, no ejection', () => {
  // Hugo 2027-01-01 Side Impact Low: parked car shoved sideways
  // (-X) by the trolley; frontal delta-v ~0 must not keep the
  // dummy seated, and must never eject through the windshield.
  const sim = new CrashDummySim();
  sim.setBelt(false);
  const dt = 1 / 120;
  let carX = 0;
  let ejected = false;
  for (let t = 0; t < 2.2; t += dt) {
    let vx = 0;
    if (t > 0.5) {
      const k = Math.min(1, (t - 0.5) / 0.14);
      vx = -7.5 * k;
    }
    carX += vx * dt;
    const pose: CarPose = { ...POSE, origin: { x: carX, y: 0, z: 0 } };
    sim.update(dt, pose, { x: vx, y: 0, z: 0 }, 0, ANCHORS, ground);
    if (sim.ejectedNow) ejected = true;
  }
  assert.equal(ejected, false, 'no windshield ejection in a side hit');
  assert.equal(sim.mode, 'ragdoll', `lateral ragdoll, mode ${sim.mode}`);
  assert.ok(sim.lastDeltaV >= 0, 'delta-v tracked');
});
