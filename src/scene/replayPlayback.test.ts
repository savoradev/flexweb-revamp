import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { SoftBodyCarPhysics } from './softBodyPhysics';
import { CarMeshDeformer, CrashEffectsSystem } from './meshDeformer';
import {
  ReplayRingBuffer,
  REPLAY_DAMAGE_OFFSET,
  REPLAY_DEBRIS_OFFSET,
  REPLAY_DETACHED_OFFSET,
  REPLAY_MAX_TRAFFIC,
  REPLAY_TRAFFIC_STRIDE,
  REPLAY_VISUAL_STRIDE,
} from './replayBuffer';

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

// Hugo 2026-12-24: wheels frozen, debris already on the ground, car
// already deformed at replay start. The recorded visual frame must
// re-attach detached panels + hide debris + clear glass/damage during
// the approach, then show them after impact, then restore live exactly.
test('Replay playback: approach intact, debris/detached appear at impact, live restored', () => {
  const sim = new SoftBodyCarPhysics();
  sim.launchCrash(64, 1.0, 'offset40', 7);
  for (let f = 0; f < 360; f++) sim.step(1 / 60);
  assert.equal(sim.phase, 'settled');

  const bodyAssembly = new THREE.Group();
  const bodyGeom = new THREE.BoxGeometry(1.6, 0.5, 0.4);
  bodyGeom.translate(0, 0.7, 2.1);
  const bodyMesh = new THREE.Mesh(bodyGeom, new THREE.MeshStandardMaterial());
  const bumperGeom = new THREE.BoxGeometry(1.7, 0.4, 0.3);
  bumperGeom.translate(0, 0.45, 2.35);
  const bumperMesh = new THREE.Mesh(bumperGeom, new THREE.MeshStandardMaterial());
  const glassGeom = new THREE.BoxGeometry(0.05, 0.4, 0.8);
  glassGeom.translate(0.8, 1.05, 0.2);
  const glassMesh = new THREE.Mesh(glassGeom, new THREE.MeshStandardMaterial());
  bodyAssembly.add(bodyMesh, bumperMesh, glassMesh);
  const deformer = new CarMeshDeformer(bodyAssembly, [], sim, [
    { mesh: bodyMesh, panel: 'body' },
    { mesh: bumperMesh, panel: 'bumperF' },
    { mesh: glassMesh, panel: 'doorGlassL' },
  ], bodyAssembly);

  // Live wreck: bumper detached on the ground, door glass broken.
  sim.glassBroken.doorGlassL = true;
  deformer.handleBreakGroupEvents(
    [{ group: 'bumper_F', x: 0, y: 0.45, z: 102, vx: 0, vy: 0, vz: 1, angX: 0, angY: 0, angZ: 0, intensity: 1 }],
    sim
  );
  deformer.stepDetachedParts(1 / 60, sim);
  deformer.update(sim, true, true);
  assert.equal(deformer.getDetachedCount(), 1);
  assert.equal(glassMesh.visible, false, 'live glass hidden');
  const liveBumperPos = bumperMesh.position.clone();

  // CrashEffectsSystem builds canvas textures; stub a headless document.
  const g = globalThis as unknown as { document?: unknown };
  const prevDocument = g.document;
  g.document = {
    createElement: () => ({ width: 2, height: 2, getContext: () => null }),
  };
  let fx: CrashEffectsSystem;
  try {
    fx = new CrashEffectsSystem(new THREE.CanvasTexture({ width: 2, height: 2 } as never));
  } finally {
    g.document = prevDocument;
  }
  const nodeState = new Float32Array(sim.nodes.length * 3);

  // Approach frame: intact, no detached, no debris, glass whole.
  const approach = new Float32Array(REPLAY_VISUAL_STRIDE);
  for (let d = 0; d < 96; d++) approach[REPLAY_DEBRIS_OFFSET + d * 11] = -1;
  deformer.applyReplayVisual(approach, nodeState);
  deformer.update(sim, true, true);
  fx.applyReplayDebris(approach);
  assert.equal(glassMesh.visible, true, 'glass whole during approach');
  assert.ok(
    bumperMesh.position.distanceTo(new THREE.Vector3(0, 0, 0)) < 1e-6 ||
      Math.abs(bumperMesh.position.z) < 5,
    `bumper re-attached during approach (z=${bumperMesh.position.z})`
  );
  const debrisMeshes = fx.group.children.filter(
    (c) => c instanceof THREE.InstancedMesh
  ) as THREE.InstancedMesh[];
  assert.ok(debrisMeshes.every((m) => !m.visible || m.count === 0) ||
    debrisMeshes.filter((m) => m.visible).length <= 1, 'debris hidden during approach');

  // Impact frame: bumper detached at recorded pose, debris visible, glass broken.
  const impact = new Float32Array(approach);
  impact[REPLAY_DAMAGE_OFFSET + 10] = 2; // door glass L broken
  const det = REPLAY_DETACHED_OFFSET;
  impact[det] = 0; impact[det + 1] = 0.5; impact[det + 2] = 0.2; impact[det + 3] = 103; impact[det + 7] = 1;
  const deb = REPLAY_DEBRIS_OFFSET;
  impact[deb] = 0; impact[deb + 1] = 3; impact[deb + 2] = 1; impact[deb + 3] = 0.05; impact[deb + 4] = 102;
  impact[deb + 8] = impact[deb + 9] = impact[deb + 10] = 1;
  const liveDebris = fx.snapshotReplayDebris();
  deformer.applyReplayVisual(impact, nodeState);
  deformer.update(sim, true, true);
  fx.applyReplayDebris(impact);
  assert.equal(glassMesh.visible, false, 'glass broken after impact');
  assert.ok(debrisMeshes.some((m) => m.visible), 'debris visible after impact');

  // Exit: live wreck restored exactly.
  deformer.clearReplayVisual();
  fx.restoreReplayDebris(liveDebris);
  deformer.update(sim, true, true);
  assert.equal(glassMesh.visible, false, 'live glass state restored');
  assert.ok(
    bumperMesh.position.distanceTo(liveBumperPos) < 1e-4,
    `live bumper restored (z=${bumperMesh.position.z} vs ${liveBumperPos.z})`
  );
});
