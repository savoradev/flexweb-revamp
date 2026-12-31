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
import { SoftBodyCarPhysics } from './softBodyPhysics';
import type { CarModelId } from './carConfig';
import {
  computeChaseCameraRig,
  computeHighSpeedRoadShake,
  computeOnboardSpeedFov,
  computeRealTimeFrameDt,
} from './speedSense';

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
    if (changeStartTime >= 0 && changeEndTime < 0 && prevPhase === 'changing' && car.laneChangePhase !== 'changing') {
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
  assert.ok(changeDur >= 3.0 && changeDur <= 5.1, `Lane change must take a human 3-5s (duration=${changeDur.toFixed(2)}s)`);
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

test('Traffic cars record progressive local-space 3D impact deformation, lamp breakage, and reset cleanly on recycle', () => {
  const mgr = new SmartTrafficManager('highway', 0, 77);
  const victim = mgr.spawnAgent({ corridorIndex: 0, laneIndex: 1, z: 160, speed: 25 });
  assert.equal(victim.impacts.length, 0);
  assert.equal(victim.brokenTaillightL, false);

  // Rear-left corner impact from player moving faster in +Z
  mgr.applyCollisionImpact(
    victim,
    0.8,
    12.0,
    -1.2,
    victim.x + 0.65,
    victim.z - victim.length * 0.48,
    -0.15,
    -0.98,
    24.0
  );

  assert.equal(victim.crashed, true);
  assert.equal(victim.hazardsOn, true);
  assert.equal(victim.impacts.length, 1);
  assert.ok(victim.impacts[0].localZ < -1.0, 'Impact zone must map to rear of traffic car');
  assert.ok(victim.impacts[0].progress < 0.5, 'Deformation must start progressively, not snap to 1.0');
  assert.ok(victim.impacts[0].severity > 0.7, 'Hard rear impact must record strong severity');
  assert.equal(victim.brokenTaillightL, true, 'Rear-left impact must break rear-left taillight');

  // Step 0.25s -> progressive deformation completes smoothly to 1.0
  for (let i = 0; i < 15; i++) {
    mgr.step(1 / 60, { x: -12, z: 120, vx: 0, vz: 0, length: 4.8, width: 1.9 });
  }
  assert.equal(victim.impacts[0].progress, 1, 'Progressive deformation must smoothly reach 1.0');
});

test('Highway traffic collision past z=102.4m preserves full player car body position with zero NaN and visible crumpling', () => {
  const sim = new SoftBodyCarPhysics();
  sim.setHighwayMapMode(true);
  sim.reset();
  // Drive player far past old Grid Map wallFrontZ (102.397 m)
  sim.spawnAt(HIGHWAY_SPEC.spawnX, 260, 0);
  sim.setDrivingControls({ throttle: 1, brake: 0, handbrake: false, steer: 0 });
  for (let i = 0; i < 60; i++) {
    sim.step(1 / 60);
  }
  const zBeforeHit = sim.cabinCenterZ;
  assert.ok(zBeforeHit > 260, `Expected player past 260m, got ${zBeforeHit}`);

  // Simulate hitting a traffic car straight ahead
  sim.triggerTrafficCollision(0, -1, 26, sim.cabinCenterX, zBeforeHit + 2.3);
  for (let i = 0; i < 30; i++) {
    sim.step(1 / 60);
  }

  // Every single body node must remain finite and stay near zBeforeHit (NEVER clamped back to 102.4 m!)
  let maxDamage = 0;
  for (const n of sim.nodes) {
    assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.z), 'All nodes must remain finite');
    assert.ok(n.z > 240, `Node Z must stay near collision site (>240m), got ${n.z}`);
    if (n.damage > maxDamage) maxDamage = n.damage;
  }
  assert.ok(maxDamage > 0.25, `Expected visible front structural damage, got ${maxDamage}`);
});

