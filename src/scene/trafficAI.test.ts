import test from 'node:test';
import assert from 'node:assert/strict';
import { SmartTrafficManager, type ExternalObstacle } from './trafficAI';
import {
  FOREST_SPEC,
  FOREST_TRACK,
  forestRoadToWorld,
  forestSpawnFor,
  queryForestRoad,
} from './forestLayout';

const L = FOREST_TRACK.totalLength;

function playerAt(s: number, lat: number, speedAlongS = 0): ExternalObstacle {
  const p = forestRoadToWorld(s, lat);
  return {
    x: p.x,
    z: p.z,
    vx: p.sample.tx * speedAlongS,
    vz: p.sample.tz * speedAlongS,
    length: 4.8,
    width: 1.9,
  };
}

test('Forest traffic: balanced fleet, correct lanes/directions, staged at spawn', () => {
  for (const mode of ['forest', 'forest-mist'] as const) {
    const mgr = new SmartTrafficManager(mode, 14, 42);
    assert.equal(mgr.agents.length, 14);
    const fwd = mgr.agents.filter((a) => a.dir === 1);
    const oncoming = mgr.agents.filter((a) => a.dir === -1);
    assert.equal(fwd.length, 7, `${mode} forward count`);
    assert.equal(oncoming.length, 7, `${mode} oncoming count`);
    for (const a of fwd) {
      assert.equal(a.corridorIndex, 0);
      assert.ok(Math.abs(a.splineLateral - FOREST_SPEC.forwardLaneLateral) < 0.01);
    }
    for (const a of oncoming) {
      assert.equal(a.corridorIndex, 1);
      assert.ok(Math.abs(a.splineLateral - FOREST_SPEC.oncomingLaneLateral) < 0.01);
    }
    // First two cars staged in view of the spawn, on the correct side
    // for the variant (Highway: ahead +s; Mist: ahead -s).
    const spawn = forestSpawnFor(mode === 'forest-mist' ? 'mist' : 'golden');
    const playerDir = mode === 'forest-mist' ? -1 : 1;
    const ds = (aS: number) =>
      playerDir === 1 ? ((aS - spawn.s + L) % L) : ((spawn.s - aS + L) % L);
    assert.ok(Math.abs(ds(mgr.agents[0].splineS) - 56) < 1, `${mode} oncoming staged`);
    assert.equal(mgr.agents[0].dir, -playerDir);
    assert.ok(Math.abs(ds(mgr.agents[1].splineS) - 108) < 1, `${mode} same-dir staged`);
    assert.equal(mgr.agents[1].dir, playerDir);
    // No car spawns on top of the player.
    for (const a of mgr.agents) {
      assert.ok(Math.hypot(a.x - spawn.x, a.z - spawn.z) > 30, `${mode} spawn clear`);
    }
    // Credible cruise speeds (dry ~57-84 km/h, mist slower).
    for (const a of mgr.agents) {
      const kmh = a.desiredSpeed * 3.6;
      assert.ok(kmh > 45 && kmh < 88, `${mode} cruise ${kmh}`);
    }
  }
  const dry = new SmartTrafficManager('forest', 14, 42);
  const wet = new SmartTrafficManager('forest-mist', 14, 42);
  const avg = (m: SmartTrafficManager) =>
    m.agents.reduce((t, a) => t + a.desiredSpeed, 0) / m.agents.length;
  assert.ok(avg(wet) < avg(dry) * 0.9, 'mist traffic cruises slower (wet)');
});

