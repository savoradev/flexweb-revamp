import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  ActiveSpoilerController,
  SPOILER,
  spoilerAero,
  splitGeometryByRegion,
} from './activeSpoiler';

/**
 * Hugo 2026-12-27: "je veux que l'aileron de la buggati soit active
 * donc a basse vitesse elle est rettracter et a haute vitesse elle
 * monte et quand je freine a haute vitesse bas sa fait en mode
 * spoiler" — retracted low, deployed high (~180), airbrake pitch on
 * strong high-speed braking, hysteresis, no pops.
 */

function run(
  c: ActiveSpoilerController,
  seconds: number,
  speedKmh: number,
  brake = 0,
  decelMs2 = 0
) {
  const dt = 1 / 60;
  for (let t = 0; t < seconds; t += dt) c.step(dt, { speedKmh, brake, decelMs2 });
  return c.state;
}

test('spoiler: retracted flush at low speed, no deployment in reverse', () => {
  const c = new ActiveSpoilerController();
  run(c, 3, 60);
  assert.equal(c.state.mode, 'retracted');
  assert.equal(c.state.lift01, 0);
  assert.equal(c.state.angleDeg, SPOILER.angleRetractedDeg);
  run(c, 3, -80);
  assert.equal(c.state.lift01, 0);
});

test('spoiler: progressive deployment, fully up ~180 km/h handling pitch', () => {
  const c = new ActiveSpoilerController();
  run(c, 4, 150);
  const mid = c.state.lift01;
  assert.ok(mid > 0.15 && mid < 0.75, `150 km/h lift=${mid}`);
  run(c, 4, 185);
  assert.equal(c.state.mode, 'handling');
  assert.ok(c.state.lift01 > 0.99, `185 lift=${c.state.lift01}`);
  assert.ok(Math.abs(c.state.angleDeg - SPOILER.angleHandlingDeg) < 0.5);
});

test('spoiler: deployment is mechanical (rate-limited, no pop)', () => {
  const c = new ActiveSpoilerController();
  c.step(1 / 60, { speedKmh: 250, brake: 0 });
  assert.ok(c.state.lift01 <= SPOILER.liftDeployPerSec / 60 + 1e-9);
  assert.ok(c.state.angleDeg <= SPOILER.angleRetractedDeg + SPOILER.anglePerSec / 60 + 1e-9);
});

test('spoiler: hysteresis keeps wing up descending, retracts only low', () => {
  const c = new ActiveSpoilerController();
  run(c, 4, 200);
  assert.equal(c.state.deployedLatched, true);
  // 130 km/h descending: still mostly up (ascending it would be shut).
  run(c, 4, 130);
  assert.ok(c.state.lift01 > 0.6, `130 descending lift=${c.state.lift01}`);
  const up = new ActiveSpoilerController();
  run(up, 4, 130);
  assert.equal(up.state.lift01, 0);
  // Threshold cruise does not flicker the latch.
  for (let i = 0; i < 10; i++) {
    run(c, 0.5, 145);
    run(c, 0.5, 155);
    assert.equal(c.state.deployedLatched, true);
  }
  run(c, 5, 60);
  assert.equal(c.state.deployedLatched, false);
  assert.equal(c.state.mode, 'retracted');
  assert.equal(c.state.lift01, 0);
});

test('spoiler: top-speed flattening above ~310, release below ~285', () => {
  const c = new ActiveSpoilerController();
  run(c, 4, 320);
  assert.equal(c.state.mode, 'topSpeed');
  assert.ok(Math.abs(c.state.angleDeg - SPOILER.angleTopSpeedDeg) < 0.5);
  assert.ok(c.state.lift01 > 0.99);
  run(c, 3, 295); // inside hysteresis band: stays flat
  assert.equal(c.state.topSpeedLatched, true);
  run(c, 3, 250);
  assert.equal(c.state.mode, 'handling');
  assert.ok(Math.abs(c.state.angleDeg - SPOILER.angleHandlingDeg) < 0.5);
});

