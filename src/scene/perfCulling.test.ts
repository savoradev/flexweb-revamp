import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chunkVisible,
  trafficFarTier,
  trafficLodTier,
} from './perfCulling';

// Hugo 2026-12-28: >= 30 FPS everywhere without visible quality loss.
// Traffic was 158-251 draws / 426-466k tris per AI car, frustumCulled
// off, so every car drew in full at any distance. These thresholds
// keep the detailed model where it is actually readable on screen.

test('traffic LOD: detailed near, merged far, hidden past fog', () => {
  assert.equal(trafficLodTier(20, 'far', 520, false), 'near');
  assert.equal(trafficLodTier(120, 'near', 520, false), 'far');
  assert.equal(trafficLodTier(600, 'far', 520, false), 'hidden');
  // Lago exponential fog never fully closes: far cars stay merged.
  assert.equal(trafficLodTier(600, 'far', Infinity, false), 'far');
});

test('traffic LOD: hysteresis prevents boundary oscillation', () => {
  // Approaching: stays merged until 58 m.
  assert.equal(trafficLodTier(65, 'far', 520, false), 'far');
  assert.equal(trafficLodTier(57, 'far', 520, false), 'near');
  // Receding: stays detailed until 72 m.
  assert.equal(trafficLodTier(65, 'near', 520, false), 'near');
  assert.equal(trafficLodTier(73, 'near', 520, false), 'far');
});

test('traffic LOD: crashed cars always stay detailed', () => {
  assert.equal(trafficLodTier(300, 'far', 520, true), 'near');
  assert.equal(trafficLodTier(900, 'hidden', 520, true), 'near');
});

test('traffic far tier: cheaper merged shell at long range', () => {
  assert.equal(trafficFarTier(100, 1), 1);
  assert.equal(trafficFarTier(200, 1), 2);
  assert.equal(trafficFarTier(160, 2), 2);
  assert.equal(trafficFarTier(140, 2), 1);
});

test('chunk visibility: fog distance plus radius, with hysteresis', () => {
  assert.equal(chunkVisible(200, 40, 320, false), true);
  assert.equal(chunkVisible(400, 40, 320, false), false);
  // Was visible: survives 18 m past the boundary, then hides.
  assert.equal(chunkVisible(375, 40, 320, true), true);
  assert.equal(chunkVisible(385, 40, 320, true), false);
});
