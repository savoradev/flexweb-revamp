import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AIRPORT_HILLS,
  AircraftFlightPhysics,
} from './flightPhysics';

test('A320 sits rock-steady on 3 oleo-pneumatic gear struts at rest with realistic static sag', () => {
  const sim = new AircraftFlightPhysics();
  for (let i = 0; i < 240; i++) sim.step(1 / 60);
  const t = sim.getTelemetry();
  assert.equal(t.onGround, true);
  assert.equal(t.crashed, false);
  assert.ok(t.altitudeFt < 1.5, `Expected ground rest altitude <1.5ft, got ${t.altitudeFt.toFixed(2)}ft`);
  assert.ok(t.gLoad > 0.85 && t.gLoad < 1.15, `Expected ~1G at rest, got ${t.gLoad.toFixed(2)}G`);
  for (const g of t.gear) {
    assert.ok(g.compressionFrac > 0.15 && g.compressionFrac < 0.72, `Strut ${g.id} static sag out of range: ${g.compressionFrac.toFixed(2)}`);
  }
  console.log(
    `[A320 rest] alt=${t.altitudeFt.toFixed(2)}ft g=${t.gLoad.toFixed(2)} sag=[${t.gear.map((g) => Math.round(g.compressionFrac * 100) + '%').join(',')}]`
  );
});

test('A320 accelerates down Runway 36, rotates cleanly, lifts off, and climbs with real lift/drag physics', () => {
  const sim = new AircraftFlightPhysics();
  sim.controls.throttle = 1.0;
  sim.controls.flaps = 1;
  let liftoffKt = 0;
  let liftoffZ = 0;
  for (let i = 0; i < 60 * 40; i++) {
    if (sim.airspeedMs > 68 && sim.onGround) {
      sim.controls.pitch = 0.75; // Rotate at ~132 kt
    } else if (!sim.onGround) {
      sim.controls.pitch = sim.pitch > 0.2 ? -0.15 : 0.22; // Gentle climb hold ~10°
    }
    sim.step(1 / 60);
    if (!sim.onGround && liftoffKt === 0) {
      liftoffKt = sim.getTelemetry().airspeedKt;
      liftoffZ = sim.z;
    }
  }
  const t = sim.getTelemetry();
  console.log(
    `[A320 takeoff] liftoff=${liftoffKt.toFixed(1)}kt @ ${liftoffZ.toFixed(0)}m | finalAlt=${t.altitudeFt.toFixed(0)}ft finalSpd=${t.airspeedKt.toFixed(0)}kt vs=${Math.round(t.vsFpm)}fpm`
  );
  assert.ok(liftoffKt > 110 && liftoffKt < 190, `Expected realistic A320 liftoff speed 110-190 kt, got ${liftoffKt.toFixed(1)}kt`);
  assert.ok(!t.onGround && t.altitudeFt > 80, `Expected positive climb above 80 ft, got ${t.altitudeFt.toFixed(0)} ft`);
  assert.equal(t.crashed, false);
});

test('A320 final approach touchdown compresses oleo struts and brakes cleanly without bouncing to space', () => {
  const sim = new AircraftFlightPhysics();
  sim.resetToFinalApproach();
  let touched = false;
  let peakCompression = 0;
  for (let i = 0; i < 60 * 24; i++) {
    const tNow = sim.getTelemetry();
    if (!tNow.onGround) {
      // Gentle flare below 45 ft
      sim.controls.pitch = tNow.altitudeFt < 45 ? 0.45 : tNow.vsFpm < -850 ? 0.25 : -0.05;
      sim.controls.throttle = tNow.altitudeFt < 25 ? 0.05 : 0.28;
    } else {
      touched = true;
      sim.controls.throttle = 0;
      sim.controls.pitch = -0.25;
      sim.controls.brakes = true;
      sim.controls.reverseThrust = true;
      for (const g of tNow.gear) {
        if (g.compressionFrac > peakCompression) peakCompression = g.compressionFrac;
      }
    }
    sim.step(1 / 60);
  }
  const t = sim.getTelemetry();
  console.log(
    `[A320 landing] touched=${touched} tdFpm=${t.touchdownFpm} tdG=${t.touchdownG.toFixed(2)} peakStrut=${Math.round(peakCompression * 100)}% finalSpd=${t.airspeedKt.toFixed(1)}kt crashed=${t.crashed}`
  );
  assert.ok(touched, 'Aircraft should touch down on the runway from final approach');
  assert.ok(peakCompression > 0.35, `Oleo struts must absorb touchdown impact, peak=${peakCompression.toFixed(2)}`);
  assert.equal(t.crashed, false, `Normal flare landing should not crash: ${t.crashReason}`);
});

