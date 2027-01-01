import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  nextWiperMode,
  wiperAngle01,
  wiperBladeDeg,
  wiperDrive,
  WIPER_BLADES,
  WIPER_UP_FRAC,
} from './wiperSystem';

// Hugo 2026-12-26: wipers auto in rain/snow, Y cycles auto/on/off,
// and "les wipers ne bougent pas de la bonne façon" — tandem layout,
// stacked park, intermittent dwell between (not during) sweeps.

test('wiper drive: rain sweep speed + intermittent dwell, snow slower+shorter', () => {
  const full = wiperDrive('auto', 1, 0);
  assert.ok(full.running && full.dwell === 0);
  // Full rain cycle ~1.05 s (high speed ~57/min), not a blur.
  assert.ok(Math.abs(1 / full.freqHz - 1.05) < 0.02, `full cycle ${1 / full.freqHz}`);
  const drizzle = wiperDrive('auto', 0.2, 0);
  assert.ok(drizzle.running && drizzle.dwell > 0.4);
  // Intermittent: the sweep itself stays at linkage speed (~1.37 s
  // up+down); the pause is parked dwell between sweeps.
  const drizzleSweepSec = (1 - drizzle.dwell) / drizzle.freqHz;
  assert.ok(drizzleSweepSec > 1.2 && drizzleSweepSec < 1.55, `drizzle sweep ${drizzleSweepSec}`);
  assert.ok(1 / drizzle.freqHz > 2.4, 'drizzle cycle has a real pause');
  const snow = wiperDrive('auto', 0, 1);
  assert.ok(snow.running && snow.arcScale < 1 && snow.dwell > 0);
  const snowSweepSec = (1 - snow.dwell) / snow.freqHz;
  assert.ok(snowSweepSec > 1.05, 'snow sweep slower than full rain');
  assert.equal(wiperDrive('auto', 0, 0).running, false);
  assert.equal(wiperDrive('off', 1, 0).running, false);
  const manual = wiperDrive('on', 0, 0);
  assert.ok(manual.running && manual.dwell === 0 && manual.arcScale === 1);
});

test('wiper angle: crank-rocker linkage, parked in dwell, quick return', () => {
  assert.equal(wiperAngle01(0, 0.4), 0);
  assert.equal(wiperAngle01(0.39, 0.4), 0);
  // Top of sweep at the linkage dead centre: up stroke takes
  // WIPER_UP_FRAC (~51.9%) of the cycle, return is quicker.
  assert.ok(WIPER_UP_FRAC > 0.5 && WIPER_UP_FRAC < 0.55);
  assert.ok(Math.abs(wiperAngle01(WIPER_UP_FRAC, 0) - 1) < 1e-6);
  assert.ok(Math.abs(wiperAngle01(0.4 + 0.6 * WIPER_UP_FRAC, 0.4) - 1) < 1e-6);
  assert.ok(wiperAngle01(1, 0) < 1e-6);
  assert.ok(Math.abs(wiperAngle01(2 + WIPER_UP_FRAC, 0, 0.85) - 0.85) < 1e-6);
  // Monotonic up then down, zero-velocity dead centres (no snap).
  let prev = 0;
  for (let u = 0; u <= WIPER_UP_FRAC; u += 0.02) {
    const a = wiperAngle01(u, 0);
    assert.ok(a >= prev - 1e-12);
    prev = a;
  }
  prev = 1;
  for (let u = WIPER_UP_FRAC; u <= 1; u += 0.02) {
    const a = wiperAngle01(u, 0);
    assert.ok(a <= prev + 1e-12);
    prev = a;
  }
  assert.ok(wiperAngle01(0.01, 0) < 0.005, 'gentle lift-off from park');
  assert.ok(wiperAngle01(0.99, 0) < 0.005, 'gentle return to park');
  // Linkage velocity profile: slow at both ends, fastest past
  // mid-stroke; up-stroke peak late, return peak early and higher.
  const vel = (u: number) =>
    Math.abs(wiperAngle01(u + 0.001, 0) - wiperAngle01(u - 0.001, 0)) / 0.002;
  let peakUp = { u: 0, v: 0 };
  let peakDown = { u: 0, v: 0 };
  for (let u = 0.002; u < 0.998; u += 0.002) {
    const v = vel(u);
    if (u < WIPER_UP_FRAC && v > peakUp.v) peakUp = { u, v };
    if (u >= WIPER_UP_FRAC && v > peakDown.v) peakDown = { u, v };
  }
  assert.ok(peakUp.u > WIPER_UP_FRAC * 0.55, `up peak late: ${peakUp.u}`);
  assert.ok(
    peakDown.u < WIPER_UP_FRAC + (1 - WIPER_UP_FRAC) * 0.45,
    `down peak early: ${peakDown.u}`
  );
  assert.ok(peakDown.v > peakUp.v * 1.1, 'return stroke faster');
  assert.ok(vel(0.01) < peakUp.v * 0.25, 'slow leaving park');
  assert.ok(vel(WIPER_UP_FRAC - 0.01) < peakUp.v * 0.45, 'slow into reversal');
  for (let p = 0; p < 3; p += 0.013) {
    const a = wiperAngle01(p, 0.25, 0.85);
    assert.ok(a >= 0 && a <= 0.85 && Number.isFinite(a));
  }
});

