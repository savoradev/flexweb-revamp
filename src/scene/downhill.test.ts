import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  DOWNHILL_SPEC,
  buildDownhillMap,
  downhillGradientAt,
  downhillRoadCenterX,
  downhillSectionAt,
  downhillSurfaceGripAt,
  estimateDownhillBudget,
  groundHeightAt,
} from './buildDownhill';
import type { ProceduralTextureSet } from './textures';

// Hugo 2026-12-28: downhill cliff map — several sections side by side,
// several descent types. groundHeightAt is the single source of truth
// for terrain mesh + physics, so its shape is pinned here: summit
// plateau, monotone descent per section, gullies between chutes,
// flat runout, strict draw/triangle budget for 30 FPS.

const { sections, topY, bottomY, descentStartZ, descentEndZ } = DOWNHILL_SPEC;

test('spec: eight distinct descent types side by side, no overlap (giant)', () => {
  assert.equal(sections.length, 8);
  assert.deepEqual(
    sections.map((s) => s.type),
    ['smooth', 'cascade', 'switchbacks', 'vertical', 'rocky', 'halfpipe', 'ice', 'launch']
  );
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i];
    assert.ok(s.width >= 40, `${s.id} wide enough for a car`);
    assert.ok(Math.abs(s.maxX - s.minX - s.width) < 1e-9);
    assert.ok(Math.abs((s.minX + s.maxX) / 2 - s.centerX) < 1e-9);
    assert.ok(s.name.length > 3);
    if (i > 0) {
      const prev = sections[i - 1];
      assert.ok(s.minX > prev.maxX, `${s.id} does not overlap ${prev.id}`);
      assert.ok(
        Math.abs(s.minX - prev.maxX - DOWNHILL_SPEC.gapWidth) < 1e-9,
        'uniform rock gully between sections'
      );
    }
  }
  assert.equal(DOWNHILL_SPEC.height, 420);
  assert.equal(DOWNHILL_SPEC.length, 950);
  assert.ok(DOWNHILL_SPEC.totalWidth > 480, 'giant face width');
  assert.ok(Math.abs(DOWNHILL_SPEC.totalWidth - (sections[7].maxX - sections[0].minX)) < 1e-9);
});

test('spawn: summit plateau, flat across every gate', () => {
  const spawn = DOWNHILL_SPEC.spawn;
  assert.equal(spawn.y, topY);
  assert.equal(spawn.yaw, 0);
  assert.ok(spawn.z < descentStartZ);
  assert.equal(groundHeightAt(spawn.x, spawn.z), topY);
  for (const s of sections) {
    assert.equal(groundHeightAt(s.spawn.x, s.spawn.z), topY, `${s.id} gate spawn flat`);
    assert.equal(groundHeightAt(s.centerX, -30), topY, `${s.id} plateau flat`);
  }
  // Plateau spans the gullies too: player can drive sideways to a gate.
  assert.equal(groundHeightAt(-200, -60), topY);
  assert.equal(groundHeightAt(0, -60), topY);
});

test('groundHeightAt: top at descent start, bottom at runout, flat after', () => {
  for (const s of sections) {
    assert.equal(groundHeightAt(s.centerX, descentStartZ), topY, s.id);
    assert.equal(groundHeightAt(s.centerX, descentEndZ), bottomY, s.id);
    assert.equal(groundHeightAt(s.centerX, descentEndZ + 60), bottomY, `${s.id} runout`);
  }
  assert.equal(groundHeightAt(0, 1300), bottomY);
  assert.equal(groundHeightAt(-400, 1300), bottomY, 'valley floor');
});

test('groundHeightAt: monotone non-increasing downhill per section', () => {
  for (const s of sections) {
    // Centre line, road centre line (switchbacks), and off-centre lines.
    // Switchbacks: a fixed off-centre line crosses the hillside walls
    // beside the S-bend road, so only centre/road lines are monotone
    // there (by design — the walls are what you must not climb).
    const lines: Array<(z: number) => number> = [
      () => s.centerX,
      (z) => downhillRoadCenterX(s, z),
      ...(s.type === 'switchbacks'
        ? []
        : [() => s.centerX - s.width / 4, () => s.centerX + s.width / 4]),
    ];
    for (const lineX of lines) {
      let prev = groundHeightAt(lineX(descentStartZ), descentStartZ);
      for (let z = descentStartZ + 2; z <= descentEndZ; z += 2) {
        const y = groundHeightAt(lineX(z), z);
        assert.ok(
          y <= prev + 1e-9,
          `${s.id} rises at z=${z}: ${prev} -> ${y}`
        );
        prev = y;
      }
    }
  }
});