test('A320 hard vertical impact (>18 m/s severe slam) triggers multi-part breakup, fire, and finite tumbling', () => {
  const sim = new AircraftFlightPhysics();
  sim.resetToFinalApproach();
  sim.y = 18;
  sim.vy = -22; // Severe vertical slam (~4,300 fpm)
  sim.controls.pitch = 0;
  for (let i = 0; i < 60 * 5; i++) sim.step(1 / 60);
  const t = sim.getTelemetry();
  assert.equal(t.crashed, true, 'Expected hard slam (>12.5 m/s) to trigger crash state');
  assert.ok(t.detachedCount >= 5, `Expected multi-part breakup (>=5 real parts), got ${t.detachedCount}`);
  assert.equal(t.engineFire, true, 'Expected fire ignition on severe crash');
  assert.ok(Number.isFinite(sim.x) && Number.isFinite(sim.y) && Number.isFinite(sim.z), 'Wreckage position must stay finite');
  assert.ok(sim.y >= 1.7, `Wreckage must not sink underground, got y=${sim.y.toFixed(2)}`);
  for (const dp of sim.detachedParts) {
    if (dp.active) {
      assert.ok(Number.isFinite(dp.x) && Number.isFinite(dp.y) && Number.isFinite(dp.z), `Detached part ${dp.id} must stay finite`);
      assert.ok(dp.y >= 0.4, `Detached part ${dp.id} must stay above ground, got y=${dp.y.toFixed(2)}`);
    }
  }
  console.log(`[A320 hard slam] crashed=${t.crashed} parts=${t.detachedCount} fire=${t.engineFire} reason="${t.crashReason}"`);
});

test('A320 collides with Terminal building instead of passing through', () => {
  const sim = new AircraftFlightPhysics();
  sim.resetToFinalApproach();
  sim.x = 240;
  sim.y = 9.0;
  sim.z = 570; // 40 m south of Terminal north/south facade (z = [600, 840])
  sim.vx = 0;
  sim.vy = 0;
  sim.vz = 75;
  sim.pitch = 0;
  for (let i = 0; i < 120; i++) sim.step(1 / 60);
  const t = sim.getTelemetry();
  assert.equal(t.crashed, true, 'Flying into the Terminal must trigger crash');
  assert.match(t.crashReason, /Terminal/, `Expected Terminal collision reason, got "${t.crashReason}"`);
  assert.ok(sim.z < 640, `Plane must not tunnel straight through Terminal, got z=${sim.z.toFixed(1)}`);
  assert.ok(t.detachedCount >= 6, `Expected severe multi-part breakup on building impact, got ${t.detachedCount}`);
  console.log(`[A320 terminal] z=${sim.z.toFixed(1)}m parts=${t.detachedCount} reason="${t.crashReason}"`);
});

test('A320 collides with ATC Tower cab/shaft instead of passing through', () => {
  const sim = new AircraftFlightPhysics();
  sim.resetToFinalApproach();
  sim.x = 220;
  sim.y = 45.0; // Straight into ATC cab at y=[41.75, 49.25]
  sim.z = 480; // 40 m south of tower at z=520
  sim.vx = 0;
  sim.vy = 0;
  sim.vz = 80;
  sim.pitch = 0;
  for (let i = 0; i < 120; i++) sim.step(1 / 60);
  const t = sim.getTelemetry();
  assert.equal(t.crashed, true, 'Flying into the ATC Tower must trigger crash');
  assert.match(t.crashReason, /ATC Tower/, `Expected ATC Tower collision reason, got "${t.crashReason}"`);
  assert.ok(t.detachedCount >= 5, `Expected multi-part breakup on tower hit, got ${t.detachedCount}`);
  console.log(`[A320 tower] z=${sim.z.toFixed(1)}m parts=${t.detachedCount} reason="${t.crashReason}"`);
});

