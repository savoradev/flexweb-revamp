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
uniform vec4 uHingeAngles;
uniform vec2 uFireSoot;
uniform vec3 uCarScale;
uniform float uPanelDetached[${MAX_JBEAM_PANELS}];
uniform float uWallClampZ;
uniform float uChassisSplitActive;
uniform float uChassisSplitZ;
uniform vec3 uRearSplitOffset;
uniform mat3 uRearSplitRot;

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

vec4 jbeamFetchRow0(float idx) {
  return texelFetch(uJBeamTex, ivec2(int(idx + 0.5), 0), 0);
}
vec4 jbeamFetchRow1(float idx) {
  return texelFetch(uJBeamTex, ivec2(int(idx + 0.5), 1), 0);
}
vec4 jbeamFetchRow2(float idx) {
  return texelFetch(uJBeamTex, ivec2(int(idx + 0.5), 2), 0);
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

// Smooth C1 sharp-crested automotive sheet-metal ridge fold: returns (ridgeVal, dRidge/dPhase)
// Creates realistic sharp stamped-aluminum crease peaks & valleys with silky smooth Phong normals!
vec2 jbeamRidge(float phase, float eps) {
  float s = sin(phase);
  float c = cos(phase);
  float r = sqrt(s * s + eps);
  float val = (1.0 - r) * 2.0 - 1.0; // -1 (valley) to +1 (sharp smooth ridge crest)
  float dValDPhase = -2.0 * (s * c) / r;
  return vec2(val, dValDPhase);
}

struct JBeamDeformResult {
  vec3 posDelta;
  mat3 normalMat;
  float combined;
  float soot;
  float creaseWave;
  bool applied;
};

JBeamDeformResult jbeamEvaluateDeform() {
  JBeamDeformResult res;
  res.posDelta = vec3(0.0);
  res.normalMat = mat3(1.0);
  res.combined = 0.0;
  res.soot = 0.0;
  res.creaseWave = 0.5;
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

  vec4 da = jbeamFetchRow0(aJBeamMeta.y);
  vec4 db = jbeamFetchRow0(aJBeamMeta.z);
  vec4 ba = jbeamFetchRow1(aJBeamMeta.y);
  vec4 bb = jbeamFetchRow1(aJBeamMeta.z);

  float dmg = 0.5 * (da.w + db.w);
  float bend = max(ba.x, bb.x);
  float combined = min(1.38, dmg + bend * 0.65);
  res.combined = combined;

  // Map vehicle rest coordinate proportionally into canonical M4 JBeam space for creases & soot
  float rx = aRestCarPos.x * uCarScale.x;
  float ry = aRestCarPos.y * uCarScale.y;
  float rz = 2.397 - (2.397 - aRestCarPos.z) * uCarScale.z;

  // Multi-scale diagonal C1 smooth-ridge folds mimicking stamped automotive steel/aluminum buckling!
  float ph1 = rx * 3.4 + rz * 4.1 + 0.42;
  float ph2 = rx * 4.3 - rz * 3.6 + ry * 2.2 - 0.25;
  float ph3 = rx * 7.8 + rz * 8.4 + ry * 3.1;
  vec2 rdg1 = jbeamRidge(ph1, 0.025);
  vec2 rdg2 = jbeamRidge(ph2, 0.032);
  vec2 rdg3 = jbeamRidge(ph3, 0.055);

  float ridgeVal = rdg1.x * 0.52 + rdg2.x * 0.34 + rdg3.x * 0.14;
  float dRidgeDx = rdg1.y * (3.4 * 0.52) + rdg2.y * (4.3 * 0.34) + rdg3.y * (7.8 * 0.14);
  float dRidgeDz = rdg1.y * (4.1 * 0.52) - rdg2.y * (3.6 * 0.34) + rdg3.y * (8.4 * 0.14);

  float asymWave = sin(rx * 2.25 + 0.52);
  float dAsymDx = cos(rx * 2.25 + 0.52) * 2.25;
  // Crease valley AO factor (deep sharp metallic folds darken slightly in the valleys, brighten on ridge peaks!)
  res.creaseWave = clamp(0.5 - 0.5 * ridgeVal, 0.0, 1.0);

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

  // Compute exact smooth 3D deformation gradient F = [colX, colY, colZ] across the 8-node hex cell!
  vec3 p0 = r0 + d0.xyz;
  vec3 p1 = r1 + d1.xyz;
  vec3 p2 = r2 + d2.xyz;
  vec3 p3 = r3 + d3.xyz;
  vec3 p4 = r4 + d4.xyz;
  vec3 p5 = r5 + d5.xyz;
  vec3 p6 = r6 + d6.xyz;
  vec3 p7 = r7 + d7.xyz;

  float spanX = max(0.14, 0.25 * ((r1.x - r0.x) + (r3.x - r2.x) + (r5.x - r4.x) + (r7.x - r6.x)));
  float spanY = max(0.14, 0.25 * ((r4.y - r0.y) + (r5.y - r1.y) + (r6.y - r2.y) + (r7.y - r3.y)));
  float spanZ = max(0.14, 0.25 * ((r0.z - r2.z) + (r1.z - r3.z) + (r4.z - r6.z) + (r5.z - r7.z)));

  vec3 colX = (0.25 * ((p1 - p0) + (p3 - p2) + (p5 - p4) + (p7 - p6))) / spanX;
  vec3 colY = (0.25 * ((p4 - p0) + (p5 - p1) + (p6 - p2) + (p7 - p3))) / spanY;
  vec3 colZ = (0.25 * ((p0 - p2) + (p1 - p3) + (p4 - p6) + (p5 - p7))) / spanZ;

  // Hinged panel rotations (physical JBeam drives the hood V-fold; latch pop adds only a subtle unlatched gap once structural bend develops)
  if (pCode == 1 && uHingeAngles.x > 0.005) {
    float hLever = max(0.0, rz - 0.72);
    float latchGate = smoothstep(0.18, 0.65, bend);
    float sH = sin(uHingeAngles.x * 0.12) * latchGate;
    float cH = (1.0 - cos(uHingeAngles.x * 0.12)) * latchGate;
    disp += uPoseUp * (sH * hLever) - uPoseFwd * (cH * hLever);
    if (rz > 0.72) {
      colZ += (uPoseUp * sH - uPoseFwd * cH) * uCarScale.z;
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

  // Realistic Euro NCAP multi-scale C1 sheet-metal ridge-buckling (+ exact analytical Jacobian normals!)
  if (combined > 0.032 && (rz > 0.12 || combined > 0.065 || pCode == 8 || pCode == 9)) {
    float d2s = combined * min(1.26, combined * 1.48);
    float sideSignPanel = (pCode == 2 || pCode == 8 || pCode == 16 || pCode == 18) ? 1.0 : -1.0;

    if (pCode == 1) {
      // Physical JBeam already drives the true hood V-fold! Gate shader crease crisping strictly on real structural plastic bend (bend > 0.16 rad),
      // so mild bumper taps (bend == 0) NEVER create an artificial hood V-tent while real 50-300 km/h hits show crisp stamped-aluminum creases!
      float hoodBendGate = smoothstep(0.16, 0.72, bend);
      float noseEdgeMask = smoothstep(1.82, 2.28, rz);
      vec2 frontBell = jbeamBell(rz, 2.02, 2.45);
      vec2 midBell = jbeamBell(rz, 1.46, 2.65);
      vec2 secondaryBell = jbeamBell(rz, 1.08, 3.35);
      float kFront = -(0.022 + bend * 0.026) * hoodBendGate;
      float kMid = (0.014 + bend * 0.022) * hoodBendGate;
      float kSec = -(0.010 + bend * 0.010) * hoodBendGate;
      float rAmp = (0.0055 * noseEdgeMask * combined) + (0.016 * hoodBendGate);
      float hoodUp =
        frontBell.x * kFront +
        midBell.x * kMid +
        secondaryBell.x * kSec +
        ridgeVal * rAmp +
        asymWave * 0.010 * hoodBendGate;
      float dHoodDz =
        (frontBell.y * kFront + midBell.y * kMid + secondaryBell.y * kSec + dRidgeDz * rAmp) * uCarScale.z;
      float dHoodDx = (dRidgeDx * rAmp + dAsymDx * 0.010 * hoodBendGate) * uCarScale.x;
      disp += uPoseUp * hoodUp - uPoseFwd * (frontBell.x * (0.012 * noseEdgeMask * combined + 0.032 * hoodBendGate));
      colZ += uPoseUp * dHoodDz;
      colX += uPoseUp * dHoodDx;
    } else if (pCode == 2 || pCode == 3) {
      // Mangled front fender arch buckling & diagonal crown kinks over the forced-back wheel!
      vec2 archBell = jbeamBell(rz, 1.46, 1.95);
      vec2 noseBell = jbeamBell(rz, 1.92, 2.50);
      float kArch = sideSignPanel * (d2s * 0.032 + bend * 0.042);
      float kNoseIn = -sideSignPanel * (d2s * 0.022);
      float rAmpLat = 0.014 * d2s;
      float rAmpUp = 0.009 * d2s;
      disp +=
        uPoseRight * (archBell.x * kArch + noseBell.x * kNoseIn + ridgeVal * rAmpLat) +
        uPoseUp * (ridgeVal * rAmpUp - noseBell.x * d2s * 0.018);
      colZ +=
        (uPoseRight * (archBell.y * kArch + noseBell.y * kNoseIn + dRidgeDz * rAmpLat) +
          uPoseUp * (dRidgeDz * rAmpUp - noseBell.y * d2s * 0.018)) * uCarScale.z;
      colX += (uPoseRight * (dRidgeDx * rAmpLat) + uPoseUp * (dRidgeDx * rAmpUp)) * uCarScale.x;
    } else if (pCode == 4 || pCode == 5 || pCode == 16 || pCode == 17) {
      // Front bumper fascia, kidney grille & splitter: JBeam handles physical longitudinal crush; shader adds crisp local
      // inward cave & folded fascia creases WITHOUT pushing the painted bumper behind the radiator, crash bar, or front wheels!
      float rAmp = 0.018 * combined + 0.010 * d2s;
      vec2 centerCave = jbeamBell(abs(rx), 0.14, 1.75);
      float inwardCave = combined * (0.028 + 0.034 * centerCave.x) + d2s * (0.018 + 0.018 * centerCave.x);
      disp += uPoseUp * (-(combined * 0.014 + d2s * 0.016 + asymWave * (combined * 0.008 + d2s * 0.010)) + ridgeVal * rAmp * 0.65)
            - uPoseFwd * inwardCave
            + uPoseRight * (ridgeVal * rAmp * 0.92);
      colX += (-uPoseUp * (dAsymDx * (combined * 0.008 + d2s * 0.010) - dRidgeDx * rAmp * 0.65) + uPoseRight * (dRidgeDx * rAmp * 0.92)) * uCarScale.x;
      colZ += (uPoseUp * (dRidgeDz * rAmp * 0.65) + uPoseRight * (dRidgeDz * rAmp * 0.92)) * uCarScale.z;
    } else if (pCode == 6) {
      float frontBias = clamp((rz - 1.45) * 1.17647059, 0.0, 1.0);
      float sgn = rx >= 0.0 ? 1.0 : -1.0;
      disp += -uPoseFwd * (d2s * (0.042 + 0.068 * frontBias))
            - uPoseRight * (sgn * d2s * 0.032 * frontBias)
            - uPoseUp * (d2s * 0.030);
    } else if (pCode == 7) {
      float frontBias = clamp((rz - 0.95) * 0.86956522, 0.0, 1.0);
      float twist = asymWave * d2s * 0.018;
      disp += -uPoseFwd * (d2s * (0.032 + 0.062 * frontBias))
            + uPoseRight * (twist * 0.5)
            - uPoseUp * (d2s * (0.026 + 0.034 * frontBias) + twist * 0.4);
    } else if (pCode == 8 || pCode == 9) {
      // Euro NCAP side-impact door pocket caving inward around B-pillar with upper beltline ridge & lower rocker fold
      vec2 seamBell = jbeamBell(rz, 0.54, 2.05);
      vec2 sidePocket = jbeamBell(rz, -0.05, 1.85);
      float kDoorOut = sideSignPanel * (bend * 0.042 + d2s * 0.022);
      float kDoorIn = -sideSignPanel * (d2s * 0.054 + bend * 0.034);
      float rAmp = 0.016 * d2s;
      disp +=
        uPoseRight * (seamBell.x * kDoorOut + sidePocket.x * kDoorIn + ridgeVal * rAmp) +
        uPoseUp * (ridgeVal * rAmp * 0.45);
      colZ +=
        (uPoseRight * (seamBell.y * kDoorOut + sidePocket.y * kDoorIn + dRidgeDz * rAmp) +
          uPoseUp * (dRidgeDz * rAmp * 0.45)) * uCarScale.z;
      colX += (uPoseRight * (dRidgeDx * rAmp) + uPoseUp * (dRidgeDx * rAmp * 0.45)) * uCarScale.x;
    } else if (pCode == 12) {
      // Dramatic BeamNG roof header & mid-roof longitudinal buckling at high speed
      vec2 roofBell = jbeamBell(rz, 0.05, 1.72);
      float kRoof = -(bend * 0.056 + d2s * 0.038) + asymWave * 0.016 * d2s;
      float rAmp = 0.012 * d2s;
      disp += uPoseUp * (roofBell.x * kRoof + ridgeVal * rAmp);
      colZ += uPoseUp * (roofBell.y * kRoof + dRidgeDz * rAmp) * uCarScale.z;
      colX += uPoseUp * (roofBell.x * dAsymDx * 0.016 * d2s + dRidgeDx * rAmp) * uCarScale.x;
    } else {
      float rAmp = 0.008 * d2s;
      disp += (uPoseRight + uPoseUp) * (ridgeVal * rAmp);
      colZ += (uPoseRight + uPoseUp) * (dRidgeDz * rAmp) * uCarScale.z;
    }
  }

  // Regularize deformation gradient against extreme pancake collapse so smooth normals NEVER invert or go black!
  float detF = dot(colX, cross(colY, colZ));
  if (detF < 0.22) {
    float reg = clamp((0.22 - detF) / 0.22, 0.0, 0.62);
    colX = mix(colX, uPoseRight, reg);
    colY = mix(colY, uPoseUp, reg);
    colZ = mix(colZ, uPoseFwd, reg);
  }

  // Exact cofactor matrix of F = [colX, colY, colZ] transforms smooth vertex normals smoothly!
  vec3 cofX = cross(colY, colZ);
  vec3 cofY = cross(colZ, colX);
  vec3 cofZ = cross(colX, colY);
  // Gently cap extreme anisotropic normal amplification on 80%+ crushed panels while keeping razor-sharp crease shading
  float maxCof = max(0.001, max(length(cofX), max(length(cofY), length(cofZ))));
  float minCof = maxCof * 0.24;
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
    ? 'jbeam-gpu-depth-v5'
    : isCarPaint
      ? 'jbeam-gpu-paint-v5'
      : 'jbeam-gpu-std-v5';

  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) {
      prevCompile.call(mat, shader, renderer);
    }

    shader.uniforms.uJBeamTex = state.uniforms.uJBeamTex;
    shader.uniforms.uJBeamActive = state.uniforms.uJBeamActive;
    shader.uniforms.uPoseRight = state.uniforms.uPoseRight;
    shader.uniforms.uPoseUp = state.uniforms.uPoseUp;
    shader.uniforms.uPoseFwd = state.uniforms.uPoseFwd;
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
        vJBeamCreaseWave = jbRes.creaseWave;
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

    // Lit materials: evaluate smooth Jacobian ONCE in <beginnormal_vertex> and apply to BOTH smooth objectNormal & transformed!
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
        if (jbRes.applied) {
          transformed += jbRes.posDelta;
        }
        if (uChassisSplitActive > 0.5 && aRestCarPos.z < uChassisSplitZ) {
          vec3 splitPivot = vec3(0.0, 0.55, uChassisSplitZ);
          transformed = uRearSplitRot * (transformed - splitPivot) + splitPivot + uRearSplitOffset;
        }`
      );
    }

    // Fragment shader: ZERO dFdx/dFdy flat-triangle normal injection! 100% silky-smooth Phong reflections + HD GPU Raindrops!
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
      varying float vJBeamDmg;
      varying float vJBeamSoot;
      varying vec3 vJBeamRestPos;
      varying vec3 vJBeamRestNorm;
      varying float vJBeamCreaseWave;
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
      // Realistic Sparse Flowing Raindrops (returns vec4(normalOffsetX, normalOffsetY, dropMask, crestSpec))
      vec4 jbeamRainDropLayer(vec2 uv, float t, float scale) {
        vec2 p = uv * scale;
        p.y += t * 0.24;
        vec2 id = floor(p);
        vec2 gv = fract(p) - 0.5;
        float n = jbeamSootHash(id);
        // Sparse organic presence (~50% of cells carry a running droplet)
        if (n < 0.48) return vec4(0.0);
        float tDrop = t * (0.52 + n * 0.55) + n * 6.2831;
        float w = uv.y * 7.5;
        float x = (n - 0.5) * 0.62 + (0.34 - abs(n - 0.5)) * sin(3.0 * w) * pow(sin(w), 6.0) * 0.35;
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
        float bPresence = step(0.62, bRnd); // only ~38% of cells -> clean, uncluttered wet bodywork!
        float bMask = smoothstep(bRad, bRad * 0.25, length(bVec)) * bPresence;
        float bCrest = pow(clamp(-bVec.y / max(0.04, bRad) * 0.95 + 0.08, 0.0, 1.0), 2.6) * bMask;

        vec2 totalGrad = L1.xy + (bVec / max(0.05, bRad)) * bMask * 1.25;
        float totalMask = clamp(max(L1.z, bMask * 0.85), 0.0, 1.0);
        float totalCrest = clamp(max(L1.w, bCrest * 0.82), 0.0, 1.0);
        return vec4(totalGrad, totalMask, totalCrest);
      }`
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
        if (uChassisSplitActive > 0.5) {
          float tearN = (jbeamSootNoise(vec2(vJBeamRestPos.x * 5.2, vJBeamRestPos.y * 6.4)) - 0.5) * 0.14;
          if (abs(vJBeamRestPos.z - (uChassisSplitZ + tearN)) < 0.085) discard;
        }`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        float jbRainMask = 0.0;
        float jbRainCrest = 0.0;
        vec2 jbRainGrad = vec2(0.0);
        if (uRainAmount > 0.01 && vJBeamRestPos.y > 0.14) {
          vec4 jbRain = jbeamEvalCarRain(vJBeamRestPos, vJBeamRestNorm, uRainTime, uRainSpeedMs);
          jbRainGrad = jbRain.xy * uRainAmount;
          jbRainMask = jbRain.z * uRainAmount;
          jbRainCrest = jbRain.w * uRainAmount;
          normal = normalize(normal + vec3(jbRainGrad.x, jbRainGrad.y, 0.0) * 0.36);
        }`
      )
      .replace(
        '#include <clearcoat_normal_fragment_maps>',
        `#include <clearcoat_normal_fragment_maps>
        #ifdef USE_CLEARCOAT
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

    if (isCarPaint) {
      // Pure glossy UE5 metallic micro-flake clearcoat paint with subtle crease-valley depth & engine fire soot (ZERO grey scratches!)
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
              float creaseShade = clamp(1.0 - (vJBeamDmg - 0.08) * (0.18 + vJBeamCreaseWave * 0.08), 0.64, 1.0);
              diffuseColor.rgb *= vec3(creaseShade, creaseShade * 0.99, creaseShade * 0.98);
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
            outgoingLight *= mix(1.0, 0.88, jbFresnel * 0.45);
            float jbLuma = dot(outgoingLight, vec3(0.299, 0.587, 0.114));
            if (jbLuma > 0.28) {
              float jbHighlightGate = smoothstep(0.28, 0.95, jbLuma);
              vec3 jbFlakeCell = floor(vJBeamRestPos * 640.0);
              float jbFlakeA = fract(sin(dot(jbFlakeCell, vec3(127.1, 311.7, 74.7))) * 43758.5453);
              float jbSootMask = uJBeamActive > 0.5 ? (1.0 - clamp(vJBeamSoot * 1.15, 0.0, 1.0)) : 1.0;
              float jbGlint = smoothstep(0.86, 0.995, jbFlakeA) * jbHighlightGate * jbSootMask * metalnessFactor;
              outgoingLight += (diffuseColor.rgb * 1.15 + vec3(0.14, 0.13, 0.11)) * jbGlint * 0.16;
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
    } else {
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
            float localLit = clamp(jbGlassLuma * 0.65 + 0.05, 0.05, 0.30);
            outgoingLight += vec3(0.84, 0.91, 0.98) * pinpoint * localLit * (0.30 + jbGlassRim * 0.55);
          }
        }
        #include <opaque_fragment>`
      );
    }
  };

  mat.customProgramCacheKey = () => `${mat.type}-${cacheSuffix}`;
  mat.needsUpdate = true;
}
