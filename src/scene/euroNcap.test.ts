import test from 'node:test';
import assert from 'node:assert/strict';
import { SoftBodyCarPhysics } from './softBodyPhysics';
import { GRID_MAP_SPEC, PERMANENT_OBSTACLE_LANES } from './carConfig';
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
  assert.ok(r.final.hoodPeakLiftCm >= 14, `hood stays folded up ${r.final.hoodPeakLiftCm.toFixed(1)}cm`);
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
  assert.ok(r.peakSide >= 30 && r.peakSide <= 52, `pole intrusion peak ${r.peakSide.toFixed(1)}cm`);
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

/**
 * Visible cabin/chassis deformation (Hugo's 2026-12-22 preview review:
 * "toujours pareil pour la cabine"). Internal node metrics, frame-invariant:
 * beltline shortening firewall->B-pillar per side, A-pillar kink angle change,
 * windshield diagonal shortening, telemetry roof crush. The cabin shell must
 * stay pristine at Euro NCAP speeds, start folding at 100, and be visibly
 * crushed at 130/160/200 — not translate as a rigid hat.
 */
function cabinShape(sim: SoftBodyCarPhysics) {
  const node = (iy: number, iz: number, ix: number) =>
    sim.nodes.find((n) => n.iy === iy && n.iz === iz && n.ix === ix)!;
  const dist = (a: (typeof sim.nodes)[number], b: (typeof sim.nodes)[number]) =>
    Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const rest = (a: (typeof sim.nodes)[number], b: (typeof sim.nodes)[number]) =>
    Math.hypot(a.rx - b.rx, a.ry - b.ry, a.rz - b.rz);
  const shorten = (a: (typeof sim.nodes)[number], b: (typeof sim.nodes)[number]) =>
    (rest(a, b) - dist(a, b)) * 100;
  const angle = (
    p: (typeof sim.nodes)[number],
    a: (typeof sim.nodes)[number],
    b: (typeof sim.nodes)[number],
    useRest: boolean
  ) => {
    const P = useRest ? [p.rx, p.ry, p.rz] : [p.x, p.y, p.z];
    const A = useRest ? [a.rx, a.ry, a.rz] : [a.x, a.y, a.z];
    const B = useRest ? [b.rx, b.ry, b.rz] : [b.x, b.y, b.z];
    const u = [A[0] - P[0], A[1] - P[1], A[2] - P[2]];
    const v = [B[0] - P[0], B[1] - P[1], B[2] - P[2]];
    const dot = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    const cos = Math.max(-1, Math.min(1, dot / (Math.hypot(...u) * Math.hypot(...v))));
    return (Math.acos(cos) * 180) / Math.PI;
  };
  const kink = (side: 0 | 4, roofIx: 1 | 3) => {
    const belt = node(1, 4, side);
    const base = node(0, 4, side);
    const top = node(2, 5, roofIx);
    return Math.abs(angle(belt, base, top, false) - angle(belt, base, top, true));
  };
  return {
    beltL: shorten(node(1, 4, 4), node(1, 6, 4)),
    beltR: shorten(node(1, 4, 0), node(1, 6, 0)),
    sillL: shorten(node(0, 4, 4), node(0, 6, 4)),
    kinkDeg: Math.max(kink(4, 3), kink(0, 1)),
    diagWs: shorten(node(1, 4, 4), node(2, 5, 1)),
  };
}

