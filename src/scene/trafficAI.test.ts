import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SmartTrafficManager,
  TRAFFIC_VEHICLE_SPECS,
  ExternalObstacle,
} from './trafficAI';
import {
  HIGHWAY_SPEC,
  computeRecycledChunkZ,
  testHighwayBarrierContact,
} from './highwayLayout';

const FAR_PLAYER: ExternalObstacle = {
  x: -7.25,
  z: -2000,
  vx: 0,
  vz: 0,
  length: 4.8,
  width: 1.9,
};

test('SmartTrafficManager populates all 3 user vehicle models (GT Coupe, CS Coupe, V8 SUV)', () => {
  const mgr = new SmartTrafficManager('highway', 12, 42);
  const models = new Set(mgr.agents.map((a) => a.modelId));
  assert.equal(mgr.agents.length, 12);
  assert.ok(models.has('bmw-m4-gltf'), 'Traffic must include GT Coupe');
  assert.ok(models.has('bmw-m4-f82'), 'Traffic must include CS Coupe');
  assert.ok(models.has('bmw-x7-m60i'), 'Traffic must include V8 SUV');
  assert.equal(TRAFFIC_VEHICLE_SPECS.length, 3);
});

test('Ultra-smart traffic smoothly brakes with brake lights when approaching a slow/stopped obstacle (zero rear-end)', () => {
  const mgr = new SmartTrafficManager('highway', 0, 101);
  // Single-lane scenario: block all 4 northbound lanes at z=120 so car MUST brake to a stop cleanly
  const chaser = mgr.spawnAgent({
    corridorIndex: 0,
    laneIndex: 1,
    z: 20,
    speed: 32,
    desiredSpeed: 32,
  });
  for (let lane = 0; lane < HIGHWAY_SPEC.northboundLaneXs.length; lane++) {
    mgr.spawnAgent({
      corridorIndex: 0,
      laneIndex: lane,
      z: 120,
      speed: 0,
      desiredSpeed: 0,
      crashed: true,
    });
  }

  let sawBraking = false;
  let minGap = Infinity;
  const dt = 1 / 60;
  for (let step = 0; step < 60 * 10; step++) {
    mgr.step(dt, { ...FAR_PLAYER, z: chaser.z - 250 });
    if (chaser.braking && chaser.brakeIntensity > 0.35) sawBraking = true;
    const gap = 120 - chaser.z - chaser.length;
    if (gap < minGap) minGap = gap;
  }

  assert.ok(sawBraking, 'Chaser must illuminate brake lights while decelerating');
  assert.ok(minGap > 1.2, `Chaser must never rear-end stopped car (minGap=${minGap.toFixed(2)}m)`);
  assert.ok(chaser.speed < 0.8, `Chaser must settle to a stop behind full blockage (speed=${chaser.speed.toFixed(2)})`);
});

test('Ultra-smart traffic detects single blocked lane, signals first, and performs gradual non-abrupt S-curve overtake', () => {
  const mgr = new SmartTrafficManager('highway', 0, 202);
  // Lane 1 blocked by a stopped vehicle at z = 115; Lanes 0, 2, 3 are wide open!
  const car = mgr.spawnAgent({
    corridorIndex: 0,
    laneIndex: 1,
    z: 25,
    speed: 32,
    desiredSpeed: 33,
  });
  mgr.spawnAgent({
    corridorIndex: 0,
    laneIndex: 1,
    z: 115,
    speed: 0,
    desiredSpeed: 0,
    crashed: true,
  });

  let sawSignalingBeforeMove = false;
  let maxLateralSpeed = 0;
  let maxYawDeltaRad = 0;
  let changeStartTime = -1;
  let changeEndTime = -1;
  const startLaneX = HIGHWAY_SPEC.northboundLaneXs[1];

  const dt = 1 / 60;
  for (let step = 0; step < 60 * 8; step++) {
    const t = step * dt;
    const prevX = car.x;
    const prevPhase = car.laneChangePhase;
    mgr.step(dt, { ...FAR_PLAYER, z: car.z - 150 });

    if (car.laneChangePhase === 'signaling' && Math.abs(car.x - startLaneX) < 0.05) {
      if (car.signalLeft || car.signalRight) sawSignalingBeforeMove = true;
    }
    if (changeStartTime < 0 && prevPhase !== 'changing' && car.laneChangePhase === 'changing') {
      changeStartTime = t;
    }
    if (changeStartTime >= 0 && changeEndTime < 0 && prevPhase === 'changing' && car.laneChangePhase === 'none') {
      changeEndTime = t;
    }

    const latSpd = Math.abs((car.x - prevX) / dt);
    if (latSpd > maxLateralSpeed) maxLateralSpeed = latSpd;
    const yawDelta = Math.abs(car.yaw);
    if (yawDelta > maxYawDeltaRad) maxYawDeltaRad = yawDelta;
  }

  assert.ok(sawSignalingBeforeMove, 'AI must blink turn indicator BEFORE steering laterally');
  assert.notEqual(car.laneIndex, 1, 'AI must change out of the single blocked lane');
  assert.ok(car.z > 135, `AI must smoothly overtake past the stopped obstacle (z=${car.z.toFixed(1)})`);
  assert.ok(changeStartTime > 0 && changeEndTime > changeStartTime, 'Lane change must complete cleanly');
  const changeDur = changeEndTime - changeStartTime;
  assert.ok(changeDur >= 2.1, `Lane change must be gradual, not abrupt (duration=${changeDur.toFixed(2)}s)`);
  assert.ok(maxLateralSpeed < 3.4, `Lateral speed must stay smooth & realistic (max=${maxLateralSpeed.toFixed(2)} m/s)`);
  assert.ok(maxYawDeltaRad < 0.25, `Steering heading must stay natural (<14°, got ${(maxYawDeltaRad * 57.3).toFixed(1)}°)`);
});

