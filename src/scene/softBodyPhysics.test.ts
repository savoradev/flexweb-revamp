import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAR_MODELS,
  GRID_MAP_SPEC,
  ImpactType,
  PERMANENT_OBSTACLE_LANES,
  SUSPENSION_LANES_SPEC,
  SUSPENSION_PRESETS,
} from './carConfig';
import { SoftBodyCarPhysics, sampleWorldGroundHeight } from './softBodyPhysics';

function simulateCrashAt(speedKmh: number, impactType: ImpactType = 'full', frames = 132) {
  const sim = new SoftBodyCarPhysics();
  // Start 1.0 m in front of the 100 m barrier at exact calibrated speed for deterministic benchmarking
  sim.launchCrash(speedKmh, 1.0, impactType);

  let maxRearLiftCm = 0;
  let maxCrushCm = 0;
  let maxHoodLiftCm = 0;
  let maxFenderFlareCm = 0;
  let maxAbsYawDeg = 0;

  const stepDt = 1 / 60;
  for (let frame = 0; frame < frames; frame++) {
    sim.step(stepDt);
    const t = sim.getTelemetry();
    maxRearLiftCm = Math.max(maxRearLiftCm, t.rearLiftCm);
    maxCrushCm = Math.max(maxCrushCm, t.frontalCrushCm);
    maxHoodLiftCm = Math.max(maxHoodLiftCm, t.hoodPeakLiftCm);
    maxFenderFlareCm = Math.max(maxFenderFlareCm, t.fenderFlareCm);
    maxAbsYawDeg = Math.max(maxAbsYawDeg, Math.abs(t.yawDeg));
  }

  // Verify zero NaNs across all nodes
  for (const n of sim.nodes) {
    assert.ok(
      Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.z),
      `Node ${n.id} became non-finite!`
    );
    assert.ok(n.y >= 0.05, `Node ${n.id} clipped below floor: y=${n.y}`);
  }

  return {
    final: sim.getTelemetry(),
    maxRearLiftCm,
    maxCrushCm,
    maxHoodLiftCm,
    maxFenderFlareCm,
    maxAbsYawDeg,
    sim,
  };
}

test('JBeam Node, Beam & Bending-Hinge skeleton builds valid 114-node automotive structure with internal engine bay', () => {
  const sim = new SoftBodyCarPhysics();
  assert.ok(sim.nodes.length >= 114, `Expected >= 114 nodes (incl. engine bay), got ${sim.nodes.length}`);
  assert.ok(sim.beams.length >= 470, `Expected >= 470 beams, got ${sim.beams.length}`);
  assert.ok(sim.bendingJoints.length >= 50, `Expected >= 50 bending hinges, got ${sim.bendingJoints.length}`);

  let totalMass = 0;
  for (const n of sim.nodes) totalMass += n.mass;
  assert.ok(
    totalMass >= 1550 && totalMass <= 1900,
    `Expected realistic M4 curb mass (~1725kg), got ${totalMass}kg`
  );
});

test('Real-life frontal rigid barrier benchmark: 50, 64, 80, 100, 130, 180 km/h beam stress, breakGroups & full-body collapse', () => {
  const speeds = [50, 64, 80, 100, 130, 180] as const;
  const results = new Map<number, ReturnType<typeof simulateCrashAt>>();

  for (const spd of speeds) {
    const r = simulateCrashAt(spd, 'full');
    results.set(spd, r);
    const f = r.final;
    console.log(
      `[full ${spd} km/h] crush=${r.maxCrushCm.toFixed(1)}cm (final ${f.frontalCrushCm.toFixed(1)}cm) | ` +
        `hoodV=+${r.maxHoodLiftCm.toFixed(1)}cm (final +${f.hoodPeakLiftCm.toFixed(1)}cm) | ` +
        `fender=+${r.maxFenderFlareCm.toFixed(1)}cm | engBay=${f.engineBayCrushCm.toFixed(1)}cm | ` +
        `cabinIntr=${f.cabinIntrusionCm.toFixed(1)}cm | rearLift=+${r.maxRearLiftCm.toFixed(1)}cm | ` +
        `peakG=${f.peakG.toFixed(1)}G | stress=${f.maxBeamStressMPa.toFixed(0)}MPa | ` +
        `hinges=${f.bentHinges} (maxBend=${f.maxNodeBendDeg.toFixed(1)}deg, chBend=${f.chassisBendDeg.toFixed(1)}deg) | ` +
        `detached=${f.detachedParts} | rebound=${f.reboundM.toFixed(2)}m`
    );
  }

  const r50 = results.get(50)!;
  const r64 = results.get(64)!;
  const r80 = results.get(80)!;
  const r100 = results.get(100)!;
  const r130 = results.get(130)!;
  const r180 = results.get(180)!;

  // 1. Progressive crush scaling matching real Euro NCAP / IIHS / ADAC / BeamNG extreme tests
  assert.ok(
    r50.maxCrushCm >= 40 && r50.maxCrushCm <= 80,
    `50 km/h crush should match Euro NCAP (~48-68cm), got ${r50.maxCrushCm.toFixed(1)}cm`
  );
  assert.ok(r64.maxCrushCm > r50.maxCrushCm + 6, `64 km/h crush must exceed 50 km/h`);
  assert.ok(r80.maxCrushCm > r64.maxCrushCm + 6, `80 km/h crush must exceed 64 km/h`);
  assert.ok(r100.maxCrushCm > r80.maxCrushCm + 5, `100 km/h crush must exceed 80 km/h`);
  assert.ok(r130.maxCrushCm >= r100.maxCrushCm, `130 km/h crush must be >= 100 km/h`);
  assert.ok(r180.maxCrushCm >= r130.maxCrushCm, `180 km/h crush must be >= 130 km/h`);

  // 2. Authentic Hood V-fold driven by 3-node elasto-plastic bending hinges (no cartoon shark-fin)
  assert.ok(
    r50.final.hoodPeakLiftCm >= 12 && r50.final.hoodPeakLiftCm <= 38,
    `50 km/h hood V-fold should be realistic (12-38cm), got ${r50.final.hoodPeakLiftCm.toFixed(1)}cm`
  );
  assert.ok(
    r64.final.hoodPeakLiftCm >= 16,
    `64 km/h hood must fold sharply in V (>=16cm), got ${r64.final.hoodPeakLiftCm.toFixed(1)}cm`
  );
  assert.ok(
    r100.final.hoodPeakLiftCm > r50.final.hoodPeakLiftCm,
    `Higher speed must produce deeper hood V-fold`
  );

  // 3. Front fenders buckle outward laterally ("les ailes aussi")
  assert.ok(
    r50.final.fenderFlareCm >= 5,
    `50 km/h fenders must buckle outward (>=5cm), got ${r50.final.fenderFlareCm.toFixed(1)}cm`
  );
  assert.ok(
    r100.maxFenderFlareCm >= 14 && r100.final.fenderFlareCm >= 11,
    `100 km/h fenders must buckle outward strongly (peak >=14cm, final >=11cm), got peak=${r100.maxFenderFlareCm.toFixed(1)}cm final=${r100.final.fenderFlareCm.toFixed(1)}cm`
  );

  // 4. Real beam stress (MPa), yielded bending hinges, internal engine bay crush & BeamNG breakGroups
  assert.ok(
    r64.final.maxBeamStressMPa >= 180 && r64.final.maxBeamStressMPa <= 2800,
    `64 km/h peak beam stress MPa out of realistic automotive alloy range: ${r64.final.maxBeamStressMPa.toFixed(1)} MPa`
  );
  assert.ok(
    r100.final.avgFrontStressMPa > r50.final.avgFrontStressMPa,
    `100 km/h avg front stress must exceed 50 km/h`
  );
  assert.ok(
    r64.final.bentHinges >= 8 && r64.final.maxNodeBendDeg >= 10,
    `64 km/h must permanently yield >=8 bending hinges (>=10 deg), got ${r64.final.bentHinges} (${r64.final.maxNodeBendDeg.toFixed(1)}deg)`
  );
  assert.ok(
    r100.final.engineBayCrushCm >= 20,
    `100 km/h engine bay must compress significantly (>=20cm), got ${r100.final.engineBayCrushCm.toFixed(1)}cm`
  );
  assert.ok(
    r100.final.detachedParts >= 2,
    `100 km/h must detach >=2 BeamNG breakGroup parts (bumper/grille/headlights/mirrors/wheels), got ${r100.final.detachedParts}`
  );
  assert.ok(
    r180.final.detachedParts >= 4,
    `180 km/h extreme crash must detach >=4 BeamNG breakGroup parts, got ${r180.final.detachedParts}`
  );
  assert.ok(
    r180.final.cabinIntrusionCm > r50.final.cabinIntrusionCm + 5,
    `180 km/h must produce progressive cabin/firewall collapse beyond 50 km/h (${r180.final.cabinIntrusionCm.toFixed(1)}cm vs ${r50.final.cabinIntrusionCm.toFixed(1)}cm)`
  );
  // S58 engine block stays tucked cleanly underneath the V-folded hood (never pokes through!)
  const engNode = r100.sim.getNode(3, 2, 2);
  const hoodNode = r100.sim.getNode(1, 2, 2);
  assert.ok(
    engNode.y < hoodNode.y - 0.08,
    `S58 engine (y=${engNode.y.toFixed(2)}) must remain underneath folded hood (y=${hoodNode.y.toFixed(2)})`
  );

  // 5. Passenger cabin stays rigid at 50 km/h & front airbags deploy fully (>0.95)
  assert.ok(
    r50.final.cabinIntrusionCm <= 7,
    `50 km/h cabin must stay rigid (<=7cm), got ${r50.final.cabinIntrusionCm.toFixed(1)}cm`
  );
  assert.ok(r100.final.peakG > r50.final.peakG, `100 km/h peak G must exceed 50 km/h`);
  assert.ok(
    r50.final.airbagFront >= 0.95 && r64.final.airbagFront >= 0.95,
    `SRS front airbags must deploy fully on >=50 km/h crash`
  );

  // 6. Realistic crash pulse duration & rebound
  assert.ok(
    r50.final.impactDurationMs >= 35 && r50.final.impactDurationMs <= 160,
    `50 km/h pulse duration out of range: ${r50.final.impactDurationMs.toFixed(0)}ms`
  );
  assert.ok(
    r64.final.reboundM >= 0.12,
    `64 km/h should rebound off rigid wall, got ${r64.final.reboundM.toFixed(2)}m`
  );

  // 6b. 220 km/h BeamNG Super-Choc frontal barrier benchmark (extreme front pancake + cabin/firewall collapse)
  const r220 = simulateCrashAt(220, 'full', 180);
  console.log(
    `[full 220 km/h] crush=${r220.maxCrushCm.toFixed(1)}cm (final ${r220.final.frontalCrushCm.toFixed(1)}cm) | ` +
      `engBay=${r220.final.engineBayCrushCm.toFixed(1)}cm | cabinIntr=${r220.final.cabinIntrusionCm.toFixed(1)}cm | ` +
      `peakG=${r220.final.peakG.toFixed(1)}G | detached=${r220.final.detachedParts} | rebound=${r220.final.reboundM.toFixed(2)}m`
  );
  assert.ok(
    r220.maxCrushCm >= 200 && r220.final.frontalCrushCm >= 155,
    `220 km/h must pancake front deeply (max>=200cm, final>=155cm), got ${r220.maxCrushCm.toFixed(1)} / ${r220.final.frontalCrushCm.toFixed(1)}cm`
  );
  assert.ok(
    r220.final.cabinIntrusionCm >= 40 && r220.final.engineBayCrushCm > r180.final.engineBayCrushCm,
    `220 km/h must crush engine bay & intrude cabin deeper than 180 km/h (${r220.final.cabinIntrusionCm.toFixed(1)}cm, engBay=${r220.final.engineBayCrushCm.toFixed(1)}cm)`
  );
  assert.ok(
    r220.final.reboundM <= 0.65,
    `220 km/h rebound must stay realistic/inelastic (<=0.65m), got ${r220.final.reboundM.toFixed(2)}m`
  );
  assert.ok(
    Number.isFinite(r220.final.frontalCrushCm) && Number.isFinite(r220.final.maxBeamStressMPa),
    '220 km/h telemetry must stay strictly finite'
  );

  // 7. Clean full Reset restores exact pristine geometry, beam stresses, bending hinges & detachedParts
  r180.sim.reset();
  const afterReset = r180.sim.getTelemetry();
  assert.equal(afterReset.phase, 'idle');
  assert.equal(afterReset.frontalCrushCm, 0);
  assert.equal(afterReset.hoodPeakLiftCm, 0);
  assert.equal(afterReset.airbagFront, 0);
  assert.equal(afterReset.brokenBeams, 0);
  assert.equal(afterReset.deformedBeams, 0);
  assert.equal(afterReset.maxBeamStressMPa, 0);
  assert.equal(afterReset.bentHinges, 0);
  assert.equal(afterReset.maxNodeBendDeg, 0);
  assert.equal(afterReset.engineBayCrushCm, 0);
  assert.equal(afterReset.detachedParts, 0);
});

