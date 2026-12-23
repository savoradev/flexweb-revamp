import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ReplayRingBuffer,
  REPLAY_CAPACITY_FRAMES,
  REPLAY_MAX_TRAFFIC,
  REPLAY_TRAFFIC_STRIDE,
} from './replayBuffer';

function frameNodes(nodeCount: number, x: number): Float32Array {
  const a = new Float32Array(nodeCount * 3);
  for (let i = 0; i < nodeCount; i++) {
    a[i * 3] = x + i;
    a[i * 3 + 1] = i * 0.5;
    a[i * 3 + 2] = -x;
  }
  return a;
}

test('Replay buffer: capacity wraps, oldest frames dropped, order preserved', () => {
  const buf = new ReplayRingBuffer(4, 10);
  for (let f = 0; f < 25; f++) {
    buf.push(f / 30, frameNodes(4, f), null, 0, false, f * 4, 900);
  }
  assert.equal(buf.frameCount, 10);
  assert.ok(Math.abs(buf.durationSec() - 9 / 30) < 1e-9);
  const out = new Float32Array(12);
  const traffic = new Float32Array(REPLAY_MAX_TRAFFIC * REPLAY_TRAFFIC_STRIDE);
  const first = buf.sample(buf.startTimeSec(), out, traffic);
  assert.ok(first);
  assert.equal(out[0], 15); // frame 15 is oldest retained
  const last = buf.sample(buf.endTimeSec(), out, traffic);
  assert.ok(last);
  assert.equal(out[0], 24);
  assert.equal(last.speedKmh, 96);
});

test('Replay buffer: interpolation between frames + clamping outside span', () => {
  const buf = new ReplayRingBuffer(2, 100);
  buf.push(0, frameNodes(2, 0), null, 0, false, 0, 820);
  buf.push(1, frameNodes(2, 10), null, 0, true, 100, 4000);
  const out = new Float32Array(6);
  const traffic = new Float32Array(REPLAY_MAX_TRAFFIC * REPLAY_TRAFFIC_STRIDE);
  const mid = buf.sample(0.5, out, traffic);
  assert.ok(mid);
  assert.equal(out[0], 5);
  assert.equal(out[2], -5);
  assert.equal(mid.hazardsOn, true); // nearer frame (alpha = 0.5 -> B)
  buf.sample(-100, out, traffic);
  assert.equal(out[0], 0);
  buf.sample(100, out, traffic);
  assert.equal(out[0], 10);
});

test('Replay buffer: traffic poses interpolate by id, recycled ids snap', () => {
  const buf = new ReplayRingBuffer(1, 100);
  const tA = new Float32Array(REPLAY_TRAFFIC_STRIDE * 2);
  // car 7 at x=0 yaw=3.0 ; car 9 at x=50
  tA.set([7, 0, 0, 10, 3.0, 0, 0, 1, 9, 50, 0, 0, 0, 0, 0, 0]);
  const tB = new Float32Array(REPLAY_TRAFFIC_STRIDE * 2);
  // car 7 moved to x=4, yaw wrapped to -3.0 ; car 9 replaced by car 11
  tB.set([7, 4, 0, 14, -3.0, 0, 0, 1, 11, -30, 0, 0, 0, 0, 0, 0]);
  buf.push(0, frameNodes(1, 0), tA, 2, false, 0, 820);
  buf.push(1, frameNodes(1, 1), tB, 2, false, 0, 820);
  const out = new Float32Array(3);
  const traffic = new Float32Array(REPLAY_MAX_TRAFFIC * REPLAY_TRAFFIC_STRIDE);
  const meta = buf.sample(0.5, out, traffic);
  assert.ok(meta);
  assert.equal(meta.trafficCount, 2);
  // Find car 7 in output
  let car7: number[] | null = null;
  for (let c = 0; c < meta.trafficCount; c++) {
    const b = c * REPLAY_TRAFFIC_STRIDE;
    if (traffic[b] === 7) car7 = Array.from(traffic.subarray(b, b + REPLAY_TRAFFIC_STRIDE));
  }
  assert.ok(car7);
  assert.ok(Math.abs(car7[1] - 2) < 1e-6, `x interpolated, got ${car7[1]}`);
  assert.ok(Math.abs(car7[3] - 12) < 1e-6, `z interpolated, got ${car7[3]}`);
  // Yaw takes shortest arc through +/-PI, never through 0
  assert.ok(Math.abs(Math.abs(car7[4]) - Math.PI) < 0.15, `yaw shortest arc, got ${car7[4]}`);
});

test('Replay buffer: empty + clear + bounded memory for the real cage size', () => {
  const buf = new ReplayRingBuffer(118);
  const out = new Float32Array(118 * 3);
  const traffic = new Float32Array(REPLAY_MAX_TRAFFIC * REPLAY_TRAFFIC_STRIDE);
  assert.equal(buf.sample(0, out, traffic), null);
  assert.equal(buf.durationSec(), 0);
  buf.push(0, frameNodes(118, 0), null, 0, false, 0, 820);
  buf.clear();
  assert.equal(buf.frameCount, 0);
  assert.equal(buf.sample(0, out, traffic), null);
  // 450 frames x 118 nodes x 3 floats + traffic: well under 1 MB
  assert.ok(buf.byteSize < 1024 * 1024, `byteSize ${buf.byteSize}`);
  assert.equal(REPLAY_CAPACITY_FRAMES, 450);
});
