import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CRASH_EXTENSION_SPEC,
  CRASH_EXTENSION_TYPES,
  CRASH_ZONE,
  GRID_MAP_SPEC,
  PERMANENT_OBSTACLE_LANES,
  SUSPENSION_LANES_SPEC,
} from './carConfig';
import { SoftBodyCarPhysics, sampleWorldGroundHeight } from './softBodyPhysics';

// Hugo 2026-12-25: "ajoute encore plus de trucs de crash, bien
// organisés aussi" — seven new permanent crash lanes continuing the
// existing row westward, suspension zone east untouched.

function launchAndRun(type: (typeof CRASH_EXTENSION_TYPES)[number], kmh: number, frames = 420) {
  const sim = new SoftBodyCarPhysics();
  sim.launchCrash(kmh, 6, type, 12345, PERMANENT_OBSTACLE_LANES[type]);
  let maxCrush = 0;
  let maxStretch = 0;
  for (let f = 0; f < frames; f++) {
    sim.step(1 / 60);
    maxCrush = Math.max(maxCrush, sim.getTelemetry().frontalCrushCm);
    for (const b of sim.beams) {
      if (b.broken) continue;
      const a = sim.nodes[b.a];
      const c = sim.nodes[b.b];
      maxStretch = Math.max(
        maxStretch,
        Math.hypot(a.x - c.x, a.y - c.y, a.z - c.z) / b.initLen
      );
    }
  }
  for (const n of sim.nodes) {
    assert.ok(
      Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.z),
      `${type} node ${n.id} non-finite`
    );
    assert.ok(n.y >= 0.05, `${type} node ${n.id} below floor y=${n.y}`);
  }
  return { sim, maxCrush, maxStretch };
}

test('Crash extension organisation: 18 m rhythm west, suspension buffer intact', () => {
  // West extension lanes (the low-obstacle trio sits east).
  const lanes = CRASH_EXTENSION_TYPES.filter(
    (t) => t !== 'offset40-low' && t !== 'offset40-low-wall'
  ).map((t) => PERMANENT_OBSTACLE_LANES[t]);
  assert.deepEqual(lanes, [-166, -184, -202, -220, -238, -256, -274]);
  // Low trio east, compact 9 m rhythm, suspension untouched.
  assert.equal(PERMANENT_OBSTACLE_LANES['offset40-low-wall'], 157);
  assert.equal(PERMANENT_OBSTACLE_LANES['offset40-low'], 166);
  assert.equal(PERMANENT_OBSTACLE_LANES['side-impact-low'], 175);
  assert.ok(PERMANENT_OBSTACLE_LANES['side-impact-low'] + 4.5 <= 180.5);
  // Continues the existing row rhythm from double-wedge (-148).
  assert.equal(PERMANENT_OBSTACLE_LANES['double-wedge'] - lanes[0], CRASH_ZONE.laneSpacing);
  for (let i = 1; i < lanes.length; i++) {
    assert.equal(lanes[i - 1] - lanes[i], CRASH_ZONE.laneSpacing);
  }
  // East separation untouched: narrow-gate +148, 38 m buffer, then
  // suspension lanes x=186..271.
  assert.equal(PERMANENT_OBSTACLE_LANES['narrow-gate'], 148);
  assert.equal(SUSPENSION_LANES_SPEC[0].laneX - PERMANENT_OBSTACLE_LANES['narrow-gate'], 38);
  assert.equal(SUSPENSION_LANES_SPEC[SUSPENSION_LANES_SPEC.length - 1].laneX, 271);
  // Westmost obstacle stays inside the drive bound (-286).
  assert.ok(lanes[lanes.length - 1] - 4 > -286);
});