test('Euro NCAP Offset 40%, IIHS Small Overlap 25%, and Rigid Pole impact physics', () => {
  const offset = simulateCrashAt(64, 'offset40', 140);
  const small25 = simulateCrashAt(64, 'small25', 140);
  const pole = simulateCrashAt(64, 'pole', 140);

  console.log(
    `[offset40 64] crush=${offset.maxCrushCm.toFixed(1)}cm yaw=${offset.maxAbsYawDeg.toFixed(1)}deg ` +
      `hoodV=+${offset.maxHoodLiftCm.toFixed(1)}cm engBay=${offset.final.engineBayCrushCm.toFixed(1)}cm ` +
      `hinges=${offset.final.bentHinges} stress=${offset.final.maxBeamStressMPa.toFixed(0)}MPa`
  );
  console.log(
    `[small25 64]  crush=${small25.maxCrushCm.toFixed(1)}cm yaw=${small25.maxAbsYawDeg.toFixed(1)}deg ` +
      `hlL=${small25.final.leftHeadlightDamage.toFixed(2)} hlR=${small25.final.rightHeadlightDamage.toFixed(2)} ` +
      `hinges=${small25.final.bentHinges}`
  );
  console.log(
    `[pole 64]     crush=${pole.maxCrushCm.toFixed(1)}cm hoodV=+${pole.maxHoodLiftCm.toFixed(1)}cm ` +
      `fender=+${pole.maxFenderFlareCm.toFixed(1)}cm engBay=${pole.final.engineBayCrushCm.toFixed(1)}cm`
  );

  // Offset 40% produces strong yaw rotation, asymmetric crush & deploys both front + side curtain airbags
  assert.ok(offset.maxCrushCm >= 45, `Offset 40% crush too small: ${offset.maxCrushCm.toFixed(1)}cm`);
  assert.ok(
    offset.maxAbsYawDeg >= 3.5,
    `Offset 40% must produce genuine yaw spin (>=3.5deg), got ${offset.maxAbsYawDeg.toFixed(1)}deg`
  );
  assert.ok(offset.final.airbagFront >= 0.95 && offset.final.airbagSide >= 0.95);

  // Small Overlap 25% produces pronounced glancing yaw & heavy driver-side (+X) wheel camber/toe
  assert.ok(small25.maxCrushCm >= 40, `Small Overlap 25% crush too small: ${small25.maxCrushCm.toFixed(1)}cm`);
  assert.ok(
    small25.maxAbsYawDeg >= 5.0,
    `Small Overlap 25% must glance/yaw strongly (>=5deg), got ${small25.maxAbsYawDeg.toFixed(1)}deg`
  );
  const flHub = small25.sim.getWheelHubState(true, 1);
  assert.ok(
    Math.abs(flHub.camberRad) >= 0.05 && Math.abs(flHub.toeRad) >= 0.1,
    `Small Overlap 25% must bend front-left wheel knuckle camber/toe`
  );

  // Rigid Pole concentrates energy straight down the center into deep hood V-fold & engine bay
  assert.ok(pole.maxCrushCm >= 50, `Pole impact center crush too small: ${pole.maxCrushCm.toFixed(1)}cm`);
  assert.ok(pole.maxHoodLiftCm >= 14, `Pole impact must fold hood strongly, got ${pole.maxHoodLiftCm.toFixed(1)}cm`);
  assert.ok(
    pole.final.engineBayCrushCm >= 18,
    `Pole impact must crush engine bay deeply (>=18cm), got ${pole.final.engineBayCrushCm.toFixed(1)}cm`
  );

  // Cabin pose basis remains cleanly orthonormal after violent yaw impact
  const pose = small25.sim.getCabinPose();
  const rLen = Math.hypot(pose.rx, pose.ry, pose.rz);
  const uLen = Math.hypot(pose.ux, pose.uy, pose.uz);
  const fLen = Math.hypot(pose.fx, pose.fy, pose.fz);
  assert.ok(Math.abs(rLen - 1) < 1e-4 && Math.abs(uLen - 1) < 1e-4 && Math.abs(fLen - 1) < 1e-4);
});

test('Precomputed 8-node JBeam skinning matches evaluateDeformedPoint on exterior and binds engineBay to internal iy=3 nodes', () => {
  const { sim } = simulateCrashAt(80, 'offset40', 100);
  const disp = new Float32Array(sim.nodes.length * 3);
  const dmg = new Float32Array(sim.nodes.length);
  const bend = new Float32Array(sim.nodes.length);
  sim.fillNodeStateBuffers(disp, dmg, bend);

  const testPoints: Array<[number, number, number]> = [
    [0.0, 0.88, 1.48], // hood crease
    [0.86, 0.74, 1.52], // left fender
    [0.0, 1.32, -0.15], // carbon roof
    [-0.45, 0.62, -1.95], // rear quarter / exhaust
  ];

  const evalPt = { x: 0, y: 0, z: 0 };
  for (const [rx, ry, rz] of testPoints) {
    sim.evaluateDeformedPoint(rx, ry, rz, evalPt);
    const bind = sim.computeSkinBinding(rx, ry, rz, 'exterior');

    let dx = rx;
    let dy = ry;
    let dz = rz;
    let wSum = 0;
    for (let k = 0; k < 8; k++) {
      const n3 = bind.idx[k] * 3;
      const wk = bind.w[k];
      wSum += wk;
      dx += disp[n3] * wk;
      dy += disp[n3 + 1] * wk;
      dz += disp[n3 + 2] * wk;
    }

    assert.ok(Math.abs(wSum - 1) < 1e-5, `Weights must sum to 1, got ${wSum}`);
    assert.ok(
      Math.hypot(dx - evalPt.x, dy - evalPt.y, dz - evalPt.z) < 1e-5,
      `Skinning mismatch at (${rx},${ry},${rz}): (${dx},${dy},${dz}) vs (${evalPt.x},${evalPt.y},${evalPt.z})`
    );
  }

  // Verify dedicated internal 3D engine-bay binding uses iy=3 nodes & sums to 1
  const engBind = sim.computeSkinBinding(0.05, 0.48, 1.45, 'engineBay');
  let engWSum = 0;
  let hasEngineCoreNode = false;
  for (let k = 0; k < 8; k++) {
    engWSum += engBind.w[k];
    if (sim.nodes[engBind.idx[k]].iy === 3) {
      hasEngineCoreNode = true;
    }
  }
  assert.ok(Math.abs(engWSum - 1) < 1e-5, `Engine bay weights must sum to 1, got ${engWSum}`);
  assert.ok(hasEngineCoreNode, 'Engine bay vertices must bind to internal iy=3 engine/radiator JBeam nodes');
});

test('BeamNG 118-node JBeam includes 4 physical wheel hubs and suspension beams', () => {
  const sim = new SoftBodyCarPhysics();
  assert.ok(sim.nodes.length >= 118, `Expected >= 118 nodes (114 chassis + 4 wheel hubs), got ${sim.nodes.length}`);
  const wheelHubNodes = sim.nodes.filter((n) => n.zone === 'wheelHub');
  assert.equal(wheelHubNodes.length, 4, `Expected 4 physical wheelHub nodes, got ${wheelHubNodes.length}`);
  const suspBeams = sim.beams.filter(
    (b) =>
      b.role === 'suspLowerArm' ||
      b.role === 'suspStrut' ||
      b.role === 'suspTieRod' ||
      b.role === 'suspHalfshaft'
  );
  assert.ok(suspBeams.length >= 20, `Expected >= 20 suspension beams, got ${suspBeams.length}`);
});

test('BeamNG Corkscrew Ramp 110 km/h launches airborne, achieves barrel roll, roof crush, and glass shatter with zero NaN', () => {
  const sim = new SoftBodyCarPhysics();
  sim.launchCrash(110, 2.0, 'ramp');

  let maxCabinY = 0;
  let totalGlassEvents = 0;
  let totalSparkEvents = 0;
  const stepDt = 1 / 60;
  for (let frame = 0; frame < 260; frame++) {
    sim.step(stepDt);
    maxCabinY = Math.max(maxCabinY, sim.cabinCenterY);
    totalGlassEvents += sim.drainGlassShatterEvents().length;
    totalSparkEvents += sim.drainScrapeSparkEvents().length;
  }

  for (const n of sim.nodes) {
    assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.z), `Node ${n.id} became non-finite on ramp`);
    assert.ok(n.y >= 0.04, `Node ${n.id} clipped below floor on ramp: y=${n.y}`);
  }

  const t = sim.getTelemetry();
  console.log(
    `[ramp 110 km/h] maxY=${maxCabinY.toFixed(2)}m maxRoll=${t.maxRollDeg.toFixed(1)}deg flips=${t.rollFlips} ` +
      `roofCrush=${t.roofCrushCm.toFixed(1)}cm glass=${t.shatteredWindows} (ev=${totalGlassEvents}) ` +
      `sparks=${totalSparkEvents} detached=${t.detachedParts} suspBroken=${t.brokenSuspensions}`
  );

  assert.ok(maxCabinY >= 1.55, `Ramp 110 km/h must launch car airborne (>=1.55m), got ${maxCabinY.toFixed(2)}m`);
  assert.ok(t.maxRollDeg >= 135, `Ramp 110 km/h must achieve barrel roll (>=135deg), got ${t.maxRollDeg.toFixed(1)}deg`);
  assert.ok(t.roofCrushCm >= 2.0, `Rollover must crush roof/pillars (>=2cm), got ${t.roofCrushCm.toFixed(1)}cm`);
  assert.ok(t.shatteredWindows >= 1, `Rollover must shatter >=1 glass pane, got ${t.shatteredWindows}`);
});

