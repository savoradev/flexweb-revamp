import test from 'node:test';
import assert from 'node:assert/strict';
import { SUSPENSION_LANES_SPEC, SuspensionLaneSpec } from './carConfig';
import { sampleSuspensionLaneHeight } from './suspensionLanes';
import { SoftBodyCarPhysics, sampleWorldGroundHeight } from './softBodyPhysics';

// Hugo's BeamNG suspension-lane videos: trapezoidal ribs + teeth,
// washboard slats, staggered half-logs, whoops, anti-phase twist track.
// Each lane is driven headless at its adapted speed (speed-controlled
// throttle) and must articulate the suspension with zero breakage.

const laneById = (id: string): SuspensionLaneSpec =>
  SUSPENSION_LANES_SPEC.find((l) => l.id === id)!;

test('lane profiles: peaks, flat entry/exit, anti-phase twist, staggered logs', () => {
  const ribs = laneById('ribs');
  assert.ok(Math.abs(sampleSuspensionLaneHeight(ribs, ribs.laneX, ribs.firstZ) - 0.28) < 1e-9);
  // Tooth between ribs at half height.
  const tooth = sampleSuspensionLaneHeight(ribs, ribs.laneX, ribs.firstZ + ribs.pitch / 2);
  assert.ok(tooth > 0.1 && tooth < 0.2, `tooth ${tooth}`);
  assert.equal(sampleSuspensionLaneHeight(ribs, ribs.laneX, ribs.zMin), 0);

  const slats = laneById('slats');
  assert.ok(Math.abs(sampleSuspensionLaneHeight(slats, slats.laneX, slats.firstZ) - 0.12) < 1e-9);
  // Groove between slats drops back near the slab.
  assert.ok(sampleSuspensionLaneHeight(slats, slats.laneX, slats.firstZ + slats.pitch / 2) < 0.03);

  const logs = laneById('logs');
  // First log on the left only: left wheel up, right wheel flat, centre flat.
  assert.ok(sampleSuspensionLaneHeight(logs, logs.laneX - 0.82, logs.firstZ) > 0.14);
  assert.equal(sampleSuspensionLaneHeight(logs, logs.laneX + 0.82, logs.firstZ), 0);
  assert.equal(sampleSuspensionLaneHeight(logs, logs.laneX, logs.firstZ), 0);
  // Second log flips sides.
  assert.ok(sampleSuspensionLaneHeight(logs, logs.laneX + 0.82, logs.firstZ + logs.pitch) > 0.14);
  assert.equal(sampleSuspensionLaneHeight(logs, logs.laneX - 0.82, logs.firstZ + logs.pitch), 0);

  const whoops = laneById('whoops');
  assert.ok(Math.abs(sampleSuspensionLaneHeight(whoops, whoops.laneX, whoops.firstZ) - 0.3) < 1e-9);
  assert.ok(sampleSuspensionLaneHeight(whoops, whoops.laneX, whoops.firstZ + whoops.pitch / 2) < 0.01);

  const twist = laneById('twist');
  // Quarter wavelength in: left trace at crest, right at trough (anti-phase).
  const zq = twist.firstZ + twist.pitch / 4 + twist.pitch; // past amplitude fade-in
  const left = sampleSuspensionLaneHeight(twist, twist.laneX - 0.79, zq);
  const right = sampleSuspensionLaneHeight(twist, twist.laneX + 0.79, zq);
  assert.ok(Math.abs(left - right) > 0.3, `twist L/R diff ${left - right}`);
  assert.ok(Math.abs((left + right) / 2 - (twist.baseHeight ?? 0.32)) < 0.02);
  assert.equal(sampleSuspensionLaneHeight(twist, twist.laneX, twist.zMin), 0);

  // Open tarmac and crash lanes stay exact 0.
  assert.equal(sampleWorldGroundHeight(0, 40), 0);
  assert.equal(sampleWorldGroundHeight(22, 40), 0);
  assert.equal(sampleWorldGroundHeight(-40, 40), 0);
});

interface LaneRun {
  excursionCm: number;
  pitchDeg: number;
  rollDeg: number;
  wheelTravelCm: number;
  groundDiffCm: number;
  detached: number;
  brokenSuspensions: number;
  exitZ: number;
}

