import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SoftBodyCarPhysics } from './softBodyPhysics';
import {
  SNOW_CAR_MELT_SEC,
  SNOW_CAR_RISE_SEC,
  SNOW_GRIP_SCALE,
  SNOW_GROUND_MELT_SEC,
  SNOW_GROUND_RISE_SEC,
  SNOW_TRACK_PROFILE,
  snowDepth01,
  snowGripForAmount,
  snowRollingForAmount,
  snowTrackBermExtraM,
  snowTrackFade,
  snowTrackProfileHeight,
  snowTrackRefillSec,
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
  assert.ok(SNOW_GRIP_SCALE >= 0.3 && SNOW_GRIP_SCALE <= 0.4);
  assert.ok(snowGripForAmount(0.5) > SNOW_GRIP_SCALE && snowGripForAmount(0.5) < 1);
  assert.ok(snowRollingForAmount(1) > 0.02);
  // Out-of-range amounts clamp instead of producing NaN grip.
  assert.equal(snowGripForAmount(5), SNOW_GRIP_SCALE);
  assert.equal(snowGripForAmount(-2), 1);
});

test('accumulation: slow build on ground/body, slower melt (Hugo 2026-12-27)', () => {
  // Ground blanket+depth ~52 s, bodywork ~35 s (was 22/14 s: too fast).
  assert.ok(SNOW_GROUND_RISE_SEC >= 45 && SNOW_GROUND_RISE_SEC <= 60);
  assert.ok(SNOW_CAR_RISE_SEC >= 30 && SNOW_CAR_RISE_SEC <= 40);
  assert.ok(SNOW_GROUND_MELT_SEC > SNOW_GROUND_RISE_SEC);
  assert.ok(SNOW_CAR_MELT_SEC > SNOW_CAR_RISE_SEC);
  const rise = (sec: number, total: number) => {
    let a = 0;
    for (let i = 0; i < sec * 60; i++) a = stepAccumulation(a, 1, 1 / 60, 1 / total, 1 / 99);
    return a;
  };
  assert.ok(Math.abs(rise(SNOW_GROUND_RISE_SEC, SNOW_GROUND_RISE_SEC) - 1) < 1e-9);
  // At the old full-cover times the new layer is still partial.
  assert.ok(rise(22, SNOW_GROUND_RISE_SEC) < 0.45, 'ground still building at 22 s');
  assert.ok(rise(14, SNOW_CAR_RISE_SEC) < 0.45, 'body still building at 14 s');
  assert.ok(rise(6, SNOW_GROUND_RISE_SEC) < 0.15, 'light dusting at 6 s');
  // Deep phase only in the second half of the build.
  assert.equal(snowDepth01(0.45), 0);
  assert.equal(snowDepth01(1), 1);
  assert.ok(snowDepth01(0.7) > 0.2 && snowDepth01(0.7) < 0.8);
  let a = 1;
  for (let i = 0; i < SNOW_GROUND_MELT_SEC * 60; i++) {
    a = stepAccumulation(a, 0, 1 / 60, 1 / SNOW_GROUND_RISE_SEC, 1 / SNOW_GROUND_MELT_SEC);
  }
  assert.ok(Math.abs(a) < 1e-9, `fully melted, got ${a}`);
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

test('snow grip headless: credible launch, long braking, dry exact', () => {
  const dry = driveAndBrake(0);
  const snow = driveAndBrake(1);
  // Hugo 2026-12-27: snow launch was far too slow (12.4 s) from a
  // double surface-grip scaling in the rolling-traction branch.
  // Measured after fix: dry 1.48 s / 9.5 m (unchanged), snow ~4.4 s /
  // ~22 m. Launch must land in the 4-6 s band, braking stay >2x dry.
  assert.ok(dry.accelSec > 1.2 && dry.accelSec < 1.8, `dry launch ${dry.accelSec}`);
  assert.ok(dry.brakeDistM > 6 && dry.brakeDistM < 16, `dry brake ${dry.brakeDistM}`);
  assert.ok(
    snow.accelSec >= 3.8 && snow.accelSec <= 6,
    `snow launch ${snow.accelSec} in 4-6 s band`
  );
  assert.ok(
    snow.brakeDistM > dry.brakeDistM * 2,
    `snow brake ${snow.brakeDistM} vs dry ${dry.brakeDistM}`
  );
  assert.ok(snow.brakeDistM < 32, `snow brake sane ${snow.brakeDistM}`);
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

test('track fade/depth: deep snow ruts persist and pile higher', () => {
  assert.equal(snowTrackFade(0, 1), 1);
  // Refill grows with depth: ~12 s dusting, ~50 s deep (was flat 14 s).
  assert.ok(Math.abs(snowTrackRefillSec(0.2) - 12) < 1e-9);
  assert.ok(Math.abs(snowTrackRefillSec(1) - 50) < 1e-9);
  assert.ok(Math.abs(snowTrackFade(25, 1) - 0.5) < 1e-9, 'half-faded at 25 s deep');
  assert.equal(snowTrackFade(50, 1), 0);
  assert.equal(snowTrackFade(14, 0.3), 0, 'shallow tracks refill fast');
  assert.equal(snowTrackFade(0, 0), 0);
  assert.ok(Math.abs(snowTrackFade(0, 0.5) - 0.5) < 1e-9);
  // Berm relief: profile 2.6 cm shallow, +7.5 cm extra at full depth.
  assert.equal(snowTrackBermExtraM(0.3), 0);
  assert.ok(Math.abs(snowTrackBermExtraM(1) - 0.075) < 1e-9);
  const relief =
    snowTrackProfileHeight(1.15) + snowTrackBermExtraM(1) - snowTrackProfileHeight(0);
  assert.ok(relief > 0.09, `deep rut relief ${relief} m`);
});

test('snow roof zone is facing-gated: headliner/visors stay clean, roof skin snowy', () => {
  // Hugo 2026-12-26: in Snow cockpit view the headliner/sun visors
  // turned into a white slab. They share the roof skin's y band
  // (G82/F82 interior up to y~1.39-1.41, visors 1.27-1.32, roof skin
  // 1.30-1.44; X7 ~1.7-1.8 vs 1.73-1.83) but face down, while roof
  // skin faces up on all three models (measured mean restNorm.y
  // +0.77..+0.99 vs interior cabin-top ~-0.4). Hood/trunk zones stay
  // purely positional: their top-skin normals are largely flipped.
  const src = readFileSync(new URL('./jbeamGpuSkinning.ts', import.meta.url), 'utf8');
  const fn = src.match(/vec2 jbeamEvalSnowDirt[\s\S]*?\n      \}/);
  assert.ok(fn, 'jbeamEvalSnowDirt present in shader');
  const body = fn[0];

  const facing = body.match(
    /float roofFacing = smoothstep\((-?[0-9.]+), (-?[0-9.]+), restNorm\.y\);/
  );
  assert.ok(facing, 'roofFacing gate on restNorm.y present');
  const roof = body.match(
    /float zoneRoof = smoothstep\((-?[0-9.]+), (-?[0-9.]+), restPos\.y\) \* roofFacing;/
  );
  assert.ok(roof, 'zoneRoof is the y band times roofFacing');
  // Hood/trunk zones must NOT be facing-gated (flipped skin normals).
  for (const zone of ['zoneHood', 'zoneTrunk']) {
    const line = body.match(new RegExp(`float ${zone} = [^;]+;`));
    assert.ok(line, `${zone} present`);
    assert.ok(!line[0].includes('roofFacing'), `${zone} stays positional`);
    assert.ok(!line[0].includes('restNorm'), `${zone} ignores normals`);
  }
  assert.ok(
    body.includes('float zoneTop = max(zoneHood, max(zoneRoof, zoneTrunk));'),
    'zoneTop combines hood/roof/trunk zones'
  );

  const smoothstep = (a: number, b: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const zoneRoof = (y: number, ny: number) =>
    smoothstep(Number(roof[1]), Number(roof[2]), y) *
    smoothstep(Number(facing[1]), Number(facing[2]), ny);

  // Down-facing cabin ceiling in the roof band: exactly no snow zone.
  assert.equal(zoneRoof(1.38, -0.95), 0, 'G82/F82 headliner');
  assert.equal(zoneRoof(1.3, -0.8), 0, 'F82 sun-visor underside');
  assert.equal(zoneRoof(1.76, -0.9), 0, 'X7 headliner');
  assert.equal(zoneRoof(1.36, 0), 0, 'vertical pillar/header trim');
  // Up-facing exterior skin keeps the full zone.
  assert.equal(zoneRoof(1.4, 0.95), 1, 'G82/F82 roof crown');
  assert.equal(zoneRoof(1.78, 0.99), 1, 'X7 roof panel');
  assert.ok(zoneRoof(1.34, 0.4) > 0.99, 'roof shoulder');
  assert.ok(zoneRoof(1.35, 0.88) > 0.99, 'windshield top (wiper area)');
});

test('accumulation reaches shaders/grip at high fps (per-frame delta gate regression)', () => {
  // Mac playtest: snow fell but ground/car never whitened. Cause: the
  // controller pushed amounts only when the PER-FRAME delta exceeded
  // 0.0004, but the 52 s ground rise moves 0.00032/frame at 60 fps
  // (0.00016 at 120) — the gate never fired. Pushes must key off the
  // integrated amount vs the last applied value.
  assert.ok(1 / SNOW_GROUND_RISE_SEC / 60 < 0.0004, 'old gate dead at 60 fps');
  assert.ok(1 / SNOW_CAR_RISE_SEC / 120 < 0.0004, 'old gate dead at 120 fps');
  const ctrl = readFileSync(new URL('./BMWSceneController.ts', import.meta.url), 'utf8');
  assert.ok(ctrl.includes('appliedSnowGround'), 'tracks last applied ground amount');
  assert.ok(
    ctrl.includes('Math.abs(this.snowGroundAmount - this.appliedSnowGround) > 0.002'),
    'ground push keys off integrated amount'
  );
  assert.ok(!ctrl.includes('prevGround'), 'per-frame delta gate removed');
  // Early dusting terms: perceptible whitening in the first seconds
  // of the slow build, on every ground shader and the car body.
  for (const f of ['./buildStudio.ts', './buildLago.ts', './buildHighway.ts']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.ok(
      src.includes('smoothstep(0.01, 0.16, uSnowAmount) * 0.18'),
      `${f} early ground dusting`
    );
    assert.ok(!src.includes('1.04 - uSnowAmount * 1.18'), `${f} old invisible mask gone`);
  }
  const skin = readFileSync(new URL('./jbeamGpuSkinning.ts', import.meta.url), 'utf8');
  assert.ok(skin.includes('smoothstep(0.01, 0.20, amount) * 0.22'), 'car early dusting');
  // Falling snow density/size up (sparse on retina, pixel ratio cap 1).
  assert.ok(ctrl.includes('new GpuSnowSystem(4200)'), 'denser snowfall');
});