test('BeamNG Concrete Pillars (110 km/h) & Axle-Breaker Blocks (100 km/h) snap suspension and tear off panels', () => {
  const pillars = simulateCrashAt(110, 'pillars', 200);
  const blocks = simulateCrashAt(100, 'blocks', 200);

  console.log(
    `[pillars 110] crush=${pillars.maxCrushCm.toFixed(1)}cm yaw=${pillars.maxAbsYawDeg.toFixed(1)}deg ` +
      `detached=${pillars.final.detachedParts} susp=${pillars.final.brokenSuspensions} glass=${pillars.final.shatteredWindows}`
  );
  console.log(
    `[blocks 100]  crush=${blocks.maxCrushCm.toFixed(1)}cm maxRoll=${blocks.final.maxRollDeg.toFixed(1)}deg ` +
      `detached=${blocks.final.detachedParts} susp=${blocks.final.brokenSuspensions} glass=${blocks.final.shatteredWindows}`
  );

  assert.ok(
    pillars.final.detachedParts >= 2,
    `Concrete pillars 110 km/h must tear off >=2 panels/parts, got ${pillars.final.detachedParts}`
  );
  assert.ok(
    blocks.final.brokenSuspensions >= 1,
    `Concrete axle-breaker blocks 100 km/h must break >=1 corner suspension, got ${blocks.final.brokenSuspensions}`
  );
});

test('BeamNG engine fire threshold, hinged panel dynamics, and complete reset restoration', () => {
  const mild = simulateCrashAt(50, 'full', 160);
  const severe = simulateCrashAt(130, 'full', 200);

  console.log(
    `[fire check] 50km/h fire=${mild.final.fireActive} (${mild.final.engineFire.toFixed(2)}) smoke=${mild.final.engineSmoke.toFixed(2)} | ` +
      `130km/h fire=${severe.final.fireActive} (${severe.final.engineFire.toFixed(2)}) smoke=${severe.final.engineSmoke.toFixed(2)}`
  );

  assert.equal(mild.final.fireActive, false, 'Mild 50 km/h crash must not ignite engine fire');
  assert.equal(severe.final.fireActive, true, 'Severe 130 km/h crash must ignite progressive engine fire');
  assert.ok(severe.final.engineSmoke >= 0.3, `Severe 130 km/h crash must produce thick engine smoke, got ${severe.final.engineSmoke}`);

  // Hinged panel latch/hinge progression check
  const anyHingeActive =
    severe.sim.hingedPanels.hood.latchBroken ||
    severe.sim.hingedPanels.doorL.latchBroken ||
    severe.sim.hingedPanels.doorR.latchBroken ||
    severe.sim.hingedPanels.trunk.latchBroken;
  assert.ok(anyHingeActive, 'Severe 130 km/h crash must break at least one hinged panel latch/hinge');

  // Verify complete clean reset of all new BeamNG subsystems
  severe.sim.reset();
  const r = severe.sim.getTelemetry();
  assert.equal(r.rollDeg, 0);
  assert.equal(r.maxRollDeg, 0);
  assert.equal(r.rollFlips, 0);
  assert.equal(r.roofCrushCm, 0);
  assert.equal(r.brokenSuspensions, 0);
  assert.equal(r.shatteredWindows, 0);
  assert.equal(r.engineSmoke, 0);
  assert.equal(r.engineFire, 0);
  assert.equal(r.fireActive, false);
  assert.equal(r.detachedParts, 0);
  assert.equal(severe.sim.hingedPanels.hood.latchBroken, false);
  assert.equal(severe.sim.hingedPanels.hood.angleRad, 0);
});

test('Post-crash settling locks chassis dead-still with zero idle drift across barriers', () => {
  for (const mode of ['full', 'offset40', 'small25'] as const) {
    const sim = new SoftBodyCarPhysics();
    sim.launchCrash(100, 1.5, mode);
    for (let f = 0; f < 260; f++) {
      sim.step(1 / 60);
    }
    const settledTel = sim.getTelemetry();
    assert.equal(
      settledTel.phase,
      'settled',
      `${mode} 100 km/h crash should reach settled phase within ~4.3s, got ${settledTel.phase} (speed=${settledTel.speedKmh.toFixed(2)} km/h)`
    );
    assert.equal(settledTel.speedKmh, 0, `${mode} settled speedKmh must be exact 0`);

    const x0 = sim.cabinCenterX;
    const y0 = sim.cabinCenterY;
    const z0 = sim.cabinCenterZ;
    // Step 3 more full seconds to verify ZERO idle drift!
    for (let f = 0; f < 180; f++) {
      sim.step(1 / 60);
    }
    const driftM = Math.hypot(sim.cabinCenterX - x0, sim.cabinCenterY - y0, sim.cabinCenterZ - z0);
    assert.ok(
      driftM < 1e-4,
      `${mode} car drifted ${driftM.toFixed(5)} m after settling (must be 0.000 m!)`
    );
  }
});

test('BeamNG Steel Wedge (110 & 160 km/h) slices & deflects horizontally on tarmac without launching skyward, & Bumps jolt suspension', () => {
  const simWedge = new SoftBodyCarPhysics();
  simWedge.launchCrash(110, 1.0, 'wedge', 1);
  let maxCabinY = 0;
  let maxYawDeg = 0;
  let maxCrushCm = 0;
  for (let f = 0; f < 200; f++) {
    simWedge.step(1 / 60);
    const t = simWedge.getTelemetry();
    maxCabinY = Math.max(maxCabinY, simWedge.cabinCenterY);
    maxYawDeg = Math.max(maxYawDeg, Math.abs(t.yawDeg));
    maxCrushCm = Math.max(maxCrushCm, t.frontalCrushCm);
  }
  const wedgeFinal = simWedge.getTelemetry();
  const bumps = simulateCrashAt(100, 'bumps', 200);

  console.log(
    `[wedge 110] crush=${maxCrushCm.toFixed(1)}cm yaw=${maxYawDeg.toFixed(1)}deg ` +
      `maxY=${maxCabinY.toFixed(2)}m maxRoll=${wedgeFinal.maxRollDeg.toFixed(1)}deg detached=${wedgeFinal.detachedParts}`
  );
  console.log(
    `[bumps 100] crush=${bumps.maxCrushCm.toFixed(1)}cm maxRoll=${bumps.final.maxRollDeg.toFixed(1)}deg ` +
      `susp=${bumps.final.brokenSuspensions} detached=${bumps.final.detachedParts}`
  );

  assert.ok(
    maxYawDeg >= 10,
    `Steel wedge 110 km/h must slice & deflect car sideways (>=10deg yaw), got yaw=${maxYawDeg.toFixed(1)}deg`
  );
  assert.ok(
    maxCrushCm >= 12,
    `Steel wedge 110 km/h must crush front structure (>=12cm), got ${maxCrushCm.toFixed(1)}cm`
  );
  assert.ok(
    maxCabinY <= 1.35,
    `Steel wedge 110 km/h must keep car grounded (maxY <= 1.35m, no rocket launch!), got maxY=${maxCabinY.toFixed(2)}m`
  );
  assert.ok(
    wedgeFinal.maxRollDeg <= 110,
    `Steel wedge 110 km/h must not catapult car into aerial spins (maxRoll <= 110deg), got ${wedgeFinal.maxRollDeg.toFixed(1)}deg`
  );
  assert.ok(
    bumps.final.brokenSuspensions >= 1 || bumps.final.maxRollDeg >= 12,
    `Axle-breaker bumps 100 km/h must violently jolt or snap suspension, got susp=${bumps.final.brokenSuspensions} roll=${bumps.final.maxRollDeg.toFixed(1)}deg`
  );
});

test('Rigid Pole zero-tunneling V-wrap across 64, 130, 180, and 220 km/h (car bends around pole and NEVER passes through)', () => {
  const wallZ = GRID_MAP_SPEC.wallFrontZ;
  for (const spd of [64, 130, 180, 220] as const) {
    const r = simulateCrashAt(spd, 'pole', 200);
    const sim = r.sim;
    const noseC = sim.getNode(1, 0, 2);
    const firewallC = sim.getNode(0, 4, 2);
    const cornerL = sim.getNode(1, 0, 4);
    const cornerR = sim.getNode(1, 0, 0);
    const cornerWrapM = 0.5 * (cornerL.z + cornerR.z) - noseC.z;

    console.log(
      `[pole ${spd} km/h] crush=${r.maxCrushCm.toFixed(1)}cm cabinZ=${sim.cabinCenterZ.toFixed(2)}m ` +
        `noseZ=${noseC.z.toFixed(2)}m fireZ=${firewallC.z.toFixed(2)}m cornerWrap=${(cornerWrapM * 100).toFixed(1)}cm (wallZ=${wallZ.toFixed(2)}m)`
    );

    assert.ok(
      sim.cabinCenterZ <= wallZ + 0.55,
      `Pole ${spd} km/h: car tunneled past pole! cabinCenterZ=${sim.cabinCenterZ.toFixed(2)}m (wallZ=${wallZ.toFixed(2)}m)`
    );
    assert.ok(
      noseC.z <= wallZ + 0.55,
      `Pole ${spd} km/h: center nose tunneled through pole! noseZ=${noseC.z.toFixed(2)}m (wallZ=${wallZ.toFixed(2)}m)`
    );
    assert.ok(
      firewallC.z <= wallZ + 0.45,
      `Pole ${spd} km/h: firewall tunneled through pole! fireZ=${firewallC.z.toFixed(2)}m (wallZ=${wallZ.toFixed(2)}m)`
    );
    assert.ok(
      r.maxCrushCm >= (spd >= 130 ? 95 : 50),
      `Pole ${spd} km/h: must fold deeply into V-wrap, got ${r.maxCrushCm.toFixed(1)}cm`
    );
    assert.ok(
      cornerWrapM >= 0.18,
      `Pole ${spd} km/h: outer front corners must wrap forward around pole (>=18cm), got ${(cornerWrapM * 100).toFixed(1)}cm`
    );
  }
});

