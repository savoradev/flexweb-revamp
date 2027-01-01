import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  FOREST_SPEC,
  FOREST_TRACK,
  forestBarrierCoverage,
  forestGroundHeightAt,
  forestSpawnFor,
  forestSurfaceGripAt,
  queryForestRoad,
  sampleForestSplineAtS,
  testForestBarrierContact,
} from './forestLayout';
import {
  buildForestMap,
  buildForestTwigGeometry,
  decodeForestModelSegment,
  estimateForestBudget,
  type ForestTwigsJson,
} from './buildForest';
import { SoftBodyCarPhysics } from './softBodyPhysics';
import type { ProceduralTextureSet } from './textures';

// Forest Highway (2026-12-30): one source map, two playable variants
// (golden forward / mist reverse). Layout is pure and shared by mesh +
// physics, so its shape is pinned here like downhill.test.ts.

test('spec: closed loop in the playable scale band, sane curvature/grade', () => {
  assert.ok(FOREST_SPEC.totalLength > 2500 && FOREST_SPEC.totalLength < 4000,
    `loop ${FOREST_SPEC.totalLength} m`);
  assert.equal(FOREST_SPEC.roadHalfWidth, 4.9);
  assert.ok(FOREST_SPEC.worldHalfExtent >= 640);
  let maxCurv = 0;
  let maxSlope = 0;
  for (const sp of FOREST_TRACK.samples) {
    assert.ok(Number.isFinite(sp.x + sp.y + sp.z));
    assert.ok(Math.abs(sp.x) < FOREST_SPEC.worldHalfExtent);
    assert.ok(Math.abs(sp.z) < FOREST_SPEC.worldHalfExtent);
    maxCurv = Math.max(maxCurv, Math.abs(sp.curvature));
    maxSlope = Math.max(maxSlope, Math.abs(sp.slope));
  }
  assert.ok(1 / maxCurv > 42, `min radius ${1 / maxCurv} m`);
  assert.ok(maxSlope < 0.055, `max grade ${maxSlope}`);
  // Closure: sampling past the end wraps to the start.
  const a = sampleForestSplineAtS(0);
  const b = sampleForestSplineAtS(FOREST_SPEC.totalLength);
  assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 1e-6);
});

test('spawn: on the road, both variants opposite lanes/directions', () => {
  for (const variant of ['golden', 'mist'] as const) {
    const spawn = forestSpawnFor(variant);
    const q = queryForestRoad(spawn.x, spawn.z);
    assert.ok(Math.abs(q.lateral) < FOREST_SPEC.roadHalfWidth, `${variant} lateral ${q.lateral}`);
    assert.ok(Math.abs(forestGroundHeightAt(spawn.x, spawn.z) - spawn.y) < 0.05);
  }
  const g = forestSpawnFor('golden');
  const m = forestSpawnFor('mist');
  const yawDiff = Math.abs(Math.atan2(Math.sin(g.yaw - m.yaw), Math.cos(g.yaw - m.yaw)));
  assert.ok(Math.abs(yawDiff - Math.PI) < 0.01, 'reverse direction');
  assert.ok(queryForestRoad(g.x, g.z).lateral < 0, 'golden in right-hand lane');
  assert.ok(queryForestRoad(m.x, m.z).lateral > 0, 'mist in the other lane');
});

test('ground: finite everywhere, road corridor exact, apron continuous', () => {
  for (let x = -700; x <= 700; x += 23) {
    for (let z = -700; z <= 700; z += 23) {
      assert.ok(Number.isFinite(forestGroundHeightAt(x, z)), `(${x},${z})`);
    }
  }
  // On-road height follows the spline (monotone s -> smooth y steps).
  let prevY = sampleForestSplineAtS(0).y;
  for (let s = 4; s < FOREST_SPEC.totalLength; s += 4) {
    const sp = sampleForestSplineAtS(s);
    const y = forestGroundHeightAt(sp.x, sp.z);
    assert.ok(Math.abs(y - sp.y) < 0.02, `road y at s=${s}`);
    assert.ok(Math.abs(y - prevY) < 0.35, `no step at s=${s}: ${prevY} -> ${y}`);
    prevY = y;
  }
  // Crossing the corridor edge never jumps (apron blend).
  for (let s = 0; s < FOREST_SPEC.totalLength; s += 137) {
    const sp = sampleForestSplineAtS(s);
    let prev = forestGroundHeightAt(sp.x, sp.z);
    for (let lat = 2; lat <= 60; lat += 2) {
      const y = forestGroundHeightAt(sp.x + sp.lx * lat, sp.z + sp.lz * lat);
      assert.ok(Math.abs(y - prev) < 2.6, `cliff at s=${s} lat=${lat}: ${prev} -> ${y}`);
      prev = y;
    }
  }
});

test('grip: tarmac 1, shoulder/grass/hills progressively less', () => {
  const sp = sampleForestSplineAtS(300);
  const at = (lat: number) => forestSurfaceGripAt(sp.x + sp.lx * lat, sp.z + sp.lz * lat);
  assert.equal(at(0), 1);
  assert.equal(at(5.3), 0.92);
  assert.equal(at(12), 0.74);
  assert.equal(at(40), 0.62);
});

