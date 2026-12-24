import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ReplayRingBuffer,
  REPLAY_CAPACITY_FRAMES,
  REPLAY_DAMAGE_OFFSET,
  REPLAY_DEBRIS_OFFSET,
  REPLAY_DETACHED_OFFSET,
  REPLAY_MAX_TRAFFIC,
  REPLAY_TRAFFIC_STRIDE,
  REPLAY_VISUAL_STRIDE,
  REPLAY_WHEEL_OFFSET,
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
  // 450 frames x (nodes + node damage + visual channel + traffic): bounded
  assert.ok(buf.byteSize < 5 * 1024 * 1024, `byteSize ${buf.byteSize}`);
  assert.equal(REPLAY_CAPACITY_FRAMES, 450);
});

// Hugo 2026-12-24: « Les roues ne bouge pas, les débris sont toujours au
// sol et la voiture est déjà déformée » — the visual channel must carry
// wheel spin/pose, damage, detached panels and debris, with debris and
// detached parts absent during the approach and present after impact.
test('Replay buffer: visual channel rewinds wheels, damage, debris, detached', () => {
  const buf = new ReplayRingBuffer(2, 100);
  const mkVisual = (spin: number, z: number, damage: number, withDebris: boolean) => {
    const v = new Float32Array(REPLAY_VISUAL_STRIDE);
    for (let d = 0; d < 96; d++) v[REPLAY_DEBRIS_OFFSET + d * 11] = -1;
    const w = REPLAY_WHEEL_OFFSET;
    v[w + 2] = z; v[w + 6] = 1; v[w + 7] = spin; v[w + 8] = 1;
    v[REPLAY_DAMAGE_OFFSET] = damage;
    v[REPLAY_DAMAGE_OFFSET + 10] = withDebris ? 3 : 0;
    if (withDebris) {
      const det = REPLAY_DETACHED_OFFSET;
      v[det] = 0; v[det + 1] = 0.5; v[det + 2] = 0.2; v[det + 3] = 103; v[det + 7] = 1;
      const deb = REPLAY_DEBRIS_OFFSET;
      v[deb] = 0; v[deb + 1] = 5; v[deb + 2] = 1; v[deb + 3] = 0.05; v[deb + 4] = 102;
      v[deb + 8] = v[deb + 9] = v[deb + 10] = 1;
    }
    return v;
  };
  const ns0 = new Float32Array(6);
  const ns1 = new Float32Array([1, 0.5, 0.8, 0.9, 0.4, 0.7]);
  buf.push(0, frameNodes(2, 0), null, 0, false, 64, 3000, mkVisual(0, 90, 0, false), ns0, false);
  buf.push(10, frameNodes(2, 10), null, 0, true, 0, 820, mkVisual(40, 102, 1, true), ns1, true);
  const out = new Float32Array(6);
  const traffic = new Float32Array(REPLAY_MAX_TRAFFIC * REPLAY_TRAFFIC_STRIDE);
  const visual = new Float32Array(REPLAY_VISUAL_STRIDE);
  const nodeState = new Float32Array(6);

  const start = buf.sample(0, out, traffic, visual, nodeState);
  assert.ok(start && !start.impacted);
  assert.equal(visual[REPLAY_WHEEL_OFFSET + 7], 0, 'wheel spin at approach start');
  assert.equal(visual[REPLAY_DAMAGE_OFFSET], 0, 'no damage at approach start');
  assert.equal(visual[REPLAY_DETACHED_OFFSET + 7], 0, 'no detached panel before impact');
  assert.equal(visual[REPLAY_DEBRIS_OFFSET], -1, 'clean ground before impact');
  assert.equal(nodeState[0], 0, 'node damage rewound');

  const mid = buf.sample(5, out, traffic, visual, nodeState);
  assert.ok(mid);
  assert.ok(Math.abs(visual[REPLAY_WHEEL_OFFSET + 7] - 20) < 1e-6, 'wheel spin interpolates');
  assert.ok(Math.abs(visual[REPLAY_WHEEL_OFFSET + 2] - 96) < 1e-6, 'wheel travels with car');

  const end = buf.sample(10, out, traffic, visual, nodeState);
  assert.ok(end && end.impacted);
  assert.equal(visual[REPLAY_WHEEL_OFFSET + 7], 40);
  assert.equal(visual[REPLAY_DAMAGE_OFFSET], 1);
  assert.equal(visual[REPLAY_DETACHED_OFFSET + 7], 1, 'detached panel after impact');
  assert.equal(visual[REPLAY_DEBRIS_OFFSET], 0, 'debris present after impact');
  assert.equal(nodeState[0], 1);

  // Playback window anchors on the impact, not on when Replay is pressed.
  assert.equal(buf.firstImpactTimeSec(), 10);
  assert.equal(buf.replayStartTimeSec(6), 4);
});
