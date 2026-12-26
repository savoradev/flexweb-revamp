import test from 'node:test';
import assert from 'node:assert/strict';
import { SoftBodyCarPhysics } from './softBodyPhysics';
import type { ImpactType } from './carConfig';

/**
 * Hugo 2026-12-26: "a haute vitesse le chassis se plient vers le haut
 * alors qu'il doit se plier en direction du sol".
 *
 * Measured headless before the fix: the floor/rail profile hogged upward
 * at the front-axle station (iz=2 kink vs its neighbours, averaged over
 * the settled wreck: +21 cm at 100 km/h full-width, +18 at 130, +13 at
 * 160). The inner rails had weak downward buckling hinges, the outer
 * sills had none ahead of the A-pillar, sill/floorpan stamped biases
 * pointed up, and ride-height support + near-gravity-cancellation held
 * the hogged wreck floating.
 *
 * Fix (severe impacts only, Euro NCAP calibration bit-identical):
 * outer front sill + floorpan-firewall down-fold hinges, sill/floorpan
 * bias blended down, asymmetric hinge yield (easy folding down, resists
 * hogging up), stronger downward Euler imperfection in deep crush, and
 * ride-height support collapse so the belly sags toward the tarmac.
 */
function kinkIz2Cm(speedKmh: number, type: ImpactType): { kink: number; detached: number } {
  const sim = new SoftBodyCarPhysics();
  sim.launchCrash(speedKmh, 1.0, type);
  let kink = 0;
  let n = 0;
  for (let f = 0; f < 150; f++) {
    sim.step(1 / 60);
    if (f < 70) continue;
    const dy = (iz: number, ix: number) =>
      sim.getNode(0, iz, ix).y - sim.getNode(0, iz, ix).ry;
    let k = 0;
    for (let ix = 0; ix < 5; ix++) k += dy(2, ix) - (dy(1, ix) + dy(3, ix)) / 2;
    kink += k / 5;
    n++;
  }
  return { kink: (kink / n) * 100, detached: sim.getTelemetry().detachedParts };
}

test('Chassis folds toward the ground at high speed, not upward (Hugo 2026-12-26)', () => {
  // Full-width: front-axle station must sag (negative kink), not hog.
  for (const speed of [100, 130, 160]) {
    const r = kinkIz2Cm(speed, 'full');
    assert.ok(
      r.kink < 2,
      `full ${speed} km/h chassis kink iz2 ${r.kink.toFixed(1)}cm must fold toward the ground (was +13..+21cm)`
    );
  }
  // Offset: same sign contract on the struck structure.
  for (const speed of [100, 160]) {
    const r = kinkIz2Cm(speed, 'offset40');
    assert.ok(
      r.kink < 2,
      `offset40 ${speed} km/h chassis kink iz2 ${r.kink.toFixed(1)}cm must fold toward the ground`
    );
  }
  // Euro NCAP contract untouched: 64 km/h zero detached.
  assert.equal(kinkIz2Cm(64, 'full').detached, 0, 'full 64 zero detached');
  assert.equal(kinkIz2Cm(64, 'offset40').detached, 0, 'offset40 64 zero detached');
});
