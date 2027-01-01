import test from 'node:test';
import assert from 'node:assert/strict';
import { SoftBodyCarPhysics } from './softBodyPhysics';
import {
  CAR_MODELS,
  CRASH_EXTENSION_SPEC,
  GRID_MAP_SPEC,
  IMPACT_TYPE_PRESETS,
  OFFSET40_LOW_TROLLEY,
  OFFSET40_LOW_WALL,
  PERMANENT_OBSTACLE_LANES,
  SIDE_IMPACT_LOW,
  SUSPENSION_LANES_SPEC,
} from './carConfig';

/**
 * Hugo 2027-01-01 (21h15): « side impact bas sa doit spawn se
 * chariot qui va a haute vitesse sur le coté et aussi je voulais un
 * chariot offset mais aussi un mur offset qui touche pas le capot »
 * — three low obstacles in the Grid crash zone:
 *  1. 40% Offset Low (existing wheeled trolley, x=166, untouched),
 *  2. Side Impact Low (same trolley charges the driver side low,
 *     preset 60 km/h, parked-car lane x=175),
 *  3. 40% Offset Low Wall (fixed concrete wall, x=157, preset 64).
 */

test('Low trio: presets, lanes organised, suspension zone untouched', () => {
  const side = IMPACT_TYPE_PRESETS.find((p) => p.id === 'side-impact-low');
  const wall = IMPACT_TYPE_PRESETS.find((p) => p.id === 'offset40-low-wall');
  assert.ok(side && wall, 'both presets exist');
  assert.equal(side.label, 'Side Impact Low');
  assert.equal(wall.label, '40% Offset Low Wall');
  assert.equal(SIDE_IMPACT_LOW.advisedKmh, 60);
  assert.equal(CRASH_EXTENSION_SPEC['offset40-low-wall'].advisedKmh, 64);
  // Compact 9 m trio east of narrow-gate, west of suspension.
  assert.equal(PERMANENT_OBSTACLE_LANES['offset40-low-wall'], 157);
  assert.equal(PERMANENT_OBSTACLE_LANES['offset40-low'], 166);
  assert.equal(PERMANENT_OBSTACLE_LANES['side-impact-low'], 175);
  assert.equal(SUSPENSION_LANES_SPEC[0].laneX, 186);
  assert.ok(PERMANENT_OBSTACLE_LANES['side-impact-low'] + 4.5 <= 180.5);
  // Same low face band everywhere: sill/lower doors, under windows
  // and under the hood.
  assert.equal(SIDE_IMPACT_LOW.faceYMin, 0.1);
  assert.equal(SIDE_IMPACT_LOW.faceYMax, 0.62);
  assert.equal(OFFSET40_LOW_WALL.faceYMax, OFFSET40_LOW_TROLLEY.faceYMax);
  // Spawn gap: trolley body stays clear of the suspension border.
  const spawnRearX =
    PERMANENT_OBSTACLE_LANES['side-impact-low'] +
    0.945 +
    SIDE_IMPACT_LOW.spawnGapM +
    OFFSET40_LOW_TROLLEY.lengthM;
  assert.ok(spawnRearX < 196, `spawn rear ${spawnRearX}`);
});