test('Forest traffic simulation: stays on road, right side, no overlaps (3 min)', () => {
  const mgr = new SmartTrafficManager('forest', 14, 7);
  // Player parked off-road far from the loop centre of action: use a
  // spot on the forward lane but let traffic queue behind is tested
  // separately; here park the player inside the loop (off road).
  const player: ExternalObstacle = {
    x: 0, z: 0, vx: 0, vz: 0, length: 4.8, width: 1.9,
  };
  const dt = 1 / 30;
  let maxLatDev = 0;
  let minSameDirGap = Infinity;
  let moved = 0;
  const startS = mgr.agents.map((a) => a.splineS);
  for (let t = 0; t < 180; t += dt) {
    mgr.step(dt, player);
    for (const a of mgr.agents) {
      const q = queryForestRoad(a.x, a.z);
      maxLatDev = Math.max(maxLatDev, Math.abs(q.lateral - a.splineLateral));
      assert.ok(
        Math.abs(a.splineLateral) < FOREST_SPEC.roadHalfWidth - 1.2,
        `agent ${a.id} off road lat ${a.splineLateral}`
      );
      // Never crosses the centre line into the wrong lane.
      if (a.dir === 1) assert.ok(a.splineLateral < -1.6, `fwd agent wrong side ${a.splineLateral}`);
      else assert.ok(a.splineLateral > 1.6, `oncoming agent wrong side ${a.splineLateral}`);
      assert.ok(Number.isFinite(a.x + a.y + a.z + a.speed));
      assert.ok(a.speed >= 0 && a.speed < 30, `speed ${a.speed}`);
    }
    for (let i = 0; i < mgr.agents.length; i++) {
      for (let j = i + 1; j < mgr.agents.length; j++) {
        const a = mgr.agents[i];
        const b = mgr.agents[j];
        if (a.dir !== b.dir) continue;
        const ds = Math.abs(((a.splineS - b.splineS + L * 1.5) % L) - L * 0.5);
        minSameDirGap = Math.min(minSameDirGap, ds - (a.length + b.length) / 2);
      }
    }
  }
  mgr.agents.forEach((a, i) => {
    const ds = Math.abs(((a.splineS - startS[i] + L * 1.5) % L) - L * 0.5);
    if (ds > 100) moved++;
  });
  assert.ok(moved >= 12, `traffic circulates (${moved}/14 moved >100 m)`);
  assert.ok(maxLatDev < 0.6, `world pose tracks spline (max dev ${maxLatDev})`);
  assert.ok(minSameDirGap > 1.5, `no same-direction overlap (min gap ${minSameDirGap})`);
});

test('Traffic brakes and queues behind a stopped player in its lane', () => {
  const mgr = new SmartTrafficManager('forest', 0, 99);
  const spawnS = FOREST_SPEC.spawn.s;
  // Player stopped in the forward lane; one AI car 90 m behind it.
  const player = playerAt(spawnS + 200, FOREST_SPEC.forwardLaneLateral, 0);
  const car = mgr.spawnAgent({ corridorIndex: 0, s: spawnS + 110, speed: 17 });
  const dt = 1 / 60;
  let minGap = Infinity;
  let sawBraking = false;
  for (let t = 0; t < 25; t += dt) {
    mgr.step(dt, player);
    const ds = ((spawnS + 200 - car.splineS) % L + L) % L;
    minGap = Math.min(minGap, ds - (car.length + player.length) / 2);
    if (car.braking) sawBraking = true;
  }
  assert.ok(sawBraking, 'brake lights while queueing');
  assert.ok(car.speed < 0.6, `queued to a stop behind player (${car.speed} m/s)`);
  assert.ok(minGap > 0.8, `never rear-ends the player (min gap ${minGap})`);
  const finalDs = ((spawnS + 200 - car.splineS) % L + L) % L;
  assert.ok(finalDs > 6 && finalDs < 30, `stopped a sane distance behind (${finalDs} m)`);
});

