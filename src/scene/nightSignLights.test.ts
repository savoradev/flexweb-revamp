import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { DEFAULT_SHOWROOM_STATE } from './carConfig';
import {
  type SignLightSource,
  createSignLightPool,
  selectNearestSignLights,
  updateSignLightPool,
} from './nightSignLights';

test('default showroom state opens at night with headlights and tail lights ON', () => {
  assert.equal(DEFAULT_SHOWROOM_STATE.studio, 'midnight');
  assert.equal(DEFAULT_SHOWROOM_STATE.lightMode, 'full');
});

test('selectNearestSignLights picks the nearest 8 signs sorted by XZ distance', () => {
  const signs: SignLightSource[] = [];
  for (let i = 0; i < 20; i++) {
    signs.push({ x: i * 10, y: 2, z: 0, color: '#ffaa44' });
  }
  const nearest = selectNearestSignLights(signs, 52, 0, 8);
  assert.equal(nearest.length, 8);
  assert.equal(nearest[0].x, 50);
  assert.equal(nearest[1].x, 60);
  assert.equal(nearest[2].x, 40);

  // Empty & oversized count safety
  assert.deepEqual(selectNearestSignLights([], 0, 0, 8), []);
  assert.equal(selectNearestSignLights(signs.slice(0, 3), 0, 0, 10).length, 3);
});

test('updateSignLightPool moves real PointLights onto nearest signs and zeroes them by day', () => {
  const scene = new THREE.Scene();
  const pool = createSignLightPool(scene, 8, 20, 1.8);
  assert.equal(pool.length, 8);
  assert.equal(scene.children.length, 8);

  const signs: SignLightSource[] = Array.from({ length: 12 }, (_, i) => ({
    x: i * 5,
    y: 1.5,
    z: i * 2,
    color: i % 2 === 0 ? '#ffb266' : '#c4ffe2',
    range: 24,
    weight: i === 5 ? 1.5 : 1.0,
  }));

  // Night update around sign #5 (x=25, z=10)
  updateSignLightPool(pool, signs, 25, 10, 20);
  assert.equal(pool[0].position.x, 25);
  assert.equal(pool[0].position.z, 10);
  assert.equal(pool[0].intensity, 30);
  assert.equal(pool[0].distance, 24);
  for (const pl of pool) {
    assert.ok(pl.intensity > 0);
  }

  // Day update zeroes intensities without removing lights (zero shader recompile)
  updateSignLightPool(pool, signs, 25, 10, 0);
  assert.equal(scene.children.length, 8);
  for (const pl of pool) {
    assert.equal(pl.intensity, 0);
  }
});
