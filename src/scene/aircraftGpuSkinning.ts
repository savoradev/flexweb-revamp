import * as THREE from 'three';
import {
  A320SoftBodyLattice,
  SB_TEX_HEIGHT,
  SB_TEX_WIDTH,
  SoftBodyRegion,
} from './aircraftSoftBody';

/**
 * Zero-CPU-lag GPU vertex skinning for the 52-node Airbus A320 elasto-plastic soft-body lattice.
 * Uploads a tiny 64x2 RGBA32F DataTexture (~1 KB/frame) and deforms every fuselage, wing, engine,
 * stabilizer, and fin mesh on the GPU — including dynamic cast shadows and aluminum buckle shading!
 */
export class AircraftGpuSkinningState {
  public readonly texData: Float32Array;
  public readonly dataTexture: THREE.DataTexture;
  public readonly shadowDepthMaterial: THREE.MeshDepthMaterial;
  public readonly uniforms: {
    uSbTex: { value: THREE.DataTexture };
    uSbActive: { value: number };
  };

  private readonly patchedMaterials = new WeakSet<THREE.Material>();

  constructor(lattice: A320SoftBodyLattice) {
    this.texData = new Float32Array(SB_TEX_WIDTH * SB_TEX_HEIGHT * 4);
    this.setRestPositions(lattice.restPos, lattice.nodeCount);

    this.dataTexture = new THREE.DataTexture(
      this.texData,
      SB_TEX_WIDTH,
      SB_TEX_HEIGHT,
      THREE.RGBAFormat,
      THREE.FloatType
    );
    this.dataTexture.minFilter = THREE.NearestFilter;
    this.dataTexture.magFilter = THREE.NearestFilter;
    this.dataTexture.generateMipmaps = false;
    this.dataTexture.unpackAlignment = 1;
    this.dataTexture.needsUpdate = true;

    this.uniforms = {
      uSbTex: { value: this.dataTexture },
      uSbActive: { value: 0 },
    };

    this.shadowDepthMaterial = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
    });
    patchMaterialForAircraftSoftBody(this.shadowDepthMaterial, this, true);
  }

  private setRestPositions(restPos: Float32Array, count: number): void {
    const row1Base = SB_TEX_WIDTH * 4;
    const n = Math.min(SB_TEX_WIDTH, count);
    for (let i = 0; i < n; i++) {
      const i3 = i * 3;
      const r1 = row1Base + i * 4;
      this.texData[r1] = restPos[i3];
      this.texData[r1 + 1] = restPos[i3 + 1];
      this.texData[r1 + 2] = restPos[i3 + 2];
      this.texData[r1 + 3] = 1;
    }
  }

  private prevActive = -1;

  public upload(lattice: A320SoftBodyLattice): void {
    const n = Math.min(SB_TEX_WIDTH, lattice.nodeCount);
    const data = this.texData;
    const disp = lattice.disp;
    const dmg = lattice.dmg;
    let hasAny = false;
    let dirty = false;
    for (let i = 0; i < n; i++) {
      const i3 = i * 3;
      const i4 = i * 4;
      const dx = disp[i3];
      const dy = disp[i3 + 1];
      const dz = disp[i3 + 2];
      const dm = dmg[i];
      if (
        Math.abs(data[i4] - dx) > 0.0005 ||
        Math.abs(data[i4 + 1] - dy) > 0.0005 ||
        Math.abs(data[i4 + 2] - dz) > 0.0005 ||
        Math.abs(data[i4 + 3] - dm) > 0.002
      ) {
        data[i4] = dx;
        data[i4 + 1] = dy;
        data[i4 + 2] = dz;
        data[i4 + 3] = dm;
        dirty = true;
      }
      if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) > 0.002 || dm > 0.005) {
        hasAny = true;
      }
    }
    const nextActive = hasAny ? 1 : 0;
    if (nextActive !== this.prevActive) {
      this.prevActive = nextActive;
      this.uniforms.uSbActive.value = nextActive;
      dirty = true;
    }
    if (dirty) {
      this.dataTexture.needsUpdate = true;
    }
  }

  public patchMaterial(mat: THREE.Material): void {
    if (this.patchedMaterials.has(mat)) return;
    this.patchedMaterials.add(mat);
    patchMaterialForAircraftSoftBody(mat, this, false);
  }

  public dispose(): void {
    this.dataTexture.dispose();
    this.shadowDepthMaterial.dispose();
  }
}

