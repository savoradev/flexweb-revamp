import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CRASH_EXTENSION_SPEC, GRID_MAP_SPEC, PERMANENT_OBSTACLE_LANES } from './carConfig';
import { SoftBodyCarPhysics } from './softBodyPhysics';
import { TRUCK } from './buildTruckTrailer';

// Truck Underride refonte (Hugo 2026-12-26): a real 13.6 m semi-trailer
// whose collision primitives match the visual (buildTruckTrailer.ts),
// keeping the crash behaviour: nose slides under the 1.02 m floor, the
// rear guard holds at 50 km/h, the cabin engages the box higher up.

test('truck spec has real semi-trailer proportions, visual = collision', () => {
  const spec = CRASH_EXTENSION_SPEC['truck-underride'];
  const trailer = spec.primitives.find((p) => p.style === 'trailer')!;
  assert.ok(trailer);
  // Rear face stays where the lane expects it (0.25 m before wallFront).
  assert.ok(Math.abs(trailer.czOff - trailer.halfD - TRUCK.rearZ) < 1e-9);
  assert.ok(Math.abs(trailer.halfW * 2 - TRUCK.width) < 1e-9);
  assert.equal(trailer.yMin, TRUCK.floorY);
  assert.equal(trailer.yMax, TRUCK.roofY);
  assert.ok(Math.abs(trailer.halfD * 2 - 13.6) < 0.01, '13.6 m trailer');
  assert.ok(trailer.yMax >= 3.9 && trailer.yMax <= 4.0, 'real overall height');

  const bar = spec.primitives.find((p) => p.style === 'underride-bar')!;
  assert.ok(bar.yMin >= 0.4 && bar.yMax <= 0.66, 'guard bar at bumper height');

  const wheels = spec.primitives.filter((p) => p.style === 'trailer-wheel');
  assert.equal(wheels.length, 4, 'tandem duals both sides');
  for (const w of wheels) {
    assert.equal(w.yMin, 0);
    assert.ok(Math.abs(w.yMax - TRUCK.wheelR * 2) < 1e-9);
    assert.ok(TRUCK.axleZ.includes(w.czOff as (typeof TRUCK.axleZ)[number]));
  }
  const guards = spec.primitives.filter((p) => p.style === 'side-guard');
  assert.equal(guards.length, 2);
  const legs = spec.primitives.filter((p) => p.style === 'landing-gear');
  assert.equal(legs.length, 2);
  for (const leg of legs) assert.equal(leg.czOff, TRUCK.gearZ);
});

function runUnderride(kmh: number) {
  const sim = new SoftBodyCarPhysics();
  sim.launchCrash(kmh, 6, 'truck-underride', 12345, PERMANENT_OBSTACLE_LANES['truck-underride']);
  let maxCrush = 0;
  let maxNodeZrel = -Infinity;
  for (let f = 0; f < 600; f++) {
    sim.step(1 / 60);
    maxCrush = Math.max(maxCrush, sim.getTelemetry().frontalCrushCm);
    for (const n of sim.nodes) {
      maxNodeZrel = Math.max(maxNodeZrel, n.z - GRID_MAP_SPEC.wallFrontZ);
    }
  }
  return {
    maxCrush,
    maxNodeZrel,
    cabinZrel: sim.cabinCenterZ - GRID_MAP_SPEC.wallFrontZ,
    detached: sim.getTelemetry().detachedParts,
    hoodLatchBroken: sim.isBreakGroupBroken('hood_latch'),
    hoodHingeBroken: sim.isBreakGroupBroken('hood_hinge'),
    hoodAngleRad: sim.hingedPanels.hood.angleRad,
    phase: sim.phase,
  };
}

test('underride 50 km/h: guard holds, nose under trailer, cabin clear', () => {
  const r = runUnderride(50);
  assert.ok(r.maxNodeZrel > 0.3, `nose slides under the floor (${r.maxNodeZrel.toFixed(2)} m)`);
  assert.ok(r.cabinZrel < -1.0, `cabin does not engage the box (${r.cabinZrel.toFixed(2)} m)`);
  assert.ok(r.maxCrush < 45, `moderate crush (${r.maxCrush.toFixed(0)} cm)`);
  assert.equal(r.detached, 0);
});

test('underride 64 km/h: cabin engages, tandem stops the nose, settles', () => {
  const r50 = runUnderride(50);
  const r = runUnderride(64);
  assert.ok(r.maxCrush > r50.maxCrush + 60, `much deeper crush (${r.maxCrush.toFixed(0)} cm)`);
  assert.ok(r.maxCrush < 200, `crush stays bounded (${r.maxCrush.toFixed(0)} cm)`);
  // Hugo 2026-12-26: the trailer box crushes the hood latch support
  // (strain 1.06), so the hood pops open on its rear hinges — that is an
  // opening, not a part torn off. Nothing else may detach.
  assert.equal(r.hoodLatchBroken, true, 'latch support crushed -> hood opens');
  assert.equal(r.hoodHingeBroken, false, 'hood stays on its hinges');
  assert.ok(r.hoodAngleRad > 0.25, `hood visibly open ${(r.hoodAngleRad * 57.3).toFixed(0)}deg`);
  assert.equal(r.detached, 1, 'only the hood latch group, no parts torn off');
  assert.equal(r.phase, 'settled');
});
