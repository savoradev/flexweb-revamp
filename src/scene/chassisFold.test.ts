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

/**
 * Sill-profile regression (Hugo 2026-12-26, second report): the iz=2
 * averaged kink above was blind to the door sill still arching up —
 * measured settled (frames 100-180) before this fix: full 100 door sill
 * iz4/5 +14/+13 cm, offset40 160 unstruck sill iz3/4 +25/+27 cm,
 * pole 160 sill iz2 +27 cm, profile range iz2-6 up to 33 cm.
 *
 * Causes: no outer sill hinge pivot at iz=3, rocker buckling gain 0.18,
 * door beltline bias pointing up (+0.25) and not classified down-fold,
 * asymmetric-yield gate zeroed by low span compression on the unstruck
 * side, buckling target multiplier zero at >=100 km/h with modest local
 * compression, early asym/buckle fades (springback), damage-gated
 * ride-height support with early fade-back, near-gravity cancellation
 * holding hogged nodes up, unfaded hub suspension, ground cap ry-0.08.
 * All changes are gated by sevSpeed = clamp((speed-85)/15) (pole hinges
 * join at >=100), so Euro NCAP / 64 km/h behaviour is bit-identical.
 *
 * Metric per side (ix0/ix4, iy0): lift = max dy iz3-6, kink36 = max
 * second-difference iz3-6 (door-sill arch), range = dy range iz2-6.
 * Thresholds are the measured after-fix values with margin; the range
 * goal (<=10 cm) is not reached where the axle station collapses to the
 * ground while the B-pillar sill stays near rest height.
 */
function sillProfile(speedKmh: number, type: ImpactType): number[][] {
  const sim = new SoftBodyCarPhysics();
  sim.launchCrash(speedKmh, 1.0, type);
  const acc = [Array(9).fill(0), Array(9).fill(0)];
  let n = 0;
  for (let f = 0; f < 180; f++) {
    sim.step(1 / 60);
    if (f < 100) continue;
    n++;
    for (const [si, ix] of [[0, 0], [1, 4]] as const) {
      for (let iz = 0; iz < 9; iz++) {
        const nd = sim.getNode(0, iz, ix);
        acc[si][iz] += nd.y - nd.ry;
      }
    }
  }
  return acc.map((a) => a.map((v) => (v / n) * 100));
}

test('Sill profile: door sill folds toward the ground, not arched up (Hugo 2026-12-26)', () => {
  // [speed, type, maxLiftCm, maxKink36Cm, maxRangeCm] — measured
  // after-fix lift/kink36/range in comments, threshold = measured + margin.
  const cases: Array<[number, ImpactType, number, number, number]> = [
    [100, 'full', 6, 5, 16], // lift 3.8, kink36 2.9, range 13.9
    [130, 'full', 6, 5, 14], // lift 1.2, kink36 1.6, range 11.2
    [160, 'full', 9.5, 12, 17], // lift 8.3 (iz3 spike, one side), kink36 10.3, range 15.0
    [200, 'full', 6, 5, 10], // lift -0.2, kink36 2.1, range 7.1
    [100, 'offset40', 6.5, 6, 18], // lift 5.0, kink36 4.4, range 16.2
    [160, 'offset40', 6, 8, 20], // lift 3.5 (was +27 unstruck), kink36 6.5, range 18.5
    [200, 'offset40', 7, 13.5, 14], // lift 5.7, kink36 11.9, range 12.1
    [160, 'pole', 6, 7.5, 19.5], // lift -3.3 (was iz2 +27), kink36 5.7, range 17.6
  ];
  for (const [speed, type, maxLift, maxKink, maxRange] of cases) {
    const sill = sillProfile(speed, type);
    for (const [si, side] of [[0, 'R'], [1, 'L']] as const) {
      const p = sill[si];
      const lift = Math.max(...p.slice(3, 7));
      const kink = (iz: number) => p[iz] - (p[iz - 1] + p[iz + 1]) / 2;
      const kink36 = Math.max(kink(3), kink(4), kink(5), kink(6));
      const range = Math.max(...p.slice(2, 7)) - Math.min(...p.slice(2, 7));
      const label = `${type} ${speed} sill${side} dy iz1-7 ${p.slice(1, 8).map((v) => v.toFixed(0)).join(' ')}`;
      assert.ok(lift <= maxLift, `${label} | lift iz3-6 ${lift.toFixed(1)}cm <= ${maxLift}`);
      assert.ok(kink36 <= maxKink, `${label} | kink iz3-6 ${kink36.toFixed(1)}cm <= ${maxKink}`);
      assert.ok(range <= maxRange, `${label} | range iz2-6 ${range.toFixed(1)}cm <= ${maxRange}`);
    }
  }
});
