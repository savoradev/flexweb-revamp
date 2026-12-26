import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CRASH_ZONE,
  GRID_MAP_SPEC,
  PERMANENT_OBSTACLE_LANES,
  SUSPENSION_LANES_SPEC,
  SUSPENSION_ZONE,
  ZONE_ENTRIES,
} from './carConfig';
import { SoftBodyCarPhysics, sampleWorldGroundHeight } from './softBodyPhysics';

// 2026-12-26: direct access to the two far Grid zones. The suspension
// zone (east x=186..271) and crash extension (west x=-166..-274) had
// no signage or spawn from the origin; HUD buttons now teleport a
// clean repaired car to each zone entry, facing down the lanes.

test('Zone entries: derived from zone specs, flat and clear', () => {
  const susp = ZONE_ENTRIES.suspension;
  assert.equal(susp.x, (SUSPENSION_ZONE.xMin + SUSPENSION_ZONE.xMax) / 2);
  assert.equal(susp.x, 228.5);
  // Centred on the middle (speedbumps) lane, on the spawn line,
  // facing +Z with flat run-up before the slab / first element.
  assert.equal(susp.x, SUSPENSION_LANES_SPEC[5].laneX);
  assert.equal(susp.z, 0);
  assert.equal(susp.yawRad, 0);
  assert.ok(susp.z + 2.4 < SUSPENSION_ZONE.zMin, 'nose clear of the slab');

  const crash = ZONE_ENTRIES.crash;
  assert.equal(crash.x, -220);
  assert.equal(crash.x, PERMANENT_OBSTACLE_LANES.corner45);
  assert.ok(crash.x > CRASH_ZONE.xMin && crash.x < -148, 'inside west extension');
  assert.equal(crash.z, 0);
  assert.equal(crash.yawRad, 0);
  assert.ok(
    GRID_MAP_SPEC.wallFrontZ - crash.z > 100,
    'full approach distance to the obstacle row'
  );

  for (const entry of [susp, crash]) {
    assert.equal(
      sampleWorldGroundHeight(entry.x, entry.z),
      0,
      `${entry.id} entry must be flat tarmac`
    );
  }
});

test('Zone teleport: damaged car arrives repaired, stopped, in free drive', () => {
  for (const zone of ['suspension', 'crash'] as const) {
    const entry = ZONE_ENTRIES[zone];
    const sim = new SoftBodyCarPhysics();
    sim.enableWorldObstacles = true;
    // Wreck the car first: teleport must act as a full Repair.
    sim.launchCrash(64, 6, 'full', 12345, 0);
    for (let f = 0; f < 300; f++) sim.step(1 / 60);
    assert.ok(sim.getTelemetry().frontalCrushCm > 20, 'precondition: car is wrecked');

    sim.teleportFreeDrive(entry.x, entry.z, entry.yawRad);
    assert.equal(sim.phase, 'driving', `${zone} phase`);
    assert.ok(sim.isFreeDriveActive, `${zone} free drive active`);
    assert.ok(Math.abs(sim.cabinCenterX - entry.x) < 0.05, `${zone} cabin x`);
    assert.ok(Math.abs(sim.cabinCenterZ - entry.z) < 0.05, `${zone} cabin z`);
    const t = sim.getTelemetry();
    assert.equal(t.frontalCrushCm, 0, `${zone} crush repaired`);
    assert.equal(t.detachedParts, 0, `${zone} nothing detached`);
    assert.equal(t.speedKmh, 0, `${zone} arrives stopped`);
    assert.equal(sim.beams.filter((b) => b.broken).length, 0, `${zone} no broken beams`);
    assert.equal(Math.max(...sim.nodes.map((n) => n.damage)), 0, `${zone} no node damage`);

    // Idling at the entry must not drift or take teleport damage.
    for (let f = 0; f < 120; f++) sim.step(1 / 60);
    assert.ok(Math.abs(sim.cabinCenterX - entry.x) < 0.5, `${zone} idle drift x`);
    assert.ok(Math.abs(sim.cabinCenterZ - entry.z) < 0.5, `${zone} idle drift z`);
    assert.equal(sim.getTelemetry().frontalCrushCm, 0, `${zone} idle crush`);
    for (const n of sim.nodes) {
      assert.ok(Number.isFinite(n.x + n.y + n.z), `${zone} node ${n.id} finite`);
    }
  }
});

test('Zone teleport: driving from the suspension entry traverses the lanes', () => {
  const entry = ZONE_ENTRIES.suspension;
  const sim = new SoftBodyCarPhysics();
  sim.enableWorldObstacles = true;
  sim.teleportFreeDrive(entry.x, entry.z, entry.yawRad);
  sim.setDrivingControls({ throttle: 0.6, brake: 0, steer: 0, handbrake: false });
  let maxY = 0;
  for (let f = 0; f < 420; f++) {
    sim.step(1 / 60);
    maxY = Math.max(maxY, sim.cabinCenterY);
  }
  assert.ok(
    sim.cabinCenterZ > SUSPENSION_ZONE.zMax,
    `must exit the zone, z=${sim.cabinCenterZ.toFixed(1)}`
  );
  assert.ok(maxY > 0.68, `suspension must articulate, maxY=${maxY.toFixed(2)}`);
  assert.equal(sim.getTelemetry().detachedParts, 0);
  assert.ok(sim.getTelemetry().frontalCrushCm < 5, 'no crash damage on the lanes');
});

test('Zone teleport: driving from the crash entry reaches the obstacle row', () => {
  const entry = ZONE_ENTRIES.crash;
  const sim = new SoftBodyCarPhysics();
  sim.enableWorldObstacles = true;
  sim.teleportFreeDrive(entry.x, entry.z, entry.yawRad);
  sim.setDrivingControls({ throttle: 1, brake: 0, steer: 0, handbrake: false });
  for (let f = 0; f < 900 && !sim.hasImpacted; f++) sim.step(1 / 60);
  assert.ok(sim.hasImpacted, 'must hit the corner45 obstacle ahead');
  assert.equal(sim.impactType, 'corner45', 'free-drive lane detection at entry lane');
});