test('A320 collides with distant Horizon Mountain cone terrain', () => {
  const hill = AIRPORT_HILLS[0];
  const sim = new AircraftFlightPhysics();
  sim.resetToFinalApproach();
  // Fly toward hill[0] center at mid-slope altitude
  sim.x = hill.cx - hill.radius - 60;
  sim.z = hill.cz;
  sim.y = hill.baseY + hill.height * 0.45;
  sim.yaw = -Math.PI / 2; // nose pointing +X toward hill
  sim.vx = 95;
  sim.vy = 0;
  sim.vz = 0;
  sim.pitch = 0;
  for (let i = 0; i < 180; i++) sim.step(1 / 60);
  const t = sim.getTelemetry();
  assert.equal(t.crashed, true, 'Flying into a horizon mountain cone must trigger crash');
  assert.match(t.crashReason, /Mountain/, `Expected Mountain collision reason, got "${t.crashReason}"`);
  assert.ok(t.detachedCount >= 5, `Expected breakup on mountain crash, got ${t.detachedCount}`);
  console.log(`[A320 mountain] x=${sim.x.toFixed(1)}m parts=${t.detachedCount} deform=${t.maxDeformM.toFixed(2)}m dmg=${t.airframeDamagePct}% reason="${t.crashReason}"`);
});

test('A320 soft-body lattice permanently crumples aluminum frames on crash and resets cleanly', () => {
  const sim = new AircraftFlightPhysics();
  sim.resetToFinalApproach();
  sim.x = 240;
  sim.y = 9.0;
  sim.z = 570;
  sim.vx = 0;
  sim.vy = 0;
  sim.vz = 75;
  sim.pitch = 0;
  for (let i = 0; i < 180; i++) sim.step(1 / 60);

  const crashedT = sim.getTelemetry();
  assert.equal(crashedT.crashed, true);
  assert.ok(sim.softBody.active, 'Soft-body lattice must activate on impact');
  assert.ok(crashedT.maxDeformM > 1.2, `Expected permanent soft-body deformation >1.2m, got ${crashedT.maxDeformM.toFixed(2)}m`);
  assert.ok(crashedT.crushedNodes >= 8, `Expected >=8 crushed nodes, got ${crashedT.crushedNodes}`);
  assert.ok(crashedT.airframeDamagePct >= 15, `Expected airframe damage >=15%, got ${crashedT.airframeDamagePct}%`);
  for (let i = 0; i < sim.softBody.disp.length; i++) {
    assert.ok(Number.isFinite(sim.softBody.disp[i]), 'All soft-body node displacements must be finite');
  }
  // Reset must restore pristine zero deformation
  sim.resetToRunway();
  const resetT = sim.getTelemetry();
  assert.equal(sim.softBody.active, false);
  assert.equal(resetT.maxDeformM, 0);
  assert.equal(resetT.crushedNodes, 0);
  assert.equal(resetT.airframeDamagePct, 0);
  console.log(
    `[A320 softbody] deform=${crashedT.maxDeformM.toFixed(2)}m nodes=${crashedT.crushedNodes}/${sim.softBody.nodeCount} dmg=${crashedT.airframeDamagePct}%`
  );
});

test('A320 accelerates briskly at TO/GA (>100 kt in 10 s)', () => {
  const sim = new AircraftFlightPhysics();
  sim.controls.throttle = 1.0;
  sim.controls.flaps = 1;
  for (let i = 0; i < 60 * 10; i++) sim.step(1 / 60);
  const t = sim.getTelemetry();
  console.log(`[A320 accel 10s] ias=${t.airspeedKt.toFixed(1)}kt z=${sim.z.toFixed(0)}m n1=${t.n1Pct.toFixed(0)}%`);
  assert.ok(t.airspeedKt > 100, `Expected >100 kt after 10 s TO/GA, got ${t.airspeedKt.toFixed(1)} kt`);
  assert.equal(t.crashed, false);
});

