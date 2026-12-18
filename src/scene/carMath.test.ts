import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BMW_DIMS,
  CAMERA_PRESETS,
  DEFAULT_SHOWROOM_STATE,
  GRID_MAP_SPEC,
  PAINT_FINISHES,
  STUDIO_THEMES,
  getPaintFinish,
  getCameraPreset,
  getStudioTheme,
} from './carConfig';
import { dampValue } from './carMath';
import {
  BODY_PROFILE_COUNT,
  GREENHOUSE_PROFILE_COUNT,
  GREENHOUSE_STATIONS,
  LOWER_BODY_STATIONS,
  buildGreenhouseLoftMeshes,
  buildLowerBodyLoftMeshes,
  evalBodyLoftNormal,
  evalBodyLoftPoint,
  evalGreenhouseNormal,
  evalGreenhousePoint,
  hofmeisterKinkZ,
  wheelArchSignedDist,
} from './carLoft';

test('Lofted body & greenhouse station architecture meets G82 spec and density requirements', () => {
  assert.ok(LOWER_BODY_STATIONS.length >= 16, `Expected >= 16 body stations, got ${LOWER_BODY_STATIONS.length}`);
  assert.ok(BODY_PROFILE_COUNT >= 10, `Expected >= 10 body profile points, got ${BODY_PROFILE_COUNT}`);
  for (const st of LOWER_BODY_STATIONS) {
    assert.equal(st.pts.length, BODY_PROFILE_COUNT);
    assert.equal(st.pts[st.pts.length - 1].w, 0, 'Top centerline point must have w = 0');
  }

  assert.ok(GREENHOUSE_STATIONS.length >= 10, `Expected >= 10 greenhouse stations, got ${GREENHOUSE_STATIONS.length}`);
  assert.ok(GREENHOUSE_PROFILE_COUNT >= 10, `Expected >= 10 greenhouse profile points, got ${GREENHOUSE_PROFILE_COUNT}`);

  // Exact real-world BMW M4 G82 dimensions
  assert.ok(Math.abs(BMW_DIMS.length - 4.794) < 1e-4);
  assert.ok(Math.abs(BMW_DIMS.width - 1.887) < 1e-4);
  assert.ok(Math.abs(BMW_DIMS.height - 1.393) < 1e-4);
  assert.ok(Math.abs(BMW_DIMS.frontAxleZ - BMW_DIMS.rearAxleZ - 2.857) < 1e-4);
  assert.ok(Math.abs(BMW_DIMS.groundClearance - 0.12) < 1e-4);
});

test('Lofted G82 silhouette hits exact real-world length, width, roof height, and key profile heights', () => {
  const bodyLoft = buildLowerBodyLoftMeshes(160, 48);
  const ghLoft = buildGreenhouseLoftMeshes(88, 40);

  assert.ok(bodyLoft.zSamplesCount >= 120, 'Lower body loft must have >= 120 length segments');
  assert.ok(bodyLoft.sSamplesCount >= 40, 'Lower body loft must have >= 40 profile segments');

  let minZ = Infinity;
  let maxZ = -Infinity;
  let maxAbsX = 0;
  let minY = Infinity;
  let maxBodyY = -Infinity;

  const allBodyMeshes = [bodyLoft.mainBody, bodyLoft.leftDoor, bodyLoft.rightDoor];
  for (const mesh of allBodyMeshes) {
    assert.ok(mesh.triangleCount > 0);
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const x = mesh.positions[i];
      const y = mesh.positions[i + 1];
      const z = mesh.positions[i + 2];
      assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z));
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
      maxAbsX = Math.max(maxAbsX, Math.abs(x));
      minY = Math.min(minY, y);
      maxBodyY = Math.max(maxBodyY, y);
    }
    for (let i = 0; i < mesh.normals.length; i++) {
      assert.ok(Number.isFinite(mesh.normals[i]));
    }
  }

  let maxRoofY = -Infinity;
  const allGhMeshes = [
    ghLoft.paintedPillarsAndRails,
    ghLoft.carbonRoofPanel,
    ghLoft.windshieldGlass,
    ghLoft.rearAndQuarterGlass,
    ghLoft.leftDoorGlass,
    ghLoft.rightDoorGlass,
  ];
  for (const mesh of allGhMeshes) {
    assert.ok(mesh.triangleCount > 0, 'Every greenhouse zone (pillars, carbon roof, glasses) must have geometry');
    for (let i = 0; i < mesh.positions.length; i += 3) {
      assert.ok(Number.isFinite(mesh.positions[i]));
      assert.ok(Number.isFinite(mesh.positions[i + 1]));
      assert.ok(Number.isFinite(mesh.positions[i + 2]));
      maxRoofY = Math.max(maxRoofY, mesh.positions[i + 1]);
    }
  }

  const totalLength = maxZ - minZ;
  const totalWidth = maxAbsX * 2;
  assert.ok(Math.abs(totalLength - 4.794) < 0.015, `Total length should be ~4.794m, got ${totalLength.toFixed(4)}m`);
  assert.ok(Math.abs(totalWidth - 1.887) < 0.012, `Max width should be ~1.887m, got ${totalWidth.toFixed(4)}m`);
  assert.ok(Math.abs(maxRoofY - 1.393) < 0.012, `Roof peak should be ~1.393m, got ${maxRoofY.toFixed(4)}m`);
  assert.ok(minY >= 0.115 && minY <= 0.135, `Ground clearance should be ~0.12m, got ${minY.toFixed(4)}m`);

  // Check key G82 heights: sleek low nose top ~0.70, hood cowl ~0.97, beltline ~1.01, decklid ~1.08
  const noseTop = evalBodyLoftPoint(2.375, 1.0, 1);
  assert.ok(noseTop.y >= 0.67 && noseTop.y <= 0.74, `Nose top should be ~0.70m, got ${noseTop.y.toFixed(3)}`);
  const hoodCowl = evalBodyLoftPoint(0.56, 1.0, 1);
  assert.ok(hoodCowl.y >= 0.94 && hoodCowl.y <= 1.00, `Hood cowl should be ~0.97m, got ${hoodCowl.y.toFixed(3)}`);
  const doorBelt = evalBodyLoftPoint(0.02, 9 / 13, 1);
  assert.ok(doorBelt.y >= 0.98 && doorBelt.y <= 1.04, `Door beltline should be ~1.01m, got ${doorBelt.y.toFixed(3)}`);
  const deckTail = evalBodyLoftPoint(-2.356, 1.0, 1);
  assert.ok(deckTail.y >= 1.05 && deckTail.y <= 1.10, `Decklid ducktail should be ~1.08m, got ${deckTail.y.toFixed(3)}`);
  assert.ok(maxBodyY >= 1.06 && maxBodyY <= 1.11);
});