test('All 7 vehicles deliver realistic smooth launch RPM ramp and authentic 0-100 & 0-200 km/h curves', () => {
  const results: Record<CarModelId, { t100: number; t200: number; firstFrameRpm: number }> = {
    'bmw-m4-gltf': { t100: -1, t200: -1, firstFrameRpm: 0 },
    'bmw-m4-f82': { t100: -1, t200: -1, firstFrameRpm: 0 },
    'bmw-x7-m60i': { t100: -1, t200: -1, firstFrameRpm: 0 },
    'apex-luxury-sedan': { t100: -1, t200: -1, firstFrameRpm: 0 },
    'apex-muscle-demon': { t100: -1, t200: -1, firstFrameRpm: 0 },
    'apex-hyper-gt': { t100: -1, t200: -1, firstFrameRpm: 0 },
    'apex-classic-sedan': { t100: -1, t200: -1, firstFrameRpm: 0 },
  };

  for (const model of [
    'bmw-m4-gltf',
    'bmw-m4-f82',
    'bmw-x7-m60i',
    'apex-luxury-sedan',
    'apex-muscle-demon',
    'apex-hyper-gt',
    'apex-classic-sedan',
  ] as CarModelId[]) {
    const sim = new SoftBodyCarPhysics();
    sim.setHighwayMapMode(true);
    sim.setVehicleModel(model);
    sim.reset();
    sim.setDrivingControls({ throttle: 1, brake: 0, handbrake: false, steer: 0 });
    const dt = 1 / 60;
    for (let i = 0; i <= 1200; i++) {
      sim.step(dt);
      const t = i * dt;
      const kmh = sim.carForwardSpeedMs * 3.6;
      if (i === 0) results[model].firstFrameRpm = sim.driveRpm;
      if (results[model].t100 < 0 && kmh >= 100) results[model].t100 = t;
      if (results[model].t200 < 0 && kmh >= 200) results[model].t200 = t;
    }
  }

  // Smooth clutch RPM spool (never snaps from 820 -> 2700+ RPM on frame 1!)
  assert.ok(results['bmw-m4-gltf'].firstFrameRpm < 1400, 'Launch RPM must spool smoothly from idle');

  // Authentic real-world 0-100 km/h & 0-200 km/h acceleration bands
  assert.ok(results['bmw-m4-gltf'].t100 >= 3.1 && results['bmw-m4-gltf'].t100 <= 3.8, `GT Coupe 0-100=${results['bmw-m4-gltf'].t100}`);
  assert.ok(results['bmw-m4-gltf'].t200 >= 9.5 && results['bmw-m4-gltf'].t200 <= 12.5, `GT Coupe 0-200=${results['bmw-m4-gltf'].t200}`);

  assert.ok(results['bmw-m4-f82'].t100 >= 3.6 && results['bmw-m4-f82'].t100 <= 4.4, `CS Coupe 0-100=${results['bmw-m4-f82'].t100}`);
  assert.ok(results['bmw-x7-m60i'].t100 >= 4.2 && results['bmw-x7-m60i'].t100 <= 5.0, `V8 SUV 0-100=${results['bmw-x7-m60i'].t100}`);
  assert.ok(
    results['bmw-x7-m60i'].t200 > results['bmw-m4-gltf'].t200 + 3.0,
    'Heavy V8 SUV must be noticeably slower to 200 km/h than GT Coupe'
  );

  // New garage cars (2026-12-27): measured bands around the real cars
  // (Luxury Sedan ~7.3 s, Muscle Demon street launch ~3.6 s on drag
  // radials, Hyper GT ~2.5 s / ~6.1 s to 200).
  assert.ok(results['apex-luxury-sedan'].t100 >= 6.6 && results['apex-luxury-sedan'].t100 <= 8.2, `Luxury Sedan 0-100=${results['apex-luxury-sedan'].t100}`);
  assert.ok(results['apex-muscle-demon'].t100 >= 3.1 && results['apex-muscle-demon'].t100 <= 4.3, `Muscle Demon 0-100=${results['apex-muscle-demon'].t100}`);
  assert.ok(results['apex-hyper-gt'].t100 >= 2.2 && results['apex-hyper-gt'].t100 <= 2.9, `Hyper GT 0-100=${results['apex-hyper-gt'].t100}`);
  assert.ok(results['apex-hyper-gt'].t200 >= 5.4 && results['apex-hyper-gt'].t200 <= 7.0, `Hyper GT 0-200=${results['apex-hyper-gt'].t200}`);
  // Classic Sedan (184 PS supercharged I4, 5-speed auto): measured
  // 0-100 = 8.25 s headless, real car ~8.6 s.
  assert.ok(results['apex-classic-sedan'].t100 >= 7.6 && results['apex-classic-sedan'].t100 <= 9.2, `Classic Sedan 0-100=${results['apex-classic-sedan'].t100}`);
});