test('Side Impact Low 60 km/h: trolley charges the low driver side, car slides/pivots, no cabin traversal', () => {
  const sim = new SoftBodyCarPhysics();
  const lane = PERMANENT_OBSTACLE_LANES['side-impact-low'];
  sim.launchCrash(60, undefined, 'side-impact-low', 7, lane);
  const startX = sim.cabinCenterX;
  const startZ = sim.cabinCenterZ;
  // Spawned a full gap east, face toward the doors, at speed.
  const spawned = sim.getSideLowTrolleyState();
  assert.ok(spawned.active);
  assert.ok(
    spawned.x - spawned.halfX - (lane + 0.945) >= 13,
    `spawn gap ${(spawned.x - spawned.halfX - lane - 0.945).toFixed(1)}m`
  );
  assert.equal(spawned.launchedSpeedKmh, 60);

  let peakSideCrush = 0;
  let airbagSide = 0;
  let minDoorRelX = Infinity;
  for (let f = 0; f < 600; f++) {
    sim.step(1 / 60);
    const t = sim.getTelemetry();
    peakSideCrush = Math.max(peakSideCrush, t.sideCrushCm);
    airbagSide = Math.max(airbagSide, t.airbagSide);
    for (const n of sim.nodes) {
      assert.ok(Number.isFinite(n.x + n.y + n.z), 'finite nodes');
      if (n.ix === 4 && (n.iz === 4 || n.iz === 5) && n.iy <= 1) {
        minDoorRelX = Math.min(minDoorRelX, n.x - sim.cabinCenterX);
      }
    }
  }
  const t = sim.getTelemetry();
  const trolley = sim.getSideLowTrolleyState();
  const lateralM = startX - sim.cabinCenterX;
  console.log(
    `[side-low] 60km/h impactSpeed=${trolley.impactSpeedKmh.toFixed(1)} ` +
      `sideCrushPeak=${peakSideCrush.toFixed(1)}cm lateral=${lateralM.toFixed(2)}m ` +
      `dZ=${(sim.cabinCenterZ - startZ).toFixed(2)} yaw=${t.yawDeg.toFixed(1)} ` +
      `roll=${t.maxRollDeg.toFixed(1)} detached=${t.detachedParts} ` +
      `faceCrush=${(trolley.crushM * 100).toFixed(0)}cm spin=${trolley.wheelSpinRad.toFixed(1)}rad ` +
      `airbagSide=${airbagSide.toFixed(2)} phase=${sim.phase}`
  );
  assert.ok(sim.hasImpacted, 'must impact');
  assert.ok(
    Math.abs(trolley.impactSpeedKmh - 60) <= 1.5,
    `impact speed ${trolley.impactSpeedKmh.toFixed(1)} km/h`
  );
  assert.ok(peakSideCrush >= 8, `door intrusion ${peakSideCrush.toFixed(1)}cm`);
  assert.ok(peakSideCrush <= 45, `intrusion contained ${peakSideCrush.toFixed(1)}cm`);
  // Door nodes never cross the cabin centreline (no traversal).
  assert.ok(minDoorRelX > -0.1, `door min relX ${minDoorRelX.toFixed(2)}`);
  assert.ok(lateralM >= 2.5 && lateralM <= 8, `lateral displacement ${lateralM.toFixed(2)}m`);
  assert.ok(Math.abs(t.yawDeg) <= 35, `credible yaw ${t.yawDeg.toFixed(1)}deg`);
  assert.ok(t.maxRollDeg <= 20, `no trip-over roll ${t.maxRollDeg.toFixed(1)}deg`);
  assert.equal(t.detachedParts, 0, 'zero detached at 60');
  assert.ok(trolley.crushM >= 0.15, `face crushes ${(trolley.crushM * 100).toFixed(0)}cm`);
  assert.ok(trolley.wheelSpinRad > 20, 'trolley wheels roll');
  assert.equal(trolley.vx, 0, 'trolley settles');
  assert.ok(airbagSide > 0.9, 'curtain airbag deploys');

  // Repair/reset: car clean, trolley re-parked at spawn, face restored.
  sim.reset();
  const parked = sim.getSideLowTrolleyState();
  assert.equal(parked.active, false);
  assert.equal(parked.crushM, 0);
  assert.equal(parked.vx, 0);
  assert.ok(Math.abs(parked.x - spawned.x) < 1e-9, 'trolley back at spawn');
  assert.equal(sim.getTelemetry().detachedParts, 0);

  // Re-launchable at a chosen panel speed: 30 km/h applies to trolley.
  sim.launchCrash(30, undefined, 'side-impact-low', 7, lane);
  for (let f = 0; f < 600; f++) sim.step(1 / 60);
  assert.ok(sim.hasImpacted);
  assert.ok(
    Math.abs(sim.getSideLowTrolleyState().impactSpeedKmh - 30) <= 1.5,
    `chosen speed applied ${sim.getSideLowTrolleyState().impactSpeedKmh.toFixed(1)}`
  );
  assert.equal(sim.getTelemetry().detachedParts, 0, '30 km/h zero detached');
});

test('40% Offset Low Wall: true 40%, top below hood on Golf/GT/SUV, wall immobile', () => {
  const spec = CRASH_EXTENSION_SPEC['offset40-low-wall'];
  const face = spec.primitives[0];
  const edgeX = face.cx - face.halfW;
  const overlap =
    (OFFSET40_LOW_TROLLEY.referenceWidthM / 2 - edgeX) /
    OFFSET40_LOW_TROLLEY.referenceWidthM;
  assert.ok(Math.abs(overlap - 0.4) < 1e-9, `overlap ${overlap}`);
  assert.ok(Math.abs(face.czOff - face.halfD) < 1e-9, 'face front on obstacle line');
  assert.equal(face.yMax, 0.62);
  assert.equal(spec.primitives[1].style, 'concrete');
  for (const id of ['apex-classic-hatch', 'bmw-m4-gltf', 'bmw-x7-m60i'] as const) {
    const sim = new SoftBodyCarPhysics();
    sim.setVehicleModel(id);
    sim.reset();
    const nose = sim.nodes.filter((n) => n.z > 2.0 && Math.abs(n.x) < 0.7);
    const noseY = Math.max(...nose.map((n) => n.y));
    assert.ok(face.yMax < noseY, `${id} wall top below nose ${noseY.toFixed(2)}`);
    const model = CAR_MODELS.find((m) => m.id === id)!;
    const ov = (model.widthM / 2 - edgeX) / model.widthM;
    console.log(
      `[wall] ${id} overlap=${(ov * 100).toFixed(0)}% noseY=${noseY.toFixed(2)} wallTop=${face.yMax}`
    );
  }
});

