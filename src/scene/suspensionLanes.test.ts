import test from 'node:test';
import assert from 'node:assert/strict';
import { BMW_DIMS, SUSPENSION_LANES_SPEC, SuspensionLaneSpec } from './carConfig';
import { sampleSuspensionLaneHeight } from './suspensionLanes';
import { SoftBodyCarPhysics, sampleWorldGroundHeight } from './softBodyPhysics';
import { computeArchSafeWheelPose, computeVisualWheelY } from './wheelFitment';
import {
  UNDERBODY_LATERAL_M,
  UNDERBODY_STATIONS,
  underbodyClearanceM,
} from './vehicleFundamentals';

// Hugo's BeamNG suspension-lane videos + 2026-12-25 reorganisation:
// 11 lanes aligned in the dedicated east zone (x=186..271, far from the
// crash lanes), each driven headless at its adapted speed and at +35%
// (speed-controlled throttle), articulating with zero breakage.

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
  assert.ok(sampleSuspensionLaneHeight(logs, logs.laneX, logs.firstZ) < 1e-6);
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

  const speedbumps = laneById('speedbumps');
  assert.ok(Math.abs(sampleSuspensionLaneHeight(speedbumps, speedbumps.laneX, speedbumps.firstZ) - 0.16) < 1e-9);
  assert.equal(sampleSuspensionLaneHeight(speedbumps, speedbumps.laneX, speedbumps.firstZ + speedbumps.pitch / 2), 0);

  const altbumps = laneById('altbumps');
  // First dome on the left wheel track only, second flips sides.
  assert.ok(sampleSuspensionLaneHeight(altbumps, altbumps.laneX - 0.79, altbumps.firstZ) > 0.17);
  assert.equal(sampleSuspensionLaneHeight(altbumps, altbumps.laneX + 0.79, altbumps.firstZ), 0);
  assert.ok(sampleSuspensionLaneHeight(altbumps, altbumps.laneX + 0.79, altbumps.firstZ + altbumps.pitch) > 0.17);

  const potholes = laneById('potholes');
  // Plateau between dips, bowl centre dips well below it, flat entry.
  const plateau = sampleSuspensionLaneHeight(potholes, potholes.laneX, potholes.firstZ + potholes.pitch / 2);
  const dip = sampleSuspensionLaneHeight(potholes, potholes.laneX - 0.79, potholes.firstZ);
  assert.ok(plateau > 0.12, `pothole plateau ${plateau}`);
  assert.ok(dip < plateau - 0.08, `pothole dip ${dip} vs plateau ${plateau}`);
  assert.equal(sampleSuspensionLaneHeight(potholes, potholes.laneX, potholes.zMin), 0);

  const cobbles = laneById('cobbles');
  let cobbleMax = 0;
  for (let z = cobbles.firstZ + 4; z < cobbles.firstZ + 8; z += 0.05) {
    cobbleMax = Math.max(cobbleMax, sampleSuspensionLaneHeight(cobbles, cobbles.laneX - 0.79, z));
  }
  assert.ok(cobbleMax > 0.04, `cobble crest ${cobbleMax}`);
  assert.equal(sampleSuspensionLaneHeight(cobbles, cobbles.laneX, cobbles.zMin), 0);

  const rumble = laneById('rumble');
  assert.ok(Math.abs(sampleSuspensionLaneHeight(rumble, rumble.laneX, rumble.firstZ) - 0.04) < 1e-9);
  assert.ok(sampleSuspensionLaneHeight(rumble, rumble.laneX, rumble.firstZ + rumble.pitch / 2) < 0.01);

  // Analytic profiles match the drawn geometry at sharp edges/flanks
  // (regression: softened profiles sat up to 6 cm below the mesh).
  // Slat edge: full drawn height at the box edge, groove just outside.
  assert.ok(sampleSuspensionLaneHeight(slats, slats.laneX, slats.firstZ + 0.22) > 0.11);
  assert.ok(sampleSuspensionLaneHeight(slats, slats.laneX, slats.firstZ + 0.26) < 0.01);
  // Rumble edge: full height at the strip edge.
  assert.ok(sampleSuspensionLaneHeight(rumble, rumble.laneX, rumble.firstZ + 0.08) > 0.035);
  // Altbump flank: drawn squashed sphere, not the old raised cosine
  // (at half radius sphere = 0.866*h, cosine was 0.5*h).
  const altFlank = sampleSuspensionLaneHeight(
    altbumps, altbumps.laneX - 0.79, altbumps.firstZ + 0.425
  );
  assert.ok(altFlank > 0.14, `altbump flank ${altFlank}`);
  // Rib flank: drawn trapezoid (half height at dz=0.30).
  const ribFlank = sampleSuspensionLaneHeight(ribs, ribs.laneX, ribs.firstZ + 0.3);
  assert.ok(ribFlank > 0.13 && ribFlank < 0.17, `rib flank ${ribFlank}`);

  const drop = laneById('drop');
  assert.equal(sampleSuspensionLaneHeight(drop, drop.laneX, drop.firstZ), 0);
  assert.ok(Math.abs(sampleSuspensionLaneHeight(drop, drop.laneX, drop.firstZ + 18) - 0.45) < 1e-9);
  assert.ok(sampleSuspensionLaneHeight(drop, drop.laneX, drop.firstZ + 40) < 0.2);
  assert.equal(sampleSuspensionLaneHeight(drop, drop.laneX, drop.zMax), 0);

  // Alignment: same start line, regular 8.5 m spacing, east of every
  // crash lane (nearest crash lane x=+148, zone starts x=186).
  assert.equal(SUSPENSION_LANES_SPEC.length, 11);
  SUSPENSION_LANES_SPEC.forEach((lane, i) => {
    assert.equal(lane.zMin, 10, `${lane.id} start line`);
    assert.equal(lane.zMax, 82, `${lane.id} finish line`);
    assert.equal(lane.firstZ, 20, `${lane.id} first element`);
    assert.ok(Math.abs(lane.laneX - (186 + i * 8.5)) < 1e-9, `${lane.id} aligned x`);
  });

  // Open tarmac and crash lanes stay exact 0 (old scattered spots too).
  assert.equal(sampleWorldGroundHeight(0, 40), 0);
  assert.equal(sampleWorldGroundHeight(22, 40), 0);
  assert.equal(sampleWorldGroundHeight(-40, 40), 0);
  assert.equal(sampleWorldGroundHeight(-22, 35), 0);
  assert.equal(sampleWorldGroundHeight(31, 35), 0);
  assert.equal(sampleWorldGroundHeight(49, 35), 0);
  assert.equal(sampleWorldGroundHeight(-31, 40), 0);
});

