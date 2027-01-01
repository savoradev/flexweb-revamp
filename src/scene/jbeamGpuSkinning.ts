import * as THREE from 'three';
import { RigidPose } from './softBodyPhysics';

const JBEAM_TEX_WIDTH = 128;
const JBEAM_TEX_HEIGHT = 3; // Row 0: disp.xyz + dmg | Row 1: bend + abrasion | Row 2: node restPos.xyz
export const MAX_JBEAM_PANELS = 24;

/**
 * Shared GPU state for zero-CPU-lag 100% full-car JBeam soft-body vertex skinning.
 * Packs all 118+ JBeam node displacements, damage, plastic bend, abrasion, and exact rest positions
 * into a tiny 128x3 RGBA32F DataTexture uploaded once per frame (~1.5 KB).
 *
 * Computes 100% smooth C1 per-vertex deformed normals via the analytical 8-node hex deformation
 * Jacobian cofactor matrix in the vertex shader — completely eliminating flat-shaded low-poly squares!
 */
export class JBeamGpuSkinningState {
  public readonly nodeCount: number;
  public readonly texData: Float32Array;
  public readonly dataTexture: THREE.DataTexture;
  public readonly shadowDepthMaterial: THREE.MeshDepthMaterial;
  public readonly uniforms: {
    uJBeamTex: { value: THREE.DataTexture };
    uJBeamActive: { value: number };
    uPoseRight: { value: THREE.Vector3 };
    uPoseUp: { value: THREE.Vector3 };
    uPoseFwd: { value: THREE.Vector3 };
    uPoseOrigin: { value: THREE.Vector3 };
    uHingeAngles: { value: THREE.Vector4 };
    uFireSoot: { value: THREE.Vector2 };
    uCarScale: { value: THREE.Vector3 };
    uPanelDetached: { value: Float32Array };
    uWallClampZ: { value: number };
    uChassisSplitActive: { value: number };
    uChassisSplitZ: { value: number };
    uRearSplitOffset: { value: THREE.Vector3 };
    uRearSplitRot: { value: THREE.Matrix3 };
    uRainAmount: { value: number };
    uRainTime: { value: number };
    uRainSpeedMs: { value: number };
    uSnowAmount: { value: number };
    uSnowDirt: { value: number };
    uWiperAngle: { value: number };
    uWiperPrevAngle: { value: number };
    uWiperClear: { value: number };
    uWiperBounds: { value: THREE.Vector4 };
    uWiperZRange: { value: THREE.Vector2 };
    uWiperPivotXs: { value: THREE.Vector2 };
    uWiperTipRadii: { value: THREE.Vector2 };
    uWiperSlopeScale: { value: number };
  };

  private readonly patchedMaterials = new WeakSet<THREE.Material>();
  private readonly splitEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly splitMat4 = new THREE.Matrix4();
  private prevTexValid = false;
  private prevSplitActive = false;
  private prevSplitZ = -0.15;
  private prevSplitOx = 0;
  private prevSplitOy = 0;
  private prevSplitOz = 0;
  private prevSplitPitch = 0;
  private prevSplitYaw = 0;
  private prevSplitRoll = 0;

  constructor(nodeCount: number, restPositions?: Float32Array) {
    this.nodeCount = Math.min(JBEAM_TEX_WIDTH, nodeCount);
    this.texData = new Float32Array(JBEAM_TEX_WIDTH * JBEAM_TEX_HEIGHT * 4);
    if (restPositions) {
      this.setNodeRestPositions(restPositions);
    }

    this.dataTexture = new THREE.DataTexture(
      this.texData,
      JBEAM_TEX_WIDTH,
      JBEAM_TEX_HEIGHT,
      THREE.RGBAFormat,
      THREE.FloatType
    );
    this.dataTexture.minFilter = THREE.NearestFilter;
    this.dataTexture.magFilter = THREE.NearestFilter;
    this.dataTexture.generateMipmaps = false;
    this.dataTexture.unpackAlignment = 1;
    this.dataTexture.needsUpdate = true;

    this.uniforms = {
      uJBeamTex: { value: this.dataTexture },
      uJBeamActive: { value: 0 },
      uPoseRight: { value: new THREE.Vector3(1, 0, 0) },
      uPoseUp: { value: new THREE.Vector3(0, 1, 0) },
      uPoseFwd: { value: new THREE.Vector3(0, 0, 1) },
      uPoseOrigin: { value: new THREE.Vector3(0, 0.65, 0) },
      uHingeAngles: { value: new THREE.Vector4(0, 0, 0, 0) },
      uFireSoot: { value: new THREE.Vector2(0, 0) },
      uCarScale: { value: new THREE.Vector3(1, 1, 1) },
      uPanelDetached: { value: new Float32Array(MAX_JBEAM_PANELS) },
      uWallClampZ: { value: 1e6 },
      uChassisSplitActive: { value: 0 },
      uChassisSplitZ: { value: -0.15 },
      uRearSplitOffset: { value: new THREE.Vector3(0, 0, 0) },
      uRearSplitRot: { value: new THREE.Matrix3() },
      uRainAmount: { value: 0 },
      uRainTime: { value: 0 },
      uRainSpeedMs: { value: 0 },
      uSnowAmount: { value: 0 },
      uSnowDirt: { value: 0 },
      uWiperAngle: { value: 0 },
      uWiperPrevAngle: { value: 0 },
      uWiperClear: { value: 0 },
      // minX, maxX, cowlY, topY of the windshield (car-local metres).
      uWiperBounds: { value: new THREE.Vector4(-0.67, 0.67, 0.94, 1.42) },
      uWiperZRange: { value: new THREE.Vector2(0.37, 0.83) },
      // Tandem pivots [driver, passenger] + blade tip radii (metres).
      uWiperPivotXs: { value: new THREE.Vector2(0.26, -0.16) },
      uWiperTipRadii: { value: new THREE.Vector2(0.66, 0.5) },
      uWiperSlopeScale: { value: 1.13 },
    };

    // Dedicated GPU-deformed shadow depth material so real-time car shadows match crumpled bodywork!
    this.shadowDepthMaterial = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
    });
    patchMaterialForJBeamGpuSkinning(this.shadowDepthMaterial, this, false, true);
  }

  public setRainState(amount: number, timeSec: number, speedMs: number): void {
    this.uniforms.uRainAmount.value = amount;
    this.uniforms.uRainTime.value = timeSec;
    this.uniforms.uRainSpeedMs.value = speedMs;
  }

  /**
   * Snow cover on the bodywork (0..1 accumulation) + slush dirt spray
   * low on the car (0..1, builds while driving in snow). Evaluated in
   * the fragment shader from rest position/normal: top faces whiten
   * patchily first, wheel arches pack, sills/rear get brown-grey spray.
   */
  public setSnowState(amount: number, dirt: number): void {
    this.uniforms.uSnowAmount.value = Math.max(0, Math.min(1, amount));
    this.uniforms.uSnowDirt.value = Math.max(0, Math.min(1, dirt));
  }

  /**
   * Wiper clearing state for the windshield shader sector mask.
   * angle01/prevAngle01: blade sweep 0 parked..1 top (prev ~one
   * refill window ago, gives sweep direction); clearAmount: CPU-
   * smoothed 0..1 (rises while sweeping, decays ~1.5 s after park so
   * drops/snow refill gradually instead of popping back).
   */
  public setWiperState(
    angle01: number,
    prevAngle01: number,
    clearAmount: number,
    bounds: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number } | null,
    pivotXs: readonly [number, number],
    tipRadii: readonly [number, number]
  ): void {
    this.uniforms.uWiperAngle.value = Math.max(0, Math.min(1, angle01));
    this.uniforms.uWiperPrevAngle.value = Math.max(0, Math.min(1, prevAngle01));
    this.uniforms.uWiperClear.value = Math.max(0, Math.min(1, clearAmount));
    if (bounds) {
      // Sector origin = wiper pivot height: glass bottom edge minus
      // the rig's 35 mm down-slope pivot drop (vertical component).
      this.uniforms.uWiperBounds.value.set(bounds.minX, bounds.maxX, bounds.minY - 0.006, bounds.maxY);
      this.uniforms.uWiperZRange.value.set(bounds.minZ - 0.05, bounds.maxZ + 0.05);
      const dy = Math.max(0.1, bounds.maxY - bounds.minY);
      const dz = Math.max(0.02, bounds.maxZ - bounds.minZ);
      this.uniforms.uWiperSlopeScale.value = Math.hypot(dy, dz) / dy;
    }
    this.uniforms.uWiperPivotXs.value.set(pivotXs[0], pivotXs[1]);
    this.uniforms.uWiperTipRadii.value.set(tipRadii[0], tipRadii[1]);
  }

  public setNodeRestPositions(restPositions: Float32Array): void {
    const row2Base = JBEAM_TEX_WIDTH * 2 * 4;
    const count = Math.min(this.nodeCount, Math.floor(restPositions.length / 3));
    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const r2 = row2Base + i * 4;
      this.texData[r2] = restPositions[i3];
      this.texData[r2 + 1] = restPositions[i3 + 1];
      this.texData[r2 + 2] = restPositions[i3 + 2];
      this.texData[r2 + 3] = 1;
    }
    this.prevTexValid = false;
    if (this.dataTexture) {
      this.dataTexture.needsUpdate = true;
    }
  }

  public setCarScale(sx: number, sy: number, sz: number): void {
    this.uniforms.uCarScale.value.set(sx, sy, sz);
  }

  public setActive(active: boolean): void {
    this.uniforms.uJBeamActive.value = active ? 1 : 0;
  }

  public setWallClampZ(clampZ: number): void {
    this.uniforms.uWallClampZ.value = clampZ;
  }

  public setChassisSplit(
    active: boolean,
    splitZ: number,
    ox: number,
    oy: number,
    oz: number,
    pitch: number,
    yaw: number,
    roll: number
  ): void {
    if (!active && !this.prevSplitActive) return;
    if (
      active === this.prevSplitActive &&
      splitZ === this.prevSplitZ &&
      ox === this.prevSplitOx &&
      oy === this.prevSplitOy &&
      oz === this.prevSplitOz &&
      pitch === this.prevSplitPitch &&
      yaw === this.prevSplitYaw &&
      roll === this.prevSplitRoll
    ) {
      return;
    }
    this.prevSplitActive = active;
    this.prevSplitZ = splitZ;
    this.prevSplitOx = ox;
    this.prevSplitOy = oy;
    this.prevSplitOz = oz;
    this.prevSplitPitch = pitch;
    this.prevSplitYaw = yaw;
    this.prevSplitRoll = roll;
    this.uniforms.uChassisSplitActive.value = active ? 1 : 0;
    this.uniforms.uChassisSplitZ.value = splitZ;
    this.uniforms.uRearSplitOffset.value.set(ox, oy, oz);
    if (active) {
      this.splitEuler.set(pitch, yaw, roll, 'YXZ');
      this.splitMat4.makeRotationFromEuler(this.splitEuler);
      this.uniforms.uRearSplitRot.value.setFromMatrix4(this.splitMat4);
    } else {
      this.uniforms.uRearSplitRot.value.identity();
    }
  }

  public setPanelDetached(panelCode: number, detached: boolean): void {
    if (panelCode >= 0 && panelCode < MAX_JBEAM_PANELS) {
      this.uniforms.uPanelDetached.value[panelCode] = detached ? 1 : 0;
    }
  }

  public clearDetachedPanels(): void {
    this.uniforms.uPanelDetached.value.fill(0);
  }

  public uploadNodeState(
    nodeDisp: Float32Array,
    nodeDmg: Float32Array,
    nodeBend: Float32Array,
    nodeAbrasion: Float32Array,
    pose: RigidPose,
    hoodAngle: number,
    doorLAngle: number,
    doorRAngle: number,
    trunkAngle: number,
    fireIntensity: number,
    sootBase: number
  ): void {
    const data = this.texData;
    const count = Math.min(this.nodeCount, nodeDmg.length);
    const row1Base = JBEAM_TEX_WIDTH * 4;
    let dirty = !this.prevTexValid;

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const i4 = i * 4;
      const dx = nodeDisp[i3];
      const dy = nodeDisp[i3 + 1];
      const dz = nodeDisp[i3 + 2];
      const dmg = nodeDmg[i];
      const r1 = row1Base + i4;
      const bend = nodeBend[i];
      const abr = nodeAbrasion[i];

      if (
        !dirty &&
        (Math.abs(data[i4] - dx) > 1e-4 ||
          Math.abs(data[i4 + 1] - dy) > 1e-4 ||
          Math.abs(data[i4 + 2] - dz) > 1e-4 ||
          Math.abs(data[i4 + 3] - dmg) > 5e-4 ||
          Math.abs(data[r1] - bend) > 5e-4 ||
          Math.abs(data[r1 + 1] - abr) > 5e-4)
      ) {
        dirty = true;
      }

      data[i4] = dx;
      data[i4 + 1] = dy;
      data[i4 + 2] = dz;
      data[i4 + 3] = dmg;

      data[r1] = bend;
      data[r1 + 1] = abr;
      data[r1 + 2] = 0;
      data[r1 + 3] = 0;
    }
    if (dirty) {
      this.prevTexValid = true;
      this.dataTexture.needsUpdate = true;
    }

    this.uniforms.uPoseRight.value.set(pose.rx, pose.ry, pose.rz);
    this.uniforms.uPoseUp.value.set(pose.ux, pose.uy, pose.uz);
    this.uniforms.uPoseFwd.value.set(pose.fx, pose.fy, pose.fz);
    this.uniforms.uPoseOrigin.value.set(pose.x, pose.y, pose.z);
    this.uniforms.uHingeAngles.value.set(hoodAngle, doorLAngle, doorRAngle, trunkAngle);
    this.uniforms.uFireSoot.value.set(fireIntensity, sootBase);
  }

  public reset(): void {
    // Zero ONLY rows 0 and 1 (preserve Row 2 rest node positions!)
    const rows01Len = JBEAM_TEX_WIDTH * 2 * 4;
    this.texData.fill(0, 0, rows01Len);
    this.prevTexValid = false;
    this.dataTexture.needsUpdate = true;
    this.uniforms.uJBeamActive.value = 0;
    this.uniforms.uPoseRight.value.set(1, 0, 0);
    this.uniforms.uPoseUp.value.set(0, 1, 0);
    this.uniforms.uPoseFwd.value.set(0, 0, 1);
    this.uniforms.uPoseOrigin.value.set(0, 0.65, 0);
    this.uniforms.uHingeAngles.value.set(0, 0, 0, 0);
    this.uniforms.uFireSoot.value.set(0, 0);
    this.uniforms.uPanelDetached.value.fill(0);
    this.uniforms.uWallClampZ.value = 1e6;
    this.prevSplitActive = false;
    this.prevSplitZ = -0.15;
    this.prevSplitOx = 0;
    this.prevSplitOy = 0;
    this.prevSplitOz = 0;
    this.prevSplitPitch = 0;
    this.prevSplitYaw = 0;
    this.prevSplitRoll = 0;
    this.uniforms.uChassisSplitActive.value = 0;
    this.uniforms.uChassisSplitZ.value = -0.15;
    this.uniforms.uRearSplitOffset.value.set(0, 0, 0);
    this.uniforms.uRearSplitRot.value.identity();
  }

  public patchMaterial(mat: THREE.Material, isCarPaint = false): void {
    if (this.patchedMaterials.has(mat)) return;
    this.patchedMaterials.add(mat);
    patchMaterialForJBeamGpuSkinning(mat, this, isCarPaint, false);
  }

  public dispose(): void {
    this.dataTexture.dispose();
    this.shadowDepthMaterial.dispose();
  }
}

