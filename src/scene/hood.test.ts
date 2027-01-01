import test from 'node:test';
import assert from 'node:assert/strict';
import { SoftBodyCarPhysics } from './softBodyPhysics';
import { hoodOpenDisplacement } from './hoodPanel';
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

/**
 * Hugo 2026-12-26 (screenshot): the raised hood became a flat crumpled
 * sheet; a real hood keeps its rounded crown while lifting. Diagnosis:
 * the open angle was additive on top of the fully crushed cage
 * (up*sin*lever - fwd*(1-cos)*lever, ry terms missing, crush
 * double-counted), collapsing the raised chord from 1.60 m rest to
 * ~0.68 m at 100 km/h. Fix: rigid blend about the hinge line keeping
 * 25% crumple (hoodPanel.ts, mirrored in the GPU shader), creases along
 * the hood normal, open target capped at 0.70 rad.
 *
 * Geometry assertion on the hood centreline (rest profile from the iy=1
 * nodes, cage displacement interpolated between them, displacement via
 * the same helper the CPU mirror uses; GPU carries the same formula).
 */
function hoodCentreline(speed: number) {
  const sim = new SoftBodyCarPhysics();
  sim.launchCrash(speed, 1.0, 'full');
  let maxAngle = 0;
  for (let f = 0; f < 180; f++) {
    sim.step(1 / 60);
    maxAngle = Math.max(maxAngle, sim.hingedPanels.hood.angleRad);
  }
  const p = sim.livePose;
  const theta = sim.hingedPanels.hood.angleRad;
  const nodes = [0, 1, 2, 3, 4].map((iz) => sim.getNode(1, iz, 2));
  const interp = (z: number) => {
    for (let i = 0; i < 4; i++) {
      if (z <= nodes[i].rz && z >= nodes[i + 1].rz) {
        const t = (nodes[i].rz - z) / (nodes[i].rz - nodes[i + 1].rz);
        const L = (a: number, b: number) => a * (1 - t) + b * t;
        return {
          y: L(nodes[i].ry, nodes[i + 1].ry),
          dx: L(nodes[i].x - nodes[i].rx, nodes[i + 1].x - nodes[i + 1].rx),
          dy: L(nodes[i].y - nodes[i].ry, nodes[i + 1].y - nodes[i + 1].ry),
          dz: L(nodes[i].z - nodes[i].rz, nodes[i + 1].z - nodes[i + 1].rz),
        };
      }
    }
    const n = nodes[0];
    return { y: n.ry, dx: n.x - n.rx, dy: n.y - n.ry, dz: n.z - n.rz };
  };
  const pose = {
    ox: p.x, oy: p.y, oz: p.z,
    rx: p.rx, ry: p.ry, rz: p.rz,
    ux: p.ux, uy: p.uy, uz: p.uz,
    fx: p.fx, fy: p.fy, fz: p.fz,
  };
  const out = new Float64Array(3);
  const pts: number[][] = [];
  const cagePts: number[][] = [];
  for (let z = 0.72; z <= 2.321; z += 0.16) {
    const c = interp(z);
    hoodOpenDisplacement(0, c.y, z, c.dx, c.dy, c.dz, pose, theta, out);
    pts.push([out[0], c.y + out[1], z + out[2]]);
    cagePts.push([c.dx, c.y + c.dy, z + c.dz]);
  }
  const chord = (q: number[][]) =>
    Math.hypot(
      q[q.length - 1][0] - q[0][0],
      q[q.length - 1][1] - q[0][1],
      q[q.length - 1][2] - q[0][2]
    );
  // Crown: max deviation of the profile from its chord line.
  const dev = (q: number[][]) => {
    const a = q[0];
    const b = q[q.length - 1];
    const ab = b.map((v, i) => v - a[i]);
    const len = Math.hypot(ab[0], ab[1], ab[2]);
    return Math.max(
      ...q.map((pt) => {
        const aq = pt.map((v, i) => v - a[i]);
        return (
          Math.hypot(
            ab[1] * aq[2] - ab[2] * aq[1],
            ab[2] * aq[0] - ab[0] * aq[2],
            ab[0] * aq[1] - ab[1] * aq[0]
          ) / len
        );
      })
    );
  };
  return { theta, maxAngle, chord: chord(pts), dev: dev(pts), cageChord: chord(cagePts) };
}