test('barriers: partial coverage, contact only where a rail exists', () => {
  const cov = forestBarrierCoverage();
  assert.ok(cov.left > 0.25 && cov.left < 0.85, `left coverage ${cov.left}`);
  assert.ok(cov.right > 0.25 && cov.right < 0.85, `right coverage ${cov.right}`);
  let contacts = 0;
  let open = 0;
  for (const sp of FOREST_TRACK.samples) {
    for (const side of [1, -1] as const) {
      const lat = side * (FOREST_SPEC.barrierOffset + 0.6);
      const x = sp.x + sp.lx * lat;
      const z = sp.z + sp.lz * lat;
      const contact = testForestBarrierContact(x, sp.y + 0.4, z);
      const hasRail = side > 0 ? sp.barrierLeft : sp.barrierRight;
      if (hasRail) {
        assert.ok(contact, `rail at s=${sp.s} side=${side} must contact`);
        // Normal points back toward the road centre.
        assert.ok(contact.normalX * sp.lx * side + contact.normalZ * sp.lz * side < -0.9);
        contacts++;
      } else {
        assert.equal(contact, null, `open stretch s=${sp.s} side=${side} must not contact`);
        open++;
      }
    }
    // Centre of the road never contacts; vaulting over never contacts.
    assert.equal(testForestBarrierContact(sp.x, sp.y + 0.4, sp.z), null);
    const lat = FOREST_SPEC.barrierOffset + 0.6;
    assert.equal(
      testForestBarrierContact(sp.x + sp.lx * lat, sp.y + FOREST_SPEC.barrierHeight + 2, sp.z + sp.lz * lat),
      null
    );
  }
  assert.ok(contacts > 300 && open > 300, `${contacts} contacts / ${open} open`);
});

test('physics wiring: forest mode spawn/reset/ground, other modes clear it', () => {
  const phys = new SoftBodyCarPhysics();
  phys.setForestMapMode(true, 'mist');
  assert.equal(phys.forestMapMode, true);
  phys.startFreeDrive();
  const spawn = forestSpawnFor('mist');
  assert.ok(Math.abs(phys.cabinCenterX - spawn.x) < 0.01);
  assert.ok(Math.abs(phys.cabinCenterZ - spawn.z) < 0.01);
  const yawErr = Math.atan2(
    Math.sin(phys.getTelemetry().worldYaw - spawn.yaw),
    Math.cos(phys.getTelemetry().worldYaw - spawn.yaw)
  );
  assert.ok(Math.abs(yawErr) < 0.05);
  assert.equal(phys.phase, 'driving');
  // Repair (reset) returns to the same spawn, not the grid origin.
  phys.reset();
  assert.ok(Math.abs(phys.cabinCenterX - spawn.x) < 0.01);
  phys.setForestMapMode(false);
  assert.equal(phys.forestMapMode, false);
  phys.setForestMapMode(true, 'golden');
  assert.equal(phys.forestVariant, 'golden');
});

test('decoder: synthetic segment round-trips positions/normals/uv/index', () => {
  // 3 verts, 1 tri. Layout: p f32x9, q i8x12, u f32x6, i u16x3.
  const bin = new ArrayBuffer(36 + 12 + 24 + 6 + 2);
  const f = new Float32Array(bin, 0, 9);
  f.set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const q = new Int8Array(bin, 36, 12);
  q.set([0, 127, 0, 0, 0, 127, 0, 0, 127, 0, 0, 0]);
  const u = new Float32Array(bin, 48, 6);
  u.set([0, 0, 1, 0, 0, 1]);
  new Uint16Array(bin, 72, 3).set([0, 1, 2]);
  const geo = decodeForestModelSegment(bin, { m: 'x', n: 3, t: 1, p: 0, q: 36, u: 48, i: 72, w: 2, c: 3 });
  assert.equal(geo.getAttribute('position').count, 3);
  assert.ok(Math.abs(geo.getAttribute('normal').getY(0) - 1) < 0.01);
  assert.equal(geo.getIndex()?.count, 3);
  assert.throws(() =>
    decodeForestModelSegment(bin, { m: 'x', n: 99, t: 1, p: 0, q: 36, u: 48, i: 72, w: 2, c: 3 })
  );
});