test('A320 gentle wingtip ground scrape sparks without snapping off the wing', () => {
  const sim = new AircraftFlightPhysics();
  sim.resetToFinalApproach();
  sim.y = 4.6;
  sim.vy = -0.6;
  sim.vz = 58; // ~112 kt
  sim.roll = -16 * (Math.PI / 180); // Left wing dipped onto tarmac
  for (let i = 0; i < 30; i++) sim.step(1 / 60);
  const t = sim.getTelemetry();
  console.log(`[A320 wing scrape] crashed=${t.crashed} wingLBroken=${sim.brokenParts.has('wingL')} dmg=${t.airframeDamagePct}%`);
  assert.equal(sim.brokenParts.has('wingL'), false, 'Gentle wingtip ground scrape must not tear off the wing');
  assert.equal(t.crashed, false, `Gentle wingtip ground scrape must not trigger fatal crash: ${t.crashReason}`);
});

test('A320 fuselage splits progressively into nose, mid cabin, and tail sections with ground scrape trail', () => {
  const sim = new AircraftFlightPhysics();
  sim.resetToFinalApproach();
  sim.x = 240;
  sim.y = 9.0;
  sim.z = 570;
  sim.vx = 0;
  sim.vy = 0;
  sim.vz = 75;
  sim.pitch = 0;

  let scrapeEvents = 0;
  for (let i = 0; i < 60 * 3; i++) {
    sim.step(1 / 60);
    for (const ev of sim.consumeCrashEvents()) {
      if (ev.kind === 'scrape') scrapeEvents++;
    }
  }
  const t = sim.getTelemetry();
  console.log(
    `[A320 fuselage split] parts=${t.detachedCount} fuseNose=${sim.brokenParts.has('fuseNose')} fuseTail=${sim.brokenParts.has('fuseTail')} scrapes=${scrapeEvents} deform=${t.maxDeformM.toFixed(2)}m`
  );
  assert.equal(sim.brokenParts.has('fuseNose'), true, 'Cockpit/nose section must snap off on severe building crash');
  assert.equal(sim.brokenParts.has('fuseTail'), true, 'Rear tail barrel must snap off on severe building crash');
  assert.ok(t.detachedCount >= 9, `Expected >=9 broken pieces including nose/tail splits, got ${t.detachedCount}`);
  assert.ok(scrapeEvents >= 1, `Expected ground scorch scrape events while wreckage slides, got ${scrapeEvents}`);
});

test('Airport sphere/segment collisions catch thin poles, jet bridges, and diagonal AABB corners accurately', async () => {
  const { resolvePointAirportCollision, resolveSegmentAirportCollision } = await import('./flightPhysics');
  const hit = { hit: false, pen: 0, nx: 0, ny: 1, nz: 0, kind: 'ground' as const, id: 'ground' };

  // High-speed segment jumping straight across windsock pole at (-48, 5, 15) must still register hit
  const hitPole = resolveSegmentAirportCollision(-49.2, 5, 15, -46.8, 5, 15, hit, 0.45);
  assert.equal(hitPole, true);
  assert.equal(hit.id, 'windsock-pole');

  // Jet bridge at (198, 5.2, 720, sx=28, sy=3.6, sz=3.6) caught cleanly by swept wing/fuselage segment
  const hitBridge = resolveSegmentAirportCollision(198, 5.2, 717, 198, 5.2, 723, hit, 0.5);
  assert.equal(hitBridge, true);
  assert.equal(hit.kind, 'bridge');

  // Hangar corner sphere check produces smooth diagonal normal (not snapped strictly to X or Z axis)
  const hitCorner = resolvePointAirportCollision(181.6, 10, 272.6, hit, 1.0);
  assert.equal(hitCorner, true);
  assert.equal(hit.id, 'hangar-1');
  assert.ok(Math.abs(hit.nx) > 0.25 && Math.abs(hit.nz) > 0.25, `Expected diagonal corner normal, got (${hit.nx.toFixed(2)}, ${hit.nz.toFixed(2)})`);

  // Horizon hill cone returns outward slope normal with perpendicular penetration
  const hill = AIRPORT_HILLS[0];
  const sx = hill.cx - hill.radius * 0.4;
  const surfY = hill.baseY + hill.height * 0.6;
  const hitHill = resolvePointAirportCollision(sx, surfY - 2.0, hill.cz, hit, 1.0);
  assert.equal(hitHill, true);
  assert.equal(hit.kind, 'hill');
  assert.ok(hit.pen > 1.0 && hit.pen < 3.0, `Expected perpendicular hill penetration < vertical depth, got ${hit.pen.toFixed(2)}`);
});