test('section character: cascade terraces, vertical drop, launch lip', () => {
  const byId = Object.fromEntries(sections.map((s) => [s.id, s]));
  // Cascade: flat terrace then a real drop, repeated.
  const casc = byId.cascade;
  const terraceFlat =
    groundHeightAt(casc.centerX, 20) - groundHeightAt(casc.centerX, 45);
  assert.ok(Math.abs(terraceFlat) < 0.05, 'first terrace is flat');
  const cascadeDrop =
    groundHeightAt(casc.centerX, 60) - groundHeightAt(casc.centerX, 105);
  assert.ok(cascadeDrop > 35, `giant terrace edge drops hard (${cascadeDrop} m)`);
  // Vertical: most of the cliff gone by 45% of the length.
  const vert = byId.vertical;
  assert.ok(groundHeightAt(vert.centerX, 0.45 * descentEndZ) < topY * 0.22);
  // Launch: lip flattens, then the ground falls away (big air).
  const launch = byId.launch;
  const lipSlope =
    (groundHeightAt(launch.centerX, 540) - groundHeightAt(launch.centerX, 595)) / 55;
  const cliffSlope =
    (groundHeightAt(launch.centerX, 610) - groundHeightAt(launch.centerX, 680)) / 70;
  assert.ok(lipSlope < 0.45, `lip is a ramp, not a wall (${lipSlope})`);
  assert.ok(cliffSlope > 1.2, `ground falls away after lip (${cliffSlope})`);
  // Smooth: steepest around mid-descent, gentle at both ends.
  const smooth = byId.smooth;
  const midSlope =
    (groundHeightAt(smooth.centerX, 440) - groundHeightAt(smooth.centerX, 510)) / 70;
  const entrySlope =
    (groundHeightAt(smooth.centerX, 0) - groundHeightAt(smooth.centerX, 70)) / 70;
  assert.ok(midSlope > 0.6, `smooth mid slope steep (${midSlope})`);
  assert.ok(entrySlope < midSlope * 0.5, 'smooth entry is gentle');
  // Switchbacks: road centre meanders, walls rise beside the road.
  const sw = byId.switchbacks;
  assert.ok(Math.abs(downhillRoadCenterX(sw, 47) - sw.centerX) > 8);
  assert.ok(Math.abs(downhillRoadCenterX(sw, 142) - sw.centerX) > 8);
  const roadY = groundHeightAt(downhillRoadCenterX(sw, 475), 475);
  const wallY = groundHeightAt(sw.minX + 0.5, 475);
  assert.ok(wallY > roadY + 6, `switchback wall above road (${wallY} vs ${roadY})`);
  // Half-pipe: lips well above the floor mid-descent.
  const hp = byId.halfpipe;
  const hpFloor = groundHeightAt(hp.centerX, 475);
  const hpLip = groundHeightAt(hp.maxX - 1, 475);
  assert.ok(hpLip > hpFloor + 8, `halfpipe lip above floor (${hpLip} vs ${hpFloor})`);
  // Ice: grip factor only on the ice chute.
  const ice = byId.ice;
  assert.equal(downhillSurfaceGripAt(ice.centerX, 475), 0.32);
  assert.equal(downhillSurfaceGripAt(byId.smooth.centerX, 475), 1);
  assert.equal(downhillSurfaceGripAt(ice.centerX, -30), 1, 'plateau not icy');
});

test('outside sections: gullies and flanks fall away (falaise/void)', () => {
  for (let i = 0; i < sections.length - 1; i++) {
    const gapCenterX = (sections[i].maxX + sections[i + 1].minX) / 2;
    assert.equal(downhillSectionAt(gapCenterX, 475), null);
    const gullyY = groundHeightAt(gapCenterX, 475);
    const leftY = groundHeightAt(sections[i].centerX, 475);
    const rightY = groundHeightAt(sections[i + 1].centerX, 475);
    // Below the blended edge height and well below the higher chute.
    // (Next to CHUTE VERTICALE the gully is a rock face ABOVE that
    // chute — a containing wall, which is the point.)
    assert.ok(
      gullyY < (leftY + rightY) / 2 - 12 && gullyY < Math.max(leftY, rightY) - 12,
      `gully ${i} carved below chutes (${gullyY} vs ${leftY}/${rightY})`
    );
  }
  // Outer flanks reach the valley floor; behind the summit falls too.
  assert.equal(groundHeightAt(DOWNHILL_SPEC.minX - 420, 475), bottomY);
  assert.equal(groundHeightAt(DOWNHILL_SPEC.maxX + 420, 475), bottomY);
  assert.ok(groundHeightAt(0, DOWNHILL_SPEC.plateauMinZ - 200) < topY - 120);
  assert.ok(groundHeightAt(DOWNHILL_SPEC.minX - 60, 475) < groundHeightAt(sections[0].centerX, 475));
  // Never below valley floor, never NaN on a coarse world sweep.
  for (let x = -700; x <= 700; x += 17) {
    for (let z = -500; z <= 1500; z += 17) {
      const y = groundHeightAt(x, z);
      assert.ok(Number.isFinite(y) && y >= bottomY, `(${x},${z}) -> ${y}`);
    }
  }
});