/**
 * Binds each vertex in `geo` (already positioned in body-frame meters relative to `partPivot`)
 * to the 4 closest soft-body lattice nodes strictly belonging to `region`.
 * Keeping bindings inside the same region guarantees torn-off wings/engines/tails retain their
 * exact crumpled shape with ZERO rubber-stretching back toward the fuselage!
 */
export function bindAircraftSoftBodyAttributes(
  geo: THREE.BufferGeometry,
  lattice: A320SoftBodyLattice,
  region: SoftBodyRegion,
  partPivotX: number,
  partPivotY: number,
  partPivotZ: number
): void {
  const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
  const vCount = posAttr.count;
  const arr = posAttr.array as Float32Array;

  const regionNodes: number[] = [];
  for (let i = 0; i < lattice.nodeCount; i++) {
    if (lattice.nodeRegions[i] === region) regionNodes.push(i);
  }
  if (regionNodes.length === 0) {
    for (let i = 0; i < lattice.nodeCount; i++) regionNodes.push(i);
  }

  const sbIdx = new Float32Array(vCount * 4);
  const sbW = new Float32Array(vCount * 4);
  const sbRest = new Float32Array(vCount * 3);
  const rnCount = regionNodes.length;
  const rPos = lattice.restPos;

  for (let v = 0; v < vCount; v++) {
    const v3 = v * 3;
    const v4 = v * 4;
    const bx = arr[v3] + partPivotX;
    const by = arr[v3 + 1] + partPivotY;
    const bz = arr[v3 + 2] + partPivotZ;
    sbRest[v3] = bx;
    sbRest[v3 + 1] = by;
    sbRest[v3 + 2] = bz;

    // Pick 4 closest nodes inside this region
    let i0 = regionNodes[0]; let d0 = Infinity;
    let i1 = i0; let d1 = Infinity;
    let i2 = i0; let d2 = Infinity;
    let i3 = i0; let d3 = Infinity;

    for (let k = 0; k < rnCount; k++) {
      const ni = regionNodes[k];
      const n3 = ni * 3;
      const dx = bx - rPos[n3];
      const dy = by - rPos[n3 + 1];
      const dz = bz - rPos[n3 + 2];
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq < d0) {
        d3 = d2; i3 = i2;
        d2 = d1; i2 = i1;
        d1 = d0; i1 = i0;
        d0 = distSq; i0 = ni;
      } else if (distSq < d1) {
        d3 = d2; i3 = i2;
        d2 = d1; i2 = i1;
        d1 = distSq; i1 = ni;
      } else if (distSq < d2) {
        d3 = d2; i3 = i2;
        d2 = distSq; i2 = ni;
      } else if (distSq < d3) {
        d3 = distSq; i3 = ni;
      }
    }

    // Smooth inverse-distance-cubed weights (falloff keeps creases crisp & local!)
    const eps = 0.45;
    const w0 = 1 / Math.pow(Math.sqrt(d0) + eps, 2.6);
    const w1 = rnCount >= 2 ? 1 / Math.pow(Math.sqrt(d1) + eps, 2.6) : 0;
    const w2 = rnCount >= 3 ? 1 / Math.pow(Math.sqrt(d2) + eps, 2.6) : 0;
    const w3 = rnCount >= 4 ? 1 / Math.pow(Math.sqrt(d3) + eps, 2.6) : 0;
    const sum = w0 + w1 + w2 + w3 || 1;

    sbIdx[v4] = i0;
    sbIdx[v4 + 1] = i1;
    sbIdx[v4 + 2] = i2;
    sbIdx[v4 + 3] = i3;
    sbW[v4] = w0 / sum;
    sbW[v4 + 1] = w1 / sum;
    sbW[v4 + 2] = w2 / sum;
    sbW[v4 + 3] = w3 / sum;
  }

  geo.setAttribute('aSbIdx', new THREE.BufferAttribute(sbIdx, 4));
  geo.setAttribute('aSbW', new THREE.BufferAttribute(sbW, 4));
  geo.setAttribute('aSbRest', new THREE.BufferAttribute(sbRest, 3));
}

