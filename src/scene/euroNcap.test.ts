import test from 'node:test';
import assert from 'node:assert/strict';
import { SoftBodyCarPhysics } from './softBodyPhysics';
import type { ImpactType } from './carConfig';

/**
 * Euro NCAP crash-shape criteria (how it crashes + final result), measured
 * headless on the real solver at official test settings. Thresholds are the
 * 2026-12-22 calibrated values with margin; they lock in permanent set,
 * asymmetry, a rigid cell and a folded hood, not exact numbers.
 */
function run(speedKmh: number, type: ImpactType, frames = 240) {
  const sim = new SoftBodyCarPhysics();
  sim.launchCrash(speedKmh, 1.0, type, 7);
  let peakCrush = 0;
  let peakSide = 0;
  let peakYaw = 0;
  for (let f = 0; f < frames; f++) {
    sim.step(1 / 60);
    const t = sim.getTelemetry();
    peakCrush = Math.max(peakCrush, t.frontalCrushCm);
    peakSide = Math.max(peakSide, t.sideCrushCm);
    peakYaw = Math.max(peakYaw, Math.abs(t.yawDeg));
  }
  return { sim, peakCrush, peakSide, peakYaw, final: sim.getTelemetry() };
}

test('Euro NCAP offset 40% 64 km/h: asymmetric permanent crush, folded hood, intact cell, yawed stop', () => {
  const r = run(64, 'offset40');
  assert.ok(r.final.frontalCrushCm >= 55, `residual crush ${r.final.frontalCrushCm.toFixed(1)}cm`);
  assert.ok(r.final.hoodPeakLiftCm >= 16, `hood stays folded up ${r.final.hoodPeakLiftCm.toFixed(1)}cm`);
  assert.ok(r.final.cabinIntrusionCm <= 6, `cell intact, intrusion ${r.final.cabinIntrusionCm.toFixed(1)}cm`);
  assert.ok(Math.abs(r.final.yawDeg) >= 8, `stops yawed ${r.final.yawDeg.toFixed(1)}deg`);
  assert.ok(r.final.airbagFront >= 0.95 && r.final.airbagSide >= 0.95);
  const front = r.sim.nodes.filter((n) => n.iz <= 2);
  const dmg = (arr: typeof front) => arr.reduce((s, n) => s + n.damage, 0) / arr.length;
  const asym = Math.abs(dmg(front.filter((n) => n.ix >= 3)) - dmg(front.filter((n) => n.ix <= 1)));
  assert.ok(asym >= 0.35, `left/right damage asymmetry ${asym.toFixed(2)}`);
});

test('Euro NCAP full-width 50 km/h: symmetric permanent crush, straight rebound, no yaw', () => {
  const r = run(50, 'full');
  assert.ok(r.final.frontalCrushCm >= 36, `residual crush ${r.final.frontalCrushCm.toFixed(1)}cm`);
  assert.ok(
    r.peakCrush - r.final.frontalCrushCm <= 14,
    `sheet-metal springback ${(r.peakCrush - r.final.frontalCrushCm).toFixed(1)}cm`
  );
  assert.ok(Math.abs(r.final.yawDeg) <= 6, `stops straight ${r.final.yawDeg.toFixed(1)}deg`);
  assert.ok(r.final.reboundM >= 0.15, `rebounds straight back ${r.final.reboundM.toFixed(2)}m`);
  assert.ok(r.final.cabinIntrusionCm <= 6);
});

test('Euro NCAP side MDB 60 km/h: door cuvette, curtain, lateral slide', () => {
  const r = run(60, 'side-mdb', 300);
  assert.ok(r.peakSide >= 10, `peak side crush ${r.peakSide.toFixed(1)}cm`);
  assert.ok(r.final.sideCrushCm >= 3, `permanent cuvette ${r.final.sideCrushCm.toFixed(1)}cm`);
  assert.ok(Math.abs(r.final.yawDeg) <= 22, `bounded post-impact rotation ${r.final.yawDeg.toFixed(1)}deg`);
  assert.ok(r.final.airbagSide >= 0.95);
  assert.ok(r.sim.cabinCenterX < -2, `pushed sideways ${r.sim.cabinCenterX.toFixed(2)}m`);
  assert.equal(r.sim.glassBroken.doorGlassL, true);
});

