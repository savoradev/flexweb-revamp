import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyTrafficMaterialTag, TRAFFIC_SWITCHBACK } from './trafficRenderer';
import type * as THREE from 'three';

function fakeMesh(name: string, matName: string): THREE.Mesh {
  return { name, material: { name: matName } } as unknown as THREE.Mesh;
}

test('Traffic indicators are model optics only: no external rectangle fallback can return', () => {
  const src = readFileSync(new URL('./trafficRenderer.ts', import.meta.url), 'utf8');
  assert.ok(!/signalDot|accent blades|rearSigL|frontSigL/.test(src), 'rectangle signal blades must stay deleted');
  // Every traffic model either has dedicated signal optics or a headlight switchback.
  assert.equal(TRAFFIC_SWITCHBACK['bmw-m4-f82'], null, 'F82 dedicated front signal optic');
  assert.equal(TRAFFIC_SWITCHBACK['bmw-x7-m60i'], 'drl', 'X7 DRL switchback');
  assert.equal(TRAFFIC_SWITCHBACK['bmw-m4-gltf'], 'optic', 'G82 projector switchback');
});

test('Signal side comes from mesh position, not lying material names (F82/X7)', () => {
  // ARm4_headsignal_L exists in BOTH F82 headlights.
  assert.equal(
    classifyTrafficMaterialTag(fakeMesh('x', 'ARm4_headsignal_L'), 'ARm4_headlight_R_black', 'f82', -0.62),
    'signalR'
  );
  assert.equal(
    classifyTrafficMaterialTag(fakeMesh('x', 'ARm4_headsignal_L'), 'ARm4_headlight_L_black', 'f82', 0.62),
    'signalL'
  );
  assert.equal(
    classifyTrafficMaterialTag(fakeMesh('x', 'ARm4_signal_R'), 'ARm4_mirror_R_carbon', 'f82', -0.86),
    'signalR'
  );
  // Both signalL/signalR materials exist in each X7 front door.
  assert.equal(
    classifyTrafficMaterialTag(fakeMesh('x', 'inmx7m60i_signalL'), 'inmx7m60i_doorfr', 'x7', -0.9),
    'signalR'
  );
  assert.equal(
    classifyTrafficMaterialTag(fakeMesh('x', 'inmx7m60i_signalR'), 'inmx7m60i_doorfl', 'x7', 0.9),
    'signalL'
  );
});

test('Front switchback optics classified per model (X7 DRL, G82 projector, F82 dedicated)', () => {
  assert.equal(classifyTrafficMaterialTag(fakeMesh('x', 'inmx7m60i_running_l'), 'inmx7m60i_headlights1', 'x7', 0.6), 'drl');
  assert.equal(classifyTrafficMaterialTag(fakeMesh('x', 'inmx7m60i_highbeam'), 'inmx7m60i_headlights1', 'x7', 0.6), 'optic');
  assert.equal(
    classifyTrafficMaterialTag(fakeMesh('M4_2024_headlight_L_M4_2024_lowhighbeam_0', 'M4_2024_LS8'), 'M4_2024_headlight_L', 'g82', 0.64),
    'optic'
  );
  assert.equal(
    classifyTrafficMaterialTag(fakeMesh('M4_2024_LED_L_white_M4_2024_signal_L_2025_0', 'M4_2024_LS8'), 'M4_2024_LED_L_white', 'g82', 0.69),
    'signalL'
  );
  assert.equal(
    classifyTrafficMaterialTag(fakeMesh('M4_2024_LED_R_white_M4_2024_runningR_2025_0', 'M4_2024_LS8'), 'M4_2024_LED_R_white', 'g82', -0.7),
    'drl'
  );
  assert.equal(classifyTrafficMaterialTag(fakeMesh('x', 'ARm4_runninglight'), 'ARm4_headlight_L_black', 'f82', 0.62), 'drl');
});