test('Visible cabin fold ladder full-width: intact 64, starts 100, crushed 130/160/200', () => {
  const rows = [64, 100, 130, 160, 200].map((v) => {
    const r = run(v, 'full', 300);
    return { v, ...cabinShape(r.sim), roofCrush: r.final.roofCrushCm, crush: r.final.frontalCrushCm, sim: r.sim };
  });
  const beltAvg = rows.map((r) => (r.beltL + r.beltR) / 2);
  // 2026-12-23 (Hugo capture): dashboard/firewall must visibly push in at
  // 64, so the A-pillar kink is no longer ~0 — belt/roof stay contained.
  assert.ok(beltAvg[0] <= 2 && rows[0].kinkDeg <= 6 && rows[0].roofCrush <= 4,
    `64 cabin contained belt=${beltAvg[0].toFixed(1)} kink=${rows[0].kinkDeg.toFixed(1)} roof=${rows[0].roofCrush.toFixed(1)}`);
  assert.ok(rows[1].kinkDeg >= 1.5 && rows[1].sillL >= 3,
    `100 fold starts kink=${rows[1].kinkDeg.toFixed(1)} sill=${rows[1].sillL.toFixed(1)}`);
  assert.ok(beltAvg[2] >= 3.5 && rows[2].kinkDeg >= 1.5 && rows[2].roofCrush >= 4.5,
    `130 cabin visibly folded belt=${beltAvg[2].toFixed(1)} kink=${rows[2].kinkDeg.toFixed(1)} roof=${rows[2].roofCrush.toFixed(1)}`);
  assert.ok(beltAvg[3] >= 15 && rows[3].kinkDeg >= 9 && rows[3].roofCrush >= 8,
    `160 cabin crushed belt=${beltAvg[3].toFixed(1)} kink=${rows[3].kinkDeg.toFixed(1)} roof=${rows[3].roofCrush.toFixed(1)}`);
  assert.ok(beltAvg[4] >= 28 && rows[4].roofCrush >= 9 && rows[4].crush <= 230,
    `200 cabin frankly crushed, not speared belt=${beltAvg[4].toFixed(1)} roof=${rows[4].roofCrush.toFixed(1)} crush=${rows[4].crush.toFixed(0)}`);
  for (let i = 2; i < rows.length; i++) {
    assert.ok(beltAvg[i] >= beltAvg[i - 1] - 1, `belt fold monotone ${rows[i - 1].v}->${rows[i].v}`);
  }
  for (const n of rows[4].sim.nodes) assert.ok(Number.isFinite(n.x + n.y + n.z));
  // Repair fully restores after a 160 cabin-crushing crash.
  rows[3].sim.reset();
  for (let f = 0; f < 120; f++) rows[3].sim.step(1 / 60);
  const t = rows[3].sim.getTelemetry();
  assert.equal(t.brokenBeams, 0);
  assert.ok(t.frontalCrushCm <= 1 && t.roofCrushCm <= 2, `repair after 160 crush=${t.frontalCrushCm.toFixed(1)} roof=${t.roofCrushCm.toFixed(1)}`);
});

test('Visible cabin fold offset 130: struck side folds, far side stays clean', () => {
  const r = run(130, 'offset40', 300);
  const s = cabinShape(r.sim);
  assert.ok(s.beltL >= 15, `struck beltline folded ${s.beltL.toFixed(1)}cm`);
  assert.ok(s.beltL >= s.beltR + 10, `asymmetry L=${s.beltL.toFixed(1)} R=${s.beltR.toFixed(1)}`);
  assert.ok(s.diagWs >= 10, `windshield frame trapezoid ${s.diagWs.toFixed(1)}cm`);
});

/**
 * BeamNG wall ladder (Hugo's 2026-12-22 reference video tJCHZOlPXeA, BMW M3
 * Touring vs wall 10-300 km/h, storyboard-inspected): cabin entry starts
 * ~80-100, front half destroyed incl. roof at 130-160, ~half length left at
 * 200, folded over nearly the whole car at 250-300. Length = node extent
 * projected on the car's own longitudinal axis, % of 4.76 m rest length.
 * Deformation must come from plastic beams/hinges only (no scripted shape).
 */
function lengthRemainingPct(sim: SoftBodyCarPhysics) {
  const node = (iy: number, iz: number, ix: number) =>
    sim.nodes.find((n) => n.iy === iy && n.iz === iz && n.ix === ix)!;
  const fc = node(1, 0, 2);
  const rc = node(1, 8, 2);
  let ax = fc.x - rc.x;
  let az = fc.z - rc.z;
  const al = Math.hypot(ax, az) || 1;
  ax /= al;
  az /= al;
  const proj = sim.nodes.filter((n) => n.iy <= 2).map((n) => n.x * ax + n.z * az);
  return ((Math.max(...proj) - Math.min(...proj)) / 4.76) * 100;
}