test('Sculpted automotive surfaces: concave lower door, muscular rear haunch flare, S-curve rear, and Hofmeister kink', () => {
  // 1. Concave lower door scallop (mid-door lower channel is pulled inward vs rocker & mid-shoulder)
  const rockerW = evalBodyLoftPoint(0.02, 2 / 13, 1).x;
  const concaveLowerW = evalBodyLoftPoint(0.02, 3 / 13, 1).x;
  const upperCharW = evalBodyLoftPoint(0.02, 7 / 13, 1).x;
  assert.ok(
    rockerW - concaveLowerW > 0.045,
    `Lower door must have deep concave undercut vs rocker, got ${((rockerW - concaveLowerW) * 1000).toFixed(1)}mm`
  );
  assert.ok(
    upperCharW - concaveLowerW > 0.045,
    `Character line must swell cleanly over concave lower door`
  );

  // 2. Muscular rear haunch flares dramatically wider than mid-door waist
  const doorWaistW = evalBodyLoftPoint(0.02, 5 / 13, 1).x;
  const rearHaunchW = evalBodyLoftPoint(BMW_DIMS.rearAxleZ, 5 / 13, 1).x;
  assert.ok(
    rearHaunchW - doorWaistW > 0.075,
    `Rear haunch must swell powerfully beyond door waist, diff=${((rearHaunchW - doorWaistW) * 1000).toFixed(1)}mm`
  );

  // 3. Dramatic coupe tumblehome: roof rail significantly narrower than rear haunch
  const roofEdgeW = evalGreenhousePoint(-0.64, 5 / 9, 1).x;
  assert.ok(
    rearHaunchW - roofEdgeW > 0.34,
    `Greenhouse must have real coupe tumblehome, diff=${(rearHaunchW - roofEdgeW).toFixed(3)}m`
  );

  // 4. Sculpted curved rear S-profile (ducktail -> recessed upper cove -> protruding bumper shelf -> diffuser undercut)
  const rearDuck = evalBodyLoftPoint(-2.367, 11 / 13, 1);
  const rearCove = evalBodyLoftPoint(-2.367, 7 / 13, 1);
  const rearShelf = evalBodyLoftPoint(-2.367, 3 / 13, 1);
  const rearUnder = evalBodyLoftPoint(-2.367, 0 / 13, 1);
  assert.ok(rearCove.z > rearDuck.z + 0.035, 'Rear must have sculpted concave cove under ducktail');
  assert.ok(rearShelf.z < rearCove.z - 0.045, 'Rear lower bumper shelf must step rearward beneath cove');
  assert.ok(rearUnder.z > rearShelf.z + 0.10, 'Rear diffuser must tuck cleanly underneath');

  // 5. Hofmeister kink hooks crisply forward in lower third of C-pillar
  const zBot = hofmeisterKinkZ(0.0);
  const zKink = hofmeisterKinkZ(0.556 * 0.24);
  assert.ok(zKink > zBot + 0.08, 'Rear quarter window must exhibit real BMW Hofmeister kink hook');
});

