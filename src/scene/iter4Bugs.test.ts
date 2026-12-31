import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { buildMuscleDemonDetail } from './muscleDemonDetail';

// Iter4 Mac-playtest bugs: (1) Demon trunk spare invisible / flat black
// bottom, (2) controls list said "T : ralenti" while T opens the trunk
// (and the slow-mo branch was unreachable dead code), (3) Lago Day
// still read as shaded dusk despite exposure 1.22 / key 3.6 / hemi 1.45.
// Iter5: both visual bugs persisted. Trunk: geometry/occlusion were
// fine (jack from the same builder drew, no model triangle covers the
// tub) — the tyre/rim shaded to a flat dark disc. Lago: solid
// canopies overhung the spawn corridor asphalt, so the road ahead
// sat in canopy shadow under a pale horizon slot at any sun height.

const read = (name: string) =>
  readFileSync(new URL(name, import.meta.url), 'utf8');

test('Demon trunk: spare + jack really sit in the tub, lit readably', () => {
  const detail = buildMuscleDemonDetail(
    [],
    [],
    [],
    new THREE.Vector3(0.85, 0.72, 0.76),
    new THREE.Vector3(-0.85, 0.72, 0.76)
  );
  const trunk = detail.entries.filter((e) => e.mesh.name.startsWith('mus_trunk'));
  assert.ok(trunk.length >= 6, `trunk meshes ${trunk.length}`);

  const spare = trunk.filter((e) => e.mesh.name.startsWith('mus_trunk_spare'));
  assert.ok(spare.length >= 4, 'spare merged per material');
  const box = new THREE.Box3();
  for (const e of spare) {
    e.mesh.geometry.computeBoundingBox();
    box.union(e.mesh.geometry.boundingBox!);
  }
  // Iter5 stack (tyre crown + straps + wing nut) tops out ~0.855,
  // still under the lid liner (min y 0.904).
  assert.ok(box.max.y > 0.8 && box.max.y < 0.89, `spare top y ${box.max.y}`);
  assert.ok(box.min.y >= 0.47, `spare sits on the tub floor, min y ${box.min.y}`);
  // Spare (x ~0.18) and jack (x ~-0.4) both inside the tub walls.
  assert.ok(box.min.x < -0.55 && box.max.x > 0.5, `spare+jack span x ${box.min.x}..${box.max.x}`);
  assert.ok(box.min.z > -2.36 && box.max.z < -1.6, `inside tub z ${box.min.z}..${box.max.z}`);

  // Tyre alone (spareTire material): a real wheel footprint, proud of
  // the floor (top 0.50) by ~29 cm, centred inside the tub.
  const tyre = spare.filter(
    (e) => (e.mesh.material as THREE.MeshStandardMaterial).color.getHexString() === '4d545e'
  );
  assert.equal(tyre.length, 1, 'one merged spareTire mesh');
  const tyreBox = new THREE.Box3().setFromObject(tyre[0].mesh);
  const tyreSize = tyreBox.getSize(new THREE.Vector3());
  assert.ok(tyreSize.x > 0.62 && tyreSize.z > 0.62, `tyre diameter ${tyreSize.x}x${tyreSize.z}`);
  assert.ok(tyreBox.max.y > 0.76, `tyre crown y ${tyreBox.max.y} (floor top 0.50)`);
  assert.ok(tyreBox.min.x > -0.605 && tyreBox.max.x < 0.605, 'tyre inside side walls');
  assert.ok(tyreBox.min.z > -2.335 && tyreBox.max.z < -1.565, 'tyre inside bulkheads');
  // Rim material must take diffuse light (iter4 metallic disc shaded
  // black in the tub): low metalness + emissive lift + DoubleSide.
  const rim = spare.filter(
    (e) => (e.mesh.material as THREE.MeshStandardMaterial).color.getHexString() === 'dde3ea'
  );
  assert.equal(rim.length, 1, 'one merged spareRim mesh');
  const rimMat = rim[0].mesh.material as THREE.MeshStandardMaterial;
  assert.ok(rimMat.metalness < 0.7, `rim metalness ${rimMat.metalness}`);
  assert.ok(rimMat.emissiveIntensity > 0.3, 'rim emissive lift');
  assert.equal(rimMat.side, THREE.DoubleSide, 'rim double-sided');
  assert.equal(
    (tyre[0].mesh.material as THREE.MeshStandardMaterial).side,
    THREE.DoubleSide,
    'tyre double-sided'
  );
  // Depth cue: spare casts onto the tub floor; nothing is frustum
  // culled away in zoom.
  for (const e of spare) {
    assert.equal(e.mesh.castShadow, true, `${e.mesh.name} casts shadow`);
    assert.equal(e.mesh.frustumCulled, false, `${e.mesh.name} not culled`);
    assert.equal(e.mesh.visible, true, `${e.mesh.name} visible`);
  }
  // Raycast from above-rear (the Mac zoom viewpoint): the first trunk
  // surface hit on the way to the spare centre is the spare itself,
  // not the tub floor or liner — visible, not occluded/flush.
  const ray = new THREE.Raycaster(
    new THREE.Vector3(0.18, 2.3, -3.6),
    new THREE.Vector3(0, 0.72, -1.98).sub(new THREE.Vector3(0.18, 2.3, -3.6)).normalize()
  );
  // Liner excluded: it rides the 'trunk' panel and rotates away with
  // the open lid in game (geometry here is the closed rest pose).
  const hits = ray.intersectObjects(
    trunk.filter((e) => e.panel !== 'trunk').map((e) => e.mesh),
    false
  );
  assert.ok(hits.length > 0, 'ray hits trunk contents');
  assert.ok(
    hits[0].object.name.startsWith('mus_trunk_spare'),
    `first hit from above-rear is ${hits[0].object.name}`
  );
  assert.ok(hits[0].point.y > 0.7, `hit height y ${hits[0].point.y} above floor 0.50`);

  // Readable lighting: dedicated trunk materials carry an emissive
  // lift (trunk-lamp bounce) and a lamp strip exists; all emissive
  // intensities stay under the 1.35 bloom threshold.
  const mats = new Set<THREE.MeshStandardMaterial>();
  for (const e of trunk) {
    mats.add(e.mesh.material as THREE.MeshStandardMaterial);
  }
  const lifted = [...mats].filter((m) => m.emissiveIntensity > 0.3);
  assert.ok(lifted.length >= 3, `emissive-lifted trunk materials ${lifted.length}`);
  for (const m of mats) {
    assert.ok(m.emissiveIntensity < 1.35, 'no trunk material blooms');
  }
  const src = read('./muscleDemonDetail.ts');
  assert.ok(src.includes("tub.box('trunkLamp'"), 'bulkhead trunk lamp');
  assert.ok(src.includes("spare.box('accentRed'"), 'red scissor jack');
});

