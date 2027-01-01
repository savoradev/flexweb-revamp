import test from 'node:test';
import assert from 'node:assert/strict';
import { SoftBodyCarPhysics } from './softBodyPhysics';

/**
 * Hugo 2026-12-23: after a crash the engine went silent and the car
 * drifted with no grip/control until respawn. Lock in: engine idles on
 * the wreck, revs with the pedal, and the wreck can limp away with
 * bounded yaw instead of spinning endlessly.
 */
function crashedSettled(speedKmh: number) {
  const sim = new SoftBodyCarPhysics();
  sim.launchCrash(speedKmh, 1.0, 'offset40', 7);
  for (let f = 0; f < 360; f++) sim.step(1 / 60);
  return sim;
}

test('post-crash: engine idles on the wreck instead of dying silent', () => {
  for (const speed of [50, 64, 100]) {
    const sim = crashedSettled(speed);
    const t = sim.getTelemetry();
    assert.equal(t.phase, 'settled');
    assert.ok(t.rpm >= 700, `${speed} km/h idle rpm ${t.rpm}`);
  }
});

test('post-crash: throttle revs the engine and limps the wreck forward, yaw bounded', () => {
  const sim = crashedSettled(50);
  // Move the wreck to free space so the wall does not block the limp test.
  const pos = new Float32Array(sim.nodes.length * 3);
  sim.copyNodePositions(pos);
  for (let i = 0; i < sim.nodes.length; i++) pos[i * 3 + 2] -= 30;
  sim.applyNodePositions(pos);

  sim.setDrivingControls({ throttle: 1, brake: 0, steer: 0 });
  const x0 = sim.cabinCenterX;
  const z0 = sim.cabinCenterZ;
  const yaw0 = sim.cabinYawRad;
  for (let f = 0; f < 180; f++) sim.step(1 / 60);
  const t = sim.getTelemetry();
  const moved = Math.hypot(sim.cabinCenterX - x0, sim.cabinCenterZ - z0);
  const dyawDeg = Math.abs(((sim.cabinYawRad - yaw0) * 180) / Math.PI);
  assert.ok(t.rpm > 2500, `rev rpm ${t.rpm}`);
  assert.ok(moved > 1.5, `limp moved ${moved.toFixed(2)} m in 3 s`);
  assert.ok(dyawDeg < 60, `limp yaw drift ${dyawDeg.toFixed(1)} deg in 3 s`);
});

test('post-crash: brake pedal reverses the wreck away from the wall', () => {
  const sim = crashedSettled(64);
  sim.setDrivingControls({ throttle: 0, brake: 1, steer: 0 });
  const x0 = sim.cabinCenterX;
  const z0 = sim.cabinCenterZ;
  for (let f = 0; f < 180; f++) sim.step(1 / 60);
  const t = sim.getTelemetry();
  const moved = Math.hypot(sim.cabinCenterX - x0, sim.cabinCenterZ - z0);
  assert.ok(t.rpm > 2500, `reverse rev rpm ${t.rpm}`);
  assert.ok(moved > 0.25, `reverse limp moved ${moved.toFixed(2)} m in 3 s`);
});