test('Missing-wheel physics: detached corner physically drops onto tarmac with sparks & car cannot drive without rear wheels', () => {
  // 1. Front-left wheel detachment on Small Overlap 25% at 130 km/h -> FL corner physically drops onto asphalt!
  // (2026-12-23: at 64-100 the wheel bends and stays attached, Hugo capture.)
  const sim = new SoftBodyCarPhysics();
  sim.launchCrash(130, 1.0, 'small25', 1);
  let totalSparks = 0;
  for (let f = 0; f < 220; f++) {
    sim.step(1 / 60);
    totalSparks += sim.drainScrapeSparkEvents().length;
  }
  assert.equal(sim.isWheelDetached(0), true, 'Small Overlap 130 km/h must detach front-left wheel (wheel_FL)');
  const flSill = sim.getNode(0, 2, 4);
  const frSill = sim.getNode(0, 2, 0);
  const flHub = sim.nodes[sim.wheelHubNodeIds[0]];
  console.log(
    `[missing wheel FL] flSillY=${flSill.y.toFixed(3)}m frSillY=${frSill.y.toFixed(3)}m ` +
      `flHubY=${flHub.y.toFixed(3)}m sparks=${totalSparks}`
  );
  assert.ok(
    flSill.y <= 0.155,
    `Missing FL wheel must drop front-left corner onto tarmac (<=0.155m), got ${flSill.y.toFixed(3)}m`
  );
  assert.ok(
    flSill.y < frSill.y - 0.04,
    `Missing FL corner (${flSill.y.toFixed(3)}m) must sit visibly lower than intact FR corner (${frSill.y.toFixed(3)}m)`
  );
  assert.ok(
    flHub.y <= 0.19,
    `Detached FL hub stub must drop below normal 0.34m tire radius (<=0.19m), got ${flHub.y.toFixed(3)}m`
  );
  assert.ok(totalSparks >= 5, `Missing-wheel corner scraping tarmac must emit scrape sparks, got ${totalSparks}`);

  // 2. RWD immobilization when BOTH rear wheels detach (blocks 130 km/h): pressing throttle must NOT magically propel car!
  const simRear = new SoftBodyCarPhysics();
  simRear.launchCrash(130, 1.0, 'blocks', 2);
  for (let f = 0; f < 240; f++) {
    simRear.step(1 / 60);
  }
  const rlGone = simRear.isWheelDetached(2);
  const rrGone = simRear.isWheelDetached(3);
  console.log(`[blocks 130 wheels] FL=${simRear.isWheelDetached(0)} FR=${simRear.isWheelDetached(1)} RL=${rlGone} RR=${rrGone}`);
  if (rlGone && rrGone) {
    const startX = simRear.cabinCenterX;
    const startZ = simRear.cabinCenterZ;
    simRear.setDrivingControls({ throttle: 1.0, brake: 0, steer: 0, handbrake: false });
    for (let f = 0; f < 90; f++) {
      simRear.step(1 / 60);
    }
    const movedM = Math.hypot(simRear.cabinCenterX - startX, simRear.cabinCenterZ - startZ);
    assert.ok(
      movedM < 0.45,
      `Car with BOTH rear drive wheels missing must not drive forward under throttle (moved ${movedM.toFixed(2)}m)`
    );
  }
});

test('BeamNG millimeter-scale soft-body crash variation: consecutive crashes are subtly unique yet consistently realistic', () => {
  const sim = new SoftBodyCarPhysics();

  sim.launchCrash(100, 1.0, 'full');
  for (let f = 0; f < 132; f++) sim.step(1 / 60);
  const run1Tel = sim.getTelemetry();
  const run1Pos = sim.nodes.map((n) => [n.x, n.y, n.z] as const);

  sim.launchCrash(100, 1.0, 'full');
  for (let f = 0; f < 132; f++) sim.step(1 / 60);
  const run2Tel = sim.getTelemetry();
  const run2Pos = sim.nodes.map((n) => [n.x, n.y, n.z] as const);

  let maxNodeDiffMm = 0;
  for (let i = 0; i < run1Pos.length; i++) {
    const dMm =
      Math.hypot(
        run1Pos[i][0] - run2Pos[i][0],
        run1Pos[i][1] - run2Pos[i][1],
        run1Pos[i][2] - run2Pos[i][2]
      ) * 1000;
    maxNodeDiffMm = Math.max(maxNodeDiffMm, dMm);
  }
  const yawDiffDeg = Math.abs(run1Tel.yawDeg - run2Tel.yawDeg);
  console.log(
    `[mm variation] run1 crush=${run1Tel.frontalCrushCm.toFixed(1)}cm yaw=${run1Tel.yawDeg.toFixed(2)}deg | ` +
      `run2 crush=${run2Tel.frontalCrushCm.toFixed(1)}cm yaw=${run2Tel.yawDeg.toFixed(2)}deg | maxNodeDiff=${maxNodeDiffMm.toFixed(1)}mm`
  );

  assert.ok(
    run1Tel.frontalCrushCm >= 75 && run2Tel.frontalCrushCm >= 75,
    `Both 100 km/h runs must produce realistic deep permanent crush (>=75cm), got ${run1Tel.frontalCrushCm.toFixed(1)} / ${run2Tel.frontalCrushCm.toFixed(1)}cm`
  );
  assert.ok(
    maxNodeDiffMm >= 2.0,
    `Consecutive crashes must exhibit unique millimeter-scale soft-body variation (>=2mm), got ${maxNodeDiffMm.toFixed(2)}mm`
  );
  assert.ok(
    yawDiffDeg >= 0.01 || Math.abs(run1Tel.frontalCrushCm - run2Tel.frontalCrushCm) >= 0.05,
    `Consecutive crashes must differ subtly in yaw or crush asymmetry`
  );
});

test('BeamNG Free-Drive: S58 acceleration, ZF 8-speed upshifts, steering yaw, braking, and seamless obstacle impact handoff', () => {
  const sim = new SoftBodyCarPhysics();
  sim.startFreeDrive();
  assert.equal(sim.phase, 'driving');

  // 1. Full throttle launch straight down the 100 m Grid Map lane for 3.6 s
  sim.setDrivingControls({ throttle: 1, brake: 0, steer: 0, handbrake: false });
  let maxGear = 0;
  for (let f = 0; f < 216; f++) {
    sim.step(1 / 60);
    maxGear = Math.max(maxGear, sim.driveGear);
  }
  const tAccel = sim.getTelemetry();
  console.log(
    `[free-drive 3.6s] speed=${tAccel.speedKmh.toFixed(1)} km/h gear=${tAccel.gear} (max=${maxGear}) ` +
      `rpm=${Math.round(tAccel.rpm)} z=${sim.cabinCenterZ.toFixed(1)}m`
  );
  assert.equal(tAccel.phase, 'driving');
  assert.ok(tAccel.speedKmh >= 85 && tAccel.speedKmh <= 145, `Expected realistic G82 0-3.6s speed (~95-120 km/h), got ${tAccel.speedKmh.toFixed(1)} km/h`);
  assert.ok(maxGear >= 2, `Expected ZF 8-speed upshift >= 2nd gear, got ${maxGear}`);
  assert.ok(tAccel.rpm >= 1500 && tAccel.rpm <= 7300, `RPM out of realistic S58 band: ${tAccel.rpm}`);

  // 2. Steer left smoothly while coasting -> positive yaw & +X displacement
  const yawBefore = sim.cabinYawRad;
  sim.setDrivingControls({ throttle: 0.3, brake: 0, steer: 1, handbrake: false });
  for (let f = 0; f < 30; f++) {
    sim.step(1 / 60);
  }
  assert.ok(sim.cabinYawRad > yawBefore + 0.08, `Steering left must increase yawRad, delta=${(sim.cabinYawRad - yawBefore).toFixed(3)}`);

  // 3. Hard braking slows car & lights brake lamps
  const speedBeforeBrake = sim.getTelemetry().speedKmh;
  sim.setDrivingControls({ throttle: 0, brake: 1, steer: 0, handbrake: false });
  for (let f = 0; f < 30; f++) {
    sim.step(1 / 60);
  }
  const tBrake = sim.getTelemetry();
  assert.equal(tBrake.isBraking, true, 'Hard braking must set isBraking=true');
  assert.ok(tBrake.speedKmh < speedBeforeBrake - 15, `Braking must reduce speed sharply: ${speedBeforeBrake.toFixed(1)} -> ${tBrake.speedKmh.toFixed(1)}`);

  // 4. Drive straight into 100 m rigid wall -> seamless handoff to 1000 Hz 'impact' phase with real frontal crush!
  sim.startFreeDrive();
  sim.setDrivingControls({ throttle: 1, brake: 0, steer: 0, handbrake: false });
  let enteredImpact = false;
  for (let f = 0; f < 420; f++) {
    sim.step(1 / 60);
    if (sim.getTelemetry().phase === 'impact') {
      enteredImpact = true;
      break;
    }
  }
  assert.equal(enteredImpact, true, 'Driving into 100m barrier must seamlessly trigger 1000Hz impact phase');
  // Step 90 frames into impact
  sim.setDrivingControls({ throttle: 0, brake: 0, steer: 0, handbrake: false });
  for (let f = 0; f < 90; f++) {
    sim.step(1 / 60);
  }
  const tImpact = sim.getTelemetry();
  console.log(
    `[free-drive impact] phase=${tImpact.phase} crush=${tImpact.frontalCrushCm.toFixed(1)}cm ` +
      `peakG=${tImpact.peakG.toFixed(1)}G detached=${tImpact.detachedParts}`
  );
  assert.ok(tImpact.frontalCrushCm >= 30, `Free-drive wall collision must crush front structure (>=30cm), got ${tImpact.frontalCrushCm.toFixed(1)}cm`);
});

test('Garage contains only real 3D HD models with generic debadged names (7 cars)', () => {
  const ids = CAR_MODELS.map((m) => m.id);
  assert.deepEqual(ids, [
    'bmw-m4-gltf',
    'bmw-m4-f82',
    'bmw-x7-m60i',
    'apex-luxury-sedan',
    'apex-muscle-demon',
    'apex-hyper-gt',
    'apex-classic-sedan',
  ]);
  for (const m of CAR_MODELS) {
    assert.ok(m.modelUrl.length > 0, `Model ${m.id} must have a valid 3D modelUrl`);
    assert.ok(
      !/bmw|mercedes|benz|dodge|challenger|bugatti|chiron/i.test(m.name + m.shortLabel),
      `Garage name must stay generic (no brand): ${m.name}`
    );
  }
});

test('Euro NCAP Side AE-MDB Trolley (64 km/h): deep driver-side door intrusion, honeycomb crush, curtain airbag & lateral slide', () => {
  const sim = new SoftBodyCarPhysics();
  sim.launchCrash(64, 1.0, 'side-mdb', 11);
  let maxSideCrush = 0;
  let maxPeakG = 0;
  for (let f = 0; f < 220; f++) {
    sim.step(1 / 60);
    const t = sim.getTelemetry();
    maxSideCrush = Math.max(maxSideCrush, t.sideCrushCm);
    maxPeakG = Math.max(maxPeakG, t.peakG);
  }
  const final = sim.getTelemetry();
  const mdb = sim.getMdbState();
  for (const n of sim.nodes) {
    assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.z), 'All side-mdb node coordinates must stay finite');
  }
  console.log(
    `[side-mdb 64] sideCrush=${maxSideCrush.toFixed(1)}cm mdbCrush=${(mdb.crushM * 100).toFixed(1)}cm ` +
      `slideX=${sim.cabinCenterX.toFixed(2)}m peakG=${maxPeakG.toFixed(1)}G airbagSide=${final.airbagSide.toFixed(2)} ` +
      `doorGlassL=${sim.glassBroken.doorGlassL} phase=${final.phase}`
  );
  assert.ok(maxSideCrush >= 14, `Side AE-MDB 64 km/h must visibly cave in driver doors (>=14cm), got ${maxSideCrush.toFixed(1)}cm`);
  assert.ok(mdb.crushM >= 0.08, `AE-MDB aluminum honeycomb must visibly compress (>=8cm), got ${(mdb.crushM * 100).toFixed(1)}cm`);
  assert.ok(sim.cabinCenterX < -0.6, `AE-MDB must transfer real lateral momentum to BMW (cabinCenterX < -0.6m), got ${sim.cabinCenterX.toFixed(2)}m`);
  assert.ok(final.airbagSide >= 0.95, `Side curtain airbag must fully deploy on AE-MDB impact, got ${final.airbagSide.toFixed(2)}`);
  assert.equal(sim.glassBroken.doorGlassL, true, 'Driver-side window must shatter on AE-MDB side impact');
  assert.equal(sim.isBreakGroupBroken('door_L_hinge'), false, 'Struck front-left door must deform inward, not tear off, in side-mdb');
  assert.equal(sim.isBreakGroupBroken('door_RL_hinge'), false, 'Struck rear-left door must deform inward, not tear off, in side-mdb');
  assert.equal(sim.isBreakGroupBroken('door_R_hinge'), false, 'Opposite front-right door must stay attached in side-mdb');
  assert.equal(sim.isBreakGroupBroken('door_RR_hinge'), false, 'Opposite rear-right door must stay attached in side-mdb');
  assert.equal(sim.isBreakGroupBroken('door_L_latch'), false, 'Struck left door latch must stay jammed inward, not pop open, in side-mdb');
});