test('T opens the trunk, Shift+T cycles slow-mo, help list agrees', () => {
  const app = read('../App.tsx');
  // Exactly one plain-'t' branch (trunk) and one shift branch (slow-mo):
  // the old duplicate 't' slow-mo branch was unreachable.
  assert.equal(app.match(/k === 't'\)/g)?.length, 1, 'one plain t branch');
  assert.ok(app.includes("k === 't' && e.shiftKey"), 'Shift+T handler');
  const shiftIdx = app.indexOf("k === 't' && e.shiftKey");
  const trunkIdx = app.indexOf('trunkOpen: !latestConfigRef.current.state.trunkOpen');
  assert.ok(shiftIdx > 0 && trunkIdx > shiftIdx, 'shift branch checked before trunk');
  assert.ok(
    app.slice(shiftIdx, trunkIdx).includes('setSlowMo'),
    'Shift+T drives slow-mo'
  );
  // R stays repair/reset, so slow-mo could not move there.
  assert.ok(app.includes("k === 'r'"), 'R binding intact');

  const hud = read('../components/ShowroomHUD.tsx');
  assert.ok(hud.includes('<strong>T</strong> : coffre'), 'help: T = coffre');
  assert.ok(hud.includes('<strong>Shift+T</strong> : ralenti'), 'help: Shift+T = ralenti');
  assert.ok(!hud.includes('<strong>T</strong> : ralenti'), 'stale T ralenti gone');
  assert.ok(hud.includes('title="Slow-Mo (Shift+T)"'), 'slow-mo button title');
  assert.ok(hud.includes("'Open Trunk (T)'"), 'trunk button title');
});

