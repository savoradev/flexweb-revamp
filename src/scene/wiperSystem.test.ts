import test from 'node:test';
import assert from 'node:assert/strict';
import { nextWiperMode, wiperAngle01, wiperDrive } from './wiperSystem';

// Hugo 2026-12-26: wipers auto in rain/snow, Y cycles auto/on/off.

test('wiper drive: rain frequency/dwell, snow slower+shorter, park clear', () => {
  const full = wiperDrive('auto', 1, 0);
  assert.ok(full.running && Math.abs(full.freqHz - 0.9) < 1e-9 && full.dwell === 0);
  const drizzle = wiperDrive('auto', 0.2, 0);
  assert.ok(drizzle.running && drizzle.freqHz < full.freqHz && drizzle.dwell > 0.3);
  const snow = wiperDrive('auto', 0, 1);
  assert.ok(snow.running && snow.freqHz < full.freqHz && snow.arcScale < 1);
  assert.equal(wiperDrive('auto', 0, 0).running, false);
  assert.equal(wiperDrive('off', 1, 0).running, false);
  assert.ok(wiperDrive('on', 0, 0).running);
});

test('wiper angle: parked in dwell, full sweep mid-cycle, wraps', () => {
  assert.equal(wiperAngle01(0, 0.4), 0);
  assert.equal(wiperAngle01(0.39, 0.4), 0);
  assert.ok(Math.abs(wiperAngle01(0.7, 0.4) - 1) < 1e-9);
  assert.ok(Math.abs(wiperAngle01(0.5, 0) - 1) < 1e-9);
  assert.equal(wiperAngle01(1, 0), 0);
  assert.ok(Math.abs(wiperAngle01(2.5, 0, 0.82) - 0.82) < 1e-9);
  for (let p = 0; p < 3; p += 0.013) {
    const a = wiperAngle01(p, 0.25, 0.82);
    assert.ok(a >= 0 && a <= 0.82 && Number.isFinite(a));
  }
});

test('Y key cycle auto -> on -> off -> auto', () => {
  assert.equal(nextWiperMode('auto'), 'on');
  assert.equal(nextWiperMode('on'), 'off');
  assert.equal(nextWiperMode('off'), 'auto');
});