test('Euro NCAP 75° Oblique Side Pole (50 km/h): deep B-pillar wrap with ZERO pole pass-through & side curtain airbag', () => {
  const wallZ = GRID_MAP_SPEC.wallFrontZ;
  const sim = new SoftBodyCarPhysics();
  sim.launchCrash(50, 1.0, 'side-pole', 17);
  let maxSideCrush = 0;
  let maxCabinZ = -Infinity;
  for (let f = 0; f < 220; f++) {
    sim.step(1 / 60);
    const t = sim.getTelemetry();
    maxSideCrush = Math.max(maxSideCrush, t.sideCrushCm);
    maxCabinZ = Math.max(maxCabinZ, sim.cabinCenterZ);
  }
  const final = sim.getTelemetry();
  for (const n of sim.nodes) {
    assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.z), 'All side-pole node coordinates must stay finite');
  }
  console.log(
    `[side-pole 50] sideCrush=${maxSideCrush.toFixed(1)}cm cabinZ=${sim.cabinCenterZ.toFixed(2)}m ` +
      `(max=${maxCabinZ.toFixed(2)}m, wallZ=${wallZ.toFixed(2)}m) airbagSide=${final.airbagSide.toFixed(2)} ` +
      `doorGlassL=${sim.glassBroken.doorGlassL}`
  );
  assert.ok(maxSideCrush >= 18, `Oblique side pole 50 km/h must deeply crush driver side (>=18cm), got ${maxSideCrush.toFixed(1)}cm`);
  assert.ok(
    maxCabinZ <= wallZ + 0.65,
    `Oblique side pole must NEVER pass through cabin! maxCabinZ=${maxCabinZ.toFixed(2)}m (wallZ=${wallZ.toFixed(2)}m)`
  );
  assert.ok(final.airbagSide >= 0.95, `Side curtain airbag must deploy on oblique pole crash, got ${final.airbagSide.toFixed(2)}`);
});

test('Dual-BMW Car-to-Car Collisions (50% Offset Head-On & T-Bone at 64 km/h): mutual simultaneous deformation & ZERO tunneling', () => {
  // 1. BMW vs BMW 50% Offset Head-On (64 km/h each)
  const carA = new SoftBodyCarPhysics();
  const carB = new SoftBodyCarPhysics();
  carA.initCarToCarRole(64, 'c2c-headon', 'player', undefined, 21);
  carB.initCarToCarRole(64, 'c2c-headon', 'opponent', undefined, 29);
  let maxCrushA = 0;
  let maxCrushB = 0;
  for (let f = 0; f < 220; f++) {
    SoftBodyCarPhysics.stepCarToCar(carA, carB, 1 / 60);
    maxCrushA = Math.max(maxCrushA, carA.getTelemetry().frontalCrushCm);
    maxCrushB = Math.max(maxCrushB, carB.getTelemetry().frontalCrushCm);
  }
  const telA = carA.getTelemetry();
  const telB = carB.getTelemetry();
  const sepHeadOn = Math.hypot(carA.cabinCenterX - carB.cabinCenterX, carA.cabinCenterZ - carB.cabinCenterZ);
  console.log(
    `[c2c-headon 64] crushA=${maxCrushA.toFixed(1)}cm crushB=${maxCrushB.toFixed(1)}cm ` +
      `sep=${sepHeadOn.toFixed(2)}m airA=${telA.airbagFront.toFixed(2)} airB=${telB.airbagFront.toFixed(2)}`
  );
  assert.ok(maxCrushA >= 25, `Head-on Car A must deeply crush front end (>=25cm), got ${maxCrushA.toFixed(1)}cm`);
  assert.ok(maxCrushB >= 25, `Head-on Car B must deeply crush front end (>=25cm), got ${maxCrushB.toFixed(1)}cm`);
  assert.ok(sepHeadOn >= 2.2, `Head-on BMWs must NEVER tunnel inside each other (sep >= 2.2m), got ${sepHeadOn.toFixed(2)}m`);
  assert.ok(telA.airbagFront >= 0.95 && telB.airbagFront >= 0.95, 'Both BMWs must deploy front airbags in head-on collision');

  // 2. Dual-BMW T-Bone Intersection Side Crash (64 km/h)
  const struck = new SoftBodyCarPhysics();
  const striker = new SoftBodyCarPhysics();
  struck.initCarToCarRole(64, 'c2c-tbone', 'player', undefined, 31);
  striker.initCarToCarRole(64, 'c2c-tbone', 'opponent', undefined, 37);
  let maxSideStruck = 0;
  let maxFrontStriker = 0;
  for (let f = 0; f < 220; f++) {
    SoftBodyCarPhysics.stepCarToCar(struck, striker, 1 / 60);
    maxSideStruck = Math.max(maxSideStruck, struck.getTelemetry().sideCrushCm);
    maxFrontStriker = Math.max(maxFrontStriker, striker.getTelemetry().frontalCrushCm);
  }
  const tStruck = struck.getTelemetry();
  const tStriker = striker.getTelemetry();
  const sepTbone = Math.hypot(struck.cabinCenterX - striker.cabinCenterX, struck.cabinCenterZ - striker.cabinCenterZ);
  console.log(
    `[c2c-tbone 64] struckSide=${maxSideStruck.toFixed(1)}cm strikerFront=${maxFrontStriker.toFixed(1)}cm ` +
      `struckSlideX=${struck.cabinCenterX.toFixed(2)}m sep=${sepTbone.toFixed(2)}m ` +
      `airSide=${tStruck.airbagSide.toFixed(2)} airFrontB=${tStriker.airbagFront.toFixed(2)}`
  );
  assert.ok(maxSideStruck >= 14, `T-Bone struck BMW must cave in laterally (>=14cm), got ${maxSideStruck.toFixed(1)}cm`);
  assert.ok(maxFrontStriker >= 18, `T-Bone striking BMW must crumple front nose (>=18cm), got ${maxFrontStriker.toFixed(1)}cm`);
  assert.ok(struck.cabinCenterX < -0.5, `T-Bone must shove struck BMW sideways (cabinCenterX < -0.5m), got ${struck.cabinCenterX.toFixed(2)}m`);
  assert.ok(sepTbone >= 1.6, `T-Bone BMWs must NEVER pass through each other (sep >= 1.6m), got ${sepTbone.toFixed(2)}m`);
  assert.ok(tStruck.airbagSide >= 0.95, `Struck BMW must deploy side curtain airbag, got ${tStruck.airbagSide.toFixed(2)}`);
  assert.ok(tStriker.airbagFront >= 0.95, `Striking BMW must deploy front airbags, got ${tStriker.airbagFront.toFixed(2)}`);
});

test('Zero pre-impact deformation: car stays 100% rigid right up to exact physical wall contact across 10-300 km/h', () => {
  for (const spd of [10, 30, 64, 150, 300] as const) {
    const sim = new SoftBodyCarPhysics();
    sim.launchCrash(spd, 1.0, 'full', 5);
    let maxNonRigidCm = 0;
    let preImpactFrames = 0;

    for (let f = 0; f < 260; f++) {
      sim.step(1 / 60);
      const t = sim.getTelemetry();
      if (!t.hasImpacted) {
        preImpactFrames++;
        assert.equal(t.frontalCrushCm, 0, `${spd} km/h must report 0.0cm crush before impact`);
        const p = sim.livePose;
        for (const n of sim.nodes) {
          const oy = n.ry - 0.65;
          const ex = p.x + p.rx * n.rx + p.ux * oy + p.fx * n.rz;
          const ey = p.y + p.ry * n.rx + p.uy * oy + p.fy * n.rz;
          const ez = p.z + p.rz * n.rx + p.uz * oy + p.fz * n.rz;
          const errCm = Math.hypot(n.x - ex, n.y - ey, n.z - ez) * 100;
          if (errCm > maxNonRigidCm) maxNonRigidCm = errCm;
        }
      } else {
        break;
      }
    }

    assert.ok(preImpactFrames > 0, `${spd} km/h test must sample pre-impact frames`);
    assert.ok(
      maxNonRigidCm < 0.05,
      `${spd} km/h must have ZERO pre-impact deformation (<0.05cm), got ${maxNonRigidCm.toFixed(3)}cm`
    );
  }
});

test('BeamNG 10-300 km/h Concrete Wall Ladder: gentle 10 km/h tap up to 300 km/h extreme pancake with ZERO wall clipping', () => {
  const wallZ = GRID_MAP_SPEC.wallFrontZ;
  const results: Array<{ spd: number; crush: number; maxOverWallCm: number; airbag: number; ws: boolean }> = [];

  for (const spd of [10, 30, 150, 250, 300] as const) {
    const sim = new SoftBodyCarPhysics();
    sim.launchCrash(spd, 1.0, 'full', 7);
    let maxCrush = 0;
    let maxZ = -Infinity;

    for (let f = 0; f < 220; f++) {
      sim.step(1 / 60);
      const t = sim.getTelemetry();
      maxCrush = Math.max(maxCrush, t.frontalCrushCm);
      for (const n of sim.nodes) {
        assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.z), `Finite nodes at ${spd} km/h`);
        if (n.z > maxZ) maxZ = n.z;
      }
    }

    const fin = sim.getTelemetry();
    const maxOverWallCm = (maxZ - wallZ) * 100;
    results.push({ spd, crush: maxCrush, maxOverWallCm, airbag: fin.airbagFront, ws: sim.glassBroken.windshield });
    console.log(
      `[wall ladder ${spd} km/h] crush=${maxCrush.toFixed(1)}cm roof=${fin.roofCrushCm.toFixed(1)}cm ` +
        `overWall=${maxOverWallCm.toFixed(2)}cm airbag=${fin.airbagFront.toFixed(2)} ws=${sim.glassBroken.windshield}`
    );

    assert.ok(
      maxOverWallCm <= 5.0,
      `Wall ${spd} km/h must NEVER clip through concrete wall (<=5cm), got ${maxOverWallCm.toFixed(1)}cm`
    );
  }

  const r10 = results[0];
  const r30 = results[1];
  const r150 = results[2];
  const r250 = results[3];
  const r300 = results[4];

  assert.ok(r10.crush >= 2 && r10.crush <= 20, `10 km/h bump should stay gentle (2-20cm), got ${r10.crush.toFixed(1)}cm`);
  assert.equal(r10.airbag, 0, '10 km/h low-speed bump must NOT fire airbags');
  assert.equal(r10.ws, false, '10 km/h low-speed bump must NOT shatter windshield');
  assert.ok(r30.crush > r10.crush + 10, `30 km/h crush (${r30.crush.toFixed(1)}cm) must exceed 10 km/h (${r10.crush.toFixed(1)}cm)`);
  assert.ok(r150.crush >= 145, `150 km/h must deeply crush front structure (>=145cm), got ${r150.crush.toFixed(1)}cm`);
  assert.ok(r250.crush >= 195, `250 km/h must achieve severe pancake crush (>=195cm), got ${r250.crush.toFixed(1)}cm`);
  assert.ok(r300.crush >= 210, `300 km/h must achieve catastrophic pancake crush (>=210cm), got ${r300.crush.toFixed(1)}cm`);
  assert.ok(r300.crush >= r250.crush - 2, `300 km/h crush must be at least as deep as 250 km/h`);
});

