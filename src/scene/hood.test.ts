import test from 'node:test';
import assert from 'node:assert/strict';
import { SoftBodyCarPhysics } from './softBodyPhysics';
import {
  ReplayRingBuffer,
  REPLAY_DAMAGE_OFFSET,
  REPLAY_MAX_TRAFFIC,
  REPLAY_TRAFFIC_STRIDE,
  REPLAY_VISUAL_STRIDE,
} from './replayBuffer';

/**
 * Hugo 2026-12-26: "quand je crash le hood ne se déforme pas assez de
 * [déformation] réaliste et aussi normalement si le truc qui tient le hood
 * se déforme bas le hood s'ouvre".
 *
 * Diagnosis measured headless: the nodal V-fold already peaked 15-26 cm,
 * but (1) the GPU skinning scaled the hinge angle by 0.12 so a popped
 * latch lifted the hood ~2 degrees on screen, (2) the latch only popped
 * at a scripted >=95 km/h and its rest angle capped at 0.18 rad, and
 * (3) the shader crease amplitudes capped near 6 cm with edges sagging.
 * Fix: latch pops on measured latch-support deformation
 * (hoodLatchStrain > 0.74), hood opens on its rear hinges to an angle
 * driven by that strain, shader uses the full angle + deeper creases +
 * edge curl. At 64 km/h the latch holds (zero-detachment contract).
 */
function run(speed: number, type: 'full' | 'offset40' | 'small25' | 'pole', frames = 180) {
  const sim = new SoftBodyCarPhysics();
  sim.launchCrash(speed, 1.0, type);
  let maxAngle = 0;
  for (let f = 0; f < frames; f++) {
    sim.step(1 / 60);
    maxAngle = Math.max(maxAngle, sim.hingedPanels.hood.angleRad);
  }
  return { sim, maxAngle, tel: sim.getTelemetry() };
}

test('Hood: latch holds at 64 km/h (full/offset/small/pole), zero detached, hood folded', () => {
  for (const type of ['full', 'offset40', 'small25', 'pole'] as const) {
    const r = run(64, type);
    assert.equal(r.sim.hingedPanels.hood.latchBroken, false, `${type} 64 latch holds (strain ${r.sim.hoodLatchStrainPeak.toFixed(2)})`);
    assert.equal(r.sim.hingedPanels.hood.angleRad, 0, `${type} 64 hood closed`);
    assert.ok(r.sim.hoodLatchStrainPeak < 0.74, `${type} 64 strain below pop threshold`);
  }
  const full = run(64, 'full');
  assert.equal(full.tel.detachedParts, 0, 'full 64 zero detached');
  assert.ok(full.tel.hoodPeakLiftCm >= 14, `full 64 hood V-fold stays up ${full.tel.hoodPeakLiftCm.toFixed(1)}cm`);
  const off = run(64, 'offset40');
  assert.equal(off.tel.detachedParts, 0, 'offset 64 zero detached');
  assert.ok(off.tel.hoodPeakLiftCm >= 12, `offset 64 hood folded ${off.tel.hoodPeakLiftCm.toFixed(1)}cm`);
});

test('Hood: latch support crushed -> hood opens on rear hinges, stays attached', () => {
  const r80 = run(80, 'full');
  assert.ok(r80.sim.hoodLatchStrainPeak > 0.74, `full 80 strain ${r80.sim.hoodLatchStrainPeak.toFixed(2)}`);
  assert.equal(r80.sim.hingedPanels.hood.latchBroken, true, 'full 80 latch popped');
  assert.equal(r80.sim.hingedPanels.hood.hingeBroken, false, 'full 80 hinges intact');
  assert.ok(r80.sim.hingedPanels.hood.angleRad >= 0.25, `full 80 hood open ${(r80.sim.hingedPanels.hood.angleRad * 57.3).toFixed(0)}deg`);

  const r100 = run(100, 'full');
  assert.equal(r100.sim.hingedPanels.hood.latchBroken, true, 'full 100 latch popped');
  assert.equal(r100.sim.hingedPanels.hood.hingeBroken, false, 'full 100 hinges intact');
  assert.ok(
    r100.sim.hingedPanels.hood.angleRad > r80.sim.hingedPanels.hood.angleRad,
    'opening grows with latch deformation'
  );
  assert.ok(r100.maxAngle <= 0.95, `angle bounded, no windshield absurdity ${(r100.maxAngle * 57.3).toFixed(0)}deg`);

  // Offset: latch centre is less loaded, support survives longer.
  assert.equal(run(100, 'offset40').sim.hingedPanels.hood.latchBroken, false, 'offset 100 latch still holds');
  const off120 = run(120, 'offset40');
  assert.equal(off120.sim.hingedPanels.hood.latchBroken, true, 'offset 120 latch popped');
  assert.equal(off120.sim.hingedPanels.hood.hingeBroken, false, 'offset 120 hinges intact');
  assert.ok(off120.sim.hingedPanels.hood.angleRad >= 0.25, 'offset 120 hood open');

  // Small overlap: corner crush never reaches the latch centre at 100.
  assert.equal(run(100, 'small25').sim.hingedPanels.hood.latchBroken, false, 'small25 100 latch holds');
});

test('Hood: Repair closes the hood and clears latch strain', () => {
  const r = run(100, 'full');
  assert.equal(r.sim.hingedPanels.hood.latchBroken, true);
  r.sim.reset();
  for (let f = 0; f < 60; f++) r.sim.step(1 / 60);
  assert.equal(r.sim.hingedPanels.hood.latchBroken, false);
  assert.equal(r.sim.hingedPanels.hood.hingeBroken, false);
  assert.equal(r.sim.hingedPanels.hood.angleRad, 0);
  assert.equal(r.sim.hoodLatchStrainPeak, 0);
  assert.equal(r.sim.getTelemetry().detachedParts, 0);
});

test('Hood: replay visual channel carries the hood angle (closed approach -> open wreck)', () => {
  const buf = new ReplayRingBuffer(2, 100);
  const nodes = new Float32Array(6);
  const visualA = new Float32Array(REPLAY_VISUAL_STRIDE);
  const visualB = new Float32Array(REPLAY_VISUAL_STRIDE);
  visualB[REPLAY_DAMAGE_OFFSET + 11] = 0.6; // hood angle slot
  buf.push(0, nodes, null, 0, false, 0, 820, visualA);
  buf.push(1, nodes, null, 0, false, 0, 820, visualB);
  const out = new Float32Array(6);
  const traffic = new Float32Array(REPLAY_MAX_TRAFFIC * REPLAY_TRAFFIC_STRIDE);
  const visual = new Float32Array(REPLAY_VISUAL_STRIDE);
  buf.sample(0, out, traffic, visual);
  assert.equal(visual[REPLAY_DAMAGE_OFFSET + 11], 0, 'hood closed on approach');
  buf.sample(1, out, traffic, visual);
  assert.ok(Math.abs(visual[REPLAY_DAMAGE_OFFSET + 11] - 0.6) < 1e-6, 'hood open in wreck frame');
});