test('gradient points downhill on the fall line', () => {
  for (const s of sections) {
    // dh/dz never positive on the fall line (cascade terraces are
    // legitimately flat) and strongly negative somewhere mid-descent.
    let steepest = 0;
    for (let z = 150; z <= 800; z += 15) {
      const g = downhillGradientAt(s.centerX, z);
      assert.ok(g.z <= 1e-9, `${s.id} dh/dz positive at z=${z} (${g.z})`);
      steepest = Math.min(steepest, g.z);
    }
    assert.ok(steepest < -0.25, `${s.id} has a real descent slope (${steepest})`);
  }
  const flat = downhillGradientAt(DOWNHILL_SPEC.spawn.x, DOWNHILL_SPEC.spawn.z);
  assert.ok(Math.abs(flat.x) < 1e-9 && Math.abs(flat.z) < 1e-9, 'plateau gradient zero');
});

test('budget: estimated draws/tris under 300 / 450k (giant map, chunked)', () => {
  for (const software of [false, true]) {
    const b = estimateDownhillBudget(software);
    assert.ok(b.drawCalls + b.shadowDrawCalls < 300, JSON.stringify(b));
    assert.ok(b.triangles < 450_000, JSON.stringify(b));
  }
  assert.ok(estimateDownhillBudget(true).triangles < estimateDownhillBudget(false).triangles);
});

test('builder headless: real object count and triangles within budget', () => {
  const scene = new THREE.Scene();
  const fakeTextures = {
    contactShadow: new THREE.Texture(),
    wheelShadow: new THREE.Texture(),
  } as unknown as ProceduralTextureSet;
  const rig = buildDownhillMap(scene, fakeTextures, false, 4, new THREE.Texture());

  let meshes = 0;
  let shadowCasters = 0;
  let triangles = 0;
  let shadowTriangles = 0;
  rig.group.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    meshes++;
    const geo = obj.geometry as THREE.BufferGeometry;
    const index = geo.getIndex();
    const tris = (index ? index.count : geo.getAttribute('position').count) / 3;
    const instances = obj instanceof THREE.InstancedMesh ? obj.count : 1;
    triangles += tris * instances;
    if (obj.castShadow) {
      shadowCasters++;
      shadowTriangles += tris * instances;
    }
  });
  assert.ok(meshes < 260, `${meshes} meshes`);
  assert.ok(meshes + shadowCasters < 340, `${meshes}+${shadowCasters} draws incl. shadow`);
  assert.ok(triangles < 450_000, `${Math.round(triangles)} tris`);
  assert.ok(shadowTriangles < 450_000, `${Math.round(shadowTriangles)} shadow tris`);
  // Estimate and reality agree to within the misc allowance.
  const est = estimateDownhillBudget(false);
  assert.ok(Math.abs(est.drawCalls - meshes) <= 2, `est ${est.drawCalls} vs real ${meshes}`);
  assert.ok(Math.abs(est.triangles - triangles) < 20_000, `est ${est.triangles} vs real ${Math.round(triangles)}`);

  // Rig contract smoke: theme/weather/shadow updates never throw.
  const theme = {
    id: 'daylight', label: 'Day', isLightUI: true,
    bgHex: '#7da8dc', fogHex: '#e8eef2', floorHex: '#ffffff',
    floorRoughness: 0.9, floorMetalness: 0, keyColor: '#ffeed2',
    keyIntensity: 2.55, hemiSky: '#8bb8ef', hemiGround: '#302c28',
    hemiIntensity: 0.46, rimColor: '#d2e5ff', rimIntensity: 0.2,
    fillColor: '#b8cde6', fillIntensity: 0, exposure: 0.94, envIntensity: 1.72,
  } as const;
  const fakeRenderer = { toneMappingExposure: 1 } as unknown as THREE.WebGLRenderer;
  rig.applyTheme(theme, scene, fakeRenderer);
  rig.setWeather?.('rain');
  rig.updateSky(0.5);
  rig.setWeather?.('snow');
  rig.setSnowAmount?.(0.7);
  rig.updateSky(3);
  rig.setWeather?.('clear');
  rig.updateSky(3);
  assert.equal(rig.atmosphereActive?.(), false);
  assert.ok((rig.environmentIntensityBase?.(theme) ?? 0) > 0);
  rig.updateCarShadow(DOWNHILL_SPEC.spawn.x, DOWNHILL_SPEC.spawn.z, 1, 0, 0);
  rig.updateCarShadow(sections[3].centerX, 475, 0.9, 0.4, 0.2);
  rig.updateCarWheelShadows?.([
    { x: -0.8, z: 1.4, yaw: 0, radius: 0.34, grounded: true },
    { x: 0.8, z: 1.4, yaw: 0, radius: 0.34, grounded: true },
    { x: -0.8, z: -1.4, yaw: 0, radius: 0.34, grounded: false },
    { x: 0.8, z: -1.4, yaw: 0, radius: 0.34, grounded: true },
  ]);
  rig.updateSecondCarShadow(true, sections[0].centerX, 200, 1, 0, 0);
  rig.updateExtraVehicleShadow(0, true, sections[7].centerX, 700, 1, 0.5, 0);
  rig.setShadowQuality(true, 1024);
  rig.dispose();
  assert.equal(scene.children.includes(rig.group), false);
});