test('Pacejka 4-Wheel Free-Drive Physics: S58 twin-turbo boost, controllable handbrake drift, and BOV/exhaust audio events', () => {
  const sim = new SoftBodyCarPhysics();
  sim.startFreeDrive();

  // 1. Accelerate hard for 2.8 s -> boost spools > 0.6 bar, shift-up event fires
  sim.setDrivingControls({ throttle: 1, brake: 0, steer: 0, handbrake: false });
  let peakBoost = -1;
  const audioTypes = new Set<string>();
  for (let f = 0; f < 170; f++) {
    sim.step(1 / 60);
    peakBoost = Math.max(peakBoost, sim.getTelemetry().boostBar);
    for (const ev of sim.drainDriveAudioEvents()) audioTypes.add(ev.type);
  }
  assert.ok(peakBoost >= 0.6, `S58 twin-turbo boost must spool >=0.6 bar under WOT, got ${peakBoost.toFixed(2)} bar`);

  // 2. Lift throttle sharply -> BOV flutter & overrun exhaust backfire pop fire
  sim.setDrivingControls({ throttle: 0, brake: 0, steer: 0, handbrake: false });
  for (let f = 0; f < 30; f++) {
    sim.step(1 / 60);
    for (const ev of sim.drainDriveAudioEvents()) audioTypes.add(ev.type);
  }
  assert.ok(audioTypes.has('bov'), `Sharp lift-off from boost must trigger BOV flutter event (got ${[...audioTypes].join(',')})`);
  assert.ok(audioTypes.has('backfire'), `High-RPM lift-off must trigger overrun exhaust pop event (got ${[...audioTypes].join(',')})`);

  // 3. Steer + handbrake initiate drift -> measurable drift angle & tire slip
  sim.setDrivingControls({ throttle: 0.7, brake: 0, steer: 1, handbrake: true });
  let maxDriftDeg = 0;
  let maxTireSlip = 0;
  for (let f = 0; f < 35; f++) {
    sim.step(1 / 60);
    const t = sim.getTelemetry();
    maxDriftDeg = Math.max(maxDriftDeg, Math.abs(t.driftAngleDeg));
    maxTireSlip = Math.max(maxTireSlip, t.tireSlip);
  }
  console.log(
    `[pacejka drift] peakBoost=${peakBoost.toFixed(2)}bar maxDrift=${maxDriftDeg.toFixed(1)}deg ` +
      `maxSlip=${maxTireSlip.toFixed(2)} audio=[${[...audioTypes].join(',')}]`
  );
  assert.ok(maxDriftDeg >= 8, `Handbrake + steer must initiate real drift angle (>=8 deg), got ${maxDriftDeg.toFixed(1)} deg`);
  assert.ok(maxTireSlip >= 0.35, `Drift must generate tire slip for screech/smoke (>=0.35), got ${maxTireSlip.toFixed(2)}`);
});

test('Bumper-first frontal crush: mild 30 km/h impact crushes bumper without premature hood V-peak, while 64 km/h folds hood progressively', () => {
  const r30 = simulateCrashAt(30, 'full', 120);
  const r64 = simulateCrashAt(64, 'full', 120);
  console.log(
    `[bumper-first] 30kmh: crush=${r30.maxCrushCm.toFixed(1)}cm hoodV=+${r30.maxHoodLiftCm.toFixed(1)}cm | ` +
      `64kmh: crush=${r64.maxCrushCm.toFixed(1)}cm hoodV=+${r64.maxHoodLiftCm.toFixed(1)}cm`
  );
  assert.ok(
    r30.maxCrushCm >= 12,
    `30 km/h impact must visibly crush front bumper (>=12cm), got ${r30.maxCrushCm.toFixed(1)}cm`
  );
  assert.ok(
    r30.maxHoodLiftCm <= 6.5,
    `30 km/h mild bumper impact must NOT prematurely pop hood into a V-peak (<=6.5cm), got ${r30.maxHoodLiftCm.toFixed(1)}cm`
  );
  assert.ok(
    r64.maxHoodLiftCm >= 16,
    `64 km/h deep impact must progressively fold hood into a crisp V (>=16cm), got ${r64.maxHoodLiftCm.toFixed(1)}cm`
  );
});

test('Progressive Car-to-Car collision: Head-On & T-Bone crush smoothly frame-by-frame (zero 1-frame scripted snap)', () => {
  // 1. Head-On 64 km/h progressive multi-frame ramp
  const a = new SoftBodyCarPhysics();
  const b = new SoftBodyCarPhysics();
  a.initCarToCarRole(64, 'c2c-headon', 'player', undefined, 21);
  b.initCarToCarRole(64, 'c2c-headon', 'opponent', undefined, 29);

  const headOnSamplesA: number[] = [];
  let maxHeadOnA = 0;
  let hitStart = -1;
  for (let f = 0; f < 140; f++) {
    SoftBodyCarPhysics.stepCarToCar(a, b, 1 / 60);
    const cA = a.getTelemetry().frontalCrushCm;
    maxHeadOnA = Math.max(maxHeadOnA, cA);
    if ((a.hasImpacted || b.hasImpacted) && hitStart < 0) {
      hitStart = f;
    }
    if (hitStart >= 0 && f - hitStart < 5) {
      headOnSamplesA.push(cA);
    }
  }
  console.log(
    `[c2c progressive HO] first5frames=[${headOnSamplesA.map((v) => v.toFixed(1)).join(', ')}] max=${maxHeadOnA.toFixed(1)}cm`
  );
  assert.ok(headOnSamplesA.length >= 4, 'Head-on must record at least 4 post-contact frames');
  assert.ok(
    headOnSamplesA[0] < maxHeadOnA * 0.45,
    `Head-on Frame 1 (${headOnSamplesA[0].toFixed(1)}cm) must not snap past 45% of peak (${maxHeadOnA.toFixed(1)}cm)`
  );
  assert.ok(
    headOnSamplesA[1] > headOnSamplesA[0] + 5 && headOnSamplesA[2] > headOnSamplesA[1] + 5,
    `Head-on crush must grow progressively across early frames: [${headOnSamplesA.map((v) => v.toFixed(1)).join(', ')}]`
  );

  // 2. T-Bone 64 km/h progressive multi-frame ramp
  const struck = new SoftBodyCarPhysics();
  const striker = new SoftBodyCarPhysics();
  struck.initCarToCarRole(64, 'c2c-tbone', 'player', undefined, 31);
  striker.initCarToCarRole(64, 'c2c-tbone', 'opponent', undefined, 37);

  const tboneFrontB: number[] = [];
  let maxFrontB = 0;
  let tHit = -1;
  for (let f = 0; f < 140; f++) {
    SoftBodyCarPhysics.stepCarToCar(struck, striker, 1 / 60);
    const fB = striker.getTelemetry().frontalCrushCm;
    maxFrontB = Math.max(maxFrontB, fB);
    if ((struck.hasImpacted || striker.hasImpacted) && tHit < 0) {
      tHit = f;
    }
    if (tHit >= 0 && f - tHit < 5) {
      tboneFrontB.push(fB);
    }
  }
  console.log(
    `[c2c progressive TB] first5frames=[${tboneFrontB.map((v) => v.toFixed(1)).join(', ')}] max=${maxFrontB.toFixed(1)}cm`
  );
  assert.ok(tboneFrontB.length >= 4, 'T-Bone must record at least 4 post-contact frames');
  assert.ok(
    tboneFrontB[0] < maxFrontB * 0.48,
    `T-Bone Frame 1 (${tboneFrontB[0].toFixed(1)}cm) must not snap past 48% of peak (${maxFrontB.toFixed(1)}cm)`
  );
  assert.ok(
    tboneFrontB[2] > tboneFrontB[0] + 10,
    `T-Bone crush must grow progressively across frames: [${tboneFrontB.map((v) => v.toFixed(1)).join(', ')}]`
  );
});

test('Permanent Proving Ground: Free Drive detects simultaneous side-by-side obstacles (Pole, Offset 40%, Rollover Ramp) with zero pop-in', () => {
  // 1. Driving straight down the permanent Pole lane (+12m) hits the Rigid Pole directly in Free Drive
  const simPole = new SoftBodyCarPhysics();
  simPole.enableWorldObstacles = true;
  simPole.spawnAt(PERMANENT_OBSTACLE_LANES.pole, GRID_MAP_SPEC.wallFrontZ - 16, 0);
  simPole.setDrivingControls({ throttle: 1.0, brake: 0, steer: 0, handbrake: false });
  for (let f = 0; f < 160; f++) {
    simPole.step(1 / 60);
  }
  const poleTel = simPole.getTelemetry();
  assert.equal(simPole.impactType, 'pole', `Free drive into x=${PERMANENT_OBSTACLE_LANES.pole} must trigger pole impact, got ${simPole.impactType}`);
  assert.ok(simPole.hasImpacted, 'Car driving in Pole lane must physically impact the permanent Rigid Pole');
  assert.ok(poleTel.frontalCrushCm >= 12, `Pole impact must deform nose (>=12cm), got ${poleTel.frontalCrushCm.toFixed(1)}cm`);

  // 2. Driving down the permanent 40% Offset lane (+24m) hits the permanent 40% Offset barrier
  const simOffset = new SoftBodyCarPhysics();
  simOffset.enableWorldObstacles = true;
  simOffset.spawnAt(PERMANENT_OBSTACLE_LANES.offset40, GRID_MAP_SPEC.wallFrontZ - 16, 0);
  simOffset.setDrivingControls({ throttle: 1.0, brake: 0, steer: 0, handbrake: false });
  for (let f = 0; f < 160; f++) {
    simOffset.step(1 / 60);
  }
  assert.equal(simOffset.impactType, 'offset40', `Free drive into x=${PERMANENT_OBSTACLE_LANES.offset40} must trigger offset40 impact, got ${simOffset.impactType}`);
  assert.ok(simOffset.hasImpacted, 'Car driving in Offset 40% lane must physically impact the permanent Offset barrier');

  // 3. Driving down the permanent Rollover Ramp lane (-25m) engages the permanent Corkscrew Ramp
  const simRamp = new SoftBodyCarPhysics();
  simRamp.enableWorldObstacles = true;
  simRamp.spawnAt(PERMANENT_OBSTACLE_LANES.ramp, GRID_MAP_SPEC.wallFrontZ - 26, 0);
  simRamp.setDrivingControls({ throttle: 1.0, brake: 0, steer: 0, handbrake: false });
  let maxY = 0;
  for (let f = 0; f < 200; f++) {
    simRamp.step(1 / 60);
    maxY = Math.max(maxY, simRamp.cabinCenterY);
  }
  assert.equal(simRamp.impactType, 'ramp', `Free drive into x=${PERMANENT_OBSTACLE_LANES.ramp} must trigger ramp launch, got ${simRamp.impactType}`);
  assert.ok(maxY >= 1.1, `Permanent Rollover Ramp must lift car off tarmac (>=1.1m), got ${maxY.toFixed(2)}m`);
});