const JBEAM_VERT_COMMON = `
uniform sampler2D uJBeamTex;
uniform float uJBeamActive;
uniform vec3 uPoseRight;
uniform vec3 uPoseUp;
uniform vec3 uPoseFwd;
uniform vec3 uPoseOrigin;
uniform vec4 uHingeAngles;
uniform vec2 uFireSoot;
uniform vec3 uCarScale;
uniform float uPanelDetached[${MAX_JBEAM_PANELS}];
uniform float uWallClampZ;
uniform float uChassisSplitActive;
uniform float uChassisSplitZ;
uniform vec3 uRearSplitOffset;
uniform mat3 uRearSplitRot;
uniform float uSnowAmount;

attribute vec3 aRestCarPos;
attribute vec4 aNodeIdx0;
attribute vec4 aNodeW0;
attribute vec4 aNodeIdx1;
attribute vec4 aNodeW1;
attribute vec4 aJBeamMeta;

varying float vJBeamDmg;
varying float vJBeamSoot;
varying vec3 vJBeamRestPos;
varying vec3 vJBeamRestNorm;
varying float vJBeamCreaseWave;
varying float vJBeamImpactAngle;
varying float vJBeamBend;

// Snow layer thickness (m) on top panels: a dusting is paint-flat,
// the deep phase piles up to ~4.5 cm on hood/trunk and ~3 cm on the
// roof/glass so the silhouette itself grows (Hugo 2026-12-27: snow
// must be able to build higher on the bodywork). Zones mirror the
// fragment snow mask (hood/trunk positional, roof facing-gated so
// the headliner never rises).
float jbeamSnowThickness(vec3 restPos, float restNormY) {
  if (uSnowAmount <= 0.01) return 0.0;
  float zoneHood = smoothstep(0.95, 1.25, restPos.z) * smoothstep(0.70, 0.84, restPos.y);
  float zoneTrunk = smoothstep(1.35, 1.65, -restPos.z) * smoothstep(0.80, 0.92, restPos.y);
  float zoneRoof = smoothstep(1.22, 1.32, restPos.y) *
    smoothstep(0.06, 0.36, restNormY) * 0.7;
  float zone = max(zoneHood, max(zoneRoof, zoneTrunk));
  float depth = smoothstep(0.35, 1.0, uSnowAmount);
  return zone * (0.008 * uSnowAmount + 0.037 * depth);
}

vec4 jbeamFetchRow0(float idx) {
  return texelFetch(uJBeamTex, ivec2(int(idx + 0.5), 0), 0);
}
vec4 jbeamFetchRow1(float idx) {
  return texelFetch(uJBeamTex, ivec2(int(idx + 0.5), 1), 0);
}
vec4 jbeamFetchRow2(float idx) {
  return texelFetch(uJBeamTex, ivec2(int(idx + 0.5), 2), 0);
}

// Sheet-metal guard: a cage corner whose displacement deviates wildly from
// its cell mean is a torn/ejected node; following it stretched triangles
// into multi-metre wings. Clamp the deviation so the panel folds or tears
// visually instead of stretching. Normal crush gradients stay well under.
vec3 jbeamClampDispDev(vec3 dev) {
  float len = length(dev);
  return len > 1.25 ? dev * (1.25 / len) : dev;
}

// Smooth C1 Hermite bell & its exact derivative with respect to z (zero polygon faceting!)
vec2 jbeamBell(float z, float center, float invHalfW) {
  float d = (z - center) * invHalfW;
  float ad = abs(d);
  if (ad >= 1.0) return vec2(0.0, 0.0);
  float u = 1.0 - ad;
  float val = u * u * (3.0 - 2.0 * u);
  float dValDu = 6.0 * u * (1.0 - u);
  float duDz = (d >= 0.0 ? -1.0 : 1.0) * invHalfW;
  return vec2(val, dValDu * duDz);
}

// Smooth C2 macro sheet-metal fold: returns (foldVal, dFold/dPhase) with wide smooth curvature (zero vertex aliasing!)
vec2 jbeamRidge(float phase, float eps) {
  float s = sin(phase);
  float c = cos(phase);
  float r = sqrt(s * s + eps);
  float val = (1.0 - r) * 2.0 - 1.0;
  float dValDPhase = -2.0 * (s * c) / r;
  return vec2(val, dValDPhase);
}

struct JBeamDeformResult {
  vec3 posDelta;
  mat3 normalMat;
  float combined;
  float bend;
  float soot;
  float creaseWave;
  float impactAngle;
  bool applied;
};

JBeamDeformResult jbeamEvaluateDeform() {
  JBeamDeformResult res;
  res.posDelta = vec3(0.0);
  res.normalMat = mat3(1.0);
  res.combined = 0.0;
  res.bend = 0.0;
  res.soot = 0.0;
  res.creaseWave = 0.5;
  res.impactAngle = 0.0;
  res.applied = false;

  if (uJBeamActive <= 0.5) return res;

  int pCode = int(aJBeamMeta.x + 0.5);
  float detachedFlag = (pCode >= 0 && pCode < ${MAX_JBEAM_PANELS}) ? uPanelDetached[pCode] : 0.0;

  vec4 d0 = jbeamFetchRow0(aNodeIdx0.x);
  vec4 d1 = jbeamFetchRow0(aNodeIdx0.y);
  vec4 d2 = jbeamFetchRow0(aNodeIdx0.z);
  vec4 d3 = jbeamFetchRow0(aNodeIdx0.w);
  vec4 d4 = jbeamFetchRow0(aNodeIdx1.x);
  vec4 d5 = jbeamFetchRow0(aNodeIdx1.y);
  vec4 d6 = jbeamFetchRow0(aNodeIdx1.z);
  vec4 d7 = jbeamFetchRow0(aNodeIdx1.w);

  vec3 dMean = 0.125 * (d0.xyz + d1.xyz + d2.xyz + d3.xyz + d4.xyz + d5.xyz + d6.xyz + d7.xyz);
  d0.xyz = dMean + jbeamClampDispDev(d0.xyz - dMean);
  d1.xyz = dMean + jbeamClampDispDev(d1.xyz - dMean);
  d2.xyz = dMean + jbeamClampDispDev(d2.xyz - dMean);
  d3.xyz = dMean + jbeamClampDispDev(d3.xyz - dMean);
  d4.xyz = dMean + jbeamClampDispDev(d4.xyz - dMean);
  d5.xyz = dMean + jbeamClampDispDev(d5.xyz - dMean);
  d6.xyz = dMean + jbeamClampDispDev(d6.xyz - dMean);
  d7.xyz = dMean + jbeamClampDispDev(d7.xyz - dMean);

  vec4 da = jbeamFetchRow0(aJBeamMeta.y);
  vec4 db = jbeamFetchRow0(aJBeamMeta.z);
  vec4 ba = jbeamFetchRow1(aJBeamMeta.y);
  vec4 bb = jbeamFetchRow1(aJBeamMeta.z);

  float dmg = 0.5 * (da.w + db.w);
  float bend = max(ba.x, bb.x);
  float combined = min(1.38, dmg + bend * 0.65);
  res.combined = combined;
  res.bend = bend;

  // Map vehicle rest coordinate proportionally into canonical M4 JBeam space for creases & soot
  float rx = aRestCarPos.x * uCarScale.x;
  float ry = aRestCarPos.y * uCarScale.y;
  float rz = 2.397 - (2.397 - aRestCarPos.z) * uCarScale.z;

  if (uFireSoot.y > 0.005 && rz > 0.35) {
    float sx = rx * 0.85;
    float sz = rz - 1.55;
    float engProx = max(0.0, 1.0 - sqrt(sx * sx + sz * sz) * 0.72);
    res.soot = min(1.0, engProx * engProx * uFireSoot.y);
  }

  if (detachedFlag >= 0.5) return res;

  // Fetch exact rest positions of the 8 cage corners so Jacobian & SUV lever-arms are 100% exact!
  vec3 r0 = jbeamFetchRow2(aNodeIdx0.x).xyz;
  vec3 r1 = jbeamFetchRow2(aNodeIdx0.y).xyz;
  vec3 r2 = jbeamFetchRow2(aNodeIdx0.z).xyz;
  vec3 r3 = jbeamFetchRow2(aNodeIdx0.w).xyz;
  vec3 r4 = jbeamFetchRow2(aNodeIdx1.x).xyz;
  vec3 r5 = jbeamFetchRow2(aNodeIdx1.y).xyz;
  vec3 r6 = jbeamFetchRow2(aNodeIdx1.z).xyz;
  vec3 r7 = jbeamFetchRow2(aNodeIdx1.w).xyz;

  vec3 rCage =
    r0 * aNodeW0.x + r1 * aNodeW0.y + r2 * aNodeW0.z + r3 * aNodeW0.w +
    r4 * aNodeW1.x + r5 * aNodeW1.y + r6 * aNodeW1.z + r7 * aNodeW1.w;

  vec3 disp =
    d0.xyz * aNodeW0.x + d1.xyz * aNodeW0.y + d2.xyz * aNodeW0.z + d3.xyz * aNodeW0.w +
    d4.xyz * aNodeW1.x + d5.xyz * aNodeW1.y + d6.xyz * aNodeW1.z + d7.xyz * aNodeW1.w;

  // Rotate any exterior lever arm (e.g. tall X7 SUV roof above M4 cage top) cleanly with the 6-DOF car pose!
  vec3 lever = aRestCarPos - rCage;
  vec3 rotatedLever = uPoseRight * lever.x + uPoseUp * lever.y + uPoseFwd * lever.z;
  disp += rotatedLever - lever;

  // Compute continuous trilinear 3D deformation gradient F = [colX, colY, colZ] evaluated AT vertex (u, v, s)!
  // Blending continuous local partials with cell average eliminates blocky hex-cell boundary creases!
  vec3 p0 = r0 + d0.xyz;
  vec3 p1 = r1 + d1.xyz;
  vec3 p2 = r2 + d2.xyz;
  vec3 p3 = r3 + d3.xyz;
  vec3 p4 = r4 + d4.xyz;
  vec3 p5 = r5 + d5.xyz;
  vec3 p6 = r6 + d6.xyz;
  vec3 p7 = r7 + d7.xyz;

  float trU = clamp(aNodeW0.y + aNodeW0.w + aNodeW1.y + aNodeW1.w, 0.0, 1.0);
  float trV = clamp(aNodeW1.x + aNodeW1.y + aNodeW1.z + aNodeW1.w, 0.0, 1.0);
  float trS = clamp(aNodeW0.x + aNodeW0.y + aNodeW1.x + aNodeW1.y, 0.0, 1.0);

  float spanX = max(0.14, 0.25 * ((r1.x - r0.x) + (r3.x - r2.x) + (r5.x - r4.x) + (r7.x - r6.x)));
  float spanY = max(0.14, 0.25 * ((r4.y - r0.y) + (r5.y - r1.y) + (r6.y - r2.y) + (r7.y - r3.y)));
  float spanZ = max(0.14, 0.25 * ((r0.z - r2.z) + (r1.z - r3.z) + (r4.z - r6.z) + (r5.z - r7.z)));

  vec3 avgX = 0.25 * ((p1 - p0) + (p3 - p2) + (p5 - p4) + (p7 - p6));
  vec3 avgY = 0.25 * ((p4 - p0) + (p5 - p1) + (p6 - p2) + (p7 - p3));
  vec3 avgZ = 0.25 * ((p0 - p2) + (p1 - p3) + (p4 - p6) + (p5 - p7));

  vec3 locX = mix(mix(p3 - p2, p1 - p0, trS), mix(p7 - p6, p5 - p4, trS), trV);
  vec3 locY = mix(mix(p6 - p2, p7 - p3, trU), mix(p4 - p0, p5 - p1, trU), trS);
  vec3 locZ = mix(mix(p0 - p2, p1 - p3, trU), mix(p4 - p6, p5 - p7, trU), trV);

  vec3 colX = mix(avgX, locX, 0.68) / spanX;
  vec3 colY = mix(avgY, locY, 0.68) / spanY;
  vec3 colZ = mix(avgZ, locZ, 0.68) / spanZ;

  // Derive local impact direction & left-right damage asymmetry directly from live 3D hex cell strain!
  float shearXZ = dot(colX, colZ);
  float latDmgGrad = (d1.w + d3.w + d5.w + d7.w) - (d0.w + d2.w + d4.w + d6.w);
  float longStrain = clamp(1.0 - length(colZ), -0.6, 0.85);
  float impactAngle = atan(shearXZ * 2.4 + latDmgGrad * 1.15, max(0.28, abs(longStrain) + 0.38));
  res.impactAngle = impactAngle;

  // Smooth low-frequency C2 macro buckling ONLY in vertex shader (high-frequency creases run per-pixel in fragment!)
  // This completely eliminates coarse triangular faceting and sawtooth polygon edges on hood, fenders, and doors!
  float ca = cos(impactAngle + 0.19);
  float sa = sin(impactAngle + 0.19);
  float uImp = rx * ca - rz * sa;
  float vImp = rx * sa + rz * ca;
  float warpU = uImp + 0.08 * sin(vImp * 2.2 + ry * 2.4 + latDmgGrad * 0.9);
  float warpV = vImp + 0.07 * cos(uImp * 2.4 - ry * 2.0 - shearXZ * 1.1);

  float ph1 = warpU * 2.25 + warpV * 2.75 + 0.37;
  float ph2 = warpU * 3.10 - warpV * 2.65 + ry * 1.65 - 0.51;
  vec2 rdg1 = jbeamRidge(ph1, 0.22);
  vec2 rdg2 = jbeamRidge(ph2, 0.28);

  float ridgeVal = rdg1.x * 0.64 + rdg2.x * 0.36;
  float dRidgeDu = rdg1.y * (2.25 * 0.64) + rdg2.y * (3.10 * 0.36);
  float dRidgeDv = rdg1.y * (2.75 * 0.64) - rdg2.y * (2.65 * 0.36);
  float dRidgeDx = dRidgeDu * ca + dRidgeDv * sa;
  float dRidgeDz = -dRidgeDu * sa + dRidgeDv * ca;

  float asymWave = sin(warpU * 1.95 + warpV * 0.95 + 0.64) + 0.28 * cos(warpU * 3.1 - warpV * 1.9);
  float dAsymDx = (cos(warpU * 1.95 + warpV * 0.95 + 0.64) * 1.95 - 0.28 * sin(warpU * 3.1 - warpV * 1.9) * 3.1) * ca;
  res.creaseWave = clamp(0.5 - 0.5 * ridgeVal, 0.0, 1.0);

  // Hinged panel rotations. Hood (Hugo 2026-12-26): rigid blend about the
  // rear hinge line. The old additive form (fully-crushed cage disp +
  // up*sin*lever - fwd*(1-cos)*lever, missing the ry rotation terms and
  // double-counting crush) collapsed the raised chord from 1.60 m to
  // ~0.68 m at 100 km/h — a flat crumpled sheet. Now the panel rotates as
  // a rigid stamped hood keeping its crown, with 25% of the crush crumple
  // retained inside the rotated frame. Mirror: hoodPanel.ts. Closed hood
  // (theta = 0) is untouched.
  float hoodOpenBlend = 0.0;
  vec3 hoodNormal = uPoseUp;
  vec3 hoodTangent = uPoseFwd;
  if (pCode == 1 && uHingeAngles.x > 0.005) {
    float theta = uHingeAngles.x;
    float sH = sin(theta);
    float cH = cos(theta);
    hoodOpenBlend = smoothstep(0.05, 0.35, theta) * 0.92;
    hoodNormal = uPoseUp * cH - uPoseFwd * sH;
    hoodTangent = uPoseUp * sH + uPoseFwd * cH;
    if (hoodOpenBlend > 0.0) {
      vec3 restP = aRestCarPos;
      vec3 rigidPos = uPoseOrigin
        + uPoseRight * restP.x
        + uPoseUp * (restP.y - 0.65)
        + uPoseFwd * restP.z;
      vec3 crushW = restP + disp - rigidPos;
      vec3 crushL = vec3(
        dot(crushW, uPoseRight),
        dot(crushW, uPoseUp),
        dot(crushW, uPoseFwd)
      );
      // Hinge line in actual rest coords (canonical z 0.72 / y 0.94).
      float hingeY = 0.94 / max(0.2, uCarScale.y);
      float hingeZ = 2.397 - (2.397 - 0.72) / max(0.2, uCarScale.z);
      vec3 local = vec3(
        restP.x + 0.25 * crushL.x,
        restP.y - hingeY + 0.25 * crushL.y,
        restP.z - hingeZ + 0.25 * crushL.z
      );
      vec3 rot = vec3(
        local.x,
        local.y * cH + local.z * sH,
        -local.y * sH + local.z * cH
      );
      vec3 targetPos = uPoseOrigin
        + uPoseRight * rot.x
        + uPoseUp * (hingeY + rot.y - 0.65)
        + uPoseFwd * (hingeZ + rot.z);
      disp = mix(disp, targetPos - restP, hoodOpenBlend);
      // Normal columns rotate with the panel instead of the old colZ hack,
      // so the crown shading lifts with the hood.
      colX = mix(colX, uPoseRight, hoodOpenBlend);
      colY = mix(colY, hoodNormal, hoodOpenBlend);
      colZ = mix(colZ, hoodTangent, hoodOpenBlend);
    }
  } else if ((pCode == 8 || pCode == 10) && uHingeAngles.y > 0.005) {
    float hLever = max(0.0, 0.74 - rz);
    float sD = sin(uHingeAngles.y);
    float cD = 1.0 - cos(uHingeAngles.y);
    disp += uPoseRight * (sD * hLever) + uPoseFwd * (cD * hLever * 0.5);
    if (rz < 0.74) {
      colZ += (-uPoseRight * sD - uPoseFwd * (cD * 0.5)) * uCarScale.z;
    }
  } else if ((pCode == 9 || pCode == 11) && uHingeAngles.z > 0.005) {
    float hLever = max(0.0, 0.74 - rz);
    float sD = sin(uHingeAngles.z);
    float cD = 1.0 - cos(uHingeAngles.z);
    disp += -uPoseRight * (sD * hLever) + uPoseFwd * (cD * hLever * 0.5);
    if (rz < 0.74) {
      colZ += (uPoseRight * sD - uPoseFwd * (cD * 0.5)) * uCarScale.z;
    }
  } else if (pCode == 13 && uHingeAngles.w > 0.005) {
    float hLever = max(0.0, -1.65 - rz);
    float sT = sin(uHingeAngles.w);
    float cT = 1.0 - cos(uHingeAngles.w);
    disp += uPoseUp * (sT * hLever) + uPoseFwd * (cT * hLever);
    if (rz < -1.65) {
      colZ += (-uPoseUp * sT - uPoseFwd * cT) * uCarScale.z;
    }
  }

  // Smooth C2 asymmetric automotive sheet-metal buckling (+ exact analytical Jacobian normals & panel/wheelhouse clearance!)
  if (combined > 0.028 && (rz > 0.12 || rz < -1.45 || combined > 0.06 || pCode == 8 || pCode == 9 || pCode == 12 || pCode == 13)) {
    float d2s = combined * min(1.22, combined * 1.42);
    float sideSignPanel = (pCode == 2 || pCode == 8 || pCode == 16 || pCode == 18) ? 1.0 : -1.0;
    float clearGate = smoothstep(0.08, 0.55, combined);

    if (pCode == 1) {
      // Stamped aluminum hood: continuous 3-crest asymmetrical accordion fold + upward skin clearance (zero engine clipping!)
      float hoodBendGate = smoothstep(0.11, 0.62, bend);
      float noseEdgeMask = smoothstep(1.80, 2.28, rz);
      float shiftZ = clamp(latDmgGrad * 0.16 + shearXZ * 0.20, -0.24, 0.24);
      vec2 frontBell = jbeamBell(rz, 2.02 + shiftZ * 0.42, 2.45);
      vec2 midBell = jbeamBell(rz, 1.48 + shiftZ, 2.55);
      vec2 secondaryBell = jbeamBell(rz, 1.04 + shiftZ * 0.58, 3.05);
      // Hugo 2026-12-26: crease amplitudes roughly doubled (mid crest was
      // capped near 6cm, invisible next to the nodal fold) + lateral edge
      // curl so the hood sides lift instead of sagging below the centre.
      float kFront = -(0.04 + bend * 0.055) * hoodBendGate;
      float kMid = (0.06 + bend * 0.09) * hoodBendGate;
      float kSec = -(0.02 + bend * 0.03) * hoodBendGate;
      float rAmp = (0.006 * noseEdgeMask * combined) + (0.02 * hoodBendGate);
      float skinClearance = 0.016 * clearGate;
      float edgeCurl =
        smoothstep(0.42, 0.72, abs(rx)) * (1.0 - smoothstep(0.8, 0.98, abs(rx))) *
        (0.04 + bend * 0.07) * hoodBendGate * (midBell.x + 0.5 * secondaryBell.x);
      float hoodUp =
        skinClearance +
        frontBell.x * kFront +
        midBell.x * kMid +
        secondaryBell.x * kSec +
        edgeCurl +
        ridgeVal * rAmp +
        asymWave * 0.012 * hoodBendGate;
      float dHoodDz =
        (frontBell.y * kFront + midBell.y * kMid + secondaryBell.y * kSec + dRidgeDz * rAmp) * uCarScale.z;
      float dHoodDx = (dRidgeDx * rAmp + dAsymDx * 0.012 * hoodBendGate) * uCarScale.x;
      // Creases displace along the (possibly raised) hood normal, not
      // world up, so the crown/creases stay on the lifted panel.
      disp += hoodNormal * hoodUp - hoodTangent * (frontBell.x * (0.012 * noseEdgeMask * combined + 0.032 * hoodBendGate));
      colZ += hoodNormal * dHoodDz;
      colX += hoodNormal * dHoodDx;
    } else if (pCode == 2 || pCode == 3) {
      // Front fender: continuous diagonal crown buckling + strict outward wheelhouse clearance so deformed arch never slices tire!
      vec2 archBell = jbeamBell(rz, 1.44 + clamp(latDmgGrad * 0.12, -0.14, 0.14), 1.98);
      vec2 noseBell = jbeamBell(rz, 1.96, 2.55);
      float wheelArchMask = smoothstep(0.92, 0.42, ry) * archBell.x;
      float crownMask = smoothstep(0.58, 0.88, ry);
      float kArch = sideSignPanel * (d2s * 0.026 + bend * 0.038);
      float kNoseIn = -sideSignPanel * (d2s * 0.016 + bend * 0.014);
      float wheelClearOut = sideSignPanel * (0.028 * clearGate * wheelArchMask);
      float rAmpLat = 0.0086 * d2s;
      float rAmpUp = 0.0065 * d2s;
      float outerClear = sideSignPanel * 0.013 * clearGate;
      float crownLift = crownMask * archBell.x * (0.014 * d2s + 0.022 * bend);
      disp +=
        uPoseRight * (outerClear + wheelClearOut + archBell.x * kArch + noseBell.x * kNoseIn + ridgeVal * rAmpLat) +
        uPoseUp * (crownLift + ridgeVal * rAmpUp + wheelArchMask * 0.012 * clearGate - noseBell.x * (d2s * 0.016 + bend * 0.012));
      colZ +=
        (uPoseRight * (archBell.y * kArch + noseBell.y * kNoseIn + dRidgeDz * rAmpLat) +
          uPoseUp * (crownMask * archBell.y * (0.014 * d2s + 0.022 * bend) + dRidgeDz * rAmpUp - noseBell.y * (d2s * 0.016 + bend * 0.012))) * uCarScale.z;
      colX += (uPoseRight * (dRidgeDx * rAmpLat) + uPoseUp * (dRidgeDx * rAmpUp)) * uCarScale.x;
    } else if (pCode == 4 || pCode == 5 || pCode == 16 || pCode == 17) {
      // Front bumper fascia & grille: smooth continuous macro fold while staying proud of inner radSupport
      float rAmp = 0.0095 * combined + 0.0062 * d2s;
      float hitOffsetX = clamp(latDmgGrad * 0.28, -0.45, 0.45);
      vec2 impactCave = jbeamBell(rx - hitOffsetX, 0.0, 1.85);
      float inwardCave = combined * (0.024 + 0.028 * impactCave.x) + d2s * (0.016 + 0.016 * impactCave.x);
      disp += uPoseUp * (-(combined * 0.011 + d2s * 0.012 + asymWave * (combined * 0.0046 + d2s * 0.0054)) + ridgeVal * rAmp * 0.52)
            - uPoseFwd * (inwardCave - 0.013 * clearGate)
            + uPoseRight * (ridgeVal * rAmp * 0.72);
      colX += (-uPoseUp * (dAsymDx * (combined * 0.0046 + d2s * 0.0054) - dRidgeDx * rAmp * 0.52) + uPoseRight * (dRidgeDx * rAmp * 0.72)) * uCarScale.x;
      colZ += (uPoseUp * (dRidgeDz * rAmp * 0.52) + uPoseRight * (dRidgeDz * rAmp * 0.72)) * uCarScale.z;
    } else if (pCode == 6) {
      // Radiator support & crash bar: recessed cleanly behind outer bumper & below hood to avoid panel interpenetration
      float frontBias = clamp((rz - 1.45) * 1.17647059, 0.0, 1.0);
      float sgn = rx >= 0.0 ? 1.0 : -1.0;
      disp += -uPoseFwd * (0.025 * clearGate + d2s * (0.044 + 0.072 * frontBias))
            - uPoseRight * (sgn * d2s * 0.032 * frontBias)
            - uPoseUp * (0.026 * clearGate + d2s * 0.034);
    } else if (pCode == 7) {
      // Engine block & subframe: tuck cleanly downward/rearward beneath folded hood
      float frontBias = clamp((rz - 0.95) * 0.86956522, 0.0, 1.0);
      float twist = asymWave * d2s * 0.014;
      disp += -uPoseFwd * (0.022 * clearGate + d2s * (0.034 + 0.064 * frontBias))
            + uPoseRight * (twist * 0.45)
            - uPoseUp * (0.028 * clearGate + d2s * (0.030 + 0.038 * frontBias) + twist * 0.35);
    } else if (pCode == 8 || pCode == 9) {
      // Doors: continuous beltline wave & pocket deformation following frontal/side impact energy
      vec2 seamBell = jbeamBell(rz, 0.56, 2.08);
      vec2 sidePocket = jbeamBell(rz, -0.05 + clamp(shearXZ * 0.26, -0.26, 0.26), 1.85);
      float kDoorOut = sideSignPanel * (bend * 0.040 + d2s * 0.020);
      float kDoorIn = -sideSignPanel * (d2s * 0.048 + bend * 0.030);
      float rAmp = 0.0088 * d2s;
      disp +=
        uPoseRight * (sideSignPanel * 0.007 * clearGate + seamBell.x * kDoorOut + sidePocket.x * kDoorIn + ridgeVal * rAmp) +
        uPoseUp * (ridgeVal * rAmp * 0.40);
      colZ +=
        (uPoseRight * (seamBell.y * kDoorOut + sidePocket.y * kDoorIn + dRidgeDz * rAmp) +
          uPoseUp * (dRidgeDz * rAmp * 0.40)) * uCarScale.z;
      colX += (uPoseRight * (dRidgeDx * rAmp) + uPoseUp * (dRidgeDx * rAmp * 0.40)) * uCarScale.x;
    } else if (pCode == 12) {
      // Roof skin: smooth asymmetric oil-canning & windshield-header buckling on 150-200 km/h frontal/pole & rollovers
      vec2 roofBell = jbeamBell(rz, 0.14 + clamp(shearXZ * 0.20, -0.20, 0.20), 1.82);
      vec2 headerBell = jbeamBell(rz, 0.62, 2.85);
      float kRoof = -(bend * 0.090 + d2s * 0.065) + asymWave * 0.012 * d2s;
      float kHeader = -(bend * 0.030 + d2s * 0.020);
      float rAmp = 0.0078 * d2s;
      disp += uPoseUp * (roofBell.x * kRoof + headerBell.x * kHeader + ridgeVal * rAmp);
      colZ += uPoseUp * (roofBell.y * kRoof + headerBell.y * kHeader + dRidgeDz * rAmp) * uCarScale.z;
      colX += uPoseUp * (roofBell.x * dAsymDx * 0.012 * d2s + dRidgeDx * rAmp) * uCarScale.x;
    } else if (pCode == 13) {
      // Trunk lid + attached Performance CS spoiler & mounting stanchions deform together on rear impacts
      vec2 trunkBell = jbeamBell(rz, -1.96, 2.30);
      float kTrunkUp = (bend * 0.030 + d2s * 0.022);
      float rAmp = 0.0065 * d2s;
      disp += uPoseUp * (trunkBell.x * kTrunkUp + ridgeVal * rAmp)
            + uPoseFwd * (trunkBell.x * d2s * 0.020);
      colZ += uPoseUp * (trunkBell.y * kTrunkUp + dRidgeDz * rAmp) * uCarScale.z;
      colX += uPoseUp * (dRidgeDx * rAmp) * uCarScale.x;
    } else {
      float rAmp = 0.0045 * d2s;
      disp += (uPoseRight + uPoseUp) * (ridgeVal * rAmp);
      colZ += (uPoseRight + uPoseUp) * (dRidgeDz * rAmp) * uCarScale.z;
    }
  }

  // Regularize deformation gradient against extreme pancake collapse so smooth normals NEVER invert or go black!
  // Open hood: columns already rotated rigidly, so relax the thresholds
  // that used to flatten its crown shading back toward the pose basis.
  float detThresh = mix(0.28, 0.05, hoodOpenBlend);
  float detF = dot(colX, cross(colY, colZ));
  if (detF < detThresh) {
    float reg = clamp((detThresh - detF) / detThresh, 0.0, 0.65);
    colX = mix(colX, uPoseRight, reg);
    colY = mix(colY, hoodNormal, reg);
    colZ = mix(colZ, hoodTangent, reg);
  }

  // Exact cofactor matrix of F = [colX, colY, colZ] transforms smooth vertex normals smoothly!
  vec3 cofX = cross(colY, colZ);
  vec3 cofY = cross(colZ, colX);
  vec3 cofZ = cross(colX, colY);
  // Cap anisotropic normal amplification so coarse deformed triangles keep velvety-smooth shading
  float maxCof = max(0.001, max(length(cofX), max(length(cofY), length(cofZ))));
  float minCof = maxCof * mix(0.30, 0.12, hoodOpenBlend);
  if (length(cofX) < minCof && length(cofX) > 1e-4) cofX = normalize(cofX) * minCof;
  if (length(cofY) < minCof && length(cofY) > 1e-4) cofY = normalize(cofY) * minCof;
  if (length(cofZ) < minCof && length(cofZ) > 1e-4) cofZ = normalize(cofZ) * minCof;

  // Flush-wall & tarmac-floor vertex containment (prevents any folded panel or crease from clipping through wall or asphalt even at 300 km/h!)
  float worldZ = aRestCarPos.z + disp.z;
  if (worldZ > uWallClampZ) {
    disp.z -= (worldZ - uWallClampZ);
  }
  float worldY = aRestCarPos.y + disp.y;
  if (worldY < 0.022) {
    disp.y += (0.022 - worldY);
  }

  res.posDelta = disp;
  res.normalMat = mat3(cofX, cofY, cofZ);
  res.applied = true;
  return res;
}
`;

