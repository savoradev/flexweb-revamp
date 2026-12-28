import test from 'node:test';
import assert from 'node:assert/strict';
import { BMW_M4_VF_SETTINGS, VehicleFundamentalsSim } from './vehicleFundamentals';
import { DEFAULT_SUSPENSION_TUNING } from './carConfig';

// Hugo 2026-12-28: "suspensions infinies et grip infini, les roues ne
// lachent pas le sol". Finite travel: past full droop a wheel is
// airborne with zero load/grip; load follows spring deflection, so a
// delested wheel loses grip. No load floor anywhere.

const tuning = { ...DEFAULT_SUSPENSION_TUNING };
const DT = 1 / 60;
const idle = { throttle: 0, brake: 0, steer: 0, handbrake: false };

function drive(
  ground: (x: number, z: number) => number,
  speed: number,
  secs: number,
  ctrl = idle
) {
  const sim = new VehicleFundamentalsSim(BMW_M4_VF_SETTINGS);
  sim.resetPose(0, 0, 0, 0, speed, 0, 0, ground(0, 0));
  let airWheelFrames = 0;
  let minLoad = Infinity;
  let out = sim.step(DT, ctrl, tuning, ground, 500, -500, 5000, { bellyCollision: true });
  for (let t = DT; t < secs; t += DT) {
    out = sim.step(DT, ctrl, tuning, ground, 500, -500, 5000, { bellyCollision: true });
    for (let c = 0; c < 4; c++) {
      if (!out.wheelGrounded[c]) {
        airWheelFrames++;
        assert.equal(out.wheelLoadN[c], 0, 'airborne wheel must carry zero load');
      }
      minLoad = Math.min(minLoad, out.wheelLoadN[c]);
    }
  }
  return { sim, out, airWheelFrames, minLoad };
}

test('flat ground: static loads, all grounded, no airborne', () => {
  const { out, airWheelFrames } = drive(() => 0, 16.7, 2);
  assert.equal(airWheelFrames, 0);
  const total = out.wheelLoadN.reduce((a, b) => a + b, 0);
  const weight = BMW_M4_VF_SETTINGS.mass * 9.81;
  assert.ok(Math.abs(total - weight) / weight < 0.12, `total load ${total} vs weight ${weight}`);
  for (const load of out.wheelLoadN) assert.ok(load > 2500 && load < 6500, `load ${load}`);
});

test('drop: wheels leave the ground, load hits zero, then land', () => {
  const { out, airWheelFrames, minLoad } = drive((_x, z) => (z < 30 ? 0 : -1.2), 16.7, 4);
  assert.ok(airWheelFrames > 20, `airborne wheel-frames ${airWheelFrames}`);
  assert.equal(minLoad, 0);
  // Landed and rolling on the lower plateau at the end.
  assert.ok(out.wheelGrounded.every(Boolean), 'all wheels grounded after landing');
  assert.ok(out.speedForward * 3.6 > 35, `speed after landing ${out.speedForward * 3.6}`);
});

test('crest jump: airborne phase with zero grip load', () => {
  const { airWheelFrames } = drive(
    (_x, z) => (z < 20 ? 0 : z < 26 ? ((z - 20) / 6) * 0.9 : -0.6),
    22.2,
    4
  );
  assert.ok(airWheelFrames > 40, `airborne wheel-frames ${airWheelFrames}`);
});

test('whoops: wheels unload and leave the ground between crests', () => {
  const { airWheelFrames, minLoad } = drive(
    (_x, z) => (z < 10 ? 0 : 0.15 + 0.15 * Math.sin(((z - 10) / 3.2) * Math.PI * 2)),
    11.1,
    6
  );
  assert.ok(airWheelFrames > 0, 'whoops must unload wheels');
  assert.equal(minLoad, 0);
});

test('braking: rear axle delests hard, front gains load', () => {
  const sim = new VehicleFundamentalsSim(BMW_M4_VF_SETTINGS);
  sim.resetPose(0, 0, 0, 0, 27.78, 0, 0, 0);
  let minRear = Infinity;
  let maxFront = 0;
  let out: ReturnType<typeof sim.step> | undefined;
  for (let t = 0; t < 3; t += DT) {
    out = sim.step(DT, { throttle: 0, brake: 1, steer: 0, handbrake: false }, tuning, () => 0, 500, -500, 5000);
    minRear = Math.min(minRear, out.wheelLoadN[2], out.wheelLoadN[3]);
    maxFront = Math.max(maxFront, out.wheelLoadN[0], out.wheelLoadN[1]);
    if (out.speedForward < 0.5) break;
  }
  assert.ok(minRear < 2300, `rear load under braking ${minRear} (static ~4100)`);
  assert.ok(maxFront > 5500, `front load under braking ${maxFront}`);
  assert.ok(out && out.z > 26 && out.z < 42, `100-0 braking distance ${out?.z}`);
});

test('cornering: inside wheels carry less than outside wheels', () => {
  const sim = new VehicleFundamentalsSim(BMW_M4_VF_SETTINGS);
  sim.resetPose(0, 0, 0, 0, 22.2, 0, 0, 0);
  let sawTransfer = false;
  for (let t = 0; t < 4; t += DT) {
    const out = sim.step(
      DT,
      { throttle: 0.3, brake: 0, steer: 0.55, handbrake: false },
      tuning,
      () => 0,
      500,
      -500,
      5000
    );
    const [fl, fr, rl, rr] = out.wheelLoadN;
    const left = fl + rl;
    const right = fr + rr;
    if (Math.abs(left - right) > 2500) sawTransfer = true;
  }
  assert.ok(sawTransfer, 'lateral load transfer must be visible in wheel loads');
});

test('0-100 unchanged on flat ground', () => {
  const sim = new VehicleFundamentalsSim(BMW_M4_VF_SETTINGS);
  sim.resetPose(0, 0, 0, 0, 0.1, 0, 0, 0);
  let t = 0;
  let out: ReturnType<typeof sim.step> | undefined;
  while (t < 15) {
    out = sim.step(DT, { throttle: 1, brake: 0, steer: 0, handbrake: false }, tuning, () => 0, 500, -500, 5000);
    t += DT;
    if (out.speedForward >= 27.78) break;
  }
  assert.ok(t > 2.8 && t < 4.2, `0-100 in ${t.toFixed(2)} s`);
});