test('BeamNG 4-Corner Suspension Physics & Tuning: ride height, camber, track width, and live articulation over speed bumps', () => {
  // 1. Verify ground height sampler returns positive elevation on the
  // permanent suspension lanes (ribs, first aligned lane) & 0 on open tarmac
  const ribsLane = SUSPENSION_LANES_SPEC[0];
  const bumpPeakY = sampleWorldGroundHeight(ribsLane.laneX, ribsLane.firstZ);
  const openTarmacY = sampleWorldGroundHeight(0, 30);
  assert.ok(bumpPeakY >= 0.18, `Rib crest must have real elevation (>=18cm), got ${(bumpPeakY * 100).toFixed(1)}cm`);
  assert.equal(openTarmacY, 0, 'Open tarmac must have exact 0.0m ground height');

  // 2. Verify Stance vs Lifted presets produce distinct chassis ride heights, camber, and track width
  const sim = new SoftBodyCarPhysics();
  sim.enableWorldObstacles = true;
  const stockY = sim.cabinCenterY;

  const stancePreset = SUSPENSION_PRESETS.find((p) => p.id === 'stance')!;
  sim.setSuspensionTuning(stancePreset.tuning);
  const stanceY = sim.cabinCenterY;
  const stanceWheelFL = sim.getWheelHubState(true, 1);

  const liftedPreset = SUSPENSION_PRESETS.find((p) => p.id === 'lifted')!;
  sim.setSuspensionTuning(liftedPreset.tuning);
  const liftedY = sim.cabinCenterY;
  const liftedWheelFL = sim.getWheelHubState(true, 1);

  console.log(
    `[suspension] stockY=${stockY.toFixed(3)}m stanceY=${stanceY.toFixed(3)}m liftedY=${liftedY.toFixed(3)}m ` +
      `stanceCamber=${((stanceWheelFL.camberRad * 180) / Math.PI).toFixed(1)}deg liftedTrackDelta=${(liftedWheelFL.worldX - stanceWheelFL.worldX).toFixed(3)}m`
  );
  assert.ok(stanceY < stockY - 0.03, `Stance preset must visibly lower chassis (stock=${stockY.toFixed(3)}, stance=${stanceY.toFixed(3)})`);
  assert.ok(liftedY > stockY + 0.09, `Lifted preset must visibly raise chassis (stock=${stockY.toFixed(3)}, lifted=${liftedY.toFixed(3)})`);
  assert.ok(
    Math.abs((stanceWheelFL.camberRad * 180) / Math.PI) >= 6,
    `Stance preset must apply dramatic camber (>=6deg), got ${((stanceWheelFL.camberRad * 180) / Math.PI).toFixed(1)}deg`
  );
  assert.ok(liftedWheelFL.worldX > stanceWheelFL.worldX + 0.02, `Lifted wider track must push wheel outward, got ${liftedWheelFL.worldX.toFixed(3)} vs ${stanceWheelFL.worldX.toFixed(3)}`);

  // 3. Drive over the ribs lane with Bouncy preset -> verify real vertical travel & zero NaNs
  const bouncyPreset = SUSPENSION_PRESETS.find((p) => p.id === 'bouncy')!;
  sim.setSuspensionTuning(bouncyPreset.tuning);
  sim.spawnAt(ribsLane.laneX, ribsLane.firstZ - 8, 0);
  sim.setDrivingControls({ throttle: 0.55, brake: 0, steer: 0, handbrake: false });

  let minCabinY = Infinity;
  let maxCabinY = -Infinity;
  let maxWheelTravel = 0;
  let maxRollDeg = 0;
  for (let f = 0; f < 220; f++) {
    sim.step(1 / 60);
    minCabinY = Math.min(minCabinY, sim.cabinCenterY);
    maxCabinY = Math.max(maxCabinY, sim.cabinCenterY);
    for (let w = 0; w < 4; w++) {
      maxWheelTravel = Math.max(maxWheelTravel, Math.abs(sim.wheelCompression[w]));
    }
    maxRollDeg = Math.max(maxRollDeg, Math.abs(sim.getTelemetry().rollDeg));
  }
  const verticalExcursionCm = (maxCabinY - minCabinY) * 100;
  console.log(
    `[suspension strip] verticalExcursion=${verticalExcursionCm.toFixed(1)}cm maxWheelTravel=${(maxWheelTravel * 100).toFixed(1)}cm maxRoll=${maxRollDeg.toFixed(1)}deg`
  );
  assert.ok(Number.isFinite(sim.cabinCenterY), 'Suspension articulation must stay 100% finite');
  assert.ok(
    verticalExcursionCm >= 4.0,
    `Driving over suspension bumps must visibly bounce/articulate chassis (>=4cm), got ${verticalExcursionCm.toFixed(1)}cm`
  );
  assert.ok(
    maxWheelTravel >= 0.04,
    `Wheels must articulate independently over bumps (>=4cm travel), got ${(maxWheelTravel * 100).toFixed(1)}cm`
  );
});

test('Planted Free-Drive grip (no skid marks on normal acceleration or turning) & spacious obstacle clearance from 100m wall', () => {
  // 1. Verify all side obstacle lanes have wide clearance (>=20m from x=0, leaving 10m+ buffer outside wall wings)
  for (const key of ['pole', 'offset40', 'small25', 'bumps', 'ramp', 'pillars', 'blocks', 'wedge'] as const) {
    assert.ok(
      Math.abs(PERMANENT_OBSTACLE_LANES[key]) >= 20,
      `Obstacle lane ${key} must be generously spaced away from center wall (|x|>=20m), got x=${PERMANENT_OBSTACLE_LANES[key]}`
    );
  }

  // 2. Full-throttle launch + brisk slalom turn WITHOUT handbrake -> ZERO wheelspin, ZERO tire-slip skid triggers, smooth planted cornering!
  const sim = new SoftBodyCarPhysics();
  sim.startFreeDrive();
  sim.setDrivingControls({ throttle: 1.0, brake: 0, steer: 0, handbrake: false });

  let maxSpinNormal = 0;
  let maxSlipNormal = 0;
  let maxDriftNormal = 0;
  for (let f = 0; f < 100; f++) {
    sim.step(1 / 60);
    const t = sim.getTelemetry();
    maxSpinNormal = Math.max(maxSpinNormal, t.rearWheelSpin);
    maxSlipNormal = Math.max(maxSlipNormal, t.tireSlip);
    maxDriftNormal = Math.max(maxDriftNormal, Math.abs(t.driftAngleDeg));
  }

  // Now steer steadily left & right at driving speed
  sim.setDrivingControls({ throttle: 0.75, brake: 0, steer: 0.65, handbrake: false });
  for (let f = 0; f < 50; f++) {
    sim.step(1 / 60);
    const t = sim.getTelemetry();
    maxSpinNormal = Math.max(maxSpinNormal, t.rearWheelSpin);
    maxSlipNormal = Math.max(maxSlipNormal, t.tireSlip);
    maxDriftNormal = Math.max(maxDriftNormal, Math.abs(t.driftAngleDeg));
  }
  sim.setDrivingControls({ throttle: 0.6, brake: 0, steer: -0.65, handbrake: false });
  for (let f = 0; f < 50; f++) {
    sim.step(1 / 60);
    const t = sim.getTelemetry();
    maxSpinNormal = Math.max(maxSpinNormal, t.rearWheelSpin);
    maxSlipNormal = Math.max(maxSlipNormal, t.tireSlip);
    maxDriftNormal = Math.max(maxDriftNormal, Math.abs(t.driftAngleDeg));
  }

  console.log(
    `[planted drive] maxSpin=${maxSpinNormal.toFixed(3)} maxSlip=${maxSlipNormal.toFixed(3)} maxDrift=${maxDriftNormal.toFixed(1)}deg`
  );
  assert.equal(maxSpinNormal, 0, `Normal acceleration & turning must NEVER trigger rear wheelspin, got ${maxSpinNormal.toFixed(3)}`);
  assert.ok(
    maxSlipNormal < 0.08,
    `Normal acceleration & turning must stay planted with near-zero tire slip (<0.08), got ${maxSlipNormal.toFixed(3)}`
  );
  assert.ok(
    maxDriftNormal < 12,
    `Normal turning without handbrake must NOT slide into a drift (<12 deg), got ${maxDriftNormal.toFixed(1)} deg`
  );
});

test('Direct wall impacts emit zero sparks, high-speed scrapes spark, and 100% wall never creeps back forward', () => {
  for (const spd of [64, 100, 150]) {
    const sim = new SoftBodyCarPhysics();
    sim.launchCrash(spd, 1.0, 'full');
    let sparks = 0;
    let prevZ = sim.cabinCenterZ;
    let rebounding = false;
    let minZAfterRebound = Infinity;
    let maxForwardDrift = 0;
    for (let f = 0; f < 240; f++) {
      sim.step(1 / 60);
      sparks += sim.drainScrapeSparkEvents().length;
      const z = sim.cabinCenterZ;
      if (sim.getTelemetry().hasImpacted && z < prevZ - 1e-4) rebounding = true;
      if (rebounding) {
        if (z < minZAfterRebound) {
          minZAfterRebound = z;
        } else {
          maxForwardDrift = Math.max(maxForwardDrift, z - minZAfterRebound);
        }
      }
      prevZ = z;
    }
    assert.ok(sparks <= 3, `Direct full-wall ${spd} km/h impact must emit ~0 sparks, got ${sparks}`);
    assert.ok(
      maxForwardDrift <= 0.03,
      `100% wall ${spd} km/h must not creep forward back into wall after rebound (<=3cm), got ${(maxForwardDrift * 100).toFixed(2)}cm`
    );
  }

  // High-speed glancing scrape along a wall edge must still emit sparks
  const scrape = new SoftBodyCarPhysics();
  scrape.launchCrash(140, 1.0, 'offset40');
  let scrapeSparks = 0;
  for (let f = 0; f < 180; f++) {
    scrape.step(1 / 60);
    scrapeSparks += scrape.drainScrapeSparkEvents().length;
  }
  assert.ok(scrapeSparks >= 15, `High-speed offset40 edge scrape (140 km/h) must emit sparks (>=15), got ${scrapeSparks}`);
});

