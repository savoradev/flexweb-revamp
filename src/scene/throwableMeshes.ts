import * as THREE from 'three';
import { THROWABLE_SPECS, ThrowableKind } from './throwables';

/**
 * Procedural PBR props — no external assets. Each material gets a canvas
 * albedo + roughness map + normal map (derived from a seeded height field),
 * so the wheel tire, rock, barrel paint, crate wood and cone plastic react
 * to the scene lighting like the car bodywork does.
 */

function seededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

interface PbrMaps {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
}

const SIZE = 256;

/**
 * Build albedo/roughness/normal from a per-pixel height+color function.
 * `shade(u,v,height)` returns [r,g,b,roughness] in 0..1.
 */
function makePbr(
  seed: number,
  heightFn: (u: number, v: number, rng: () => number) => number,
  shade: (u: number, v: number, h: number) => [number, number, number, number],
  repeat: [number, number] = [1, 1]
): PbrMaps {
  const rng = seededRng(seed);
  // Pre-generate a tileable-ish value-noise grid for height detail.
  const grid = 32;
  const noise = new Float32Array(grid * grid);
  for (let i = 0; i < noise.length; i++) noise[i] = rng();
  const sampleNoise = (u: number, v: number, scale: number) => {
    const x = ((u * scale) % 1 + 1) % 1 * grid;
    const y = ((v * scale) % 1 + 1) % 1 * grid;
    const x0 = Math.floor(x) % grid;
    const y0 = Math.floor(y) % grid;
    const x1 = (x0 + 1) % grid;
    const y1 = (y0 + 1) % grid;
    const fx = x - Math.floor(x);
    const fy = y - Math.floor(y);
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const a = noise[y0 * grid + x0];
    const b = noise[y0 * grid + x1];
    const c = noise[y1 * grid + x0];
    const d = noise[y1 * grid + x1];
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
  const fbm = (u: number, v: number) =>
    sampleNoise(u, v, 1) * 0.55 + sampleNoise(u, v, 3) * 0.3 + sampleNoise(u, v, 9) * 0.15;

  const heights = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const u = x / SIZE;
      const v = y / SIZE;
      heights[y * SIZE + x] = heightFn(u, v, () => fbm(u, v));
    }
  }

  const albedo = document.createElement('canvas');
  albedo.width = SIZE; albedo.height = SIZE;
  const rough = document.createElement('canvas');
  rough.width = SIZE; rough.height = SIZE;
  const normal = document.createElement('canvas');
  normal.width = SIZE; normal.height = SIZE;
  const aCtx = albedo.getContext('2d')!;
  const rCtx = rough.getContext('2d')!;
  const nCtx = normal.getContext('2d')!;
  const aImg = aCtx.createImageData(SIZE, SIZE);
  const rImg = rCtx.createImageData(SIZE, SIZE);
  const nImg = nCtx.createImageData(SIZE, SIZE);
  const strength = 2.2;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = y * SIZE + x;
      const u = x / SIZE;
      const v = y / SIZE;
      const [r, g, b, rgh] = shade(u, v, heights[i]);
      aImg.data[i * 4] = Math.round(Math.max(0, Math.min(1, r)) * 255);
      aImg.data[i * 4 + 1] = Math.round(Math.max(0, Math.min(1, g)) * 255);
      aImg.data[i * 4 + 2] = Math.round(Math.max(0, Math.min(1, b)) * 255);
      aImg.data[i * 4 + 3] = 255;
      const rv = Math.round(Math.max(0, Math.min(1, rgh)) * 255);
      rImg.data[i * 4] = rv; rImg.data[i * 4 + 1] = rv; rImg.data[i * 4 + 2] = rv;
      rImg.data[i * 4 + 3] = 255;
      const hl = heights[y * SIZE + ((x - 1 + SIZE) % SIZE)];
      const hr = heights[y * SIZE + ((x + 1) % SIZE)];
      const hd = heights[((y - 1 + SIZE) % SIZE) * SIZE + x];
      const hu = heights[((y + 1) % SIZE) * SIZE + x];
      let nx = (hl - hr) * strength;
      let ny = (hd - hu) * strength;
      let nz = 1;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      nImg.data[i * 4] = Math.round((nx * 0.5 + 0.5) * 255);
      nImg.data[i * 4 + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      nImg.data[i * 4 + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      nImg.data[i * 4 + 3] = 255;
    }
  }
  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  nCtx.putImageData(nImg, 0, 0);

  const make = (canvas: HTMLCanvasElement, isColor: boolean) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat[0], repeat[1]);
    tex.anisotropy = 8;
    if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  };
  return { map: make(albedo, true), roughnessMap: make(rough, false), normalMap: make(normal, false) };
}