test('Crash extension: every new element crashes coherently at advised speed', () => {
  for (const type of CRASH_EXTENSION_TYPES) {
    const kmh = CRASH_EXTENSION_SPEC[type].advisedKmh;
    const { sim, maxCrush, maxStretch } = launchAndRun(type, kmh);
    assert.ok(sim.hasImpacted, `${type} must impact at ${kmh} km/h`);
    // No sheet-metal stretch beyond the existing barriers' envelope.
    assert.ok(maxStretch < 3.4, `${type} stretch ${maxStretch.toFixed(2)} too extreme`);
    if (type === 'foam-wall') {
      // Plow-through: cabin ends past the wall, barely any crush.
      assert.ok(sim.cabinCenterZ > GRID_MAP_SPEC.wallFrontZ + 4,
        `foam cabin must pass through, z=${sim.cabinCenterZ.toFixed(1)}`);
      assert.ok(maxCrush < 15, `foam crush ${maxCrush.toFixed(0)}cm too high`);
    } else if (type === 'guardrail') {
      // Long scrape: car exits past the rail end, pushed off-line.
      assert.ok(sim.cabinCenterZ > GRID_MAP_SPEC.wallFrontZ + 14,
        `guardrail cabin must exit past rail, z=${sim.cabinCenterZ.toFixed(1)}`);
      assert.ok(sim.cabinCenterX < PERMANENT_OBSTACLE_LANES.guardrail - 0.2,
        'guardrail must push the car away from the rail');
    } else if (type === 'corner45') {
      assert.ok(sim.cabinCenterX < PERMANENT_OBSTACLE_LANES.corner45 - 2,
        `corner45 must deflect, x=${sim.cabinCenterX.toFixed(1)}`);
    } else {
      assert.ok(maxCrush >= 8, `${type} crush ${maxCrush.toFixed(0)}cm too low`);
    }
    console.log(
      `[crash-ext] ${type} ${kmh}km/h crush=${maxCrush.toFixed(0)}cm stretch=${maxStretch.toFixed(2)} cabin=(${sim.cabinCenterX.toFixed(1)},${sim.cabinCenterZ.toFixed(1)}) phase=${sim.phase}`
    );
  }
});

test('Crash extension: deformable offset crushes less than rigid offset 64', () => {
  const soft = launchAndRun('deformable-offset', 64);
  const rigid = new SoftBodyCarPhysics();
  rigid.launchCrash(64, 6, 'offset40', 12345, PERMANENT_OBSTACLE_LANES.offset40);
  let rigidCrush = 0;
  for (let f = 0; f < 420; f++) {
    rigid.step(1 / 60);
    rigidCrush = Math.max(rigidCrush, rigid.getTelemetry().frontalCrushCm);
  }
  assert.ok(
    soft.maxCrush < rigidCrush * 0.85,
    `deformable ${soft.maxCrush.toFixed(0)}cm must be softer than rigid ${rigidCrush.toFixed(0)}cm`
  );
});

test('Crash extension: low speed 30 km/h detaches nothing, Repair resets clean', () => {
  for (const type of CRASH_EXTENSION_TYPES) {
    const { sim } = launchAndRun(type, 30, 300);
    assert.equal(
      sim.getTelemetry().detachedParts, 0,
      `${type} at 30 km/h must not detach parts`
    );
    sim.reset();
    assert.equal(sim.getTelemetry().frontalCrushCm, 0, `${type} Repair crush`);
    assert.equal(sim.getTelemetry().detachedParts, 0, `${type} Repair detached`);
  }
});

test('Crash extension: free drive detects the new permanent lanes', () => {
  for (const type of ['deformable-offset', 'parked-car', 'barrels', 'foam-wall'] as const) {
    const sim = new SoftBodyCarPhysics();
    sim.enableWorldObstacles = true;
    sim.spawnAt(PERMANENT_OBSTACLE_LANES[type], GRID_MAP_SPEC.wallFrontZ - 30, 0);
    sim.setDrivingControls({ throttle: 1.0, brake: 0, steer: 0, handbrake: false });
    for (let f = 0; f < 300; f++) sim.step(1 / 60);
    assert.equal(sim.impactType, type, `free drive lane ${type} got ${sim.impactType}`);
    assert.ok(sim.hasImpacted, `free drive ${type} must impact`);
  }
});

test('Crash extension: suspension zone unchanged (ribs control drive)', () => {
  const ribs = SUSPENSION_LANES_SPEC[0];
  assert.ok(sampleWorldGroundHeight(ribs.laneX, ribs.firstZ) >= 0.18);
  assert.equal(sampleWorldGroundHeight(-220, 40), 0, 'crash lanes stay flat tarmac');
  const sim = new SoftBodyCarPhysics();
  sim.enableWorldObstacles = true;
  sim.spawnAt(ribs.laneX, ribs.firstZ - 10, 0);
  sim.setDrivingControls({ throttle: 0.6, brake: 0, steer: 0, handbrake: false });
  let maxY = 0;
  for (let f = 0; f < 300; f++) {
    sim.step(1 / 60);
    maxY = Math.max(maxY, sim.cabinCenterY);
    for (const n of sim.nodes) assert.ok(Number.isFinite(n.x + n.y + n.z));
  }
  assert.ok(maxY > 0.7, `ribs drive must articulate, maxY=${maxY.toFixed(2)}`);
  assert.equal(sim.getTelemetry().detachedParts, 0);
});
