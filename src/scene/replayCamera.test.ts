import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ReplayCamBasis,
  ReplayCamVec,
  rigidReplayOnboardCamera,
  translateReplayOrbitCamera,
} from './replayCamera';

// Hugo: "quand je fais replay je peux pas bouger la caméra je la bouge
// mais elle se force a se remettre normalement" — the playback used to
// rewrite the default chase/onboard framing every frame, erasing the
// user's orbit. These tests pin the replacement behaviour: once the
// user grabs the camera, their chosen offset persists for the whole
// playback while the camera follows the replayed car.

const vec = (x: number, y: number, z: number): ReplayCamVec => ({ x, y, z });

function basisFromYaw(yawRad: number): ReplayCamBasis {
  // Forward = +Z rotated by yaw around Y, right = +X rotated likewise.
  const s = Math.sin(yawRad);
  const c = Math.cos(yawRad);
  return {
    rx: c, ry: 0, rz: -s,
    ux: 0, uy: 1, uz: 0,
    fx: s, fy: 0, fz: c,
  };
}

test('replay orbit: user angle/distance/pan persist while the car moves', () => {
  // User orbited to a front-left 3/4 view, 9 m out, panned target 1 m
  // to the side of the cabin. Default chase would sit behind the car.
  let anchor = vec(0, 0.65, 80);
  const camera = vec(-6.4, 2.6, 86.4);
  const target = vec(1.0, 0.8, 80);
  const camOffset = vec(camera.x - anchor.x, camera.y - anchor.y, camera.z - anchor.z);
  const tgtOffset = vec(target.x - anchor.x, target.y - anchor.y, target.z - anchor.z);
  const azimuth = Math.atan2(camera.x - anchor.x, camera.z - anchor.z);

  // Approach at speed, impact, car slides sideways and settles.
  const path = [
    vec(0, 0.65, 88),
    vec(0.1, 0.66, 96),
    vec(0.4, 0.7, 101.5),
    vec(1.8, 0.62, 102.3),
    vec(3.1, 0.65, 102.1),
    vec(3.4, 0.65, 101.9),
  ];
  for (const next of path) {
    translateReplayOrbitCamera(camera, target, anchor, next);
    anchor = next;
    // Exact offset preservation: no drift toward the default framing,
    // no recentering of the panned target onto the cabin.
    assert.ok(Math.abs(camera.x - anchor.x - camOffset.x) < 1e-9);
    assert.ok(Math.abs(camera.y - anchor.y - camOffset.y) < 1e-9);
    assert.ok(Math.abs(camera.z - anchor.z - camOffset.z) < 1e-9);
    assert.ok(Math.abs(target.x - anchor.x - tgtOffset.x) < 1e-9);
    assert.ok(Math.abs(target.z - anchor.z - tgtOffset.z) < 1e-9);
    assert.ok(
      Math.abs(Math.atan2(camera.x - anchor.x, camera.z - anchor.z) - azimuth) < 1e-9,
      'world viewing angle must not swing back behind the car'
    );
  }
});

test('replay orbit: camera never sinks below the ground clamp', () => {
  const camera = vec(5, 0.5, 90);
  const target = vec(0, 0.65, 95);
  translateReplayOrbitCamera(camera, target, vec(0, 1.4, 95), vec(0, 0.65, 96));
  assert.equal(camera.y, 0.35);
});

test('replay onboard: look direction stays fixed relative to the cabin as the car spins', () => {
  // Eye at the driver seat, user looking left toward the A-pillar /
  // side window instead of straight ahead.
  let anchor = vec(0, 0.65, 90);
  let basis = basisFromYaw(0);
  const camera = vec(0.34, 1.06, 89.66);
  const target = vec(-2.6, 0.95, 90.4);
  const eyeDist = Math.hypot(
    target.x - camera.x,
    target.y - camera.y,
    target.z - camera.z
  );

  // Car yaws through the impact and ends up facing back down the lane.
  const frames: Array<[ReplayCamVec, number]> = [
    [vec(0, 0.65, 97), 0.05],
    [vec(0.3, 0.68, 101.8), 0.6],
    [vec(1.6, 0.66, 102.4), 1.9],
    [vec(2.8, 0.65, 101.7), Math.PI],
  ];
  for (const [nextAnchor, yaw] of frames) {
    const nextBasis = basisFromYaw(yaw);
    rigidReplayOnboardCamera(camera, target, anchor, basis, nextAnchor, nextBasis);
    anchor = nextAnchor;
    basis = nextBasis;

    // Eye offset in car-local coordinates is invariant: still in the
    // seat, never lagging behind or pushed through the windshield.
    const ox = camera.x - anchor.x;
    const oy = camera.y - anchor.y;
    const oz = camera.z - anchor.z;
    const localRight = ox * basis.rx + oy * basis.ry + oz * basis.rz;
    const localUp = ox * basis.ux + oy * basis.uy + oz * basis.uz;
    const localFwd = ox * basis.fx + oy * basis.fy + oz * basis.fz;
    assert.ok(Math.abs(localRight - 0.34) < 1e-9, `eye right ${localRight}`);
    assert.ok(Math.abs(localUp - 0.41) < 1e-9, `eye up ${localUp}`);
    assert.ok(Math.abs(localFwd - -0.34) < 1e-9, `eye fwd ${localFwd}`);

    // Look target keeps its car-local offset too: still looking left,
    // not forced back to straight ahead, same eye-target distance.
    const tx = target.x - anchor.x;
    const ty = target.y - anchor.y;
    const tz = target.z - anchor.z;
    assert.ok(Math.abs(tx * basis.rx + ty * basis.ry + tz * basis.rz - -2.6) < 1e-9);
    assert.ok(Math.abs(tx * basis.fx + ty * basis.fy + tz * basis.fz - 0.4) < 1e-9);
    const dist = Math.hypot(target.x - camera.x, target.y - camera.y, target.z - camera.z);
    assert.ok(Math.abs(dist - eyeDist) < 1e-9);
  }
});

test('replay onboard: unchanged pose is an identity transform', () => {
  const anchor = vec(3, 0.65, 102);
  const basis = basisFromYaw(0.7);
  const camera = vec(3.4, 1.1, 101.5);
  const target = vec(4.2, 0.9, 105);
  rigidReplayOnboardCamera(camera, target, anchor, basis, { ...anchor }, { ...basis });
  assert.ok(Math.abs(camera.x - 3.4) < 1e-12);
  assert.ok(Math.abs(camera.y - 1.1) < 1e-12);
  assert.ok(Math.abs(camera.z - 101.5) < 1e-12);
  assert.ok(Math.abs(target.x - 4.2) < 1e-12);
  assert.ok(Math.abs(target.z - 105) < 1e-12);
});