test('40% Offset Low Wall 64 km/h: hood over, 0 detached, dash pushed driver side, face crushes in place', () => {
  const sim = new SoftBodyCarPhysics();
  const lane = PERMANENT_OBSTACLE_LANES['offset40-low-wall'];
  sim.launchCrash(64, 1.0, 'offset40-low-wall', 7, lane);
  const wallZ = GRID_MAP_SPEC.wallFrontZ;
  let peakCrush = 0;
  let hoodOverM = 0;
  for (let f = 0; f < 600; f++) {
    sim.step(1 / 60);
    peakCrush = Math.max(peakCrush, sim.getTelemetry().frontalCrushCm);
    for (const n of sim.nodes) {
      if ((n.zone === 'hoodFront' || n.zone === 'hoodRear') && n.y > 0.62) {
        hoodOverM = Math.max(hoodOverM, n.z - wallZ);
      }
    }
  }
  const t = sim.getTelemetry();
  const node = (iy: number, iz: number, ix: number) =>
    sim.nodes.find((n) => n.iy === iy && n.iz === iz && n.ix === ix)!;
  const shorten = (iy: number, ix: number) => {
    const a = node(iy, 4, ix);
    const b = node(iy, 6, ix);
    return (
      (Math.hypot(a.rx - b.rx, a.ry - b.ry, a.rz - b.rz) -
        Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)) *
      100
    );
  };
  const dashL = shorten(1, 4);
  const dashR = shorten(1, 0);
  console.log(
    `[wall] 64km/h crush=${t.frontalCrushCm.toFixed(1)} peak=${peakCrush.toFixed(1)} ` +
      `hoodLift=${t.hoodPeakLiftCm.toFixed(1)} hoodOver=${hoodOverM.toFixed(2)}m ` +
      `yaw=${t.yawDeg.toFixed(1)} cabin=${t.cabinIntrusionCm.toFixed(1)} ` +
      `dashL=${dashL.toFixed(1)} dashR=${dashR.toFixed(1)} detached=${t.detachedParts} ` +
      `faceCrush=${(sim.getOffsetLowWallState().crushM * 100).toFixed(0)}cm`
  );
  assert.ok(sim.hasImpacted, 'must impact');
  assert.ok(hoodOverM > 0.4, `hood passes over wall by ${hoodOverM.toFixed(2)}m`);
  assert.ok(peakCrush >= 30, `low structure crushes ${peakCrush.toFixed(1)}cm`);
  assert.equal(t.detachedParts, 0, 'zero detached at 64');
  assert.ok(Math.abs(t.yawDeg) <= 32, `contained yaw ${t.yawDeg.toFixed(1)}deg`);
  assert.ok(dashL >= dashR + 1.0, `dash pushed driver side L=${dashL.toFixed(1)} R=${dashR.toFixed(1)}`);
  assert.ok(sim.getOffsetLowWallState().crushM >= 0.08, 'honeycomb face crushes');
  // The wall itself has no motion state at all (fixed concrete):
  // only its face crush exists, and Repair restores it.
  sim.reset();
  assert.equal(sim.getOffsetLowWallState().crushM, 0, 'Repair restores face');
  assert.equal(sim.getTelemetry().frontalCrushCm, 0);

  // Free drive detects the wall lane like the other permanent lanes.
  const free = new SoftBodyCarPhysics();
  free.enableWorldObstacles = true;
  free.spawnAt(lane, GRID_MAP_SPEC.wallFrontZ - 30, 0);
  free.setDrivingControls({ throttle: 1.0, brake: 0, steer: 0, handbrake: false });
  for (let f = 0; f < 300; f++) free.step(1 / 60);
  assert.equal(free.impactType, 'offset40-low-wall', `free drive got ${free.impactType}`);
  assert.ok(free.hasImpacted, 'free drive must impact the wall');
});
