import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createBirchCanopyGeometry,
  createFernGeometry,
  createOakCanopyGeometry,
  createPineTreeGeometry,
  createTrunkGeometry,
  treeTriangleCount,
} from './treeGeometry';

// Hugo 2026-12-27: "fix la géomettry. low poly dees arbres" — the tree
// silhouettes (crossed alpha planes / 7-segment cones) were the
// environment ceiling vs DRFT. Multi-lobe volumetric crowns, tiered
// pines, branched trunks, strict triangle budget, software-GL detail 0.

const read = (name: string) =>
  readFileSync(new URL(name, import.meta.url), 'utf8');

test('crowns are multi-lobe volumes, asymmetric, within budget', () => {
  const oak = createOakCanopyGeometry(1);
  const birch = createBirchCanopyGeometry(1);
  // Was 8 triangles of crossed planes per crown tier.
  assert.ok(treeTriangleCount(oak) >= 240, `oak ${treeTriangleCount(oak)}`);
  assert.ok(treeTriangleCount(oak) <= 330, `oak ${treeTriangleCount(oak)}`);
  assert.ok(treeTriangleCount(birch) >= 240);
  assert.ok(treeTriangleCount(birch) <= 380);
  oak.computeBoundingBox();
  const bb = oak.boundingBox!;
  // Asymmetric silhouette: mass offset, not a centred ball/cone.
  assert.ok(Math.abs(bb.max.x + bb.min.x) > 0.3);
  assert.ok(bb.max.x - bb.min.x > 11); // ~13 m wide crown
  assert.ok(bb.max.y - bb.min.y > 7);
  // Baked vertex gradient: top brighter than underside.
  const pos = oak.getAttribute('position');
  const col = oak.getAttribute('color');
  let topSum = 0;
  let topN = 0;
  let botSum = 0;
  let botN = 0;
  for (let i = 0; i < pos.count; i++) {
    if (pos.getY(i) > 3.5) {
      topSum += col.getY(i);
      topN++;
    } else if (pos.getY(i) < -2) {
      botSum += col.getY(i);
      botN++;
    }
  }
  assert.ok(topN > 0 && botN > 0);
  assert.ok(topSum / topN > botSum / botN + 0.15);
});

test('pine is a whole tiered tree in one geometry, trunk included', () => {
  const pine = createPineTreeGeometry(1);
  assert.ok(treeTriangleCount(pine) >= 150);
  assert.ok(treeTriangleCount(pine) <= 260);
  pine.computeBoundingBox();
  const bb = pine.boundingBox!;
  assert.ok(bb.min.y < 0.1); // base at ground
  assert.ok(bb.max.y > 11 && bb.max.y < 13.5);
  assert.ok(bb.max.x - bb.min.x > 5); // skirt width, was 6.8 m cone
});

test('trunks are branched and skirted below ground', () => {
  const trunk = createTrunkGeometry({
    height: 11.5,
    baseRadius: 0.62,
    topRadius: 0.28,
    branches: 5,
    branchReach: 4.6,
    detail: 1,
    seed: 3,
  });
  assert.ok(treeTriangleCount(trunk) <= 160);
  trunk.computeBoundingBox();
  const bb = trunk.boundingBox!;
  assert.ok(bb.min.y < -2); // root skirt for slopes
  assert.ok(bb.max.x - bb.min.x > 3.5); // branches reach into crown
});

test('software-GL detail 0 keeps silhouette at a fraction of triangles', () => {
  const oakFull = treeTriangleCount(createOakCanopyGeometry(1));
  const oakLow = treeTriangleCount(createOakCanopyGeometry(0));
  assert.ok(oakLow < oakFull * 0.6, `${oakLow} vs ${oakFull}`);
  const pineFull = treeTriangleCount(createPineTreeGeometry(1));
  const pineLow = treeTriangleCount(createPineTreeGeometry(0));
  assert.ok(pineLow < pineFull);
  assert.equal(treeTriangleCount(createFernGeometry(1.6)), 14);
});

test('Lago/Highway use procedural trees, no crossed planes or tree cones', () => {
  const lago = read('./buildLago.ts');
  assert.ok(lago.includes('createOakCanopyGeometry(treeDetail)'));
  assert.ok(lago.includes('createPineTreeGeometry(treeDetail)'));
  assert.ok(!lago.includes('createCrossedCanopyGeometry'));
  assert.ok(!lago.includes('new THREE.ConeGeometry(3.4, 12.2, 7)'));
  // Snow settles on upward canopy, animated with the weather blender.
  assert.ok(lago.includes('uLeafSnow'));
  assert.ok(lago.includes('leafUniforms.uLeafSnow.value = 0.85'));
  // Far forest fill ring is GPU-only and off-road.
  assert.ok(lago.includes('Far forest fill'));
  assert.ok(lago.includes('const distOut = 24 + grnd() * 34'));
  const highway = read('./buildHighway.ts');
  // Hugo 2026-12-27: Highway still low-poly -> mixed species at Lago
  // level (oak/birch multi-lobe + pine + ferns), leaf texture on the
  // broadleaf crowns, no Y-squash on pines, software-GL count gate.
  assert.ok(highway.includes('createPineTreeGeometry(treeDetail)'));
  assert.ok(highway.includes('createOakCanopyGeometry(treeDetail)'));
  assert.ok(highway.includes('createBirchCanopyGeometry(treeDetail)'));
  assert.ok(highway.includes('createFernGeometry(1.6)'));
  assert.ok(highway.includes('atlas.leafClusterMap.clone()'));
  assert.ok(!highway.includes('sc * 0.78'), 'no pine Y-squash');
  assert.ok(highway.includes('mountSpecies(isSoftwareGl ? 8 : 12'));
  assert.ok(highway.includes('mountSpecies(isSoftwareGl ? 12 : 18'));
  assert.ok(!highway.includes('treeCrownLowerGeo'));
  assert.ok(!highway.includes('new THREE.ConeGeometry(2.6, 5.4, 7)'));
  // Triangle budget per chunk: GPU mixed forest ~10k canopy tris
  // (was 5.1k pine-only); software detail-0 reduced counts stay
  // within ~25% of the old pine-only software total.
  const oak1 = treeTriangleCount(createOakCanopyGeometry(1));
  const birch1 = treeTriangleCount(createBirchCanopyGeometry(1));
  const pine1 = treeTriangleCount(createPineTreeGeometry(1));
  assert.ok(12 * oak1 + 8 * birch1 + 18 * pine1 < 8500);
  const oak0 = treeTriangleCount(createOakCanopyGeometry(0));
  const birch0 = treeTriangleCount(createBirchCanopyGeometry(0));
  const pine0 = treeTriangleCount(createPineTreeGeometry(0));
  assert.ok(8 * oak0 + 4 * birch0 + 12 * pine0 < 28 * pine0 * 1.25);
});