function driveLane(lane: SuspensionLaneSpec, targetKmh: number, spawnZ: number): LaneRun {
  const sim = new SoftBodyCarPhysics();
  sim.enableWorldObstacles = true;
  sim.spawnAt(lane.laneX, spawnZ, 0);
  const targetMs = targetKmh / 3.6;
  let minY = Infinity;
  let maxY = -Infinity;
  let pitchDeg = 0;
  let rollDeg = 0;
  let wheelTravelCm = 0;
  let groundDiffCm = 0;
  let frames = 0;
  while (sim.cabinCenterZ < lane.zMax + 6 && frames < 60 * 40) {
    const err = targetMs - sim.carForwardSpeedMs;
    sim.setDrivingControls({
      throttle: Math.max(0, Math.min(1, 0.22 + err * 0.16)),
      brake: err < -2.5 ? 0.5 : 0,
      steer: 0,
      handbrake: false,
    });
    sim.step(1 / 60);
    frames++;
    if (sim.cabinCenterZ >= lane.zMin && sim.cabinCenterZ <= lane.zMax) {
      minY = Math.min(minY, sim.cabinCenterY);
      maxY = Math.max(maxY, sim.cabinCenterY);
      pitchDeg = Math.max(pitchDeg, (Math.abs(sim.cabinPitchRad) * 180) / Math.PI);
      rollDeg = Math.max(rollDeg, (Math.abs(sim.cabinRollRad) * 180) / Math.PI);
      for (let w = 0; w < 4; w++) {
        wheelTravelCm = Math.max(wheelTravelCm, Math.abs(sim.wheelCompression[w]) * 100);
      }
      groundDiffCm = Math.max(
        groundDiffCm,
        Math.abs(sim.wheelGroundY[0] - sim.wheelGroundY[1]) * 100,
        Math.abs(sim.wheelGroundY[2] - sim.wheelGroundY[3]) * 100
      );
    }
  }
  const t = sim.getTelemetry();
  assert.ok(Number.isFinite(sim.cabinCenterY), `${lane.id}: finite cabin Y`);
  return {
    excursionCm: (maxY - minY) * 100,
    pitchDeg,
    rollDeg,
    wheelTravelCm,
    groundDiffCm,
    detached: t.detachedParts,
    brokenSuspensions: t.brokenSuspensions,
    exitZ: sim.cabinCenterZ,
  };
}

const LANE_RUNS: Array<{ id: string; kmh: number; spawnZ: (l: SuspensionLaneSpec) => number }> = [
  { id: 'ribs', kmh: 38, spawnZ: (l) => l.zMin - 14 },
  // Slats chain after the ribs on the same band: approach through them,
  // measurements are windowed to the slats section.
  { id: 'slats', kmh: 38, spawnZ: () => 40 },
  { id: 'logs', kmh: 30, spawnZ: (l) => l.zMin - 14 },
  { id: 'whoops', kmh: 40, spawnZ: (l) => l.zMin - 14 },
  { id: 'twist', kmh: 15, spawnZ: (l) => l.zMin - 14 },
];

for (const run of LANE_RUNS) {
  test(`suspension lane ${run.id}: traversal at ${run.kmh} km/h, articulation, zero breakage`, () => {
    const lane = laneById(run.id);
    const r = driveLane(lane, run.kmh, run.spawnZ(lane));
    console.log(
      `[lane ${run.id}] excursion=${r.excursionCm.toFixed(1)}cm pitch=${r.pitchDeg.toFixed(1)}deg ` +
        `roll=${r.rollDeg.toFixed(1)}deg wheelTravel=${r.wheelTravelCm.toFixed(1)}cm ` +
        `groundDiff=${r.groundDiffCm.toFixed(1)}cm exitZ=${r.exitZ.toFixed(1)}`
    );
    assert.ok(r.exitZ > lane.zMax, `${run.id}: car must exit the lane, z=${r.exitZ}`);
    assert.equal(r.detached, 0, `${run.id}: no detached parts`);
    assert.equal(r.brokenSuspensions, 0, `${run.id}: no broken suspension corners`);
    assert.ok(r.wheelTravelCm >= 8, `${run.id}: real wheel travel, got ${r.wheelTravelCm}cm`);
    if (run.id === 'ribs' || run.id === 'whoops') {
      // Symmetric full-width profiles: pitch/heave, (near) no roll.
      assert.ok(r.excursionCm >= 12, `${run.id}: heave excursion ${r.excursionCm}cm`);
      assert.ok(r.pitchDeg >= 2.5, `${run.id}: pitch ${r.pitchDeg}deg`);
      assert.ok(r.rollDeg <= 1.5, `${run.id}: symmetric, roll ${r.rollDeg}deg`);
    }
    if (run.id === 'slats') {
      assert.ok(r.excursionCm >= 5, `slats: washboard excursion ${r.excursionCm}cm`);
      assert.ok(r.rollDeg <= 1.5, `slats: symmetric, roll ${r.rollDeg}deg`);
    }
    if (run.id === 'logs') {
      assert.ok(r.groundDiffCm >= 10, `logs: L/R ground diff ${r.groundDiffCm}cm`);
      assert.ok(r.rollDeg >= 0.7, `logs: roll articulation ${r.rollDeg}deg`);
    }
    if (run.id === 'twist') {
      assert.ok(r.groundDiffCm >= 30, `twist: L/R ground diff ${r.groundDiffCm}cm`);
      assert.ok(r.rollDeg >= 3.5, `twist: roll articulation ${r.rollDeg}deg`);
    }
  });
}