test('BeamNG wall ladder: remaining length collapses with speed, roof and rear fold', () => {
  const speeds = [64, 100, 130, 160, 200, 250, 300];
  const rows = speeds.map((v) => {
    const r = run(v, 'full', 300);
    const s = cabinShape(r.sim);
    const node = (iy: number, iz: number, ix: number) =>
      r.sim.nodes.find((n) => n.iy === iy && n.iz === iz && n.ix === ix)!;
    const dist = (a: (typeof r.sim.nodes)[number], b: (typeof r.sim.nodes)[number]) =>
      Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    const rest = (a: (typeof r.sim.nodes)[number], b: (typeof r.sim.nodes)[number]) =>
      Math.hypot(a.rx - b.rx, a.ry - b.ry, a.rz - b.rz);
    const cant =
      ((rest(node(2, 5, 3), node(2, 7, 3)) - dist(node(2, 5, 3), node(2, 7, 3))) +
        (rest(node(2, 5, 1), node(2, 7, 1)) - dist(node(2, 5, 1), node(2, 7, 1)))) *
      50;
    const beltRear =
      ((rest(node(1, 6, 4), node(1, 8, 4)) - dist(node(1, 6, 4), node(1, 8, 4))) +
        (rest(node(1, 6, 0), node(1, 8, 0)) - dist(node(1, 6, 0), node(1, 8, 0)))) *
      50;
    return { v, len: lengthRemainingPct(r.sim), belt: (s.beltL + s.beltR) / 2, cant, beltRear, sim: r.sim };
  });
  for (let i = 1; i < rows.length; i++) {
    assert.ok(rows[i].len <= rows[i - 1].len + 3,
      `length monotone ${rows[i - 1].v}->${rows[i].v}: ${rows[i - 1].len.toFixed(0)}%->${rows[i].len.toFixed(0)}%`);
  }
  assert.ok(rows[0].len >= 86, `64 mostly whole ${rows[0].len.toFixed(0)}%`);
  assert.ok(rows[2].len <= 76 && rows[2].belt >= 10, `130 front half destroyed len=${rows[2].len.toFixed(0)}% belt=${rows[2].belt.toFixed(0)}cm`);
  assert.ok(rows[3].len <= 68 && rows[3].belt >= 35, `160 cabin crushed len=${rows[3].len.toFixed(0)}% belt=${rows[3].belt.toFixed(0)}cm`);
  assert.ok(rows[4].len <= 58 && rows[4].cant >= 8, `200 half length, roof folded len=${rows[4].len.toFixed(0)}% cant=${rows[4].cant.toFixed(0)}cm`);
  assert.ok(rows[5].len <= 52 && rows[5].beltRear >= 25, `250 rear folds too len=${rows[5].len.toFixed(0)}% beltRear=${rows[5].beltRear.toFixed(0)}cm`);
  assert.ok(rows[6].len <= 50, `300 folded ball len=${rows[6].len.toFixed(0)}%`);
  for (const n of rows[6].sim.nodes) assert.ok(Number.isFinite(n.x + n.y + n.z));
  // Repair fully restores after a 200 km/h wall crash.
  rows[4].sim.reset();
  for (let f = 0; f < 120; f++) rows[4].sim.step(1 / 60);
  const t = rows[4].sim.getTelemetry();
  assert.equal(t.brokenBeams, 0);
  assert.ok(t.frontalCrushCm <= 1, `repair after 200 crush=${t.frontalCrushCm.toFixed(1)}`);
});

/**
 * Continuous longitudinal load path (Hugo's 2026-12-22 preview review: the
 * nose disintegrated against a cabin "wall" instead of the low front push
 * travelling through rails/sills/floor/tunnel/roof and folding cabin THEN
 * rear). One softbody: rear beltline (B-pillar -> tail) must already fold
 * at 160 and fold frankly at 200, while major parts (wheels, hood, fenders,
 * door hinges) stay attached until extreme speeds — buckling, not
 * disintegration, is the absorption mode.
 */