test('Hood: raised panel keeps length and crown (rigid blend, Hugo 2026-12-26)', () => {
  // Closed hood is bit-identical: theta = 0 returns the cage displacement.
  const closed = hoodCentreline(64);
  assert.equal(closed.theta, 0, '64 hood closed');
  assert.ok(
    Math.abs(closed.chord - closed.cageChord) < 1e-9,
    '64 folded-closed hood untouched by the blend'
  );

  for (const speed of [100, 130]) {
    const r = hoodCentreline(speed);
    assert.ok(r.theta >= 0.35, `full ${speed} hood raised ${(r.theta * 57.3).toFixed(0)}deg`);
    assert.ok(
      r.chord >= 1.15,
      `full ${speed} raised chord ${r.chord.toFixed(2)}m keeps panel length (rest 1.63m, was ~0.7m flat sheet)`
    );
    assert.ok(
      r.dev >= 0.09,
      `full ${speed} crown deviation ${(r.dev * 100).toFixed(1)}cm (rest crown 8.6cm)`
    );
  }

  // Open angle bounded near the 0.70 rad target, no near-vertical sheet.
  const r160 = hoodCentreline(160);
  assert.ok(r160.maxAngle <= 0.82, `full 160 max angle ${(r160.maxAngle * 57.3).toFixed(0)}deg bounded`);
  assert.ok(r160.chord >= 1.0, `full 160 raised chord ${r160.chord.toFixed(2)}m`);
});

test('Hood dynamics: latch pop, strut rise with settle, gravity close, wind lift', async () => {
  const { stepHoodDynamics, HOOD_WINDSHIELD_STOP_RAD } = await import('./hoodPanel');
  // Parked open: pops, rises in ~0.7 s, slight overshoot, settles open.
  const open = { angleRad: 0, angVel: 0.35 };
  let maxOpen = 0;
  let t90 = -1;
  for (let i = 0; i < 60 * 4; i++) {
    stepHoodDynamics(open, 1 / 60, 0.92, 0, i / 60);
    maxOpen = Math.max(maxOpen, open.angleRad);
    if (t90 < 0 && open.angleRad > 0.83) t90 = i / 60;
  }
  assert.ok(t90 > 0.3 && t90 < 1.2, `rise time ${t90.toFixed(2)}s`);
  assert.ok(maxOpen > 0.92 && maxOpen < HOOD_WINDSHIELD_STOP_RAD, `overshoot ${maxOpen.toFixed(2)}`);
  assert.ok(Math.abs(open.angleRad - 0.92) < 0.03, `settles open ${open.angleRad.toFixed(2)}`);
  // Close: gravity pulls it shut and it seats at exactly 0.
  const close = { angleRad: 0.92, angVel: 0 };
  for (let i = 0; i < 60 * 4; i++) stepHoodDynamics(close, 1 / 60, 0, 0, i / 60);
  assert.equal(close.angleRad, 0);
  // Closed at speed: latch holds, zero parasitic lift.
  const shut = { angleRad: 0, angVel: 0 };
  for (let i = 0; i < 60 * 3; i++) stepHoodDynamics(shut, 1 / 60, 0, 40, i / 60);
  assert.equal(shut.angleRad, 0, 'closed hood never lifts by itself');
  // Open at 100 km/h: airflow pushes it up toward the windshield
  // stop, never through it, with visible flutter.
  const windy = { angleRad: 0.92, angVel: 0 };
  let wMax = 0;
  let wMin = 9;
  for (let i = 0; i < 60 * 4; i++) {
    stepHoodDynamics(windy, 1 / 60, 0.92, 27.8, i / 60);
    if (i > 120) {
      wMax = Math.max(wMax, windy.angleRad);
      wMin = Math.min(wMin, windy.angleRad);
    }
  }
  assert.ok(wMax <= HOOD_WINDSHIELD_STOP_RAD + 1e-9, 'never through windshield');
  assert.ok(wMin > 0.92, `wind holds it above strut pose (${wMin.toFixed(2)})`);
});
