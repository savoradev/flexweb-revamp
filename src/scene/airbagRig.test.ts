import test from 'node:test';
import assert from 'node:assert/strict';
import { airbagCurtainY } from './loadGltfCar';

// Playtest: Hyper GT beige side-curtain airbags showed on the roof
// after a 150 km/h crash. The curtain centre used a coupe-oriented
// floor (1.07 m) while the Hyper roof peaks at ~1.22 m, so once the
// cabin crushed the curtains poked through the roof skin.
test('airbag curtain stays below the measured roof on low cars', () => {
  // Hyper GT: steer ~0.75 m, roof ~1.22 m -> centre <= 1.02 m,
  // curtain half-height ~0.06 m keeps the top ~14 cm under the peak.
  const hyper = airbagCurtainY(0.75, 1.22);
  assert.ok(hyper <= 1.02 + 1e-9, `hyper curtain ${hyper}`);
  assert.ok(hyper + 0.06 < 1.22 - 0.1, 'curtain top clear of roof skin');
  // Coupe/SUV roofs are tall enough that the classic placement stands.
  assert.equal(airbagCurtainY(0.79, 1.39), Math.max(1.07, 0.79 + 0.29));
  assert.equal(airbagCurtainY(0.95, 1.78), 0.95 + 0.29);
  // No measured roof: previous behaviour, never NaN.
  assert.equal(airbagCurtainY(0.79), Math.max(1.07, 0.79 + 0.29));
  assert.ok(Number.isFinite(airbagCurtainY(0.79, Number.NaN)));
});