test('Load path continuity: rear folds from 160, major parts stay attached to 200', () => {
  const major = [
    'wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR',
    'hood_hinge', 'fender_L', 'fender_R',
    'door_L_hinge', 'door_R_hinge', 'door_RL_hinge', 'door_RR_hinge',
  ] as const;
  const rows = [64, 130, 160, 200, 300].map((v) => {
    const r = run(v, 'full', 300);
    const node = (iy: number, iz: number, ix: number) =>
      r.sim.nodes.find((n) => n.iy === iy && n.iz === iz && n.ix === ix)!;
    const dist = (a: (typeof r.sim.nodes)[number], b: (typeof r.sim.nodes)[number]) =>
      Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    const rest = (a: (typeof r.sim.nodes)[number], b: (typeof r.sim.nodes)[number]) =>
      Math.hypot(a.rx - b.rx, a.ry - b.ry, a.rz - b.rz);
    const seg = (z0: number, z1: number) =>
      [0, 4].reduce((sum, ix) => sum + (rest(node(1, z0, ix), node(1, z1, ix)) - dist(node(1, z0, ix), node(1, z1, ix))) * 100, 0) / 2;
    return {
      v,
      rear: seg(6, 7) + seg(7, 8),
      cabin: seg(4, 5) + seg(5, 6),
      majorDetached: major.filter((g) => r.sim.isBreakGroupBroken(g)).length,
      broken: r.final.brokenBeams,
      sim: r.sim,
    };
  });
  assert.ok(rows[0].rear <= 2, `64 rear untouched ${rows[0].rear.toFixed(1)}cm`);
  assert.ok(rows[2].rear >= 6, `160 rear already folding ${rows[2].rear.toFixed(1)}cm`);
  assert.ok(rows[3].rear >= 20, `200 rear frankly folded ${rows[3].rear.toFixed(1)}cm`);
  assert.ok(rows[3].cabin >= 40, `200 cabin folded too ${rows[3].cabin.toFixed(1)}cm`);
  assert.equal(rows[2].majorDetached, 0, `160 no major part detached, got ${rows[2].majorDetached}`);
  assert.ok(rows[3].majorDetached <= 1, `200 major detachments bounded, got ${rows[3].majorDetached}`);
  assert.ok(rows[2].broken <= 40 && rows[3].broken <= 40,
    `buckling not disintegration: broken beams 160=${rows[2].broken} 200=${rows[3].broken}`);
  for (const n of rows[4].sim.nodes) assert.ok(Number.isFinite(n.x + n.y + n.z));
});

/**
 * Hugo's 2026-12-23 preview capture (64 km/h, GT Coupe, barrier): bumper,
 * wheel and door panel torn off while the dashboard stayed clean. The old
 * detachment test only counted wheels/hood/fenders/hinges in full-width at
 * 160/200 and never measured the dashboard, so it missed this completely.
 * At Euro NCAP speed parts must fold and stay attached, and the crushed
 * side must visibly push firewall + dashboard + pedals + steering column
 * into the cabin — measurable intrusion, survival cell preserved.
 */
test('Hugo 64 km/h capture: nothing tears off, dashboard/pedals/column pushed in', () => {
  const allGroups = [
    'bumper_F', 'bumper_R', 'grille_F', 'hood_latch', 'hood_hinge',
    'fender_L', 'fender_R', 'trunk_latch', 'trunk_hinge',
    'headlight_L', 'headlight_R', 'mirror_L', 'mirror_R',
    'wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR',
    'door_L_latch', 'door_L_hinge', 'door_R_latch', 'door_R_hinge',
    'door_RL_hinge', 'door_RR_hinge',
  ] as const;
  for (const type of ['offset40', 'full', 'small25'] as const) {
    const sim = new SoftBodyCarPhysics();
    sim.launchCrash(64, 1.0, type, 7);
    const node = (iy: number, iz: number, ix: number) =>
      sim.nodes.find((n) => n.iy === iy && n.iz === iz && n.ix === ix)!;
    const shorten = (iy: number, ix: number) => {
      const a = node(iy, 4, ix);
      const b = node(iy, 6, ix);
      return (
        (Math.hypot(a.rx - b.rx, a.ry - b.ry, a.rz - b.rz) -
          Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)) *
        100
      );
    };
    let peakDash = 0;
    let peakColumnRearCm = 0;
    for (let f = 0; f < 300; f++) {
      sim.step(1 / 60);
      peakDash = Math.max(peakDash, shorten(1, 4));
      peakColumnRearCm = Math.max(peakColumnRearCm, -sim.getSteeringColumnOffset().z * 100);
    }
    const detached = allGroups.filter((g) => sim.isBreakGroupBroken(g));
    assert.deepEqual(detached, [], `${type} 64 zero detached groups, got ${detached.join(',')}`);
    assert.equal(sim.getTelemetry().detachedParts, 0, `${type} 64 detachedParts`);
    const dash = shorten(1, 4);
    const dashFar = shorten(1, 0);
    const pedal = shorten(0, 3);
    const sill = shorten(0, 4);
    assert.ok(peakDash >= 3.5, `${type} 64 peak dashboard push ${peakDash.toFixed(1)}cm`);
    assert.ok(dash >= 1.0 && dash <= 8, `${type} 64 residual dashboard ${dash.toFixed(1)}cm`);
    assert.ok(pedal >= 2.0 && pedal <= 12, `${type} 64 pedal intrusion ${pedal.toFixed(1)}cm`);
    assert.ok(sill <= 16, `${type} 64 sill/footwell bounded ${sill.toFixed(1)}cm`);
    assert.ok(peakColumnRearCm >= 1.0, `${type} 64 steering column pushed ${peakColumnRearCm.toFixed(1)}cm`);
    if (type !== 'full') {
      assert.ok(dash >= dashFar + 1.0, `${type} 64 asymmetric dash L=${dash.toFixed(1)} R=${dashFar.toFixed(1)}`);
    }
    assert.ok(sim.getTelemetry().cabinIntrusionCm <= 6, `${type} 64 survival cell preserved`);
    if (type === 'offset40') {
      // Dashboard-visible variant: residual ~5cm, the band a real
      // Euro NCAP car shows (A-pillar/column no-penalty ~90-100mm),
      // peak contained under 10cm — visible, not a crushed cell.
      assert.ok(dash >= 4.5 && dash <= 7.5, `offset40 64 visible residual dashboard ${dash.toFixed(1)}cm`);
      assert.ok(peakDash <= 10, `offset40 64 dashboard peak contained ${peakDash.toFixed(1)}cm`);
    }
  }
});