interface LaneRun {
  excursionCm: number;
  pitchDeg: number;
  rollDeg: number;
  wheelTravelCm: number;
  groundDiffCm: number;
  /** Max tire-circle penetration into the heightfield (cm), visual
   *  wheel height as rendered (arch cap + ground floor). */
  patchPenCm: number;
  /** Max underbody-grid penetration into the heightfield (cm). */
  bodyPenCm: number;
  detached: number;
  brokenSuspensions: number;
  exitZ: number;
}

const PEN_WHEELS = [
  { isFront: true, side: 1 as const, baseX: BMW_DIMS.frontTrackHalf, baseY: BMW_DIMS.frontWheelRadius, baseZ: BMW_DIMS.frontAxleZ },
  { isFront: true, side: -1 as const, baseX: -BMW_DIMS.frontTrackHalf, baseY: BMW_DIMS.frontWheelRadius, baseZ: BMW_DIMS.frontAxleZ },
  { isFront: false, side: 1 as const, baseX: BMW_DIMS.rearTrackHalf, baseY: BMW_DIMS.rearWheelRadius, baseZ: BMW_DIMS.rearAxleZ },
  { isFront: false, side: -1 as const, baseX: -BMW_DIMS.rearTrackHalf, baseY: BMW_DIMS.rearWheelRadius, baseZ: BMW_DIMS.rearAxleZ },
];

