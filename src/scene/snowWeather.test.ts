import test from 'node:test';
import assert from 'node:assert/strict';
import { SoftBodyCarPhysics } from './softBodyPhysics';
import {
  SNOW_GRIP_SCALE,
  SNOW_TRACK_PROFILE,
  snowGripForAmount,
  snowRollingForAmount,
  snowTrackFade,
  snowTrackProfileHeight,
  stepAccumulation,
} from './snowSystem';
import { gridLampLevel } from './atmosphereTransition';

// Hugo 2026-12-26: snow weather — falling snow, car covered/dirty,
// snow on wheels, slippery grip. (His reference video could not be
// read; this is a generic BeamNG-style implementation.)

test('snow grip/rolling helpers: dry is exact, full snow is slippery', () => {
  assert.equal(snowGripForAmount(0), 1);
  assert.equal(snowRollingForAmount(0), 0);
  assert.equal(snowGripForAmount(1), SNOW_GRIP_SCALE);
  assert.ok(SNOW_GRIP_SCALE >= 0.3 && SNOW_GRIP_SCALE <= 0.45);
  assert.ok(snowGripForAmount(0.5) > SNOW_GRIP_SCALE && snowGripForAmount(0.5) < 1);
  assert.ok(snowRollingForAmount(1) > 0.02);
  // Out-of-range amounts clamp instead of producing NaN grip.
  assert.equal(snowGripForAmount(5), SNOW_GRIP_SCALE);
  assert.equal(snowGripForAmount(-2), 1);
});

test('accumulation integrator: progressive cover and melt, exact ends', () => {
  let a = 0;
  for (let i = 0; i < 22 * 60; i++) a = stepAccumulation(a, 1, 1 / 60, 1 / 22, 1 / 28);
  assert.ok(Math.abs(a - 1) < 1e-9, `full cover after 22 s, got ${a}`);
  // Half-way through the rise the cover is partial, not popped.
  let b = 0;
  for (let i = 0; i < 11 * 60; i++) b = stepAccumulation(b, 1, 1 / 60, 1 / 22, 1 / 28);
  assert.ok(b > 0.4 && b < 0.6, `partial cover mid-rise, got ${b}`);
  for (let i = 0; i < 28 * 60; i++) a = stepAccumulation(a, 0, 1 / 60, 1 / 22, 1 / 28);
  assert.ok(Math.abs(a) < 1e-9, `fully melted after 28 s, got ${a}`);
  assert.equal(stepAccumulation(0.5, 1, 0, 1, 1), 0.5);
});

test('grid lamps: snow day glows more than rain day, night unchanged', () => {
  assert.equal(gridLampLevel('daylight', 'clear'), 0);
  assert.ok(gridLampLevel('daylight', 'snow') > gridLampLevel('daylight', 'rain'));
  assert.equal(gridLampLevel('midnight', 'snow'), 1);
  assert.equal(gridLampLevel('dark', 'snow'), 0.72);
});

function driveAndBrake(amount: number): { accelSec: number; brakeDistM: number } {
  const sim = new SoftBodyCarPhysics();
  sim.setSurfaceGrip(snowGripForAmount(amount), snowRollingForAmount(amount));
  sim.teleportFreeDrive(0, -220, 0);
  sim.setDrivingControls({ throttle: 1, brake: 0, steer: 0 });
  let t = 0;
  while (sim.carForwardSpeedMs < 13.9 && t < 30) {
    sim.step(1 / 60);
    t += 1 / 60;
  }
  const z0 = sim.cabinCenterZ;
  sim.setDrivingControls({ throttle: 0, brake: 1 });
  let bt = 0;
  while (Math.abs(sim.carForwardSpeedMs) > 0.3 && bt < 30) {
    sim.step(1 / 60);
    bt += 1 / 60;
  }
  return { accelSec: t, brakeDistM: sim.cabinCenterZ - z0 };
}

test('snow grip headless: much longer braking and slower launch than dry', () => {
  const dry = driveAndBrake(0);
  const snow = driveAndBrake(1);
  // Measured 2026-12-26: dry 9.5 m / 1.5 s, snow 21.0 m / 12.4 s.
  assert.ok(dry.brakeDistM > 6 && dry.brakeDistM < 16, `dry brake ${dry.brakeDistM}`);
  assert.ok(
    snow.brakeDistM > dry.brakeDistM * 1.8,
    `snow brake ${snow.brakeDistM} vs dry ${dry.brakeDistM}`
  );
  assert.ok(snow.brakeDistM < 40, `snow brake sane ${snow.brakeDistM}`);
  assert.ok(
    snow.accelSec > dry.accelSec * 3,
    `snow launch ${snow.accelSec} vs dry ${dry.accelSec}`
  );
});

test('snow grip survives a vehicle-model switch (VF sim rebuild)', () => {
  const sim = new SoftBodyCarPhysics();
  sim.setSurfaceGrip(snowGripForAmount(1), snowRollingForAmount(1));
  sim.setVehicleModel('bmw-x7-m60i');
  assert.equal(sim.surfaceGrip, SNOW_GRIP_SCALE);
  sim.setSurfaceGrip(1, 0);
  assert.equal(sim.surfaceGrip, 1);
});

test('sunken track profile: berm crest, rut floor, symmetric', () => {
  assert.equal(SNOW_TRACK_PROFILE.length, 7);
  // Crest +0.030 at |lat|=1.15 half-widths, rut floor +0.004 centre.
  assert.ok(Math.abs(snowTrackProfileHeight(1.15) - 0.03) < 1e-9);
  assert.ok(Math.abs(snowTrackProfileHeight(-1.15) - 0.03) < 1e-9);
  assert.ok(Math.abs(snowTrackProfileHeight(0) - 0.004) < 1e-9);
  assert.ok(Math.abs(snowTrackProfileHeight(1.45) - 0.002) < 1e-9);
  // Relief: crest stands well above the compacted floor.
  assert.ok(snowTrackProfileHeight(1.15) - snowTrackProfileHeight(0) > 0.02);
  for (const lat of [-1.3, -0.5, 0.3, 0.95]) {
    assert.ok(
      Math.abs(snowTrackProfileHeight(lat) - snowTrackProfileHeight(-lat)) < 1e-9,
      `symmetric at ${lat}`
    );
  }
});

test('track fade: fresh full, refilled by 14 s, scaled by cover', () => {
  assert.equal(snowTrackFade(0, 1), 1);
  assert.ok(Math.abs(snowTrackFade(7, 1) - 0.5) < 1e-9);
  assert.equal(snowTrackFade(14, 1), 0);
  assert.equal(snowTrackFade(30, 1), 0);
  assert.equal(snowTrackFade(0, 0), 0);
  assert.ok(Math.abs(snowTrackFade(0, 0.5) - 0.5) < 1e-9);
});
