import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SHOWROOM_STATE, getPaintFinish, ShowroomState } from './carConfig';
import {
  buildMapSwitchShowroomState,
  buildRepairShowroomState,
  buildVehicleSwitchShowroomState,
  computeDamagedPaintMaterialParams,
} from './vehicleStateRules';

test('map switch preserves selected paint and resets doors/steer/wheelSpin', () => {
  const redOpenState: ShowroomState = {
    ...DEFAULT_SHOWROOM_STATE,
    carModel: 'bmw-m4-f82',
    paint: 'toronto-red',
    caliper: 'm-blue',
    studio: 'midnight',
    lightMode: 'full',
    doorsOpen: true,
    hoodOpen: true,
    wheelSpin: true,
    steerDeg: 24,
  };

  const next = buildMapSwitchShowroomState(redOpenState);
  assert.equal(next.paint, 'toronto-red');
  assert.equal(next.carModel, 'bmw-m4-f82');
  assert.equal(next.caliper, 'm-blue');
  assert.equal(next.studio, 'midnight');
  assert.equal(next.lightMode, 'full');
  assert.equal(next.doorsOpen, false);
  assert.equal(next.hoodOpen, false);
  assert.equal(next.wheelSpin, false);
  assert.equal(next.steerDeg, 0);
});

test('vehicle switch preserves selected paint and closes doors cleanly', () => {
  const redOpenState: ShowroomState = {
    ...DEFAULT_SHOWROOM_STATE,
    carModel: 'bmw-m4-gltf',
    paint: 'toronto-red',
    doorsOpen: true,
    hoodOpen: true,
    wheelSpin: true,
    steerDeg: -18,
  };

  const next = buildVehicleSwitchShowroomState(redOpenState, 'bmw-x7-m60i');
  assert.equal(next.carModel, 'bmw-x7-m60i');
  assert.equal(next.paint, 'toronto-red');
  assert.equal(next.doorsOpen, false);
  assert.equal(next.hoodOpen, false);
  assert.equal(next.wheelSpin, false);
  assert.equal(next.steerDeg, 0);
});

test('repair preserves selected paint, closes doors, and normalizes wall cameras', () => {
  const crashedState: ShowroomState = {
    ...DEFAULT_SHOWROOM_STATE,
    carModel: 'bmw-x7-m60i',
    paint: 'toronto-red',
    camera: 'wall-34',
    doorsOpen: true,
    hoodOpen: true,
    wheelSpin: true,
    steerDeg: 15,
  };

  const repaired = buildRepairShowroomState(crashedState);
  assert.equal(repaired.paint, 'toronto-red');
  assert.equal(repaired.carModel, 'bmw-x7-m60i');
  assert.equal(repaired.doorsOpen, false);
  assert.equal(repaired.hoodOpen, false);
  assert.equal(repaired.wheelSpin, false);
  assert.equal(repaired.steerDeg, 0);
  assert.equal(repaired.camera, 'chase');

  const cockpitRepaired = buildRepairShowroomState({
    ...crashedState,
    camera: 'cockpit',
  });
  assert.equal(cockpitRepaired.camera, 'cockpit');
  assert.equal(cockpitRepaired.paint, 'toronto-red');
  assert.equal(cockpitRepaired.doorsOpen, false);
});

test('paint material damage params restore exact factory gloss and matte/frozen finishes at crush=0', () => {
  const torontoRed = getPaintFinish('toronto-red');
  const redClean = computeDamagedPaintMaterialParams(torontoRed, 0);
  assert.equal(redClean.roughness, torontoRed.roughness);
  assert.equal(redClean.clearcoat, torontoRed.clearcoat);
  assert.equal(redClean.clearcoatRoughness, torontoRed.clearcoatRoughness);
  assert.equal(redClean.specularIntensity, 1.0);
  assert.equal(redClean.envMapIntensity, 1.24); // DRFT photoreal clearcoat sky streak (2026-12-26)

  const frozenBlue = getPaintFinish('frozen-blue');
  const matteClean = computeDamagedPaintMaterialParams(frozenBlue, 0);
  assert.equal(matteClean.roughness, frozenBlue.roughness);
  assert.equal(matteClean.clearcoat, frozenBlue.clearcoat);
  assert.equal(matteClean.clearcoatRoughness, frozenBlue.clearcoatRoughness);
  assert.equal(matteClean.specularIntensity, 0.62);
  assert.equal(matteClean.envMapIntensity, 0.82);

  const matteCrushed = computeDamagedPaintMaterialParams(frozenBlue, 0.8);
  assert.ok(matteCrushed.clearcoat <= frozenBlue.clearcoat);
  assert.ok(matteCrushed.roughness >= frozenBlue.roughness);
  assert.ok(matteCrushed.specularIntensity < 0.62);
});