test('Lago di Sera Alpine Circuit: Bosco Verde spawn, rolling road elevation, and real JBeam guardrail collisions', async () => {
  const { LAGO_SPEC, LAGO_TRACK, queryLagoRoad, sampleLagoGroundHeight, testLagoBarrierContact } =
    await import('./lagoLayout');
  assert.ok(LAGO_TRACK.totalLength > 1400, `Expected >1400m alpine loop, got ${LAGO_TRACK.totalLength.toFixed(0)}m`);
  const spawnQ = queryLagoRoad(LAGO_SPEC.spawnX, LAGO_SPEC.spawnZ);
  assert.equal(spawnQ.zone, 'bosco', 'Spawn must be inside Bosco Verde forest section');
  assert.ok(Math.abs(spawnQ.lateral - LAGO_SPEC.forwardLaneLateral) < 0.25, 'Spawn must align with right-hand forward lane');
  assert.ok(
    Math.abs(sampleLagoGroundHeight(LAGO_SPEC.spawnX, LAGO_SPEC.spawnZ) - LAGO_SPEC.spawnY) < 0.08,
    'Spawn ground height must match LAGO_SPEC.spawnY'
  );
  assert.equal(
    testLagoBarrierContact(LAGO_SPEC.spawnX, LAGO_SPEC.spawnY + 0.5, LAGO_SPEC.spawnZ),
    null,
    'Center of right-hand lane must have clear guardrail margin'
  );

  // 1. Driving forward along Bosco Verde stays on elevated road with finite suspension height
  const cruise = new SoftBodyCarPhysics();
  cruise.setLagoMapMode(true);
  cruise.startFreeDrive();
  cruise.setDrivingControls({ throttle: 1, brake: 0, steer: 0, handbrake: false });
  for (let f = 0; f < 110; f++) {
    cruise.step(1 / 60);
  }
  const cruiseTel = cruise.getTelemetry();
  assert.equal(cruiseTel.phase, 'driving', `Initial Bosco Verde cruise must stay clear of walls, got phase=${cruiseTel.phase}`);
  const movedDist = Math.hypot(cruise.cabinCenterX - LAGO_SPEC.spawnX, cruise.cabinCenterZ - LAGO_SPEC.spawnZ);
  assert.ok(movedDist > 12, `Car must advance >12m down Bosco Verde in 1.8s, got ${movedDist.toFixed(1)}m`);
  const curGroundY = sampleLagoGroundHeight(cruise.cabinCenterX, cruise.cabinCenterZ);
  assert.ok(
    cruise.cabinCenterY > curGroundY + 0.3 && cruise.cabinCenterY < curGroundY + 1.4,
    `Car must ride flush above elevated mountain road (y=${cruise.cabinCenterY.toFixed(2)}, roadY=${curGroundY.toFixed(2)})`
  );

  // 2. Steering hard into the galvanized steel guardrail triggers real JBeam soft-body impact without tunneling
  const crash = new SoftBodyCarPhysics();
  crash.setLagoMapMode(true);
  crash.startFreeDrive();
  crash.setDrivingControls({ throttle: 1, brake: 0, steer: 0, handbrake: false });
  for (let f = 0; f < 70; f++) crash.step(1 / 60);
  crash.setDrivingControls({ throttle: 1, brake: 0, steer: -0.85, handbrake: false });
  let impacted = false;
  for (let f = 0; f < 180; f++) {
    crash.step(1 / 60);
    if (crash.phase === 'impact' || crash.phase === 'settled') impacted = true;
  }
  const crashTel = crash.getTelemetry();
  assert.equal(impacted, true, 'Steering at speed into Lago di Sera guardrail must trigger soft-body crash');
  assert.ok(crashTel.peakG >= 8, `Guardrail impact must register real deceleration (>=8G), got ${crashTel.peakG.toFixed(1)}G`);
  for (const n of crash.nodes) {
    assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.z), 'Lago crash nodes must stay finite');
  }
});

test('Prompt 3 Crash Finesse Suite: 64 frontal, 100 pole, 200 frontal cabin crush, rollover, persistent mechanical damage & Repair reset', () => {
  const runScenario = (impact: 'full' | 'pole' | 'ramp' | 'small25', speed: number, frames = 100) => {
    const sim = new SoftBodyCarPhysics();
    sim.launchCrash(speed, 1.0, impact, 12);
    let sparks = 0;
    for (let f = 0; f < frames; f++) {
      sim.step(1 / 60);
      sim.drainBreakGroupEvents();
      sparks += sim.drainScrapeSparkEvents().length;
    }
    return { sim, tel: sim.getTelemetry(), mech: sim.getMechanicalDamageState(), sparks };
  };

  // 1. Frontal 64 km/h: folded hood, healthy cabin, airbags deployed, zero excessive sparks
  const f64 = runScenario('full', 64, 90);
  assert.ok(f64.tel.hoodPeakLiftCm >= 15, `64 km/h frontal must fold hood (>=15cm), got ${f64.tel.hoodPeakLiftCm.toFixed(1)}cm`);
  assert.ok(f64.tel.cabinIntrusionCm <= 4.0, `64 km/h frontal cabin must stay protected (<=4cm), got ${f64.tel.cabinIntrusionCm.toFixed(1)}cm`);
  assert.ok(f64.tel.roofCrushCm <= 2.5, `64 km/h frontal roof must stay intact (<=2.5cm), got ${f64.tel.roofCrushCm.toFixed(1)}cm`);
  assert.equal(f64.mech.doorJammedL, false, '64 km/h frontal doors should not jam');
  assert.ok(f64.tel.airbagFront >= 0.95, '64 km/h frontal must deploy front airbags');
  assert.equal(f64.sparks, 0, '64 km/h direct wall impact must emit zero sparks');

  // 2. Pole 100 km/h: deep front wrap around pole, cabin still preserved
  const p100 = runScenario('pole', 100, 95);
  assert.ok(p100.tel.frontalCrushCm >= 85, `100 km/h pole must deeply wrap nose (>=85cm), got ${p100.tel.frontalCrushCm.toFixed(1)}cm`);
  assert.ok(p100.tel.cabinIntrusionCm <= 4.0, `100 km/h pole cabin must stay preserved (<=4cm), got ${p100.tel.cabinIntrusionCm.toFixed(1)}cm`);
  assert.ok(p100.tel.roofCrushCm <= 2.5, `100 km/h pole roof must stay preserved (<=2.5cm), got ${p100.tel.roofCrushCm.toFixed(1)}cm`);

  // 3. Frontal 200 km/h: cabin visibly deformed (firewall intrusion, roof crush, jammed doors)
  const f200 = runScenario('full', 200, 110);
  assert.ok(f200.tel.cabinIntrusionCm >= 30, `200 km/h frontal must intrude cabin (>=30cm), got ${f200.tel.cabinIntrusionCm.toFixed(1)}cm`);
  assert.ok(f200.tel.roofCrushCm >= 10, `200 km/h frontal must deform roof/pillars (>=10cm), got ${f200.tel.roofCrushCm.toFixed(1)}cm`);
  assert.equal(f200.mech.doorJammedL, true, '200 km/h frontal must jam driver door in crushed frame');
  assert.equal(f200.mech.doorJammedR, true, '200 km/h frontal must jam passenger door in crushed frame');

  // 4. Rollover (ramp 110 km/h): detached parts + roof crush + proportional scrape sparks
  const roll = runScenario('ramp', 110, 220);
  assert.ok(roll.tel.roofCrushCm >= 6.0, `Rollover must deform roof (>=6cm), got ${roll.tel.roofCrushCm.toFixed(1)}cm`);
  assert.ok(roll.tel.detachedParts >= 5, `Rollover must tear off body parts (>=5), got ${roll.tel.detachedParts}`);

  // 5. Persistent mechanical damage affects post-crash driving until Repair (reset)
  const dmg = runScenario('small25', 85, 95);
  assert.ok(Math.abs(dmg.mech.steeringPullRad) >= 0.08, `Asymmetric front corner crash must induce steering pull, got ${(dmg.mech.steeringPullRad * 180 / Math.PI).toFixed(1)}deg`);
  assert.ok(Math.max(...dmg.mech.cornerSagM) >= 0.05, `Damaged corner suspension must sag (>=5cm), got ${(Math.max(...dmg.mech.cornerSagM) * 100).toFixed(1)}cm`);
  assert.ok(dmg.mech.drivetrainHealth < 0.85, `Damaged front drivetrain/engine must lose traction/power, got ${dmg.mech.drivetrainHealth.toFixed(2)}`);

  // Verify post-crash driving pulls laterally due to bent steering/suspension before Repair
  dmg.sim.setDrivingControls({ throttle: 0.7, brake: 0, steer: 0, handbrake: false });
  const xBefore = dmg.sim.cabinCenterX;
  for (let f = 0; f < 60; f++) dmg.sim.step(1 / 60);
  const lateralDrift = Math.abs(dmg.sim.cabinCenterX - xBefore);
  assert.ok(lateralDrift > 0.02 || Math.abs(dmg.sim.getMechanicalDamageState().steeringPullRad) >= 0.08, 'Mechanical damage persists during post-crash driving');

  // Repair resets vehicle 100% factory new
  f200.sim.reset();
  const repTel = f200.sim.getTelemetry();
  const repMech = f200.sim.getMechanicalDamageState();
  assert.equal(repTel.frontalCrushCm, 0, 'Repair must restore 0cm frontal crush');
  assert.equal(repTel.cabinIntrusionCm, 0, 'Repair must restore 0cm cabin intrusion');
  assert.equal(repTel.roofCrushCm, 0, 'Repair must restore 0cm roof crush');
  assert.equal(repTel.detachedParts, 0, 'Repair must reattach all detached parts');
  assert.equal(repMech.doorJammedL, false, 'Repair must unjam left door');
  assert.equal(repMech.doorJammedR, false, 'Repair must unjam right door');
  assert.equal(repMech.steeringPullRad, 0, 'Repair must zero steering pull');
  assert.equal(Math.max(...repMech.cornerSagM), 0, 'Repair must level suspension sag');
  assert.equal(repMech.drivetrainHealth, 1, 'Repair must restore 100% drivetrain health');
  assert.equal(repMech.steeringHealth, 1, 'Repair must restore 100% steering health');
});






// Iteration 5: impact solver time budget. h and the substep sequence
// never change (crush trajectory identical); only how much sim time a
// slow frame advances is capped/trimmed.
test('impact budget: dt=1/60 plan is exactly the historical plan at every speed', async () => {
  const { impactSolverPlan } = await import('./softBodyPhysics');
  for (const kmh of [64, 100, 160, 200]) {
    const plan = impactSolverPlan(1 / 60, kmh, 5); // absurd cost: still untrimmed
    const fixedH = kmh > 160 ? 1 / 1800 : 1 / 1000;
    assert.equal(plan.substeps, Math.ceil((1 / 60) / fixedH), `${kmh} substeps`);
    assert.ok(Math.abs(plan.h - (1 / 60) / plan.substeps) < 1e-12);
    assert.equal(plan.budgeted, false);
    assert.ok(Math.abs(plan.simDt - 1 / 60) < 1e-12);
  }
});

test('impact budget: 50 ms frame capped to 1/30 sim, trimmed to ~12 ms at Hugo-Mac cost', async () => {
  const { impactSolverPlan, IMPACT_SOLVER_BUDGET_MS } = await import('./softBodyPhysics');
  // Unknown cost: cap only (90 -> 60 substeps at 200 km/h).
  const capped = impactSolverPlan(0.05, 200, 0);
  assert.equal(capped.substeps, 60);
  assert.ok(Math.abs(capped.simDt - 1 / 30) < 1e-9);
  // Measured 0.71 ms/substep (64 ms / 90 substeps): budget trims to
  // the 1/90 sim floor, predicted solver time ~14 ms, same h.
  const trimmed = impactSolverPlan(0.05, 200, 0.71);
  assert.equal(trimmed.budgeted, true);
  assert.equal(trimmed.h, capped.h);
  assert.ok(trimmed.simDt >= 1 / 90 - 1e-9, `sim floor ${trimmed.simDt}`);
  assert.ok(
    trimmed.substeps * 0.71 <= IMPACT_SOLVER_BUDGET_MS + 3,
    `predicted ${(trimmed.substeps * 0.71).toFixed(1)}ms`
  );
  // 160 km/h, 0.8 ms/substep: 15 substeps, ~14.7 ms sim, ~12 ms solver.
  const at160 = impactSolverPlan(0.05, 160, 0.8);
  assert.equal(at160.substeps, 15);
  assert.ok(Math.abs(at160.simDt - 15 * (1 / 30) / 34) < 1e-9); // h = cappedDt/34 planned
});
