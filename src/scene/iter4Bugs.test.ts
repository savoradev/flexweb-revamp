import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { buildMuscleDemonDetail } from './muscleDemonDetail';

// Iter4 Mac-playtest bugs: (1) Demon trunk spare invisible / flat black
// bottom, (2) controls list said "T : ralenti" while T opens the trunk
// (and the slow-mo branch was unreachable dead code), (3) Lago Day
// still read as shaded dusk despite exposure 1.22 / key 3.6 / hemi 1.45.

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
  // Old spare top was y 0.64, occluded by the rear panel (top 0.93)
  // from a low rear camera and black-on-black. Now the tyre/rim/
  // hold-down stack tops out ~0.79, still under the lid liner (0.918).
  assert.ok(box.max.y > 0.74 && box.max.y < 0.85, `spare top y ${box.max.y}`);
  assert.ok(box.min.y >= 0.47, `spare sits on the tub floor, min y ${box.min.y}`);
  // Spare (x ~0.22) and jack (x ~-0.4) both inside the tub walls.
  assert.ok(box.min.x < -0.55 && box.max.x > 0.5, `spare+jack span x ${box.min.x}..${box.max.x}`);
  assert.ok(box.min.z > -2.36 && box.max.z < -1.6, `inside tub z ${box.min.z}..${box.max.z}`);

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
  // Was 15.6 deg (sin = 27% of key on horizontal surfaces, ~41 m tree
  // shadows). Frank day needs a high sun at the same exposure/key/hemi.
  assert.ok(elevationDeg > 42, `sun elevation ${elevationDeg.toFixed(1)} deg`);
  assert.ok(!lago.includes('new THREE.Vector3(-24, 15, 48)'), 'golden-hour offset gone');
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
  assert.ok(
    studio.includes("new THREE.Vector3(-20, 46, 34).normalize()"),
    'env PMREM sun aligned with Lago key'
  );
  assert.ok(!studio.includes("'#274b63'"), 'dark blue-hour Lago env zenith gone');
  assert.ok(studio.includes("isLago ? '#2e6db4'"), 'Lago env zenith = sky zenith');

  const ctrl = read('./BMWSceneController.ts');
  assert.ok(
    ctrl.includes("this.mapMode === 'lago' ? 0.06 : 0.45"),
    'Lago frank-day headlight boost near zero'
  );
  assert.ok(
    ctrl.includes('Math.min(0.03 + nightBoost * 0.17, nightBoost * 0.24)'),
    'halo floor scales with boost'
  );
  const grade = read('./stradaGrade.ts');
  assert.ok(/1\.35/.test(grade), 'bloom threshold 1.35 kept');
});
