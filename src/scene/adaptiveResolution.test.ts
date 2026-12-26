import test from 'node:test';
import assert from 'node:assert/strict';
import {
  msaaSamplesForQuality,
  nextAdaptivePixelRatio,
} from './adaptiveResolution';

// Hugo: 150% graphics without lag, physics untouched. Dynamic
// resolution must be honest: true 150% while the GPU keeps up, brief
// step-downs to a 125% floor under load, back up when it recovers.

test('adaptive: holds true 150% while frames are fast', () => {
  assert.equal(nextAdaptivePixelRatio(1.5, 1.5, 1.25, 10), 1.5);
  assert.equal(nextAdaptivePixelRatio(1.5, 1.5, 1.25, 16.6), 1.5);
});

test('adaptive: steps down under load, never below the 125% floor', () => {
  assert.equal(nextAdaptivePixelRatio(1.5, 1.5, 1.25, 24), 1.375);
  assert.equal(nextAdaptivePixelRatio(1.375, 1.5, 1.25, 24), 1.25);
  assert.equal(nextAdaptivePixelRatio(1.25, 1.5, 1.25, 40), 1.25);
});

test('adaptive: climbs back to target when frames recover', () => {
  assert.equal(nextAdaptivePixelRatio(1.25, 1.5, 1.25, 11), 1.375);
  assert.equal(nextAdaptivePixelRatio(1.375, 1.5, 1.25, 11), 1.5);
  assert.equal(nextAdaptivePixelRatio(1.5, 1.5, 1.25, 11), 1.5);
});

test('adaptive: dead band avoids oscillation at 60 fps', () => {
  for (const ms of [13.5, 15, 16.7, 18, 19.4]) {
    assert.equal(nextAdaptivePixelRatio(1.375, 1.5, 1.25, ms), 1.375);
  }
});

test('msaa: capped at high pixel ratios, full at 100%', () => {
  assert.equal(msaaSamplesForQuality('ultra', 1.0, false), 8);
  assert.equal(msaaSamplesForQuality('ultra', 1.5, false), 2);
  assert.equal(msaaSamplesForQuality('ultra', 2.0, false), 2);
  assert.equal(msaaSamplesForQuality('high', 1.0, false), 4);
  assert.equal(msaaSamplesForQuality('high', 1.5, false), 2);
  assert.equal(msaaSamplesForQuality('medium', 1.5, false), 2);
  assert.equal(msaaSamplesForQuality('ultra', 1.5, true), 0);
});