test('Oncoming traffic brakes for a wrong-way player head-on in its lane', () => {
  const mgr = new SmartTrafficManager('forest', 0, 55);
  const spawnS = FOREST_SPEC.spawn.s;
  // Player stopped in the ONCOMING lane; AI car travelling -s toward it.
  const player = playerAt(spawnS + 300, FOREST_SPEC.oncomingLaneLateral, 0);
  const car = mgr.spawnAgent({ corridorIndex: 1, s: spawnS + 400, speed: 18 });
  const dt = 1 / 60;
  let minGap = Infinity;
  for (let t = 0; t < 25; t += dt) {
    mgr.step(dt, player);
    const ds = ((car.splineS - (spawnS + 300)) % L + L) % L;
    minGap = Math.min(minGap, ds - (car.length + player.length) / 2);
  }
  assert.ok(car.speed < 0.8, `oncoming car stops head-on (${car.speed} m/s)`);
  assert.ok(minGap > 0.8, `no head-on ram (min gap ${minGap})`);
});

test('Crashed traffic becomes a blocked-lane obstacle; follower queues, wreck recycles out of sight', () => {
  const mgr = new SmartTrafficManager('forest', 0, 123);
  const spawnS = FOREST_SPEC.spawn.s;
  const wreck = mgr.spawnAgent({ corridorIndex: 0, s: spawnS + 300, speed: 0, crashed: true });
  const follower = mgr.spawnAgent({ corridorIndex: 0, s: spawnS + 235, speed: 16 });
  // Player far away on the other side of the loop.
  const player = playerAt(spawnS + 1400, FOREST_SPEC.forwardLaneLateral, 0);
  const dt = 1 / 60;
  let minGap = Infinity;
  for (let t = 0; t < 10; t += dt) {
    mgr.step(dt, player);
    const ds = ((wreck.splineS - follower.splineS) % L + L) % L;
    minGap = Math.min(minGap, ds - (follower.length + wreck.length) / 2);
  }
  assert.ok(follower.speed < 0.8, `follower queues behind wreck (${follower.speed})`);
  assert.ok(minGap > 0.8, `no pile-up into wreck (min gap ${minGap})`);
  assert.ok(wreck.hazardsOn, 'wreck hazards on');

  // Once the player is far past and time passes, the wreck recycles
  // to a fresh car far along the loop (out of sight, not crashed).
  const wreckId = wreck.id;
  for (let t = 0; t < 16; t += dt) mgr.step(dt, player);
  const recycled = mgr.agents.find((a) => a.id === wreckId)!;
  assert.equal(recycled.crashed, false, 'wreck recycled into a fresh car');
  const distToPlayer = Math.hypot(recycled.x - player.x, recycled.z - player.z);
  assert.ok(distToPlayer > 200, `recycled out of sight (${distToPlayer} m)`);
});

test('Player collision with traffic is reported on the loop', () => {
  const mgr = new SmartTrafficManager('forest', 0, 31);
  const spawnS = FOREST_SPEC.spawn.s;
  const car = mgr.spawnAgent({ corridorIndex: 0, s: spawnS + 60, speed: 10 });
  // Player rear-ends it: same lane, closing fast from behind.
  let hit = null as ReturnType<SmartTrafficManager['step']>;
  const dt = 1 / 60;
  let playerS = spawnS + 40;
  for (let t = 0; t < 6 && !hit; t += dt) {
    playerS += 22 * dt;
    hit = mgr.step(dt, playerAt(playerS, FOREST_SPEC.forwardLaneLateral, 22));
  }
  assert.ok(hit, 'collision reported');
  assert.equal(hit!.agent.id, car.id);
  assert.ok(hit!.relSpeedMs > 3, `closing speed ${hit!.relSpeedMs}`);
});

test('Reset restores the deterministic staged fleet', () => {
  const mgr = new SmartTrafficManager('forest-mist', 14, 42);
  const player = playerAt(FOREST_SPEC.spawn.s, FOREST_SPEC.oncomingLaneLateral, 0);
  for (let t = 0; t < 30; t += 1 / 30) mgr.step(1 / 30, player);
  mgr.reset();
  const fresh = new SmartTrafficManager('forest-mist', 14, 42);
  assert.equal(mgr.agents.length, 14);
  mgr.agents.forEach((a, i) => {
    assert.ok(Math.abs(a.splineS - fresh.agents[i].splineS) < 1e-9);
    assert.equal(a.crashed, false);
  });
});
