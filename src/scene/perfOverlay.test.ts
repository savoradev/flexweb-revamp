import test from 'node:test';
import assert from 'node:assert/strict';
import { PerfStatsTracker } from './perfOverlay';

test('perf tracker: avg, fps, worst and hitch counters', () => {
  const t = new PerfStatsTracker();
  for (const ms of [16, 16, 40, 80]) t.record(ms);
  const s = t.snapshot();
  assert.equal(s.frames, 4);
  assert.equal(s.avgFrameMs, 38);
  assert.ok(Math.abs(s.fps - 1000 / 38) < 1e-9);
  assert.equal(s.worstFrameMs, 80);
  assert.equal(s.lastFrameMs, 80);
  assert.equal(s.framesOver33Ms, 2);
  assert.equal(s.framesOver50Ms, 1);
});

test('perf tracker: dilated playtest frames are all counted', () => {
  // ~6 s real for ~75 m at 160 km/h implies ~235 ms frames: every one
  // must land in both hitch counters, none may be filtered out.
  const t = new PerfStatsTracker();
  for (let i = 0; i < 25; i++) t.record(235);
  const s = t.snapshot();
  assert.equal(s.framesOver33Ms, 25);
  assert.equal(s.framesOver50Ms, 25);
  assert.ok(s.fps < 5);
});

test('perf tracker: reset zeroes, junk input ignored', () => {
  const t = new PerfStatsTracker();
  t.record(50);
  t.record(0);
  t.record(Number.NaN);
  t.record(Number.POSITIVE_INFINITY);
  assert.equal(t.snapshot().frames, 1);
  t.reset();
  const s = t.snapshot();
  assert.equal(s.frames, 0);
  assert.equal(s.avgFrameMs, 0);
  assert.equal(s.fps, 0);
  assert.equal(s.worstFrameMs, 0);
});