function driveLane(lane: SuspensionLaneSpec, targetKmh: number, spawnZ: number, dt = 1 / 60): LaneRun {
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
  let patchPenCm = -Infinity;
  let bodyPenCm = -Infinity;
  let frames = 0;
  while (sim.cabinCenterZ < lane.zMax + 6 && frames < 60 * 40) {
    const err = targetMs - sim.carForwardSpeedMs;
    sim.setDrivingControls({
      throttle: Math.max(0, Math.min(1, 0.22 + err * 0.16)),
      brake: err < -2.5 ? 0.5 : 0,
      steer: 0,
      handbrake: false,
    });
    sim.step(dt);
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
    // Penetration: tire circle + underbody grid vs heightfield, per
    // frame, visual wheel height exactly as BMWSceneController
    // renders it (arch cap + contact-patch ground floor).
    if (sim.cabinCenterZ >= lane.zMin - 2 && sim.cabinCenterZ <= lane.zMax + 2) {
      const pose = sim.livePose;
      const yaw = sim.cabinYawRad;
      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      const leftX = fz;
      const leftZ = -fx;
      PEN_WHEELS.forEach((w, ci) => {
        const hub = sim.getWheelHubState(w.isFront, w.side, w.baseX, w.baseY, w.baseZ);
        const sprungArchDeltaY = (pose.y - 0.65) + pose.ry * w.baseX + pose.fy * w.baseZ;
        const rawBumpM = (hub.worldY - w.baseY) - sprungArchDeltaY;
        const archPose = computeArchSafeWheelPose({
          modelId: 'bmw-m4-gltf',
          isFront: w.isFront,
          side: w.side,
          radius: w.baseY,
          rawSteerRad: 0,
          rawCamberRad: hub.camberRad,
          bumpCompressionM: rawBumpM,
          isDeformed: false,
          suspensionCollapsed: false,
        });
        const wheelY = computeVisualWheelY({
          hubY: hub.worldY,
          archCapY: w.baseY + sprungArchDeltaY + archPose.clampedBumpM,
          groundY: sim.wheelGroundY[ci],
          radius: w.baseY,
          minY: sim.wheelGroundY[ci] + w.baseY * 0.88,
          applyGroundFloor: true,
        });
        const cx = hub.worldX + leftX * archPose.localOffsetX + fx * archPose.localOffsetZ;
        const cz = hub.worldZ + leftZ * archPose.localOffsetX + fz * archPose.localOffsetZ;
        for (let dLong = -0.3; dLong <= 0.301; dLong += 0.05) {
          const tireBottom =
            wheelY - Math.sqrt(Math.max(0, w.baseY * w.baseY - dLong * dLong));
          for (let dLat = -0.12; dLat <= 0.121; dLat += 0.06) {
            const pen =
              sampleWorldGroundHeight(
                cx + fx * dLong + leftX * dLat,
                cz + fz * dLong + leftZ * dLat
              ) - tireBottom;
            if (pen * 100 > patchPenCm) patchPenCm = pen * 100;
          }
        }
      });
      for (const station of UNDERBODY_STATIONS) {
        for (const lx of UNDERBODY_LATERAL_M) {
          const c = underbodyClearanceM(station.clearanceM, lx, BMW_DIMS.groundClearance);
          const wx = pose.x + pose.rx * lx + pose.ux * (c - 0.65) + pose.fx * station.z;
          const wy = pose.y + pose.ry * lx + pose.uy * (c - 0.65) + pose.fy * station.z;
          const wz = pose.z + pose.rz * lx + pose.uz * (c - 0.65) + pose.fz * station.z;
          const pen = sampleWorldGroundHeight(wx, wz) - wy;
          if (pen * 100 > bodyPenCm) bodyPenCm = pen * 100;
        }
      }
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
    patchPenCm,
    bodyPenCm,
    detached: t.detachedParts,
    brokenSuspensions: t.brokenSuspensions,
    exitZ: sim.cabinCenterZ,
  };
}

const LANE_RUNS: Array<{ id: string; kmh: number; minTravelCm: number }> = [
  { id: 'ribs', kmh: 38, minTravelCm: 8 },
  { id: 'slats', kmh: 38, minTravelCm: 8 },
  { id: 'logs', kmh: 30, minTravelCm: 8 },
  { id: 'whoops', kmh: 40, minTravelCm: 8 },
  { id: 'twist', kmh: 15, minTravelCm: 8 },
  { id: 'speedbumps', kmh: 30, minTravelCm: 6 },
  { id: 'altbumps', kmh: 25, minTravelCm: 6 },
  { id: 'potholes', kmh: 30, minTravelCm: 5 },
  { id: 'cobbles', kmh: 25, minTravelCm: 3 },
  { id: 'rumble', kmh: 40, minTravelCm: 2 },
  { id: 'drop', kmh: 20, minTravelCm: 5 },
];

for (const run of LANE_RUNS) {
  test(`suspension lane ${run.id}: traversal at ${run.kmh} km/h, articulation, zero breakage`, () => {
    const lane = laneById(run.id);
    const r = driveLane(lane, run.kmh, lane.zMin - 14);
    console.log(
      `[lane ${run.id}] excursion=${r.excursionCm.toFixed(1)}cm pitch=${r.pitchDeg.toFixed(1)}deg ` +
        `roll=${r.rollDeg.toFixed(1)}deg wheelTravel=${r.wheelTravelCm.toFixed(1)}cm ` +
        `groundDiff=${r.groundDiffCm.toFixed(1)}cm patchPen=${r.patchPenCm.toFixed(1)}cm ` +
        `bodyPen=${r.bodyPenCm.toFixed(1)}cm exitZ=${r.exitZ.toFixed(1)}`
    );
    assert.ok(r.exitZ > lane.zMax, `${run.id}: car must exit the lane, z=${r.exitZ}`);
    assert.equal(r.detached, 0, `${run.id}: no detached parts`);
    assert.equal(r.brokenSuspensions, 0, `${run.id}: no broken suspension corners`);
    assert.ok(r.wheelTravelCm >= run.minTravelCm, `${run.id}: real wheel travel, got ${r.wheelTravelCm}cm`);
    // No visible sink: tire circle and underbody stay out of the
    // elements (measured <=0.2cm patch / <=-0.7cm body after fix;
    // thresholds keep honest margin for solver transients).
    assert.ok(r.patchPenCm <= 2, `${run.id}: patch penetration ${r.patchPenCm}cm`);
    assert.ok(r.bodyPenCm <= 1.5, `${run.id}: body penetration ${r.bodyPenCm}cm`);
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
    if (run.id === 'logs' || run.id === 'altbumps' || run.id === 'potholes') {
      assert.ok(r.groundDiffCm >= 8, `${run.id}: L/R ground diff ${r.groundDiffCm}cm`);
      assert.ok(r.rollDeg >= 0.5, `${run.id}: roll articulation ${r.rollDeg}deg`);
    }
    if (run.id === 'speedbumps') {
      assert.ok(r.excursionCm >= 6, `speedbumps: heave excursion ${r.excursionCm}cm`);
      assert.ok(r.pitchDeg >= 2, `speedbumps: pitch ${r.pitchDeg}deg`);
      assert.ok(r.rollDeg <= 1.5, `speedbumps: symmetric, roll ${r.rollDeg}deg`);
    }
    if (run.id === 'drop') {
      assert.ok(r.excursionCm >= 25, `drop: heave excursion ${r.excursionCm}cm`);
    }
    if (run.id === 'twist') {
      assert.ok(r.groundDiffCm >= 30, `twist: L/R ground diff ${r.groundDiffCm}cm`);
      assert.ok(r.rollDeg >= 3.5, `twist: roll articulation ${r.rollDeg}deg`);
    }
  });
}

for (const run of LANE_RUNS) {
  test(`suspension lane ${run.id}: +35% speed (${Math.round(run.kmh * 1.35)} km/h), zero breakage`, () => {
    const lane = laneById(run.id);
    const r = driveLane(lane, run.kmh * 1.35, lane.zMin - 14);
    console.log(
      `[lane ${run.id} +35%] excursion=${r.excursionCm.toFixed(1)}cm pitch=${r.pitchDeg.toFixed(1)}deg ` +
        `roll=${r.rollDeg.toFixed(1)}deg wheelTravel=${r.wheelTravelCm.toFixed(1)}cm ` +
        `patchPen=${r.patchPenCm.toFixed(1)}cm bodyPen=${r.bodyPenCm.toFixed(1)}cm exitZ=${r.exitZ.toFixed(1)}`
    );
    assert.ok(r.exitZ > lane.zMax, `${run.id} +35%: car must exit the lane, z=${r.exitZ}`);
    assert.equal(r.detached, 0, `${run.id} +35%: no detached parts`);
    assert.equal(r.brokenSuspensions, 0, `${run.id} +35%: no broken suspension corners`);
    assert.ok(r.patchPenCm <= 2, `${run.id} +35%: patch penetration ${r.patchPenCm}cm`);
    assert.ok(r.bodyPenCm <= 1.5, `${run.id} +35%: body penetration ${r.bodyPenCm}cm`);
  });
}

test('suspension lane ribs: dt=1/30 frame rate, no penetration, zero breakage', () => {
  const lane = laneById('ribs');
  const r = driveLane(lane, 38, lane.zMin - 14, 1 / 30);
  console.log(
    `[lane ribs dt=1/30] excursion=${r.excursionCm.toFixed(1)}cm patchPen=${r.patchPenCm.toFixed(1)}cm ` +
      `bodyPen=${r.bodyPenCm.toFixed(1)}cm exitZ=${r.exitZ.toFixed(1)}`
  );
  assert.ok(r.exitZ > lane.zMax, `ribs dt=1/30: car must exit, z=${r.exitZ}`);
  assert.equal(r.detached, 0);
  assert.equal(r.brokenSuspensions, 0);
  assert.ok(r.patchPenCm <= 2, `ribs dt=1/30: patch penetration ${r.patchPenCm}cm`);
  assert.ok(r.bodyPenCm <= 1.5, `ribs dt=1/30: body penetration ${r.bodyPenCm}cm`);
});