test('tandem layout: park flat on cowl, top hugs driver A-pillar', () => {
  const [driver, passenger] = WIPER_BLADES;
  // Hugo 2026-12-27 "vont pas jusqu'au fond": park nearly horizontal
  // (driver 4.5deg above horizontal, passenger 1deg), driver stacked
  // above passenger; top well past vertical toward the A-pillar.
  assert.ok(driver.parkDeg >= 84 && driver.parkDeg < passenger.parkDeg);
  assert.ok(passenger.parkDeg <= 90, 'passenger parks flat, not past horizontal');
  assert.ok(driver.topDeg <= -27 && driver.topDeg < passenger.topDeg);
  assert.ok(passenger.topDeg <= -23);
  // Parallel linkage: constant offset all through the sweep (tandem,
  // never opposed/scissors), equal arcs.
  for (let a = 0; a <= 1.001; a += 0.05) {
    const d = wiperBladeDeg(0, a);
    const p = wiperBladeDeg(1, a);
    assert.ok(Math.abs(p - d - 3.5) < 1e-9, `offset at ${a}: ${p - d}`);
  }
  assert.ok(Math.abs(driver.parkDeg - driver.topDeg - 114.5) < 0.01);
  assert.ok(Math.abs(passenger.parkDeg - passenger.topDeg - 114.5) < 0.01);
  assert.equal(wiperBladeDeg(0, 0), driver.parkDeg);
  assert.equal(wiperBladeDeg(1, 1), passenger.topDeg);
  // Measured glass bboxes/pivots/tips per car (capture log
  // 2026-12-26): parked driver tip within 3 cm of the glass bottom
  // edge (was 12.6 cm), top driver tip within 13 cm of the driver
  // glass edge (was ~20-24 cm), passenger park tip at the corner.
  const cars = [
    { halfW: 0.6834, pivot: [0.2665, -0.164], tip: [0.66, 0.505] },
    { halfW: 0.6648, pivot: [0.2593, -0.1596], tip: [0.66, 0.48] },
    { halfW: 0.7663, pivot: [0.2989, -0.1839], tip: [0.71, 0.53] },
  ];
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const pivotDrop = 0.035; // rig pivot below glass bottom edge
  for (const c of cars) {
    const parkTipH = Math.cos(rad(driver.parkDeg)) * c.tip[0] - pivotDrop;
    assert.ok(parkTipH > -0.01 && parkTipH < 0.03, `park tip height ${parkTipH}`);
    const topTipX = c.pivot[0] - Math.sin(rad(driver.topDeg)) * c.tip[0];
    assert.ok(c.halfW - topTipX < 0.13, `top tip margin ${c.halfW - topTipX}`);
    assert.ok(topTipX < c.halfW, 'top tip stays on glass');
    const passParkX = c.pivot[1] - Math.sin(rad(passenger.parkDeg)) * c.tip[1];
    assert.ok(Math.abs(passParkX) < c.halfW, 'passenger park tip on glass');
    assert.ok(c.halfW - Math.abs(passParkX) < 0.06, 'passenger tip at corner');
  }
});

test('shader clearing sector constants match WIPER_BLADES', () => {
  const src = readFileSync(new URL('./jbeamGpuSkinning.ts', import.meta.url), 'utf8');
  const rad = (deg: number) => (deg * Math.PI) / 180;
  for (const [name, value] of [
    ['parkD', rad(WIPER_BLADES[0].parkDeg)],
    ['topD', rad(WIPER_BLADES[0].topDeg)],
    ['parkP', rad(WIPER_BLADES[1].parkDeg)],
    ['topP', rad(WIPER_BLADES[1].topDeg)],
  ] as const) {
    const m = src.match(new RegExp(`float ${name} = (-?[0-9.]+);`));
    assert.ok(m, `${name} present in shader`);
    assert.ok(Math.abs(Number(m[1]) - value) < 0.001, `${name} ${m[1]} vs ${value}`);
  }
  // Tandem pivots, not the old mirrored opposed pivot.
  assert.ok(src.includes('uWiperPivotXs'));
  assert.ok(!src.includes('-uWiperPivotX'));
});

test('Y key cycle auto -> on -> off -> auto', () => {
  assert.equal(nextWiperMode('auto'), 'on');
  assert.equal(nextWiperMode('on'), 'off');
  assert.equal(nextWiperMode('off'), 'auto');
});
