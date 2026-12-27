import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  DEFAULT_REALISTIC_GRAPHICS,
  PERFORMANCE_DISABLE_ORDER,
  REALISTIC_EFFECTS,
  REALISTIC_EFFECT_STAGES,
  computeSunScreenProjection,
  createRealisticSharedUniforms,
  createRealisticTextureBundle,
  getPresetRealisticGraphics,
  normalizeRealisticGraphics,
  syncRealisticUniforms,
} from './realisticGraphics';

test('REALISTIC_EFFECTS exposes all 12 effects grouped into 4 stages', () => {
  assert.equal(REALISTIC_EFFECTS.length, 12);
  assert.equal(REALISTIC_EFFECT_STAGES.length, 4);

  const uniqueIds = new Set(REALISTIC_EFFECTS.map((fx) => fx.id));
  assert.equal(uniqueIds.size, 12);

  const countByStage = (stage: string) =>
    REALISTIC_EFFECTS.filter((fx) => fx.stage === stage).length;
  assert.equal(countByStage('surfaces'), 3);
  assert.equal(countByStage('lighting'), 4);
  assert.equal(countByStage('water'), 2);
  assert.equal(countByStage('atmosphere'), 3);
});

test('PERFORMANCE_DISABLE_ORDER lists all 12 unique effects heaviest-first', () => {
  assert.equal(PERFORMANCE_DISABLE_ORDER.length, 12);
  assert.equal(new Set(PERFORMANCE_DISABLE_ORDER).size, 12);
  assert.equal(PERFORMANCE_DISABLE_ORDER[0], 'planarReflection');
  assert.equal(PERFORMANCE_DISABLE_ORDER[1], 'volumetricFogSunShafts');
  assert.equal(PERFORMANCE_DISABLE_ORDER[2], 'emissiveBloom');
  assert.equal(
    PERFORMANCE_DISABLE_ORDER[PERFORMANCE_DISABLE_ORDER.length - 1],
    'acesToneMapping'
  );
});

test('normalizeRealisticGraphics hydrates safely with defaults', () => {
  const fullDefault = normalizeRealisticGraphics(null);
  assert.deepEqual(fullDefault, DEFAULT_REALISTIC_GRAPHICS);

  const partial = normalizeRealisticGraphics({
    planarReflection: false,
    emissiveBloom: false,
    // @ts-expect-error testing invalid runtime payload
    proceduralNoise: 'yes',
  });
  assert.equal(partial.planarReflection, false);
  assert.equal(partial.emissiveBloom, false);
  assert.equal(partial.proceduralNoise, true);
  assert.equal(partial.acesToneMapping, true);
});

test('getPresetRealisticGraphics gates heaviest effects per quality tier', () => {
  const ultra = getPresetRealisticGraphics('ultra', false);
  assert.equal(Object.values(ultra).every(Boolean), true);

  const med = getPresetRealisticGraphics('medium', false);
  assert.equal(med.planarReflection, false);
  assert.equal(med.volumetricFogSunShafts, false);
  assert.equal(med.emissiveBloom, false);
  assert.equal(med.softDirectionalShadows, true);
  assert.equal(med.acesToneMapping, true);

  const low = getPresetRealisticGraphics('low', false);
  assert.equal(low.planarReflection, false);
  assert.equal(low.volumetricFogSunShafts, false);
  assert.equal(low.emissiveBloom, false);
  assert.equal(low.softDirectionalShadows, false);
  assert.equal(low.ambientOcclusion, false);
  assert.equal(low.waterCaustics, false);
  assert.equal(low.proceduralNoise, true);
  assert.equal(low.fresnelRimLight, true);
  assert.equal(low.acesToneMapping, true);

  const sw = getPresetRealisticGraphics('ultra', true);
  assert.equal(sw.planarReflection, false);
  assert.equal(sw.volumetricFogSunShafts, false);
  assert.equal(sw.emissiveBloom, false);
  assert.equal(sw.softDirectionalShadows, false);
});

