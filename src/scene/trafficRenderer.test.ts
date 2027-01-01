import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import {
  classifyTrafficSlot,
  genericModelForAgent,
  TRAFFIC_GENERIC_MODELS,
  TRAFFIC_SWITCHBACK,
} from './trafficRenderer';

test('Traffic is generic-only: no player-car clones, no rectangle indicators', () => {
  const src = readFileSync(new URL('./trafficRenderer.ts', import.meta.url), 'utf8');
  assert.ok(!/carConfig|loadGltfCar|bmw|apex/i.test(src),
    'traffic must not reference player car models/config');
  assert.ok(!/signalDot|accent blades|rearSigL|frontSigL/.test(src),
    'rectangle signal blades must stay deleted');
  assert.equal(TRAFFIC_GENERIC_MODELS.length, 2, 'exactly the two generic models');
  // Dedicated model signal optics front (both) and rear (generic-car);
  // generic-sedan rear taillight switchbacks amber (no rear orange optic).
  assert.equal(TRAFFIC_SWITCHBACK['generic-car'], null);
  assert.equal(TRAFFIC_SWITCHBACK['generic-sedan'], 'taillight');
});

test('Prepared generic traffic assets exist and none exceeds 3.4 MB', () => {
  for (const def of TRAFFIC_GENERIC_MODELS) {
    for (const url of [...Object.values(def.tiers), def.atlasUrl, def.paintAtlasUrl]) {
      if (!url) continue;
      const path = new URL(`../../public${url}`, import.meta.url);
      const size = statSync(path).size;
      assert.ok(size > 0 && size <= 3_400_000, `${url} is ${size} bytes`);
    }
  }
});

test('Agent mapping is deterministic and mixes both generic models', () => {
  const seen = new Set<string>();
  for (let id = 0; id < 60; id++) {
    for (const modelId of ['bmw-m4-gltf', 'bmw-m4-f82', 'bmw-x7-m60i'] as const) {
      const a = genericModelForAgent({ id, modelId });
      assert.equal(a, genericModelForAgent({ id, modelId }), 'stable per agent');
      seen.add(a);
    }
  }
  assert.deepEqual([...seen].sort(), ['generic-car', 'generic-sedan']);
  // The actual spawn fleet (ids 1..12, specs cycling) must mix both
  // models substantially — a hash that collapses onto one model was
  // caught by the Highway capture audit (7/7 generic-car).
  const fleet = new Map<string, number>();
  const specs = ['bmw-m4-gltf', 'bmw-m4-f82', 'bmw-x7-m60i'] as const;
  for (let id = 1; id <= 12; id++) {
    const m = genericModelForAgent({ id, modelId: specs[(id - 1) % 3] });
    fleet.set(m, (fleet.get(m) ?? 0) + 1);
  }
  assert.ok((fleet.get('generic-car') ?? 0) >= 3, JSON.stringify([...fleet]));
  assert.ok((fleet.get('generic-sedan') ?? 0) >= 3, JSON.stringify([...fleet]));
});

test('Prepared GLB slots classify by baked material/mesh name', () => {
  assert.equal(classifyTrafficSlot('paint', 'paint'), 'paint');
  assert.equal(classifyTrafficSlot('signalL', 'signalL'), 'signalL');
  assert.equal(classifyTrafficSlot('signalR', 'signalR'), 'signalR');
  assert.equal(classifyTrafficSlot('taillightL', 'taillightL'), 'taillightL');
  assert.equal(classifyTrafficSlot('opticR', 'opticR'), 'opticR');
  assert.equal(classifyTrafficSlot('wheel', 'wheel_FL'), 'wheel');
  assert.equal(classifyTrafficSlot('wheel', 'wheel_RR'), 'wheel');
  assert.equal(classifyTrafficSlot('something-else', 'mystery'), null);
});