test('twig cards: sampled placements build finite merged geometry', () => {
  const twigs: ForestTwigsJson = {
    cards: {
      fir: [[
        { rect: [-0.5, -0.5, 1, 1], uv: [0, 0, 0.5, 0.5], g: [1, 1], z: [0, 0, 0, 0] },
        { rect: [-0.25, -0.5, 0.5, 1], uv: [0.5, 0, 0.5, 0.5], g: [1, 1], z: [0, 0, 0, 0] },
      ]],
    },
    trees: { fir_tree_01_a: { sp: 'fir', n: 4, off: 0, types: [0, 0, 0, 0] } },
  };
  const bin = new ArrayBuffer(4 * 32);
  const f = new Float32Array(bin);
  for (let i = 0; i < 4; i++) {
    f.set([i, 5, 0, 1, 0, 0, 0, 1], i * 8); // pos, scale 1, identity quat
  }
  const geo = buildForestTwigGeometry(bin, twigs, 'fir_tree_01_a', 2);
  assert.ok(geo);
  // 2 sampled placements x 2 sub-cards x 2 tris.
  assert.equal((geo.getIndex()?.count ?? 0) / 3, 8);
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) assert.ok(Number.isFinite(pos.getY(i)));
  assert.equal(buildForestTwigGeometry(bin, twigs, 'missing', 2), null);
});

test('budget: estimates stay in the playable band', () => {
  for (const software of [false, true]) {
    for (const assets of [false, true]) {
      const b = estimateForestBudget(software, assets);
      assert.ok(b.drawCalls + b.shadowDrawCalls < 520, JSON.stringify(b));
      // Duplicated source fir/pine everywhere (no procedural far pines):
      // total geometry before 160 m chunk frustum/fog culling.
      assert.ok(b.triangles < 1_900_000, JSON.stringify(b));
    }
  }
  assert.ok(estimateForestBudget(true, false).triangles < estimateForestBudget(false, false).triangles);
});

test('builder headless: both variants, object/triangle budget, rig contract', () => {
  const fakeTextures = {
    contactShadow: new THREE.Texture(),
    wheelShadow: new THREE.Texture(),
  } as unknown as ProceduralTextureSet;
  const theme = {
    id: 'daylight', label: 'Day', isLightUI: true,
    bgHex: '#7da8dc', fogHex: '#e8eef2', floorHex: '#ffffff',
    floorRoughness: 0.9, floorMetalness: 0, keyColor: '#ffeed2',
    keyIntensity: 2.55, hemiSky: '#8bb8ef', hemiGround: '#302c28',
    hemiIntensity: 0.46, rimColor: '#d2e5ff', rimIntensity: 0.2,
    fillColor: '#b8cde6', fillIntensity: 0, exposure: 0.94, envIntensity: 1.72,
  } as const;
  for (const variant of ['golden', 'mist'] as const) {
    const scene = new THREE.Scene();
    const rig = buildForestMap(scene, fakeTextures, false, 4, new THREE.Texture(), variant);
    let meshes = 0;
    let triangles = 0;
    rig.group.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      // Hugo 2026-12-31: low-poly procedural pines never visible;
      // only duplicated source fir/pine trees may show.
      if (/LowPoly/.test(obj.name)) {
        assert.equal(obj.visible, false, `${variant} ${obj.name} hidden`);
      }
      meshes++;
      const geo = obj.geometry as THREE.BufferGeometry;
      const index = geo.getIndex();
      const tris = (index ? index.count : geo.getAttribute('position').count) / 3;
      const instances = obj instanceof THREE.InstancedMesh ? obj.count : 1;
      triangles += tris * instances;
    });
    assert.ok(meshes < 520, `${variant} ${meshes} meshes`);
    assert.ok(triangles < 1_150_000, `${variant} ${Math.round(triangles)} tris`);
    assert.ok(triangles > 150_000, `${variant} suspiciously empty: ${Math.round(triangles)}`);

    const fakeRenderer = { toneMappingExposure: 1 } as unknown as THREE.WebGLRenderer;
    rig.applyTheme(theme, scene, fakeRenderer);
    // Contained exposure: below the Grid theme value (source recipe).
    assert.ok(fakeRenderer.toneMappingExposure < theme.exposure,
      `${variant} exposure ${fakeRenderer.toneMappingExposure}`);
    assert.ok((rig.environmentIntensityBase?.(theme) ?? 0) > 0.8);
    rig.setWeather?.('rain');
    rig.updateSky(0.5);
    rig.setWeather?.('snow');
    rig.setSnowAmount?.(0.7);
    rig.updateSky(3);
    rig.setWeather?.('clear');
    rig.updateSky(3);
    assert.equal(rig.atmosphereActive?.(), false);
    const spawn = forestSpawnFor(variant);
    rig.updateCarShadow(spawn.x, spawn.z, 1, 0, spawn.yaw);
    rig.updateCarWheelShadows?.([
      { x: -0.8, z: 1.4, yaw: 0, radius: 0.34, grounded: true },
      { x: 0.8, z: 1.4, yaw: 0, radius: 0.34, grounded: true },
      { x: -0.8, z: -1.4, yaw: 0, radius: 0.34, grounded: false },
      { x: 0.8, z: -1.4, yaw: 0, radius: 0.34, grounded: true },
    ]);
    rig.updateSecondCarShadow(true, spawn.x, spawn.z, 1, 0, 0);
    rig.updateExtraVehicleShadow(0, true, spawn.x, spawn.z, 1, 0.5, 0);
    rig.setShadowQuality(true, 1024);
    rig.dispose();
    assert.equal(scene.children.includes(rig.group), false);
  }
});
