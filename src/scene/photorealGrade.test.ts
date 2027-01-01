import assert from 'node:assert/strict';
import test from 'node:test';
import { clarityForQuality, photorealGradeParams } from './photorealGrade';

test('DRFT photo grade: rain strongest, snow gentlest, values bounded', () => {
  const rain = photorealGradeParams('daylight', 'rain', 'grid');
  const clear = photorealGradeParams('daylight', 'clear', 'grid');
  const snow = photorealGradeParams('daylight', 'snow', 'grid');
  assert.ok(rain.photo > clear.photo);
  assert.ok(snow.photo < clear.photo);
  assert.ok(rain.saturation < clear.saturation);
  for (const p of [rain, clear, snow]) {
    assert.ok(p.photo >= 0 && p.photo <= 1);
    assert.ok(p.warm >= 0 && p.warm <= 1);
    assert.ok(p.night >= 0 && p.night <= 1);
  }
});

test('Lago daylight is frank day (no blue-hour amber), dusk warm, night lifts blacks', () => {
  assert.equal(
    photorealGradeParams('daylight', 'clear', 'forest').warm,
    photorealGradeParams('daylight', 'clear', 'grid').warm
  );
  assert.ok(photorealGradeParams('daylight', 'clear', 'forest').warm < 0.4);
  assert.ok(photorealGradeParams('dark', 'clear', 'grid').warm > 0.6);
  assert.equal(photorealGradeParams('daylight', 'clear', 'grid').night, 0);
  assert.equal(photorealGradeParams('midnight', 'rain', 'highway').night, 1);
  assert.ok(
    photorealGradeParams('midnight', 'clear', 'grid').grain >
      photorealGradeParams('daylight', 'clear', 'grid').grain
  );
});

test('clarity is quality-gated, off on low', () => {
  assert.equal(clarityForQuality('low', false), 0);
  assert.ok(clarityForQuality('medium', false) < clarityForQuality('high', false));
  assert.ok(clarityForQuality('high', false) < clarityForQuality('ultra', false));
  assert.ok(clarityForQuality('ultra', true) < clarityForQuality('ultra', false));
});
