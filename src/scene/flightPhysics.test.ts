import test from 'node:test';
import assert from 'node:assert/strict';
import { AircraftFlightPhysics } from './flightPhysics';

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
      sim.controls.throttle = tNow.altitudeFt < 25 ? 0.05 : 0.42;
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

test('A320 hard vertical impact (>12.5 m/s sink) detects crash cleanly', () => {
  const sim = new AircraftFlightPhysics();
  sim.resetToFinalApproach();
  sim.y = 18;
  sim.vy = -16; // Hard slam (~3,150 fpm)
  sim.controls.pitch = 0;
  for (let i = 0; i < 180; i++) sim.step(1 / 60);
  const t = sim.getTelemetry();
  assert.equal(t.crashed, true, 'Expected hard slam (>12.5 m/s) to trigger crash state');
  console.log(`[A320 hard slam] crashed=${t.crashed} reason="${t.crashReason}"`);
});