test('Ultra-smart traffic refuses to cut off a fast approaching car in adjacent lane', () => {
  const mgr = new SmartTrafficManager('highway', 0, 303);
  // Car in lane 0 (fast lane) blocked ahead at z=95, only adjacent lane is lane 1
  const car = mgr.spawnAgent({
    corridorIndex: 0,
    laneIndex: 0,
    z: 30,
    speed: 26,
    desiredSpeed: 34,
  });
  mgr.spawnAgent({
    corridorIndex: 0,
    laneIndex: 0,
    z: 95,
    speed: 0,
    desiredSpeed: 0,
    crashed: true,
  });

  // Fast approaching player right behind in lane 1 at 55 m/s (~200 km/h) closing fast!
  const dt = 1 / 60;
  let playerZ = 8;
  let cutOffPlayer = false;
  for (let step = 0; step < 50; step++) {
    playerZ += 55 * dt;
    mgr.step(dt, {
      x: HIGHWAY_SPEC.northboundLaneXs[1],
      z: playerZ,
      vx: 0,
      vz: 55,
      length: 4.8,
      width: 1.9,
    });
    // While player is approaching closely alongside/behind, car must NOT swerve into lane 1
    if (Math.abs(playerZ - car.z) < 18 && Math.abs(car.x - HIGHWAY_SPEC.northboundLaneXs[1]) < 1.6) {
      cutOffPlayer = true;
    }
  }

  assert.equal(cutOffPlayer, false, 'AI must NOT abruptly cut in front of fast approaching traffic in adjacent lane');
});

test('Endless highway chunks recycle seamlessly past 25,000 meters with zero gaps and guardrail colliders hold', () => {
  const totalSpan = HIGHWAY_SPEC.chunkLength * HIGHWAY_SPEC.chunkCount;
  for (const playerZ of [0, 185, 1420, 12800, 25640]) {
    const zs = Array.from({ length: HIGHWAY_SPEC.chunkCount }, (_, i) =>
      computeRecycledChunkZ(i, playerZ)
    ).sort((a, b) => a - b);

    // Every adjacent chunk must be exactly chunkLength apart with zero seams
    for (let i = 1; i < zs.length; i++) {
      assert.equal(zs[i] - zs[i - 1], HIGHWAY_SPEC.chunkLength);
    }
    assert.ok(zs[0] <= playerZ - HIGHWAY_SPEC.chunkLength, 'Must cover well behind player');
    assert.ok(
      zs[zs.length - 1] + HIGHWAY_SPEC.chunkLength >= playerZ + totalSpan * 0.55,
      'Must cover far ahead of player'
    );
  }

  // Guardrail & Jersey median contacts
  const hitRight = testHighwayBarrierContact(-20.2, 0.5, -18.5);
  assert.ok(hitRight && hitRight.normalX === 1 && !hitRight.isMedian);

  const hitMedianFromRight = testHighwayBarrierContact(-0.8, 0.5, -2.5);
  assert.ok(hitMedianFromRight && hitMedianFromRight.normalX === -1 && hitMedianFromRight.isMedian);

  const hitMedianFromLeft = testHighwayBarrierContact(0.7, 0.5, 2.8);
  assert.ok(hitMedianFromLeft && hitMedianFromLeft.normalX === 1 && hitMedianFromLeft.isMedian);

  const clearRoad = testHighwayBarrierContact(HIGHWAY_SPEC.spawnX, 0.5, HIGHWAY_SPEC.spawnX);
  assert.equal(clearRoad, null);
});
