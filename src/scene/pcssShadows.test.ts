import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  computePenumbraMultiplier,
  computeTunedShadowConfig,
  installPcssShadowChunk,
} from './pcssShadows';

test('installPcssShadowChunk patches Three.js r187 PCF shadow chunk idempotently', () => {
  const first = installPcssShadowChunk();
  assert.equal(first, true);
  assert.ok(
    THREE.ShaderChunk.shadowmap_pars_fragment.includes('Contact-hardening soft shadows'),
    'expected PCSS contact-hardening comment in ShaderChunk.shadowmap_pars_fragment'
  );
  assert.ok(
    THREE.ShaderChunk.shadowmap_pars_fragment.includes('vogelDiskSample( 8, 9, phi )'),
    'expected 9-tap Vogel-disk PCF filtering in patched chunk'
  );
  // Idempotent on second call
  assert.equal(installPcssShadowChunk(), true);
});

test('computePenumbraMultiplier sharpens at contact and blurs further from occluder', () => {
  assert.equal(computePenumbraMultiplier(0, 0, 0), 1.0);
  const mid = computePenumbraMultiplier(0.5, 0.5, 0);
  assert.ok(mid > 1.8 && mid < 2.5, `expected moderate penumbra, got ${mid}`);
  const far = computePenumbraMultiplier(1, 1, 1);
  assert.ok(Math.abs(far - 4.2) < 1e-6, `expected 4.2x max penumbra, got ${far}`);
});

test('computeTunedShadowConfig computes 2048 map bias & normalBias across all map frustums', () => {
  const grid = computeTunedShadowConfig(14.8, 2048);
  assert.equal(grid.mapSize, 2048);
  assert.ok(grid.bias < 0 && grid.bias >= -0.00045);
  assert.ok(grid.normalBias >= 0.006 && grid.normalBias <= 0.024);
  assert.ok(grid.texelWorldM < 0.01);

  const highway = computeTunedShadowConfig(48.0, 2048);
  assert.equal(highway.mapSize, 2048);
  assert.ok(highway.normalBias > grid.normalBias);
  assert.ok(highway.bias <= grid.bias);
});