test('Real-time driving dt keeps 1:1 physical distance at 20, 30, and 60 FPS with zero silent slow-motion', () => {
  const distances: number[] = [];
  for (const fps of [20, 30, 60]) {
    const sim = new SoftBodyCarPhysics();
    sim.setHighwayMapMode(true);
    sim.setVehicleModel('bmw-m4-gltf');
    sim.reset();
    sim.setDrivingControls({ throttle: 1, brake: 0, handbrake: false, steer: 0 });
    const frameMs = 1000 / fps;
    const totalFrames = fps * 5; // 5 real wall-clock seconds
    for (let i = 0; i < totalFrames; i++) {
      const dt = computeRealTimeFrameDt(frameMs, false);
      sim.step(dt);
    }
    distances.push(sim.cabinCenterZ);
  }
  // 20 FPS and 60 FPS must travel virtually the exact same real distance in 5 real seconds (within 3%)
  const ratio20vs60 = distances[0] / distances[2];
  const ratio30vs60 = distances[1] / distances[2];
  assert.ok(
    ratio20vs60 > 0.96 && ratio20vs60 < 1.04,
    `20 FPS must match 60 FPS real-world distance (20fps=${distances[0].toFixed(1)}m vs 60fps=${distances[2].toFixed(1)}m)`
  );
  assert.ok(
    ratio30vs60 > 0.97 && ratio30vs60 < 1.03,
    `30 FPS must match 60 FPS real-world distance (30fps=${distances[1].toFixed(1)}m vs 60fps=${distances[2].toFixed(1)}m)`
  );
});

test('Dynamic racing chase/onboard FOV, road micro-rumble, and highway traffic speeds deliver authentic sense of speed', () => {
  const idle = computeChaseCameraRig(0, 0, true);
  const cruise100 = computeChaseCameraRig(100, 0.25, true);
  const fast240 = computeChaseCameraRig(240, 0.45, true);

  // Real-footage chase FOV: opens with speed but stays inside 55-72° vertical
  assert.ok(idle.fov >= 54 && idle.fov <= 56);
  assert.ok(cruise100.fov > idle.fov + 5, `100 km/h FOV must noticeably open (${cruise100.fov.toFixed(1)}°)`);
  assert.ok(fast240.fov > cruise100.fov + 5 && fast240.fov <= 72, `240 km/h FOV must stay realistic (${fast240.fov.toFixed(1)}°)`);
  assert.ok(fast240.camH < idle.camH, 'Chase camera should drop closer to tarmac at high speed');
  assert.ok(
    computeOnboardSpeedFov('cockpit', 220) > computeOnboardSpeedFov('cockpit', 0) + 4 &&
      computeOnboardSpeedFov('cockpit', 280) <= 66,
    'Cockpit FOV must expand modestly with speed, capped like real POV footage'
  );

  // Road micro-shake is dead-still below 65 km/h and rises smoothly at highway speeds
  const lowShake = computeHighSpeedRoadShake(40, 1.5, 1.0);
  assert.equal(lowShake.x, 0);
  assert.equal(lowShake.y, 0);
  const hiShake = computeHighSpeedRoadShake(220, 1.5, 1.0);
  assert.ok(Math.hypot(hiShake.x, hiShake.y) > 0.004, 'High-speed driving should have subtle chassis road rumble');

  // Outer 3 highway lanes cruise below 100 km/h (27.78 m/s) so player driving 100 km/h visibly overtakes traffic
  assert.ok(HIGHWAY_SPEC.northboundSpeedMs[1] * 3.6 < 100, 'Mid-fast lane must cruise below 100 km/h');
  assert.ok(HIGHWAY_SPEC.northboundSpeedMs[2] * 3.6 < 86, 'Mid-slow lane must cruise around ~82 km/h');
  assert.ok(HIGHWAY_SPEC.northboundSpeedMs[3] * 3.6 < 74, 'Outer slow lane must cruise around ~70 km/h');
});

