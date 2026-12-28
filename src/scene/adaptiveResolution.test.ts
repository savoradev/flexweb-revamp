import test from 'node:test';
import assert from 'node:assert/strict';
import {
  adaptiveAdjustIntervalMs,
  msaaSamplesForQuality,
  nextAdaptivePixelRatio,
  nextFrameEmaMs,
} from './adaptiveResolution';

// Hugo: 150% graphics without lag, physics untouched, and (2026-12-28)
// no visible quality drop for FPS: the floor for a 150% target stays
// 125%, never 100%. Dynamic resolution must be honest: true 150%
// while the GPU keeps up, fast step-down inside 125-150% under load,
// progressive climb back when it recovers.

test('adaptive: holds true 150% while frames are fast', () => {
  assert.equal(nextAdaptivePixelRatio(1.5, 1.5, 1.25, 10), 1.5);
  assert.equal(nextAdaptivePixelRatio(1.5, 1.5, 1.25, 16.6), 1.5);
});

test('adaptive: steps down under load, never below the 125% floor', () => {
  assert.equal(nextAdaptivePixelRatio(1.5, 1.5, 1.25, 24), 1.375);
  assert.equal(nextAdaptivePixelRatio(1.375, 1.5, 1.25, 24), 1.25);
  // Even catastrophic frame times stop at 125% for a 150% target.
  assert.equal(nextAdaptivePixelRatio(1.25, 1.5, 1.25, 40), 1.25);
  assert.equal(nextAdaptivePixelRatio(1.5, 1.5, 1.25, 235), 1.25);
});

test('adaptive: very long frames step 0.25 at once (150% -> 125%)', () => {
  assert.equal(nextAdaptivePixelRatio(1.5, 1.5, 1.25, 27), 1.25);
  assert.equal(nextAdaptivePixelRatio(1.5, 1.5, 1.25, 26), 1.375);
  assert.equal(nextAdaptivePixelRatio(1.375, 1.5, 1.25, 60), 1.25);
});

test('adaptive: climbs back progressively, 0.125 at a time', () => {
  assert.equal(nextAdaptivePixelRatio(1.25, 1.5, 1.25, 11), 1.375);
  assert.equal(nextAdaptivePixelRatio(1.375, 1.5, 1.25, 11), 1.5);
  assert.equal(nextAdaptivePixelRatio(1.5, 1.5, 1.25, 11), 1.5);
  // Recovery never jumps even on near-zero frame times.
  assert.equal(nextAdaptivePixelRatio(1.25, 1.5, 1.25, 2), 1.375);
});

test('adaptive: dead band avoids oscillation at 60 fps', () => {
  for (const ms of [13.5, 15, 16.7, 18, 19.4]) {
    assert.equal(nextAdaptivePixelRatio(1.375, 1.5, 1.25, ms), 1.375);
  }
});

test('ema: reacts fast to worsening, slow to recovery', () => {
  // One 50 ms frame from a 16.6 ms EMA: alpha 0.35.
  assert.ok(Math.abs(nextFrameEmaMs(16.6, 50) - 28.29) < 1e-9);
  // Three dilated 235 ms frames (clamped to 100) push the EMA past
  // the 26 ms big-step threshold — the old code dropped >=120 ms
  // frames entirely, so this never happened.
  let ema = 16.6;
  for (let i = 0; i < 3; i++) ema = nextFrameEmaMs(ema, 235);
  assert.ok(ema > 26, `ema ${ema}`);
  assert.equal(nextAdaptivePixelRatio(1.5, 1.5, 1.25, ema), 1.25);
  // Recovery is slow: one 8 ms frame barely moves a 30 ms EMA.
  assert.ok(Math.abs(nextFrameEmaMs(30, 8) - 28.24) < 1e-9);
});

test('ema: tab-switch hitch is clamped, not pinning', () => {
  assert.equal(nextFrameEmaMs(16.6, 5000), nextFrameEmaMs(16.6, 100));
});

test('adjust interval: 250 ms down, 1000 ms up (hysteresis)', () => {
  assert.equal(adaptiveAdjustIntervalMs(24), 250);
  assert.equal(adaptiveAdjustIntervalMs(19.6), 250);
  assert.equal(adaptiveAdjustIntervalMs(19.5), 1000);
  assert.equal(adaptiveAdjustIntervalMs(11), 1000);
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