test('Lago Day: frank-day sun geometry, env and headlight boost', () => {
  const lago = read('./buildLago.ts');
  const m = lago.match(/const sunOffset = new THREE\.Vector3\((-?[\d.]+), ([\d.]+), ([\d.]+)\)/);
  assert.ok(m, 'shared Lago sunOffset');
  const [x, y, z] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const elevationDeg = (Math.atan2(y, Math.hypot(x, z)) * 180) / Math.PI;
  // Was 15.6 deg, iter4 49 deg — still shaded, because solid canopies
  // overhung the spawn asphalt. Iter5: ~65 deg near-axial sun plus
  // canopy clearance (below) at the same exposure/key/hemi.
  assert.ok(elevationDeg > 60, `sun elevation ${elevationDeg.toFixed(1)} deg`);
  assert.ok(!lago.includes('new THREE.Vector3(-24, 15, 48)'), 'golden-hour offset gone');
  assert.ok(!lago.includes('new THREE.Vector3(-20, 46, 34);'), 'iter4 sun gone');
  // Canopy clearance: roadside crowns (oak radius 6.9*sc, birch
  // 4.7*sc, plus inward lean shift) must clear 8.6 m from the road
  // centreline — 3.8 m beyond the asphalt edge (half-width 4.8 m) —
  // so the spawn corridor is sunlit with a real sky band overhead.
  assert.ok(
    lago.includes('const canopyRadius = (isBirch ? 4.7 : 6.9) * sc;'),
    'canopy radius model'
  );
  assert.ok(
    lago.includes('const minDistOut = 8.6 + canopyRadius + leanShift;'),
    'canopy edge clearance 8.6 m'
  );
  // Shadow geometry: a 12 m canopy shadow offset at this sun stays
  // mostly along the road, so cleared crowns cannot re-shade it.
  const shadowOffX = Math.abs((12 * x) / y);
  assert.ok(shadowOffX < 2, `12 m canopy shadow lateral offset ${shadowOffX.toFixed(2)} m`);
  // Deeper day sky/fog (pale horizon slot was part of the bug).
  assert.ok(lago.includes("skyUniforms.uZenith.value.set('#1f62ad')"), 'deep zenith');
  assert.ok(lago.includes("skyUniforms.uHorizon.value.set('#c4e0ee')"), 'less pale horizon');
  assert.ok(lago.includes('fogObj.density = 0.0013'), 'lighter day fog');
  assert.ok(lago.includes('uLeafSunDir: { value: sunDir }'), 'leaf sun aligned');
  assert.ok(lago.includes('uSunDir: { value: sunDir }'), 'sky/water sun aligned');
  assert.ok(lago.includes('const keyLightOffset = sunOffset;'), 'key light aligned');
  // Iter3 values kept; bloom threshold untouched elsewhere.
  assert.ok(lago.includes(': 1.22; // frank daylight'), 'exposure 1.22 kept');
  assert.ok(lago.includes('keyLight.intensity = 3.6;'), 'key 3.6 kept');
  assert.ok(lago.includes('hemiLight.intensity = 1.45;'), 'hemi 1.45 kept');
  // Displayed env base matches the promised environmentIntensityBase.
  assert.ok(lago.includes('let displayedEnvBase = 1.3;'), 'env base 1.3 displayed');

  const studio = read('./buildStudio.ts');
  // Iter5: env PMREM aligned with Lago key (-8, 68, 30) / zenith #1f62ad.
  assert.ok(
    studio.includes("new THREE.Vector3(-8, 68, 30).normalize()"),
    'env PMREM sun aligned with Lago key'
  );
  assert.ok(!studio.includes("'#274b63'"), 'dark blue-hour Lago env zenith gone');
  assert.ok(studio.includes("isLago ? '#1f62ad'"), 'Lago env zenith aligned');

  const ctrl = read('./BMWSceneController.ts');
  assert.ok(
    // Forest maps share Lago's near-zero daylight headlight boost.
    ctrl.includes("this.mapMode === 'lago' || this.mapMode === 'forest' || this.mapMode === 'forest-mist' ? 0.06 : 0.45"),
    'Lago frank-day headlight boost near zero'
  );
  assert.ok(
    ctrl.includes('Math.min(0.03 + nightBoost * 0.17, nightBoost * 0.24)'),
    'halo floor scales with boost'
  );
  const grade = read('./stradaGrade.ts');
  assert.ok(/1\.35/.test(grade), 'bloom threshold 1.35 kept');
});

test('Trunk pose resets beside hood/doors (spare invisible desync)', () => {
  // 2026-12-29: fresh-session captures (software GL and Mac-like
  // shadows/bloom) show the spare clearly; the Mac bug was session
  // state. The trunk was omitted from every transient-pose reset
  // while deformer.reset() restores the lid meshes closed, so a
  // stale currentTrunkAngle == open target made the first T opening
  // a no-op. Guard the parity so it cannot regress silently.
  const ctrl = read('./BMWSceneController.ts');
  const hoodResets = ctrl.match(/this\.applyHoodPose\(0\);/g)?.length ?? 0;
  const trunkResets = ctrl.match(/this\.applyTrunkPose\(0\);/g)?.length ?? 0;
  assert.ok(hoodResets >= 8, `hood reset sites ${hoodResets}`);
  assert.equal(
    trunkResets,
    hoodResets,
    `every applyHoodPose(0) reset also resets the trunk (${trunkResets}/${hoodResets})`
  );
  const hoodState = ctrl.match(/this\.state\.hoodOpen = false;/g)?.length ?? 0;
  const trunkState = ctrl.match(/this\.state\.trunkOpen = false;/g)?.length ?? 0;
  assert.ok(
    trunkState >= hoodState,
    `trunkOpen state reset beside hoodOpen (${trunkState}/${hoodState})`
  );
  const hoodAngle = ctrl.match(/this\.currentHoodAngle = 0;/g)?.length ?? 0;
  const trunkAngle = ctrl.match(/this\.currentTrunkAngle = 0;/g)?.length ?? 0;
  assert.ok(
    trunkAngle >= hoodAngle,
    `currentTrunkAngle reset beside currentHoodAngle (${trunkAngle}/${hoodAngle})`
  );
  // Software-GL instant snap parity with the hood (damping is
  // slow-motion at software frame rates, captures showed a shut lid).
  assert.ok(
    ctrl.includes(
      'this.currentTrunkAngle = next.trunkOpen ? TRUNK_OPEN_ANGLE_RAD : 0;'
    ),
    'software-GL trunk snap in updateState'
  );
  // Snapshot exposes the trunk pose like the hood, for captures.
  assert.ok(ctrl.includes('trunkAngleRad: this.currentTrunkAngle'), 'snapshot trunk angle');
  assert.ok(ctrl.includes('trunkOpen: this.state.trunkOpen'), 'snapshot trunk state');
});