function stdMaterial(
  maps: PbrMaps,
  opts: Partial<THREE.MeshStandardMaterialParameters> = {}
): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    map: maps.map,
    roughnessMap: maps.roughnessMap,
    normalMap: maps.normalMap,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughness: 1,
    metalness: 0,
    envMapIntensity: 0.75,
    ...opts,
  });
}

export class ThrowableMeshFactory {
  private materials: THREE.Material[] = [];
  private textures: THREE.Texture[] = [];
  private geometries: THREE.BufferGeometry[] = [];
  private cache = new Map<string, THREE.MeshStandardMaterial>();

  private material(key: string, build: () => THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
    let m = this.cache.get(key);
    if (!m) {
      m = build();
      this.cache.set(key, m);
      this.materials.push(m);
      if (m.map) this.textures.push(m.map);
      if (m.roughnessMap) this.textures.push(m.roughnessMap);
      if (m.normalMap) this.textures.push(m.normalMap);
    }
    return m;
  }

  private geo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private mesh(geo: THREE.BufferGeometry, mat: THREE.Material): THREE.Mesh {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = true;
    m.receiveShadow = true;
    return m;
  }

  /** Build the visual group for a prop kind (local origin = body centre). */
  build(kind: ThrowableKind): THREE.Group {
    const group = new THREE.Group();
    group.name = `throwable-${kind}`;
    const spec = THROWABLE_SPECS[kind];
    switch (kind) {
      case 'wheel': {
        // Tire: tread band (axis X) + sidewalls, alloy rim with 5 spokes.
        const tread = this.material('tire-tread', () =>
          stdMaterial(
            makePbr(
              1101,
              (u, v, fbm) => {
                const groove = Math.abs(((u * 24) % 1) - 0.5) < 0.14 ? -0.5 : 0.2;
                const chevron = Math.abs(v - 0.5) < 0.06 ? -0.4 : 0;
                return groove + chevron + fbm() * 0.25;
              },
              (_u, _v, h) => {
                const g = 0.055 + Math.max(0, h) * 0.05;
                return [g, g, g * 1.08, 0.94];
              },
              [6, 1]
            )
          )
        );
        const sidewall = this.material('tire-side', () =>
          stdMaterial(
            makePbr(1102, (_u, _v, fbm) => fbm() * 0.4, (_u, _v, h) => {
              const g = 0.07 + h * 0.05;
              return [g, g, g, 0.9];
            })
          )
        );
        const alloy = this.material('alloy', () =>
          stdMaterial(
            makePbr(1103, (_u, _v, fbm) => fbm() * 0.3, (_u, _v, h) => {
              const g = 0.62 + h * 0.18;
              return [g, g * 1.01, g * 1.05, 0.34];
            }),
            { metalness: 0.92, envMapIntensity: 1.1 }
          )
        );
        const tireBand = this.mesh(
          this.geo(new THREE.CylinderGeometry(spec.radius, spec.radius, 0.24, 40, 1, true)),
          tread
        );
        tireBand.rotation.z = Math.PI / 2;
        group.add(tireBand);
        for (const side of [-1, 1]) {
          const wall = this.mesh(
            this.geo(new THREE.RingGeometry(0.205, spec.radius, 40)),
            sidewall
          );
          wall.position.x = side * 0.12;
          wall.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
          group.add(wall);
          const lip = this.mesh(
            this.geo(new THREE.TorusGeometry(0.215, 0.016, 10, 36)),
            alloy
          );
          lip.position.x = side * 0.105;
          lip.rotation.y = Math.PI / 2;
          group.add(lip);
        }
        const rimBarrel = this.mesh(
          this.geo(new THREE.CylinderGeometry(0.21, 0.21, 0.2, 32, 1, true)),
          alloy
        );
        rimBarrel.rotation.z = Math.PI / 2;
        group.add(rimBarrel);
        for (let i = 0; i < 5; i++) {
          const spoke = this.mesh(this.geo(new THREE.BoxGeometry(0.05, 0.19, 0.055)), alloy);
          const a = (i / 5) * Math.PI * 2;
          spoke.position.set(0.085, Math.cos(a) * 0.105, Math.sin(a) * 0.105);
          spoke.rotation.x = -a;
          group.add(spoke);
        }
        const hub = this.mesh(
          this.geo(new THREE.CylinderGeometry(0.055, 0.055, 0.07, 20)),
          alloy
        );
        hub.rotation.z = Math.PI / 2;
        hub.position.x = 0.085;
        group.add(hub);
        break;
      }
      case 'rock': {
        const stone = this.material('stone', () =>
          stdMaterial(
            makePbr(
              2201,
              (_u, _v, fbm) => fbm(),
              (_u, _v, h) => {
                const g = 0.3 + h * 0.34;
                return [g, g * 0.97, g * 0.9, 0.96];
              },
              [2, 2]
            ),
            { flatShading: true }
          )
        );
        const geo = this.geo(new THREE.IcosahedronGeometry(spec.radius, 2));
        const pos = geo.attributes.position as THREE.BufferAttribute;
        const rng = seededRng(4242);
        const seen = new Map<string, number>();
        for (let i = 0; i < pos.count; i++) {
          const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
          const key = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
          let scale = seen.get(key);
          if (scale === undefined) {
            scale = 0.82 + rng() * 0.36;
            seen.set(key, scale);
          }
          pos.setXYZ(i, x * scale, y * scale * 0.92, z * scale);
        }
        geo.computeVertexNormals();
        group.add(this.mesh(geo, stone));
        break;
      }
      case 'barrel': {
        const paint = this.material('barrel-paint', () =>
          stdMaterial(
            makePbr(
              3301,
              (_u, _v, fbm) => fbm() * 0.6,
              (_u, v, h) => {
                const rust = h > 0.78 ? (h - 0.78) * 3 : 0;
                const stripe = v > 0.44 && v < 0.56 ? 0.25 : 0;
                return [
                  0.08 + stripe + rust * 0.4,
                  0.22 + stripe * 0.9 + rust * 0.16,
                  0.52 + stripe * 0.6,
                  0.52 + rust * 0.4,
                ];
              },
              [2, 1]
            ),
            { metalness: 0.55, envMapIntensity: 0.9 }
          )
        );
        const body = this.mesh(
          this.geo(new THREE.CylinderGeometry(0.3, 0.3, 0.88, 36)),
          paint
        );
        group.add(body);
        for (const y of [-0.3, 0, 0.3]) {
          const rib = this.mesh(this.geo(new THREE.TorusGeometry(0.305, 0.018, 10, 40)), paint);
          rib.position.y = y;
          rib.rotation.x = Math.PI / 2;
          group.add(rib);
        }
        break;
      }
      case 'crate': {
        const wood = this.material('crate-wood', () =>
          stdMaterial(
            makePbr(
              4401,
              (u, v, fbm) => {
                const plank = Math.abs(((v * 4) % 1) - 0.5) > 0.46 ? -0.6 : 0;
                return plank + Math.sin(u * 90 + fbm() * 6) * 0.08 + fbm() * 0.3;
              },
              (_u, v, h) => {
                const tone = 0.42 + (Math.floor(v * 4) % 2) * 0.07 + h * 0.16;
                return [tone, tone * 0.72, tone * 0.46, 0.88];
              }
            )
          )
        );
        group.add(this.mesh(this.geo(new THREE.BoxGeometry(0.55, 0.55, 0.55)), wood));
        // Edge battens.
        const battenGeo = this.geo(new THREE.BoxGeometry(0.07, 0.57, 0.07));
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            const batten = this.mesh(battenGeo, wood);
            batten.position.set(sx * 0.26, 0, sz * 0.26);
            group.add(batten);
          }
        }
        break;
      }
      case 'cone': {
        const plastic = this.material('cone-plastic', () =>
          stdMaterial(
            makePbr(
              5501,
              (_u, _v, fbm) => fbm() * 0.35,
              (_u, v, h) => {
                const white = v > 0.42 && v < 0.62;
                const dirt = h * 0.08;
                return white
                  ? [0.92 - dirt, 0.92 - dirt, 0.9 - dirt, 0.5]
                  : [0.95 - dirt, 0.34 - dirt * 0.5, 0.06, 0.55];
              }
            )
          )
        );
        const cone = this.mesh(this.geo(new THREE.ConeGeometry(0.19, 0.55, 32)), plastic);
        cone.position.y = 0.02;
        group.add(cone);
        const base = this.mesh(this.geo(new THREE.BoxGeometry(0.36, 0.035, 0.36)), plastic);
        base.position.y = -0.26;
        group.add(base);
        break;
      }
    }
    return group;
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
    this.geometries = [];
    this.materials = [];
    this.textures = [];
    this.cache.clear();
  }
}