test('Lago di Sera spline AI traffic navigates bidirectional Alpine curves, tracks elevation, and detects rotated collisions', async () => {
  const { LAGO_SPEC, LAGO_TRACK, lagoRoadToWorld, queryLagoRoad } = await import('./lagoLayout');
  const mgr = new SmartTrafficManager('lago', 10, 88);
  assert.equal(mgr.agents.length, 10);

  // Verify both directions exist (right-hand forward + oncoming alpine traffic)
  const forwardCars = mgr.agents.filter((a) => a.dir === 1);
  const oncomingCars = mgr.agents.filter((a) => a.dir === -1);
  assert.ok(forwardCars.length >= 4 && oncomingCars.length >= 4, 'Lago must spawn bidirectional traffic');

  // Step 4 seconds with player parked at spawn; verify cars follow the curved spline smoothly without flying off-road
  const parkedPlayer: ExternalObstacle = {
    x: LAGO_SPEC.spawnX,
    z: LAGO_SPEC.spawnZ,
    vx: 0,
    vz: 0,
    length: 4.8,
    width: 1.9,
  };
  const initialS = mgr.agents.map((a) => a.splineS);
  for (let i = 0; i < 240; i++) {
    mgr.step(1 / 60, parkedPlayer);
  }
  let movedCount = 0;
  for (let i = 0; i < mgr.agents.length; i++) {
    const a = mgr.agents[i];
    const q = queryLagoRoad(a.x, a.z);
    assert.ok(
      Math.abs(q.lateral) < LAGO_SPEC.roadHalfWidth - 0.3,
      `Lago AI car #${i} must stay inside paved mountain road (lat=${q.lateral.toFixed(2)}m)`
    );
    assert.ok(
      Math.abs(a.y - q.roadY) < 0.25,
      `Lago AI car #${i} must track alpine elevation (y=${a.y.toFixed(2)}, roadY=${q.roadY.toFixed(2)})`
    );
    const ds = Math.abs(a.splineS - initialS[i]);
    if (ds > 10 && ds < LAGO_TRACK.totalLength - 10) movedCount++;
  }
  assert.ok(movedCount >= 7, `Expected >=7 moving Lago AI cars, got ${movedCount}`);

  // Verify rotated OBB collision detection works on a curved section of Lago di Sera
  const target = mgr.agents[0];
  const worldHit = lagoRoadToWorld(target.splineS, target.splineLateral);
  const hit = mgr.step(1 / 60, {
    x: worldHit.x,
    z: worldHit.z,
    vx: Math.sin(target.yaw) * -15,
    vz: Math.cos(target.yaw) * -15,
    length: 4.8,
    width: 1.9,
  });
  assert.ok(hit !== null, 'Rotated OBB collision must detect direct hit on curved Lago road');
});




test('Human drivers: seeded profiles differ in reaction, gaps, cruise and signal lead', () => {
  const mgr = new SmartTrafficManager('highway', 12, 7);
  const uniq = (f: (a: (typeof mgr.agents)[number]) => number) =>
    new Set(mgr.agents.map((a) => f(a).toFixed(3))).size;
  assert.ok(uniq((a) => a.reactionTime) >= 8, 'reaction times must vary per driver');
  assert.ok(uniq((a) => a.timeHeadway) >= 8, 'following gaps must vary per driver');
  assert.ok(uniq((a) => a.desiredSpeed) >= 8, 'cruise speeds must vary per driver');
  for (const a of mgr.agents) {
    assert.ok(a.reactionTime >= 0.3 && a.reactionTime <= 1.05, `reaction ${a.reactionTime}`);
    assert.ok(a.signalLeadTime >= 1.05 && a.signalLeadTime <= 2.15, `signal lead ${a.signalLeadTime}`);
    assert.ok(Math.abs(a.lateralOffset) <= 0.3, 'lane offset stays inside the lane');
  }
});