test('A320 grass wing-first crash breaks struck wing first and emits grass dust + aligned scrape trails', () => {
  const sim = new AircraftFlightPhysics();
  sim.resetToFinalApproach();
  sim.x = -180; // Grass airfield west of runway
  sim.y = 6.0;
  sim.z = 220;
  sim.vx = -22;
  sim.vy = -12;
  sim.vz = 52;
  sim.roll = -66 * (Math.PI / 180); // Left wing hits grass steeply

  let dustCount = 0;
  let alignedScrapes = 0;
  for (let i = 0; i < 60 * 3; i++) {
    sim.step(1 / 60);
    for (const ev of sim.consumeCrashEvents()) {
      if (ev.kind === 'dust' && ev.surface === 'grass') dustCount++;
      if (ev.kind === 'scrape' && ev.dirX !== undefined && ev.dirZ !== undefined) alignedScrapes++;
    }
  }
  const t = sim.getTelemetry();
  console.log(
    `[A320 grass wing crash] crashed=${t.crashed} parts=${t.detachedCount} wingL=${sim.brokenParts.has('wingL')} dust=${dustCount} scrapes=${alignedScrapes}`
  );
  assert.equal(t.crashed, true);
  assert.equal(sim.brokenParts.has('wingL'), true, 'Struck left wing must shear off on steep grass slam');
  assert.ok(dustCount >= 1, `Expected grass dust bursts on off-runway crash, got ${dustCount}`);
  assert.ok(alignedScrapes >= 1, `Expected direction-aligned ground scorch furrows, got ${alignedScrapes}`);
  for (const dp of sim.detachedParts) {
    if (dp.active) {
      assert.ok(Number.isFinite(dp.x) && Number.isFinite(dp.y) && Number.isFinite(dp.z));
      assert.ok(dp.y >= 0.0, `Detached part ${dp.id} sank underground: y=${dp.y.toFixed(2)}`);
    }
  }
});

test('A320 light hangar wall graze bounces and dents without destroying the plane', () => {
  const sim = new AircraftFlightPhysics();
  sim.resetToRunway();
  sim.x = 163.5; // Left wingtip (x=+17.8 => 181.3) just outside hangar-1 west wall (x = 182)
  sim.z = 310;
  sim.vx = 5.0; // Light 5 m/s lateral bump into wall while moving 25 m/s forward
  sim.vz = 25.0;
  for (let i = 0; i < 60; i++) sim.step(1 / 60);
  const t = sim.getTelemetry();
  console.log(`[A320 light bump] crashed=${t.crashed} parts=${t.detachedCount} deform=${t.maxDeformM.toFixed(2)}m`);
  assert.equal(t.crashed, false, `Light glancing bump must not trigger fatal crash: ${t.crashReason}`);
  assert.equal(t.detachedCount, 0, `Light bump must not tear off parts, got ${t.detachedCount}`);
});

test('A320 moderate hard landing (~2650 fpm) collapses gear while keeping fuselage and wings intact', () => {
  const sim = new AircraftFlightPhysics();
  sim.resetToFinalApproach();
  sim.y = 4.6;
  sim.vy = -13.5; // ~2650 fpm hard landing right above tarmac
  sim.vz = 68;
  sim.pitch = 0;
  for (let i = 0; i < 60 * 3; i++) sim.step(1 / 60);
  const t = sim.getTelemetry();
  console.log(
    `[A320 moderate crash] crashed=${t.crashed} parts=${t.detachedCount} fuseNose=${sim.brokenParts.has('fuseNose')} fuseTail=${sim.brokenParts.has('fuseTail')} wingL=${sim.brokenParts.has('wingL')} fire=${t.engineFire}`
  );
  assert.equal(t.crashed, true);
  assert.equal(sim.brokenParts.has('fuseNose'), false, 'Moderate hard landing must not snap off nose section');
  assert.equal(sim.brokenParts.has('fuseTail'), false, 'Moderate hard landing must not snap off tail section');
  assert.equal(sim.brokenParts.has('wingL'), false, 'Moderate hard landing must not tear off left wing');
  assert.equal(sim.brokenParts.has('wingR'), false, 'Moderate hard landing must not tear off right wing');
  assert.ok(t.detachedCount <= 5, `Moderate hard landing should lose gear (+engines max), got ${t.detachedCount} parts`);
});