test('100% bilateral numeric x-symmetry and flush wheels inside circular trimmed arches', () => {
  for (let z = -2.35; z <= 2.35; z += 0.47) {
    for (let s = 0.05; s <= 0.95; s += 0.3) {
      const l = evalBodyLoftPoint(z, s, 1);
      const r = evalBodyLoftPoint(z, s, -1);
      assert.ok(Math.abs(l.x + r.x) < 1e-9);
      assert.ok(Math.abs(l.y - r.y) < 1e-9);
      assert.ok(Math.abs(l.z - r.z) < 1e-9);

      const nl = evalBodyLoftNormal(z, s, 1);
      const nr = evalBodyLoftNormal(z, s, -1);
      assert.ok(Math.abs(nl.x + nr.x) < 1e-6);
      assert.ok(Math.abs(nl.y - nr.y) < 1e-6);
      assert.ok(Math.abs(nl.z - nr.z) < 1e-6);
    }
  }

  for (let z = -1.70; z <= 0.55; z += 0.45) {
    for (let s = 0.1; s <= 0.9; s += 0.4) {
      const gl = evalGreenhousePoint(z, s, 1);
      const gr = evalGreenhousePoint(z, s, -1);
      assert.ok(Math.abs(gl.x + gr.x) < 1e-9);
      assert.ok(Math.abs(gl.y - gr.y) < 1e-9);
      assert.ok(Math.abs(gl.z - gr.z) < 1e-9);

      const gnl = evalGreenhouseNormal(z, s, 1);
      const gnr = evalGreenhouseNormal(z, s, -1);
      assert.ok(Math.abs(gnl.x + gnr.x) < 1e-6);
    }
  }

  // Flush tires inside real trimmed circular wheel arches
  const frontTireOuter = BMW_DIMS.frontTrackHalf + BMW_DIMS.frontTireWidth / 2;
  const frontFenderW = evalBodyLoftPoint(BMW_DIMS.frontAxleZ, 5 / 13, 1).x;
  assert.ok(
    frontFenderW - frontTireOuter >= 0 && frontFenderW - frontTireOuter <= 0.018,
    `Front tire must be flush inside fender, diff=${((frontFenderW - frontTireOuter) * 1000).toFixed(1)}mm`
  );

  const rearTireOuter = BMW_DIMS.rearTrackHalf + BMW_DIMS.rearTireWidth / 2;
  const rearFenderW = evalBodyLoftPoint(BMW_DIMS.rearAxleZ, 5 / 13, 1).x;
  assert.ok(
    rearFenderW - rearTireOuter >= 0 && rearFenderW - rearTireOuter <= 0.018,
    `Rear tire must be flush inside haunch, diff=${((rearFenderW - rearTireOuter) * 1000).toFixed(1)}mm`
  );

  // Wheel arch signed distance clears tire cleanly
  assert.ok(
    wheelArchSignedDist(
      { x: 0.9, y: BMW_DIMS.frontWheelRadius, z: BMW_DIMS.frontAxleZ },
      BMW_DIMS.frontAxleZ,
      BMW_DIMS.frontWheelRadius,
      BMW_DIMS.frontArchRadius
    ) < 0
  );

  // Rear camera & config helpers
  const rearCam = getCameraPreset('rear');
  assert.equal(rearCam.position[0], 0);
  assert.equal(rearCam.target[0], 0);
  assert.equal(getPaintFinish('isle-of-man').code, 'G01');
  assert.equal(getStudioTheme('daylight').isLightUI, true);
  assert.equal(CAMERA_PRESETS.length, 12);
  assert.ok(PAINT_FINISHES.length >= 6);
  assert.ok(STUDIO_THEMES.length >= 3);
  const d = dampValue(0, 1, 6, 0.1);
  assert.ok(d > 0 && d < 1);
});

test('Grid Map proving ground places the impact wall exactly 100m in front of the BMW nose', () => {
  const clearDistance = GRID_MAP_SPEC.wallFrontZ - BMW_DIMS.halfLength;
  assert.ok(
    Math.abs(clearDistance - 100) < 1e-6,
    `Expected exact 100m nose-to-wall distance, got ${clearDistance.toFixed(4)}m`
  );
  assert.ok(GRID_MAP_SPEC.floorSize >= 400, 'Grid map floor must extend well past the 100m wall');
  assert.ok(GRID_MAP_SPEC.wallWidth >= 10 && GRID_MAP_SPEC.wallHeight >= 5);

  assert.equal(DEFAULT_SHOWROOM_STATE.camera, 'chase');
  const startCam = getCameraPreset(DEFAULT_SHOWROOM_STATE.camera);
  assert.ok(
    startCam.target[2] > startCam.position[2],
    'Default BeamNG Chase camera must look forward (+Z) from behind the car toward the 100m wall'
  );
  const overviewCam = getCameraPreset('overview');
  assert.ok(overviewCam.target[2] > 30 && overviewCam.position[1] > 10);
});