test('createRealisticTextureBundle builds seamless 256x256 procedural textures and 1x1 neutrals', () => {
  const bundle = createRealisticTextureBundle(4);
  try {
    assert.equal(bundle.noiseMap.image.width, 256);
    assert.equal(bundle.noiseMap.image.height, 256);
    assert.equal(bundle.normalMap.image.width, 256);
    assert.equal(bundle.roughnessMap.image.width, 256);
    assert.equal(bundle.neutralNormalMap.image.width, 1);
    assert.equal(bundle.neutralRoughnessMap.image.width, 1);

    // Check real variance in noise R, normal X/Y, and roughness R
    const nData = bundle.noiseMap.image.data as Uint8Array;
    const normData = bundle.normalMap.image.data as Uint8Array;
    const rData = bundle.roughnessMap.image.data as Uint8Array;

    let minN = 255, maxN = 0;
    let minNx = 255, maxNx = 0;
    let minR = 255, maxR = 0;
    for (let i = 0; i < 256 * 256; i++) {
      const off = i * 4;
      const nv = nData[off];
      const nx = normData[off];
      const rv = rData[off];
      if (nv < minN) minN = nv;
      if (nv > maxN) maxN = nv;
      if (nx < minNx) minNx = nx;
      if (nx > maxNx) maxNx = nx;
      if (rv < minR) minR = rv;
      if (rv > maxR) maxR = rv;
    }
    assert.ok(maxN - minN > 60, `expected noise variance > 60, got ${maxN - minN}`);
    assert.ok(maxNx - minNx > 40, `expected normal variance > 40, got ${maxNx - minNx}`);
    assert.ok(minR >= 55 && maxR <= 238, `roughness out of [55..238]: ${minR}..${maxR}`);
    assert.ok(maxR - minR > 60, `expected roughness variance > 60, got ${maxR - minR}`);

    const neutN = bundle.neutralNormalMap.image.data as Uint8Array;
    assert.deepEqual(Array.from(neutN), [128, 128, 255, 255]);
    const neutR = bundle.neutralRoughnessMap.image.data as Uint8Array;
    assert.deepEqual(Array.from(neutR), [255, 255, 255, 255]);

    const uniforms = createRealisticSharedUniforms(bundle);
    syncRealisticUniforms(uniforms, {
      ...DEFAULT_REALISTIC_GRAPHICS,
      proceduralNoise: false,
      fresnelRimLight: false,
      waterCaustics: false,
    });
    assert.equal(uniforms.uProcNoiseStrength.value, 0);
    assert.equal(uniforms.uFresnelRimStrength.value, 0);
    assert.equal(uniforms.uCausticsStrength.value, 0);
    assert.equal(uniforms.uAoStrength.value, 1);
  } finally {
    bundle.dispose();
  }
});

test('computeSunScreenProjection projects ahead of camera and hides behind/at night', () => {
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000);
  cam.position.set(0, 2, 0);
  cam.lookAt(0, 2, -10);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();

  const ahead = computeSunScreenProjection(new THREE.Vector3(0, 0.25, -1).normalize(), cam, 1.0);
  assert.ok(ahead.visibility > 0.5, `expected high visibility ahead, got ${ahead.visibility}`);
  assert.ok(ahead.x > 0.45 && ahead.x < 0.55, `expected centered x, got ${ahead.x}`);
  assert.ok(ahead.y > 0.5 && ahead.y < 1.0, `expected upper-half y, got ${ahead.y}`);

  const behind = computeSunScreenProjection(new THREE.Vector3(0, 0.25, 1).normalize(), cam, 1.0);
  assert.equal(behind.visibility, 0);

  const night = computeSunScreenProjection(new THREE.Vector3(0, 0.25, -1).normalize(), cam, 0.0);
  assert.equal(night.visibility, 0);
});