export function patchMaterialForJBeamGpuSkinning(
  mat: THREE.Material,
  state: JBeamGpuSkinningState,
  isCarPaint: boolean,
  isDepthOnly: boolean
): void {
  const prevCompile = mat.onBeforeCompile;
  const cacheSuffix = isDepthOnly
    ? 'jbeam-gpu-depth-v14'
    : isCarPaint
      ? 'jbeam-gpu-paint-v14'
      : 'jbeam-gpu-std-v14';

  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) {
      prevCompile.call(mat, shader, renderer);
    }

    shader.uniforms.uJBeamTex = state.uniforms.uJBeamTex;
    shader.uniforms.uJBeamActive = state.uniforms.uJBeamActive;
    shader.uniforms.uPoseRight = state.uniforms.uPoseRight;
    shader.uniforms.uPoseUp = state.uniforms.uPoseUp;
    shader.uniforms.uPoseFwd = state.uniforms.uPoseFwd;
    shader.uniforms.uPoseOrigin = state.uniforms.uPoseOrigin;
    shader.uniforms.uHingeAngles = state.uniforms.uHingeAngles;
    shader.uniforms.uFireSoot = state.uniforms.uFireSoot;
    shader.uniforms.uCarScale = state.uniforms.uCarScale;
    shader.uniforms.uPanelDetached = state.uniforms.uPanelDetached;
    shader.uniforms.uWallClampZ = state.uniforms.uWallClampZ;
    shader.uniforms.uChassisSplitActive = state.uniforms.uChassisSplitActive;
    shader.uniforms.uChassisSplitZ = state.uniforms.uChassisSplitZ;
    shader.uniforms.uRearSplitOffset = state.uniforms.uRearSplitOffset;
    shader.uniforms.uRearSplitRot = state.uniforms.uRearSplitRot;
    shader.uniforms.uRainAmount = state.uniforms.uRainAmount;
    shader.uniforms.uRainTime = state.uniforms.uRainTime;
    shader.uniforms.uRainSpeedMs = state.uniforms.uRainSpeedMs;
    shader.uniforms.uSnowAmount = state.uniforms.uSnowAmount;
    shader.uniforms.uSnowDirt = state.uniforms.uSnowDirt;
    shader.uniforms.uWiperAngle = state.uniforms.uWiperAngle;
    shader.uniforms.uWiperPrevAngle = state.uniforms.uWiperPrevAngle;
    shader.uniforms.uWiperClear = state.uniforms.uWiperClear;
    shader.uniforms.uWiperBounds = state.uniforms.uWiperBounds;
    shader.uniforms.uWiperZRange = state.uniforms.uWiperZRange;
    shader.uniforms.uWiperPivotXs = state.uniforms.uWiperPivotXs;
    shader.uniforms.uWiperTipRadii = state.uniforms.uWiperTipRadii;
    shader.uniforms.uWiperSlopeScale = state.uniforms.uWiperSlopeScale;

    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      `#include <common>\n${JBEAM_VERT_COMMON}`
    );

    if (isDepthOnly) {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        JBeamDeformResult jbRes = jbeamEvaluateDeform();
        vJBeamDmg = jbRes.combined;
        vJBeamSoot = jbRes.soot;
        vJBeamRestPos = aRestCarPos;
        vJBeamRestNorm = vec3(0.0, 1.0, 0.0);
        vJBeamCreaseWave = jbRes.creaseWave;
        vJBeamImpactAngle = jbRes.impactAngle;
        vJBeamBend = jbRes.bend;
        if (jbRes.applied) {
          transformed += jbRes.posDelta;
        }
        if (uChassisSplitActive > 0.5 && aRestCarPos.z < uChassisSplitZ) {
          vec3 splitPivot = vec3(0.0, 0.55, uChassisSplitZ);
          transformed = uRearSplitRot * (transformed - splitPivot) + splitPivot + uRearSplitOffset;
        }`
      );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform float uChassisSplitActive;
          uniform float uChassisSplitZ;
          varying vec3 vJBeamRestPos;`
        )
        .replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>
          if (uChassisSplitActive > 0.5) {
            float cutN = (fract(sin(dot(floor(vJBeamRestPos.xy * 12.0), vec2(127.1, 311.7))) * 43758.5453) - 0.5) * 0.14;
            if (abs(vJBeamRestPos.z - (uChassisSplitZ + cutN)) < 0.085) discard;
          }`
        );
      return;
    }

    // Lit materials: evaluate smooth trilinear Jacobian ONCE in <beginnormal_vertex> and apply to BOTH smooth objectNormal & transformed!
    const hasBeginNormal = shader.vertexShader.includes('#include <beginnormal_vertex>');
    if (hasBeginNormal) {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <beginnormal_vertex>',
          `#include <beginnormal_vertex>
          JBeamDeformResult jbRes = jbeamEvaluateDeform();
          vJBeamDmg = jbRes.combined;
          vJBeamSoot = jbRes.soot;
          vJBeamRestPos = aRestCarPos;
          vJBeamRestNorm = normalize(objectNormal);
          vJBeamCreaseWave = jbRes.creaseWave;
          vJBeamImpactAngle = jbRes.impactAngle;
          vJBeamBend = jbRes.bend;
          if (jbRes.applied) {
            vec3 jbNorm = jbRes.normalMat * objectNormal;
            float jbNLenSq = dot(jbNorm, jbNorm);
            if (jbNLenSq > 1e-8) {
              objectNormal = jbNorm * inversesqrt(jbNLenSq);
            }
          }
          if (uChassisSplitActive > 0.5 && aRestCarPos.z < uChassisSplitZ) {
            objectNormal = uRearSplitRot * objectNormal;
          }`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          if (jbRes.applied) {
            transformed += jbRes.posDelta;
          }
          transformed.y += jbeamSnowThickness(aRestCarPos, vJBeamRestNorm.y);
          if (uChassisSplitActive > 0.5 && aRestCarPos.z < uChassisSplitZ) {
            vec3 splitPivot = vec3(0.0, 0.55, uChassisSplitZ);
            transformed = uRearSplitRot * (transformed - splitPivot) + splitPivot + uRearSplitOffset;
          }`
        );
    } else {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        JBeamDeformResult jbRes = jbeamEvaluateDeform();
        vJBeamDmg = jbRes.combined;
        vJBeamSoot = jbRes.soot;
        vJBeamRestPos = aRestCarPos;
        vJBeamRestNorm = vec3(0.0, 1.0, 0.0);
        vJBeamCreaseWave = jbRes.creaseWave;
        vJBeamImpactAngle = jbRes.impactAngle;
        vJBeamBend = jbRes.bend;
        if (jbRes.applied) {
          transformed += jbRes.posDelta;
        }
        if (uChassisSplitActive > 0.5 && aRestCarPos.z < uChassisSplitZ) {
          vec3 splitPivot = vec3(0.0, 0.55, uChassisSplitZ);
          transformed = uRearSplitRot * (transformed - splitPivot) + splitPivot + uRearSplitOffset;
        }`
      );
    }

    const hasNormalMaps = shader.fragmentShader.includes('#include <normal_fragment_maps>');

    // Fragment shader: ZERO dFdx/dFdy flat-triangle normal injection!
    // Per-pixel continuous asymmetric sheet-metal creases + silky Phong reflections + HD GPU Raindrops!
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
      uniform float uJBeamActive;
      uniform float uChassisSplitActive;
      uniform float uChassisSplitZ;
      uniform float uRainAmount;
      uniform float uRainTime;
      uniform float uRainSpeedMs;
      uniform float uSnowAmount;
      uniform float uSnowDirt;
      uniform float uWiperAngle;
      uniform float uWiperPrevAngle;
      uniform float uWiperClear;
      uniform vec4 uWiperBounds;
      uniform vec2 uWiperZRange;
      uniform vec2 uWiperPivotXs;
      uniform vec2 uWiperTipRadii;
      uniform float uWiperSlopeScale;
      varying float vJBeamDmg;
      varying float vJBeamSoot;
      varying vec3 vJBeamRestPos;
      varying vec3 vJBeamRestNorm;
      varying float vJBeamCreaseWave;
      varying float vJBeamImpactAngle;
      varying float vJBeamBend;
      float jbeamSootHash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }
      float jbeamSootNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = jbeamSootHash(i);
        float b = jbeamSootHash(i + vec2(1.0, 0.0));
        float c = jbeamSootHash(i + vec2(0.0, 1.0));
        float d = jbeamSootHash(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }
      // Smooth per-pixel continuous asymmetric automotive sheet-metal micro-creases
      // Returns vec3(gradU, gradV, valleyAO) evaluated at infinite screen resolution (ZERO triangular faceting!)
      vec3 jbeamEvalSheetCrease(vec3 restPos, vec3 restNorm, float impactAngle, float dmg, float bend) {
        vec3 an = abs(restNorm);
        vec2 p2;
        if (an.y > 0.55) {
          p2 = vec2(restPos.x, restPos.z);
        } else if (an.x > an.z) {
          p2 = vec2(restPos.z, restPos.y * 1.15);
        } else {
          p2 = vec2(restPos.x, restPos.y * 1.15);
        }
        float ca = cos(impactAngle + 0.23);
        float sa = sin(impactAngle + 0.23);
        vec2 rotP = vec2(p2.x * ca - p2.y * sa, p2.x * sa + p2.y * ca);
        // Smooth organic domain warp so folds flow continuously along stamped panel contours
        vec2 q = rotP + vec2(
          0.11 * sin(rotP.y * 2.8 + restPos.y * 2.4 + 0.4),
          0.10 * cos(rotP.x * 3.1 - restPos.z * 2.0 - 0.7)
        );
        // 3 sweeping C2 octaves of directional aluminum/steel crumple folds (no blocky facets, no dimpled foil!)
        float phA = q.x * 3.8 + q.y * 5.2 + 0.41;
        float phB = q.x * 6.4 - q.y * 5.6 + restPos.y * 3.2 - 0.63;
        float phC = q.x * 9.6 + q.y * 8.4 - restPos.x * 3.8 + 1.12;

        float sA = sin(phA); float cA = cos(phA); float rA = sqrt(sA * sA + 0.14);
        float sB = sin(phB); float cB = cos(phB); float rB = sqrt(sB * sB + 0.18);
        float sC = sin(phC); float cC = cos(phC); float rC = sqrt(sC * sC + 0.26);

        float val = ((1.0 - rA) * 0.56 + (1.0 - rB) * 0.34 + (1.0 - rC) * 0.10);
        float dA = -(sA * cA) / rA * 0.56;
        float dB = -(sB * cB) / rB * 0.34;
        float dC = -(sC * cC) / rC * 0.10;

        float gU = dA * 3.8 + dB * 6.4 + dC * 9.6;
        float gV = dA * 5.2 - dB * 5.6 + dC * 8.4;
        float strength = smoothstep(0.05, 0.54, dmg) * (0.031 + 0.029 * clamp(bend, 0.0, 1.0));
        return vec3(gU * strength, gV * strength, clamp(1.0 - val * 1.15, 0.0, 1.0));
      }
      // Realistic Sparse Flowing Raindrops (returns vec4(normalOffsetX, normalOffsetY, dropMask, crestSpec))
      vec4 jbeamRainDropLayer(vec2 uv, float t, float scale) {
        vec2 p = uv * scale;
        p.y += t * 0.24;
        vec2 id = floor(p);
        vec2 gv = fract(p) - 0.5;
        float n = jbeamSootHash(id);
        // Presence ~58% of cells carry a running droplet (was ~52%:
        // windshield beads read too sparse from the cockpit at night)
        if (n < 0.42) return vec4(0.0);
        float tDrop = t * (0.52 + n * 0.55) + n * 6.2831;
        float w = uv.y * 7.5;
        // sin^6 via multiplication, never pow(sin, 6.0): pow() of a
        // negative base is undefined in GLSL and returns NaN on many
        // GPUs; a few NaN car pixels then poison the bloom composite
        // into a fully black world (GUI still visible) in rain.
        float sinW = sin(w);
        float sinW2 = sinW * sinW;
        float x = (n - 0.5) * 0.62 + (0.34 - abs(n - 0.5)) * sin(3.0 * w) * (sinW2 * sinW2 * sinW2) * 0.35;
        float y = -sin(tDrop + sin(tDrop + sin(tDrop) * 0.5)) * 0.40;
        y -= (gv.x - x) * (gv.x - x) * 1.25;
        vec2 dropPos = (gv - vec2(x, y)) / vec2(0.82, 1.0);
        float dropD = length(dropPos);
        float mainDrop = smoothstep(0.155, 0.035, dropD);
        // Delicate sparse micro-beads trailing behind the sliding teardrop
        vec2 trailPos = (gv - vec2(x, t * 0.24)) / vec2(0.82, 1.0);
        trailPos.y = (fract(trailPos.y * 5.0) - 0.5) / 5.0;
        float trailD = length(trailPos);
        float trailMask = smoothstep(-0.02, 0.02, gv.y - y) * smoothstep(0.46, y, gv.y);
        float trailBeads = smoothstep(0.070, 0.018, trailD) * trailMask * 0.62;
        float mask = max(mainDrop, trailBeads);
        vec2 grad = mainDrop >= trailBeads ? dropPos * mainDrop * 5.4 : trailPos * trailBeads * 4.2;
        // Tight pinpoint upper glint (never fills the whole bead!)
        float crest =
          pow(clamp(-dropPos.y * 4.5 + 0.12, 0.0, 1.0), 2.4) * mainDrop +
          pow(clamp(-trailPos.y * 5.5 + 0.10, 0.0, 1.0), 2.4) * trailBeads * 0.55;
        return vec4(grad, mask, crest);
      }
      vec4 jbeamEvalCarRain(vec3 restPos, vec3 restNorm, float t, float speedMs) {
        vec3 an = abs(restNorm);
        float windFlow = clamp(speedMs * 0.075, 0.0, 2.6);
        vec2 uv;
        float flowT;
        if (an.y > 0.58) {
          // Hood, roof, trunk: sparse clear beads that stream backward (-Z) with wind speed
          uv = vec2(restPos.x * 2.0, restPos.z * 2.0);
          flowT = t * (0.26 + windFlow * 1.55);
        } else if (an.x > an.z) {
          // Doors & fenders: gravity runs down (-Y), swept back (-Z) when driving
          uv = vec2(restPos.z * 1.9 + restPos.y * windFlow * 0.48, restPos.y * 2.1);
          flowT = t * (0.90 + windFlow * 0.55);
        } else {
          // Windshield, rear glass, front/rear bumpers
          uv = vec2(restPos.x * 1.9, restPos.y * 2.1 - restPos.z * 0.34);
          flowT = t * (0.90 + windFlow * 0.72);
        }
        // Layer 1: sparse natural running teardrops
        vec4 L1 = jbeamRainDropLayer(uv, flowT, 3.1);
        // Layer 2: sparse small crystal-clear static beads resting organically on wet clearcoat
        vec2 bGrid = uv * 7.4;
        vec2 bId = floor(bGrid);
        vec2 bGv = fract(bGrid) - 0.5;
        float bRnd = jbeamSootHash(bId);
        float bRnd2 = jbeamSootHash(bId + vec2(37.2, 19.7));
        vec2 bOff = vec2(bRnd - 0.5, bRnd2 - 0.5) * 0.52;
        vec2 bVec = bGv - bOff;
        float bRad = 0.085 + bRnd2 * 0.085;
        float bPresence = step(0.55, bRnd); // ~45% of cells: beads visible on glass, still uncluttered
        float bMask = smoothstep(bRad, bRad * 0.25, length(bVec)) * bPresence;
        float bCrest = pow(clamp(-bVec.y / max(0.04, bRad) * 0.95 + 0.08, 0.0, 1.0), 2.6) * bMask;

        vec2 totalGrad = L1.xy + (bVec / max(0.05, bRad)) * bMask * 1.25;
        float totalMask = clamp(max(L1.z, bMask * 0.85), 0.0, 1.0);
        float totalCrest = clamp(max(L1.w, bCrest * 0.82), 0.0, 1.0);
        return vec4(totalGrad, totalMask, totalCrest);
      }
      // Snow cover + slush dirt (returns vec2(snowMask, dirtMask)).
      // Top faces (hood/roof/trunk/glass/mirrors) whiten patchily as
      // amount grows; snow packs into the wheel arches; brown-grey
      // spray fans out low behind each wheel and over the rear face.
      // Exterior gate + roof facing gate keep the cabin (seats/dash/
      // headliner/visors) snow-free. No pow() of a possibly-negative
      // base anywhere (NaN guard, see rain).
      vec2 jbeamEvalSnowDirt(vec3 restPos, vec3 restNorm, float amount, float dirt) {
        float exterior = clamp(
          max(max(abs(restPos.x) - 0.58, restPos.y - 1.04), abs(restPos.z) - 1.95) * 6.0,
          0.0, 1.0);
        // Hood/trunk centres sit inside that gate (x~0, y<1.04) yet are
        // exterior; seats/dash stay excluded by the |z| threshold.
        exterior = max(exterior,
          smoothstep(1.0, 1.35, abs(restPos.z)) * smoothstep(0.78, 0.90, restPos.y));
        float n1 = jbeamSootNoise(restPos.xz * 5.0);
        float n2 = jbeamSootNoise(restPos.xz * 17.0 + vec2(3.1, 7.7));
        float patchN = n1 * 0.65 + n2 * 0.35;
        float topFace = smoothstep(0.46, 0.82, restNorm.y);
        float heightGate = smoothstep(0.52, 0.92, restPos.y);
        float cover = smoothstep(0.90 - amount * 1.02, 1.10 - amount * 1.02, patchN);
        // Early dusting (see ground shaders): thin whitening within
        // the first seconds of the 35 s build; the patch mask alone
        // was ~invisible for the first ~10 s.
        cover = max(cover, smoothstep(0.01, 0.20, amount) * 0.22 * (0.5 + 0.5 * n2));
        // Positional hood/trunk zones in car space carry the cover
        // where skin normals mislead: restNorm is baked car-space
        // (loadGltfCar bake), but hood/trunk top skin normals are
        // largely flipped (hood ~65-76% restNorm.y < -0.3 on
        // G82/F82/X7), so no facing gate there.
        float zoneHood = smoothstep(0.95, 1.25, restPos.z) * smoothstep(0.70, 0.84, restPos.y);
        float zoneTrunk = smoothstep(1.35, 1.65, -restPos.z) * smoothstep(0.80, 0.92, restPos.y);
        // Roof band MUST be facing-gated: the headliner and sun-visor
        // undersides share the roof skin's y band (G82/F82 interior
        // up to y~1.39-1.41 vs roof skin 1.30-1.44, visors 1.27-1.32;
        // X7 headliner ~1.7-1.8 vs roof 1.73-1.83), so position alone
        // turned the cockpit ceiling into a white slab. They face
        // DOWN (interior cabin-top mean restNorm.y ~-0.4), while roof
        // skin faces up on all three models (mean +0.77..+0.99), as
        // do windshield/backlight (+0.84..+0.96, kept snowy). The
        // gate only sheds snow from near-vertical roof edges.
        float roofFacing = smoothstep(0.06, 0.36, restNorm.y);
        float zoneRoof = smoothstep(1.22, 1.32, restPos.y) * roofFacing;
        float zoneTop = max(zoneHood, max(zoneRoof, zoneTrunk));
        float snow = max(topFace * heightGate, zoneTop) * cover;
        // Packed snow ring inside the wheel arches.
        vec2 dF = vec2(restPos.z - 1.53, restPos.y - 0.34);
        vec2 dR = vec2(restPos.z + 1.33, restPos.y - 0.34);
        float arch = max(smoothstep(0.45, 0.36, length(dF)), smoothstep(0.45, 0.36, length(dR)));
        arch *= smoothstep(0.55, 0.80, abs(restPos.x)) * smoothstep(0.78, 0.45, restPos.y);
        snow = max(snow, arch * amount * 0.42 * (0.55 + 0.45 * n2));
        // Slush spray: fans behind front/rear wheels, rear face, sills.
        float lowGate = smoothstep(0.66, 0.16, restPos.y);
        float sideGate = smoothstep(0.45, 0.78, abs(restPos.x));
        float dzF = (restPos.z - 0.82) / 0.62;
        float dzR = (restPos.z + 1.98) / 0.62;
        float fan = max(exp(-dzF * dzF), exp(-dzR * dzR));
        float rearFace = smoothstep(1.90, 2.35, -restPos.z) * smoothstep(0.98, 0.42, restPos.y);
        float streak = 0.45 + 0.55 * jbeamSootNoise(vec2(restPos.z * 20.0, restPos.y * 6.0));
        float dirtMask = dirt * lowGate * streak *
          (sideGate * fan + rearFace * 0.85 + sideGate * 0.32);
        return vec2(clamp(snow, 0.0, 1.0) * exterior, clamp(dirtMask, 0.0, 1.0) * exterior);
      }
      // Wiper clearing sector on the windshield (stateless): polar
      // angle around each cowl pivot in glass-slope coordinates; the
      // sector between park and the current blade is cleared, strongest
      // just behind the blade, refilling with angular distance. Only
      // evaluated inside the windshield restPos box. No pow() of a
      // possibly-negative base (NaN guard, see rain).
      float jbeamWiperSector(vec3 restPos, float pivotX, float tipR, float fromRad, float curRad) {
        float sy = (restPos.y - uWiperBounds.z) * uWiperSlopeScale;
        float dx = restPos.x - pivotX;
        float r = length(vec2(dx, sy));
        float innerR = max(0.02, tipR - 0.58);
        float radial = smoothstep(innerR, innerR + 0.09, r) * smoothstep(tipR + 0.02, tipR - 0.07, r);
        if (radial <= 0.001) return 0.0;
        // Angle from vertical, positive toward the passenger side:
        // same convention as the tandem rig (park ~+87deg, top ~-27deg).
        float psi = atan(-dx, max(sy, 0.001));
        float lo = min(fromRad, curRad);
        float hi = max(fromRad, curRad);
        float sector = smoothstep(lo - 0.05, lo + 0.03, psi) * smoothstep(hi + 0.05, hi - 0.03, psi);
        float behind = abs(psi - curRad);
        float refill = 0.55 + 0.45 * exp(-behind * 1.8);
        return sector * radial * refill;
      }
      float jbeamWiperClear(vec3 restPos) {
        if (uWiperClear <= 0.003) return 0.0;
        if (restPos.x < uWiperBounds.x || restPos.x > uWiperBounds.y ||
            restPos.y < uWiperBounds.z - 0.04 || restPos.y > uWiperBounds.w + 0.03 ||
            restPos.z < uWiperZRange.x || restPos.z > uWiperZRange.y) return 0.0;
        // Per-blade park/top from WIPER_BLADES (wiperSystem.ts):
        // driver 85.5 -> -29 deg, passenger 89 -> -25.5 deg, tandem.
        float parkD = 1.4923; float topD = -0.5061;
        float parkP = 1.5533; float topP = -0.4451;
        float curD = mix(parkD, topD, uWiperAngle);
        float prevD = mix(parkD, topD, uWiperPrevAngle);
        float curP = mix(parkP, topP, uWiperAngle);
        float prevP = mix(parkP, topP, uWiperPrevAngle);
        // Just-swept sector (prev -> current) is fully clear; the rest
        // of the swept arc refills behind the blade.
        float swept = max(
          jbeamWiperSector(restPos, uWiperPivotXs.x, uWiperTipRadii.x, prevD, curD),
          jbeamWiperSector(restPos, uWiperPivotXs.y, uWiperTipRadii.y, prevP, curP));
        float arc = max(
          jbeamWiperSector(restPos, uWiperPivotXs.x, uWiperTipRadii.x, parkD, curD),
          jbeamWiperSector(restPos, uWiperPivotXs.y, uWiperTipRadii.y, parkP, curP));
        return clamp(max(swept, arc * 0.82), 0.0, 1.0) * uWiperClear;
      }
      // Snow ridge piled at the park line along the cowl.
      float jbeamWiperParkRidge(vec3 restPos) {
        if (uWiperClear <= 0.003) return 0.0;
        float band = smoothstep(0.055, 0.0, abs(restPos.y - (uWiperBounds.z + 0.035)));
        float span = smoothstep(uWiperBounds.x, uWiperBounds.x + 0.18, restPos.x) *
                     smoothstep(uWiperBounds.y, uWiperBounds.y - 0.18, restPos.x);
        float zGate = smoothstep(uWiperZRange.x, uWiperZRange.x + 0.1, restPos.z) *
                      smoothstep(uWiperZRange.y, uWiperZRange.y - 0.1, restPos.z);
        return band * span * zGate * uWiperClear;
      }`


      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
        if (uChassisSplitActive > 0.5) {
          float tearN = (jbeamSootNoise(vec2(vJBeamRestPos.x * 5.2, vJBeamRestPos.y * 6.4)) - 0.5) * 0.14;
          if (abs(vJBeamRestPos.z - (uChassisSplitZ + tearN)) < 0.085) discard;
        }`
      );

    // Snow cover + slush dirt on every lit car material (paint, glass,
    // trim, carbon roof...). Masks are declared at color_fragment and
    // reused by the roughness stage later in main(). Amount 0 = the
    // exact previous shader result (branch skipped, masks stay 0).
    if (shader.fragmentShader.includes('#include <color_fragment>')) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float jbSnowMask = 0.0;
        float jbDirtMask = 0.0;
        float jbWiperClearMask = jbeamWiperClear(vJBeamRestPos);
        if (uSnowAmount > 0.01 || uSnowDirt > 0.01) {
          vec2 jbSD = jbeamEvalSnowDirt(vJBeamRestPos, vJBeamRestNorm, uSnowAmount, uSnowDirt);
          jbSnowMask = jbSD.x * (1.0 - jbWiperClearMask * 0.94);
          jbSnowMask = max(jbSnowMask, jbeamWiperParkRidge(vJBeamRestPos) * uSnowAmount * 0.85);
          jbDirtMask = jbSD.y;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.02, 1.04, 1.07), jbSnowMask * 0.99);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.125, 0.10, 0.075), jbDirtMask * 0.78);
          diffuseColor.a = max(diffuseColor.a, jbSnowMask * 0.94);
        }
        // Cleared sector is clearer glass from the cockpit (only the
        // windshield box can produce a non-zero mask).
        if (jbWiperClearMask > 0.01) {
          // Stronger clear-sector contrast so the wiped arc reads
          // against the beaded glass from the cockpit (rain/night).
          diffuseColor.a *= 1.0 - jbWiperClearMask * 0.55;
        }`
      );
    }
    // Snow/dirt are dielectric: kill paint metalness under the mask,
    // otherwise the metallic flake tints the snow layer green.
    if (
      shader.fragmentShader.includes('#include <color_fragment>') &&
      shader.fragmentShader.includes('#include <metalnessmap_fragment>')
    ) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
        metalnessFactor = mix(metalnessFactor, 0.0, max(jbSnowMask, jbDirtMask));`
      );
    }
    if (
      shader.fragmentShader.includes('#include <color_fragment>') &&
      shader.fragmentShader.includes('#include <roughnessmap_fragment>')
    ) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        if (jbSnowMask > 0.01) {
          roughnessFactor = mix(roughnessFactor, 0.88, jbSnowMask);
        }
        if (jbDirtMask > 0.01) {
          roughnessFactor = mix(roughnessFactor, 0.95, jbDirtMask);
        }`
      );
    }

    if (hasNormalMaps) {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          float jbRainMask = 0.0;
          float jbRainCrest = 0.0;
          vec2 jbRainGrad = vec2(0.0);
          vec2 jbCreaseGrad = vec2(0.0);
          float jbCreaseAO = 0.5;
          if (uJBeamActive > 0.5 && vJBeamDmg > 0.05 && vJBeamRestPos.y > 0.12) {
            vec3 jbCr = jbeamEvalSheetCrease(vJBeamRestPos, vJBeamRestNorm, vJBeamImpactAngle, vJBeamDmg, vJBeamBend);
            jbCreaseGrad = clamp(jbCr.xy, vec2(-0.20), vec2(0.20));
            jbCreaseAO = jbCr.z;
            vec3 jbRefUp = abs(normal.y) < 0.95 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
            vec3 jbT1 = normalize(cross(jbRefUp, normal));
            vec3 jbT2 = cross(normal, jbT1);
            normal = normalize(normal + jbT1 * jbCreaseGrad.x + jbT2 * jbCreaseGrad.y);
          }
          if (uRainAmount > 0.01 && vJBeamRestPos.y > 0.14) {
            vec4 jbRain = jbeamEvalCarRain(vJBeamRestPos, vJBeamRestNorm, uRainTime, uRainSpeedMs);
            float jbRainKeep = 1.0 - jbWiperClearMask * 0.96;
            jbRainGrad = jbRain.xy * uRainAmount * jbRainKeep;
            jbRainMask = jbRain.z * uRainAmount * jbRainKeep;
            jbRainCrest = jbRain.w * uRainAmount * jbRainKeep;
            normal = normalize(normal + vec3(jbRainGrad.x, jbRainGrad.y, 0.0) * 0.36);
          }`
        )
        .replace(
          '#include <clearcoat_normal_fragment_maps>',
          `#include <clearcoat_normal_fragment_maps>
          #ifdef USE_CLEARCOAT
          if (uJBeamActive > 0.5 && vJBeamDmg > 0.05 && vJBeamRestPos.y > 0.12) {
            vec3 jbCcRef = abs(clearcoatNormal.y) < 0.95 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
            vec3 jbCcT1 = normalize(cross(jbCcRef, clearcoatNormal));
            vec3 jbCcT2 = cross(clearcoatNormal, jbCcT1);
            clearcoatNormal = normalize(clearcoatNormal + jbCcT1 * jbCreaseGrad.x * 0.85 + jbCcT2 * jbCreaseGrad.y * 0.85);
          }
          if (jbRainMask > 0.01) {
            clearcoatNormal = normalize(clearcoatNormal + vec3(jbRainGrad.x, jbRainGrad.y, 0.0) * 0.52);
          }
          #endif`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          if (uRainAmount > 0.01) {
            roughnessFactor = mix(roughnessFactor, 0.025, uRainAmount * 0.72);
          }`
        );
    }

    if (isCarPaint && hasNormalMaps) {
      // Pure glossy UE5 metallic micro-flake clearcoat paint with subtle per-pixel crease-valley depth & engine fire soot
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          if (uChassisSplitActive > 0.5) {
            float tearRimN = (jbeamSootNoise(vec2(vJBeamRestPos.x * 5.2, vJBeamRestPos.y * 6.4)) - 0.5) * 0.14;
            float cutDist = abs(vJBeamRestPos.z - (uChassisSplitZ + tearRimN));
            if (cutDist < 0.17) {
              diffuseColor.rgb = mix(vec3(0.09, 0.075, 0.07), diffuseColor.rgb, smoothstep(0.085, 0.17, cutDist));
            }
          }
          if (uJBeamActive > 0.5) {
            if (vJBeamDmg > 0.08) {
              float pxCreaseVal = jbeamEvalSheetCrease(vJBeamRestPos, vJBeamRestNorm, vJBeamImpactAngle, vJBeamDmg, vJBeamBend).z;
              float creaseShade = clamp(1.0 - (vJBeamDmg - 0.08) * (0.14 + pxCreaseVal * 0.09), 0.68, 1.0);
              diffuseColor.rgb *= vec3(creaseShade, creaseShade * 0.992, creaseShade * 0.985);
            }
            if (vJBeamSoot > 0.02) {
              float sootN = 0.65 + 0.35 * jbeamSootNoise(vJBeamRestPos.xz * 7.5);
              float sootAmt = clamp(vJBeamSoot * sootN, 0.0, 0.84);
              diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.045, 0.048, 0.052), sootAmt);
            }
          }`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          if (uJBeamActive > 0.5 && vJBeamDmg > 0.32) {
            float scuffR = smoothstep(0.32, 0.92, vJBeamDmg) * 0.16;
            roughnessFactor = clamp(roughnessFactor + scuffR, 0.0, 0.92);
          }
          if (uJBeamActive > 0.5 && vJBeamSoot > 0.02) {
            roughnessFactor = mix(roughnessFactor, 0.94, clamp(vJBeamSoot, 0.0, 0.92));
          }`
        )
        .replace(
          '#include <metalnessmap_fragment>',
          `#include <metalnessmap_fragment>
          if (uJBeamActive > 0.5 && vJBeamSoot > 0.02) {
            metalnessFactor = mix(metalnessFactor, 0.04, clamp(vJBeamSoot, 0.0, 0.92));
          }`
        )
        .replace(
          '#include <opaque_fragment>',
          `{
            float jbNdv = clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0);
            float jbInv = 1.0 - jbNdv;
            float jbFresnel = jbInv * jbInv * jbInv;
            // Two-stage automotive metallic flop: richer deep pigment at grazing angles & subtle lower-rocker ground AO
            float jbLowerAO = mix(0.84, 1.0, smoothstep(0.08, 0.46, vJBeamRestPos.y));
            float jbFlop = mix(1.0, 0.82, jbFresnel * 0.52);
            outgoingLight *= jbLowerAO * jbFlop;
            float jbLuma = dot(outgoingLight, vec3(0.299, 0.587, 0.114));
            if (jbLuma > 0.24) {
              float jbHighlightGate = smoothstep(0.24, 0.88, jbLuma);
              vec3 jbFlakeCell = floor(vJBeamRestPos * 840.0);
              float jbFlakeA = fract(sin(dot(jbFlakeCell, vec3(127.1, 311.7, 74.7))) * 43758.5453);
              float jbSootMask = uJBeamActive > 0.5 ? (1.0 - clamp(vJBeamSoot * 1.15, 0.0, 1.0)) : 1.0;
              float jbGlint = smoothstep(0.88, 0.996, jbFlakeA) * jbHighlightGate * jbSootMask * metalnessFactor;
              outgoingLight += (diffuseColor.rgb * 1.10 + vec3(0.12, 0.12, 0.11)) * jbGlint * 0.14;
            }
            if (jbRainMask > 0.02) {
              // Transparent refractive clear-water bead: subtle dark lower meniscus + tiny lighting-gated specular glint (ZERO white foam!)
              float dropShadow = clamp(jbRainMask * (1.0 - jbRainCrest * 0.85), 0.0, 1.0);
              outgoingLight *= (1.0 - dropShadow * 0.24);
              float pinpoint = jbRainCrest * jbRainCrest;
              float localLit = clamp(jbLuma * 0.75 + 0.04, 0.04, 0.34);
              outgoingLight += vec3(0.84, 0.90, 0.96) * pinpoint * localLit * (0.28 + jbFresnel * 0.55);
            }
          }
          #include <opaque_fragment>`
        );
    } else if (hasNormalMaps) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `{
          if (jbRainMask > 0.02) {
            // Clear water bead on glass/trim: crisp dark refractive rim + subtle pinpoint specular glint (NEVER milky white!)
            float jbGlassNdv = clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0);
            float jbGlassRim = pow(1.0 - jbGlassNdv, 2.4);
            float jbGlassLuma = dot(outgoingLight, vec3(0.299, 0.587, 0.114));
            float dropShadow = clamp(jbRainMask * (1.0 - jbRainCrest * 0.85), 0.0, 1.0);
            outgoingLight *= (1.0 - dropShadow * 0.20);
            float pinpoint = jbRainCrest * jbRainCrest;
            // Higher floor: at night jbGlassLuma ~0 and the old 0.05
            // floor made beads vanish against the dark road. Headlight/
            // dash spill always catches a bead crest a little.
            float localLit = clamp(jbGlassLuma * 0.65 + 0.16, 0.16, 0.38);
            outgoingLight += vec3(0.84, 0.91, 0.98) * pinpoint * localLit * (0.42 + jbGlassRim * 0.55);
            // Faint meniscus lift over the whole bead (not just crest)
            // so droplets read as drops, not only sparkles, at night.
            outgoingLight += vec3(0.55, 0.62, 0.70) * jbRainMask * 0.045;
            // Cockpit readability: windshield alpha is ~0.16 head-on,
            // so the bead shading above blended to ~3% and droplets
            // were invisible from inside. On transparent glass only,
            // a bead locally raises alpha (refractive meniscus) so it
            // reads against the road; wiper-cleared sector already
            // scaled jbRainMask down. Opaque trim is untouched.
            if (diffuseColor.a < 0.72) {
              diffuseColor.a = max(diffuseColor.a,
                clamp(jbRainMask * 0.85 + jbRainCrest * 0.20, 0.0, 0.86));
            }
          }
        }
        #include <opaque_fragment>`
      );
    }
  };

  mat.customProgramCacheKey = () => `${mat.type}-${cacheSuffix}`;
  mat.needsUpdate = true;
}