const SB_VERT_HEADER = `
uniform sampler2D uSbTex;
uniform float uSbActive;
attribute vec4 aSbIdx;
attribute vec4 aSbW;
attribute vec3 aSbRest;
varying float vSbDmg;
varying float vSbCrease;

vec4 sbFetch(float idx) {
  return texture2D(uSbTex, vec2((idx + 0.5) / ${SB_TEX_WIDTH.toFixed(1)}, 0.25));
}

vec4 sbEval(out float outCrease, out vec3 outNudge) {
  outCrease = 0.0;
  outNudge = vec3(0.0);
  if (uSbActive < 0.5) return vec4(0.0);

  vec4 d0 = sbFetch(aSbIdx.x);
  vec4 d1 = sbFetch(aSbIdx.y);
  vec4 d2 = sbFetch(aSbIdx.z);
  vec4 d3 = sbFetch(aSbIdx.w);
  vec4 blend = d0 * aSbW.x + d1 * aSbW.y + d2 * aSbW.z + d3 * aSbW.w;

  float dmg = clamp(blend.w, 0.0, 1.0);
  if (dmg > 0.03) {
    // Crisp stamped-aluminum diagonal buckling waves driven strictly by real plastic node damage
    float p1 = aSbRest.x * 1.45 + aSbRest.z * 1.75 + aSbRest.y * 0.9;
    float p2 = aSbRest.x * 2.15 - aSbRest.z * 1.55 + aSbRest.y * 1.3;
    float r1 = sin(p1);
    float r2 = cos(p2);
    float ridge = r1 * 0.55 + r2 * 0.45;
    outCrease = clamp(0.5 - 0.5 * ridge, 0.0, 1.0) * dmg;
    float amp = dmg * dmg * 0.14;
    outNudge = vec3(r1 * amp * 0.45, r2 * amp * 0.45, -ridge * amp * 0.35);
    blend.xyz += outNudge;
  }
  return blend;
}
`;

function patchMaterialForAircraftSoftBody(
  mat: THREE.Material,
  state: AircraftGpuSkinningState,
  isDepth: boolean
): void {
  const prevCompile = mat.onBeforeCompile;
  const cacheSuffix = isDepth ? 'a320-sb-depth-v1' : 'a320-sb-pbr-v1';

  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile(shader, renderer);
    shader.uniforms.uSbTex = state.uniforms.uSbTex;
    shader.uniforms.uSbActive = state.uniforms.uSbActive;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${SB_VERT_HEADER}`);

    if (!isDepth) {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <beginnormal_vertex>',
          `#include <beginnormal_vertex>
          float sbCreaseTmp = 0.0;
          vec3 sbNudgeTmp = vec3(0.0);
          vec4 sbEvalRes = sbEval(sbCreaseTmp, sbNudgeTmp);
          vSbDmg = clamp(sbEvalRes.w, 0.0, 1.0);
          vSbCrease = sbCreaseTmp;
          if (vSbDmg > 0.04) {
            float crG = vSbDmg * 0.24;
            objectNormal = normalize(objectNormal + vec3(
              cos(aSbRest.x * 1.6 + aSbRest.z * 1.9) * crG,
              sin(aSbRest.y * 2.1 + aSbRest.z * 1.4) * crG * 0.6,
              sin(aSbRest.z * 1.8 - aSbRest.x * 1.2) * crG
            ));
          }`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          if (uSbActive > 0.5) {
            transformed += sbEvalRes.xyz;
          }`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying float vSbDmg;
          varying float vSbCrease;`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          if (vSbDmg > 0.05) {
            float ao = clamp(1.0 - vSbDmg * (0.16 + vSbCrease * 0.28), 0.58, 1.0);
            diffuseColor.rgb *= vec3(ao, ao * 0.985, ao * 0.96);
          }`
        );
    } else {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float sbCreaseD = 0.0;
        vec3 sbNudgeD = vec3(0.0);
        vec4 sbEvalD = sbEval(sbCreaseD, sbNudgeD);
        vSbDmg = clamp(sbEvalD.w, 0.0, 1.0);
        vSbCrease = sbCreaseD;
        if (uSbActive > 0.5) {
          transformed += sbEvalD.xyz;
        }`
      );
    }
  };

  mat.customProgramCacheKey = () => `${mat.type}-${cacheSuffix}`;
  mat.needsUpdate = true;
}