test('spoiler: airbrake pitches hard on strong high-speed braking', () => {
  const c = new ActiveSpoilerController();
  run(c, 4, 220);
  assert.equal(c.state.mode, 'handling');
  // Light braking: no airbrake.
  run(c, 1, 210, 0.3, 2);
  assert.equal(c.state.airbrakeLatched, false);
  // Strong braking: 55 deg within ~0.6 s.
  run(c, 0.6, 200, 0.9, 8);
  assert.equal(c.state.mode, 'airbrake');
  assert.ok(c.state.angleDeg > 50, `airbrake angle=${c.state.angleDeg}`);
  assert.ok(c.state.lift01 > 0.99);
  // Pedal released: gentle return to handling, no snap.
  const before = c.state.angleDeg;
  c.step(1 / 60, { speedKmh: 190, brake: 0 });
  assert.equal(c.state.airbrakeLatched, false);
  assert.ok(before - c.state.angleDeg <= SPOILER.angleReturnPerSec / 60 + 1e-9);
  run(c, 2, 190, 0);
  assert.equal(c.state.mode, 'handling');
  assert.ok(Math.abs(c.state.angleDeg - SPOILER.angleHandlingDeg) < 0.5);
});

test('spoiler: airbrake also triggers on moderate pedal + hard decel, not at low speed', () => {
  const c = new ActiveSpoilerController();
  run(c, 4, 200);
  run(c, 0.5, 180, 0.4, 7);
  assert.equal(c.state.airbrakeLatched, true);
  const low = new ActiveSpoilerController();
  run(low, 2, 90, 1, 9);
  assert.equal(low.state.airbrakeLatched, false);
  assert.equal(low.state.lift01, 0);
});

test('spoiler: airbrake deploys from retracted if braking hard at speed', () => {
  const c = new ActiveSpoilerController();
  run(c, 1.2, 160, 0.95, 8);
  assert.equal(c.state.mode, 'airbrake');
  assert.ok(c.state.lift01 > 0.95, `lift=${c.state.lift01}`);
  assert.ok(c.state.angleDeg > 50);
});

test('spoiler aero: measured downforce/drag by mode, zero retracted', () => {
  const retracted = spoilerAero(200, 0, SPOILER.angleRetractedDeg);
  assert.equal(retracted.downforceN, 0);
  assert.equal(retracted.dragN, 0);
  const handling180 = spoilerAero(180, 1, SPOILER.angleHandlingDeg);
  assert.ok(handling180.downforceN > 350 && handling180.downforceN < 600,
    `handling180 down=${handling180.downforceN}`);
  assert.ok(handling180.dragN > 80 && handling180.dragN < 200,
    `handling180 drag=${handling180.dragN}`);
  const top320 = spoilerAero(320, 1, SPOILER.angleTopSpeedDeg);
  const handling320 = spoilerAero(320, 1, SPOILER.angleHandlingDeg);
  assert.ok(top320.dragN < handling320.dragN * 0.35, 'top-speed much less drag');
  const air200 = spoilerAero(200, 1, SPOILER.angleAirbrakeDeg);
  const handling200 = spoilerAero(200, 1, SPOILER.angleHandlingDeg);
  assert.ok(air200.dragN > handling200.dragN * 3.5, `airbrake drag=${air200.dragN}`);
  assert.ok(air200.downforceN > handling200.downforceN, 'airbrake keeps downforce');
  // Quadratic in speed.
  const h90 = spoilerAero(90, 1, SPOILER.angleHandlingDeg);
  assert.ok(Math.abs(handling180.downforceN / h90.downforceN - 4) < 0.01);
});

test('splitGeometryByRegion: extracts wing-region triangles only', () => {
  // Two triangles: one in the wing band (y>1.12, z<-2.05), one deck.
  const geo = new THREE.BufferGeometry();
  geo.setAttribute(
    'position',
    new THREE.BufferAttribute(
      new Float32Array([
        -0.8, 1.25, -2.4, 0.8, 1.25, -2.4, 0, 1.2, -2.2, // wing
        -0.8, 0.9, -2.4, 0.8, 0.9, -2.4, 0, 0.95, -2.0, // deck
      ]),
      3
    )
  );
  geo.setAttribute(
    'uv',
    new THREE.BufferAttribute(new Float32Array(12).fill(0.5), 2)
  );
  const { kept, extracted, extractedTris } = splitGeometryByRegion(
    geo,
    (_cx, cy, cz) => cy > 1.12 && cz < -2.05
  );
  assert.equal(extractedTris, 1);
  assert.equal(extracted.getAttribute('position').count, 3);
  assert.equal(kept.getAttribute('position').count, 3);
  assert.ok(extracted.getAttribute('uv'));
  // Indexed geometry takes the same path.
  const indexed = geo.clone();
  indexed.setIndex([0, 1, 2, 3, 4, 5]);
  const r2 = splitGeometryByRegion(indexed, (_cx, cy, cz) => cy > 1.12 && cz < -2.05);
  assert.equal(r2.extractedTris, 1);
  assert.equal(r2.kept.getAttribute('position').count, 3);
});