test('High-speed sheet-metal guard: no stretched wings in launch or free-drive crashes', () => {
  // Hugo 2026-12-23 captures: free-drive high-speed crash stretched the
  // body into multi-metre flat sheets. Before the fix these cases peaked
  // at beam stretch ratios 4.7-6.8 (0.43-0.50 m beams at 2.1-2.6 m).
  const peakStretch = (sim: SoftBodyCarPhysics) => {
    let ratio = 0;
    let vel = 0;
    for (const b of sim.beams) {
      if (b.broken || b.initLen < 0.12) continue;
      const a = sim.nodes[b.a];
      const c = sim.nodes[b.b];
      const len = Math.hypot(a.x - c.x, a.y - c.y, a.z - c.z);
      ratio = Math.max(ratio, len / b.initLen);
    }
    for (const n of sim.nodes) vel = Math.max(vel, Math.hypot(n.vx, n.vy, n.vz));
    return { ratio, vel };
  };

  for (const [speed, type, seed] of [
    [250, 'offset40', 7],
    [250, 'small25', 1],
    [200, 'blocks', 1],
    [300, 'offset40', 1],
  ] as Array<[number, ImpactType, number]>) {
    const sim = new SoftBodyCarPhysics();
    sim.launchCrash(speed, 1.0, type, seed);
    let peakRatio = 0;
    let peakVel = 0;
    for (let f = 0; f < 360; f++) {
      sim.step(1 / 60);
      const m = peakStretch(sim);
      peakRatio = Math.max(peakRatio, m.ratio);
      peakVel = Math.max(peakVel, m.vel);
    }
    assert.ok(peakRatio <= 2.75, `${type} ${speed} peak beam stretch ${peakRatio.toFixed(2)}x`);
    assert.ok(
      peakVel <= (speed / 3.6) * 1.45 + 16,
      `${type} ${speed} peak node velocity ${peakVel.toFixed(0)}m/s`
    );
  }

  // Free-drive handoff at a low frame rate: the exact intermittent case
  // from the captures (20 FPS, slight yaw into the offset barrier).
  const sim = new SoftBodyCarPhysics();
  const laneX = PERMANENT_OBSTACLE_LANES['offset40'] ?? 0;
  sim.enableWorldObstacles = true;
  sim.spawnAt(laneX, GRID_MAP_SPEC.wallFrontZ - 150, 0.12);
  sim.setDrivingControls({ throttle: 1, brake: 0, steer: 0, handbrake: false });
  let peakRatio = 0;
  let impactFrames = 0;
  for (let f = 0; f < 600 && impactFrames < 240; f++) {
    sim.step(1 / 20);
    if (sim.hasImpacted) {
      impactFrames++;
      peakRatio = Math.max(peakRatio, peakStretch(sim).ratio);
    }
  }
  assert.ok(impactFrames >= 240, 'free-drive car reached the barrier');
  assert.ok(peakRatio <= 2.75, `free-drive 20fps peak beam stretch ${peakRatio.toFixed(2)}x`);
});