test('Euro NCAP side pole 32 km/h: contained local wrap, curtain, far door free', () => {
  const r = run(32, 'side-pole', 300);
  // Contained by sill/B-pillar/roof ring: was 59cm peak before the contact
  // projection cap + lateral load path; must stay a deep local dent, not a spear.
  assert.ok(r.peakSide >= 30 && r.peakSide <= 50, `pole intrusion peak ${r.peakSide.toFixed(1)}cm`);
  assert.ok(r.final.sideCrushCm >= 20 && r.final.sideCrushCm <= 40, `residual dent ${r.final.sideCrushCm.toFixed(1)}cm`);
  // Launched at -75deg oblique: rotation is measured from launch heading.
  assert.ok(Math.abs(r.final.yawDeg + 75) <= 25, `yaw delta from launch ${(r.final.yawDeg + 75).toFixed(1)}deg`);
  assert.equal(r.final.doorJammedR, false, 'opposite door stays openable');
  assert.ok(r.final.airbagSide >= 0.95);
  for (const n of r.sim.nodes) assert.ok(Number.isFinite(n.x + n.y + n.z));
});

test('MPDB-like head-on 50+50 km/h 50%: both noses crush, cells intact', () => {
  const a = new SoftBodyCarPhysics();
  const b = new SoftBodyCarPhysics();
  a.initCarToCarRole(50, 'c2c-headon', 'player', undefined, 21);
  b.initCarToCarRole(50, 'c2c-headon', 'opponent', undefined, 29);
  let pa = 0;
  let pb = 0;
  for (let f = 0; f < 240; f++) {
    SoftBodyCarPhysics.stepCarToCar(a, b, 1 / 60);
    pa = Math.max(pa, a.getTelemetry().frontalCrushCm);
    pb = Math.max(pb, b.getTelemetry().frontalCrushCm);
  }
  assert.ok(pa >= 40 && pb >= 40, `mutual crush ${pa.toFixed(1)}/${pb.toFixed(1)}cm`);
  assert.ok(a.getTelemetry().cabinIntrusionCm <= 6 && b.getTelemetry().cabinIntrusionCm <= 6);
});

test('Guardrails: idle car undamaged, Repair fully restores after offset crash', () => {
  const idle = new SoftBodyCarPhysics();
  for (let f = 0; f < 180; f++) idle.step(1 / 60);
  assert.equal(idle.getTelemetry().brokenBeams, 0);
  const r = run(64, 'offset40');
  r.sim.reset();
  for (let f = 0; f < 120; f++) r.sim.step(1 / 60);
  const t = r.sim.getTelemetry();
  assert.equal(t.brokenBeams, 0);
  assert.ok(t.frontalCrushCm <= 1 && t.hoodPeakLiftCm <= 1);
});

test('High-speed absorption ladder: crush and intrusion grow continuously, no cabin wall', () => {
  // Hugo's 2026-12-22 observation: at high speed the car stopped at the cabin
  // instead of absorbing continuously. The cell must stay intact at Euro NCAP
  // speeds, then yield progressively (firewall/A-pillar/floor/roof) so crush
  // and intrusion grow monotonically with speed, without total collapse at 80.
  for (const type of ['offset40', 'full'] as const) {
    const speeds = [64, 80, 100, 130, 160, 200];
    const rows = speeds.map((v) => run(v, type, 300));
    for (let i = 1; i < rows.length; i++) {
      assert.ok(
        rows[i].peakCrush >= rows[i - 1].peakCrush - 2,
        `${type} peak crush monotone ${speeds[i - 1]}->${speeds[i]}: ${rows[i - 1].peakCrush.toFixed(0)}->${rows[i].peakCrush.toFixed(0)}cm`
      );
      assert.ok(
        rows[i].final.cabinIntrusionCm >= rows[i - 1].final.cabinIntrusionCm - 1.5,
        `${type} intrusion monotone ${speeds[i - 1]}->${speeds[i]}: ${rows[i - 1].final.cabinIntrusionCm.toFixed(1)}->${rows[i].final.cabinIntrusionCm.toFixed(1)}cm`
      );
    }
    assert.ok(rows[0].final.cabinIntrusionCm <= 6, `${type} 64 cell intact ${rows[0].final.cabinIntrusionCm.toFixed(1)}cm`);
    assert.ok(rows[1].final.cabinIntrusionCm <= 8, `${type} 80 no collapse ${rows[1].final.cabinIntrusionCm.toFixed(1)}cm`);
    assert.ok(
      rows[4].final.cabinIntrusionCm >= rows[0].final.cabinIntrusionCm + 8,
      `${type} 160 intrusion clearly beyond 64: ${rows[4].final.cabinIntrusionCm.toFixed(1)}cm`
    );
    assert.ok(rows[4].peakCrush <= 230, `${type} 160 not speared through ${rows[4].peakCrush.toFixed(0)}cm`);
    for (const n of rows[5].sim.nodes) assert.ok(Number.isFinite(n.x + n.y + n.z));
  }
});
