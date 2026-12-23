import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { SoftBodyCarPhysics } from './softBodyPhysics';
import { CarMeshDeformer } from './meshDeformer';
import { ReplayRingBuffer, REPLAY_MAX_TRAFFIC, REPLAY_TRAFFIC_STRIDE } from './replayBuffer';

/**
 * Hugo 2026-12-23, after testing the Replay button on the PR #3 preview:
 * « il y a que les roues qui font le replay » — during playback only the
 * wheels redid the approach/crash, the body stayed frozen as the wreck.
 *
 * Cause: playback rewrote the cage node positions, but the live phase is
 * 'settled' and CarMeshDeformer.update() early-outs once the settled
 * wreck is finalized, so the skinning upload never happened. Wheels are
 * positioned separately per frame, hence wheels-only replay.
 *
 * This test drives the real record -> playback path headlessly: record a
 * crash into the ring buffer, settle, finalize the deformer, then apply
 * recorded frames the way stepReplayPlayback does (applyNodePositions +
 * forced deformer update) and check the body vertices actually follow —
 * approach pose, then exact live-wreck restore on exit.
 */
test('Replay playback: body vertices follow recorded frames, live wreck restored exactly', () => {
  const sim = new SoftBodyCarPhysics();
  sim.launchCrash(64, 1.0, 'offset40', 7);

  const buffer = new ReplayRingBuffer(sim.nodes.length);
  const scratch = new Float32Array(sim.nodes.length * 3);
  const traffic = new Float32Array(REPLAY_MAX_TRAFFIC * REPLAY_TRAFFIC_STRIDE);
  let t = 0;
  for (let f = 0; f < 360; f++) {
    sim.step(1 / 60);
    t += 1 / 60;
    if (f % 2 === 0) {
      sim.copyNodePositions(scratch);
      buffer.push(t, scratch, null, 0, false, 0, 820);
    }
  }
  assert.equal(sim.phase, 'settled');
  assert.ok(sim.hasImpacted);
  assert.ok(buffer.frameCount > 100);

  // Minimal body: one front panel mesh in a body assembly (CPU skinning
  // path; the settled gate sits before the GPU/CPU split, so both paths
  // share the exact code under test).
  const bodyAssembly = new THREE.Group();
  const geom = new THREE.BoxGeometry(1.6, 0.5, 0.4);
  geom.translate(0, 0.7, 2.1);
  const mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial());
  bodyAssembly.add(mesh);
  const deformer = new CarMeshDeformer(
    bodyAssembly,
    [],
    sim,
    [{ mesh, panel: 'body' }],
    bodyAssembly
  );

  const centroidZ = (): number => {
    const pos = geom.getAttribute('position');
    let sum = 0;
    for (let i = 0; i < pos.count; i++) sum += pos.getZ(i);
    return sum / pos.count;
  };

  // Live wreck, finalized: plain updates are the settled early-out.
  deformer.update(sim);
  deformer.update(sim);
  const wreckZ = centroidZ();

  // Snapshot live state exactly like startReplay does.
  const liveSnapshot = new Float32Array(sim.nodes.length * 3);
  sim.copyNodePositions(liveSnapshot);

  // Playback frame 1: recorded approach (car intact, metres from wall).
  const meta = buffer.sample(buffer.startTimeSec(), scratch, traffic);
  assert.ok(meta);
  sim.applyNodePositions(scratch);

  // The old behaviour: a plain update in settled phase uploads nothing,
  // body stays at the wreck while wheels move. Lock that gate in so the
  // forced path below is proven to be what fixes it.
  deformer.update(sim);
  assert.ok(
    Math.abs(centroidZ() - wreckZ) < 1e-6,
    `plain settled update should stay finalized (z=${centroidZ()} vs wreck ${wreckZ})`
  );

  // Forced playback update: body must jump back to the approach pose.
  deformer.update(sim, true, true);
  const approachZ = centroidZ();
  assert.ok(
    wreckZ - approachZ > 0.5,
    `body should replay the approach (approach z=${approachZ.toFixed(2)}, wreck z=${wreckZ.toFixed(2)})`
  );

  // Mid-playback frame near impact: body between approach and wreck.
  buffer.sample(buffer.endTimeSec() - 0.05, scratch, traffic);
  sim.applyNodePositions(scratch);
  deformer.update(sim, true, true);
  const lateZ = centroidZ();
  assert.ok(
    lateZ > approachZ + 0.4,
    `body should progress toward the wall (late z=${lateZ.toFixed(2)}, approach z=${approachZ.toFixed(2)})`
  );

  // Exit replay: restore live snapshot + forced update = exact wreck.
  sim.applyNodePositions(liveSnapshot);
  deformer.update(sim, true, true);
  assert.ok(
    Math.abs(centroidZ() - wreckZ) < 1e-4,
    `live wreck restored exactly (z=${centroidZ()} vs wreck ${wreckZ})`
  );
});