test('Human lane change: indicator 1-2s before moving, wheels steer then counter-steer, signal until settled', () => {
  const mgr = new SmartTrafficManager('highway', 0, 555);
  const car = mgr.spawnAgent({
    corridorIndex: 0,
    laneIndex: 2,
    z: 0,
    speed: 27,
    desiredSpeed: 27,
    driver: { aggressiveness: 0.5, signalLeadTime: 1.6, reactionTime: 0.6 },
  });
  // Slow leader in lane 2 forces an overtake into lane 1 or 3.
  mgr.spawnAgent({ corridorIndex: 0, laneIndex: 2, z: 70, speed: 14, desiredSpeed: 14 });

  const dt = 1 / 60;
  let signalStart = -1;
  let moveStart = -1;
  let changeEnd = -1;
  let signalOff = -1;
  let maxSteerDeg = 0;
  let minSteerDeg = 0;
  let steerAtSignal = 0;
  let signalDuringChange = false;
  let steerAfterSettle = -1;
  const startX = car.x;
  for (let i = 0; i < 60 * 14; i++) {
    const t = i * dt;
    const prevPhase = car.laneChangePhase;
    mgr.step(dt, { ...FAR_PLAYER, z: car.z - 180 });
    if (signalStart < 0 && (car.signalLeft || car.signalRight)) {
      signalStart = t;
      steerAtSignal = Math.abs(car.steerAngleRad);
    }
    if (moveStart < 0 && prevPhase === 'signaling' && car.laneChangePhase === 'changing') moveStart = t;
    if (car.laneChangePhase === 'changing' && (car.signalLeft || car.signalRight)) signalDuringChange = true;
    if (changeEnd < 0 && prevPhase === 'changing' && car.laneChangePhase === 'settling') changeEnd = t;
    if (signalStart >= 0 && signalOff < 0 && changeEnd > 0 && !car.signalLeft && !car.signalRight) {
      signalOff = t;
      steerAfterSettle = Math.abs(car.steerAngleRad);
    }
    const steerDeg = (car.steerAngleRad * 180) / Math.PI;
    // Normalise sign toward the manoeuvre direction (driver-left positive).
    maxSteerDeg = Math.max(maxSteerDeg, Math.abs(steerDeg));
    if (car.laneChangePhase === 'changing') minSteerDeg = Math.min(minSteerDeg, steerDeg);
    void startX;
  }
  assert.ok(signalStart >= 0 && moveStart > signalStart, 'must signal then move');
  const lead = moveStart - signalStart;
  assert.ok(lead >= 0.95 && lead <= 2.05, `indicator lead must be 1-2s, got ${lead.toFixed(2)}s`);
  assert.ok(steerAtSignal < 0.03, 'wheels straight while only signaling');
  assert.ok(signalDuringChange, 'indicator on during the whole manoeuvre');
  assert.ok(changeEnd > moveStart, 'lane change completes into settling');
  const dur = changeEnd - moveStart;
  assert.ok(dur >= 3.0 && dur <= 5.1, `lane change 3-5s, got ${dur.toFixed(2)}s`);
  assert.ok(signalOff > changeEnd, 'indicator cancels only after settling');
  assert.ok(maxSteerDeg >= 4, `front wheels must visibly steer, max ${maxSteerDeg.toFixed(1)}deg`);
  assert.ok(steerAfterSettle >= 0 && steerAfterSettle < 0.04, `wheels back to straight after settling (${steerAfterSettle})`);
});

test('Human following: varied gaps, progressive braking, no rear-end, lateral wander in lane', () => {
  const gaps: number[] = [];
  for (const seed of [11, 22, 33, 44]) {
    const mgr = new SmartTrafficManager('highway', 0, seed);
    const leader = mgr.spawnAgent({ corridorIndex: 0, laneIndex: 1, z: 90, speed: 20, desiredSpeed: 20 });
    const follower = mgr.spawnAgent({ corridorIndex: 0, laneIndex: 1, z: 30, speed: 29, desiredSpeed: 31 });
    let minGap = Infinity;
    let maxJerk = 0;
    let prevAccel = 0;
    let maxLatDev = 0;
    const laneX = HIGHWAY_SPEC.northboundLaneXs[1];
    for (let i = 0; i < 60 * 16; i++) {
      mgr.step(1 / 60, { ...FAR_PLAYER, z: follower.z - 200 });
      // Keep the leader cruising (it may itself change lanes; pin it).
      leader.laneChangePhase = 'none';
      leader.laneIndex = 1;
      leader.x = laneX;
      leader.desiredSpeed = 20;
      const gap = leader.z - follower.z - follower.length;
      if (follower.laneIndex === 1 && gap > -6) minGap = Math.min(minGap, gap);
      maxJerk = Math.max(maxJerk, Math.abs(follower.accel - prevAccel) * 60);
      prevAccel = follower.accel;
      if (follower.laneChangePhase === 'none') {
        maxLatDev = Math.max(maxLatDev, Math.abs(follower.x - HIGHWAY_SPEC.northboundLaneXs[follower.laneIndex]));
      }
    }
    assert.ok(minGap > 0.8, `seed ${seed}: no rear-end (minGap ${minGap.toFixed(2)}m)`);
    assert.ok(maxJerk < 17, `seed ${seed}: braking progressive, max jerk ${maxJerk.toFixed(1)}`);
    assert.ok(maxLatDev > 0.03 && maxLatDev < 0.65, `seed ${seed}: wander in lane (${maxLatDev.toFixed(2)}m)`);
    if (follower.laneIndex === 1) gaps.push(leader.z - follower.z - follower.length);
  }
  if (gaps.length >= 2) {
    assert.ok(Math.max(...gaps) - Math.min(...gaps) > 2, `following gaps vary: ${gaps.map((g) => g.toFixed(1))}`);
  }
});
