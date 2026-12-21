import * as THREE from 'three';

export type BuildingStyleId =
  | 'glassBlue'
  | 'glassCharcoal'
  | 'brickWarm'
  | 'limestone'
  | 'concreteModern';

export interface FacadePbrSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
  /** Real-world width (m) represented by one UV tile [0..1] */
  tileWidthM: number;
  /** Real-world height (m) represented by one UV tile [0..1] */
  tileHeightM: number;
}

export interface CityTextureAtlas {
  facades: Record<BuildingStyleId, FacadePbrSet>;
  storefront: FacadePbrSet;
  asphaltMap: THREE.CanvasTexture;
  asphaltRoughness: THREE.CanvasTexture;
  asphaltBump: THREE.CanvasTexture;
  sidewalkMap: THREE.CanvasTexture;
  sidewalkBump: THREE.CanvasTexture;
  roofMap: THREE.CanvasTexture;
  stoneWallMap: THREE.CanvasTexture;
  stoneWallBump: THREE.CanvasTexture;
  parkGrassMap: THREE.CanvasTexture;
  barkMap: THREE.CanvasTexture;
  barkBump: THREE.CanvasTexture;
  leafClusterMap: THREE.CanvasTexture;
  lightPoolMap: THREE.CanvasTexture;
  dispose: () => void;
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

function toTexture(
  canvas: HTMLCanvasElement,
  aniso: number,
  isColor: boolean,
  repeat = true
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = Math.min(8, Math.max(1, aniso));
  tex.needsUpdate = true;
  return tex;
}

/**
 * Draws a realistic office/apartment interior visible behind architectural glazing:
 * recessed ceiling slab, linear fluorescent/warm pendant lights, blinds, furniture silhouettes.
 */
function drawRealisticWindowInterior(
  gCol: CanvasRenderingContext2D,
  gEmi: CanvasRenderingContext2D,
  gx: number,
  gy: number,
  gw: number,
  gh: number,
  rand: () => number,
  tint: 'blue' | 'charcoal' | 'warm'
): void {
  const shade = rand();
  const occupied = rand() > 0.36;
  const litNight = rand() > 0.38;

  // Base deep interior + sky reflection gradient
  const grad = gCol.createLinearGradient(gx, gy, gx + gw * 0.25, gy + gh);
  if (tint === 'blue') {
    const s = Math.round(shade * 26);
    grad.addColorStop(0, `rgb(${76 + s},${116 + s},${152 + s})`);
    grad.addColorStop(0.45, `rgb(${38 + s},${64 + s},${92 + s})`);
    grad.addColorStop(1, `rgb(${18 + Math.round(s * 0.4)},${30 + Math.round(s * 0.4)},${46 + Math.round(s * 0.4)})`);
  } else if (tint === 'charcoal') {
    const s = Math.round(shade * 22);
    grad.addColorStop(0, `rgb(${84 + s},${94 + s},${108 + s})`);
    grad.addColorStop(0.45, `rgb(${40 + s},${46 + s},${56 + s})`);
    grad.addColorStop(1, `rgb(${18 + Math.round(s * 0.4)},${21 + Math.round(s * 0.4)},${26 + Math.round(s * 0.4)})`);
  } else {
    const s = Math.round(shade * 20);
    grad.addColorStop(0, `rgb(${64 + s},${78 + s},${94 + s})`);
    grad.addColorStop(0.5, `rgb(${30 + s},${36 + s},${44 + s})`);
    grad.addColorStop(1, `rgb(${14 + Math.round(s * 0.3)},${17 + Math.round(s * 0.3)},${22 + Math.round(s * 0.3)})`);
  }
  gCol.fillStyle = grad;
  gCol.fillRect(gx, gy, gw, gh);

  // Subtle recessed back room wall & ceiling slab depth
  if (occupied) {
    const roomTone = tint === 'warm' ? 'rgba(218,195,165,0.16)' : 'rgba(195,212,230,0.16)';
    gCol.fillStyle = roomTone;
    gCol.fillRect(gx + gw * 0.08, gy + gh * 0.14, gw * 0.84, gh * 0.56);

    // Ceiling light strip reflection
    gCol.fillStyle = 'rgba(255,244,218,0.22)';
    gCol.fillRect(gx + gw * 0.18, gy + gh * 0.11, gw * 0.64, Math.max(2, gh * 0.05));

    // Lower desk / silhouette shadow
    gCol.fillStyle = 'rgba(10,12,16,0.34)';
    gCol.fillRect(gx + gw * 0.05, gy + gh * 0.72, gw * 0.9, gh * 0.25);
  }

  // Venetian blinds or sheer curtains
  const blindType = rand();
  if (blindType > 0.48) {
    const bh = Math.round(gh * (0.18 + rand() * 0.44));
    gCol.fillStyle = tint === 'warm' ? 'rgba(222,212,196,0.26)' : 'rgba(196,210,224,0.24)';
    gCol.fillRect(gx + 2, gy + 2, gw - 4, bh);
    gCol.fillStyle = 'rgba(0,0,0,0.16)';
    for (let by = gy + 6; by < gy + bh; by += 6) {
      gCol.fillRect(gx + 2, by, gw - 4, 1.2);
    }
  } else if (tint === 'warm' && blindType < 0.28) {
    // Draped side curtains
    gCol.fillStyle = 'rgba(215,208,196,0.28)';
    gCol.fillRect(gx + 2, gy + 2, gw * 0.22, gh - 4);
    gCol.fillRect(gx + gw * 0.78 - 2, gy + 2, gw * 0.22, gh - 4);
  }

  // Diagonal crisp outdoor sky specular reflection across pane
  gCol.fillStyle = 'rgba(255,255,255,0.085)';
  gCol.beginPath();
  gCol.moveTo(gx, gy);
  gCol.lineTo(gx + gw * 0.58, gy);
  gCol.lineTo(gx + gw * 0.14, gy + gh);
  gCol.lineTo(gx, gy + gh);
  gCol.closePath();
  gCol.fill();

  // Inner top shadow cast by recessed window lintel (adds real 3D depth!)
  const topShadow = gCol.createLinearGradient(0, gy, 0, gy + Math.min(18, gh * 0.22));
  topShadow.addColorStop(0, 'rgba(0,0,0,0.52)');
  topShadow.addColorStop(1, 'rgba(0,0,0,0.0)');
  gCol.fillStyle = topShadow;
  gCol.fillRect(gx, gy, gw, Math.min(18, gh * 0.22));

  // Nighttime realistic interior illumination in emissive map
  if (litNight) {
    const warm = tint === 'warm' ? rand() > 0.15 : rand() > 0.42;
    const lum = 0.48 + rand() * 0.52;
    const er = Math.round((warm ? 255 : 210) * lum);
    const eg = Math.round((warm ? 204 : 228) * lum);
    const eb = Math.round((warm ? 132 : 255) * lum);
    const eGrad = gEmi.createLinearGradient(gx, gy, gx, gy + gh);
    eGrad.addColorStop(0, `rgb(${er},${eg},${eb})`);
    eGrad.addColorStop(0.65, `rgb(${Math.round(er * 0.78)},${Math.round(eg * 0.76)},${Math.round(eb * 0.74)})`);
    eGrad.addColorStop(1, `rgb(${Math.round(er * 0.30)},${Math.round(eg * 0.28)},${Math.round(eb * 0.28)})`);
    gEmi.fillStyle = eGrad;
    gEmi.fillRect(gx + 2, gy + 2, gw - 4, gh - 4);

    // Subtle interior furniture silhouette breaking up the lit window
    gEmi.fillStyle = 'rgba(0,0,0,0.35)';
    gEmi.fillRect(gx + 2, gy + gh * 0.74, gw - 4, gh * 0.22);
    if (blindType > 0.62) {
      gEmi.fillStyle = 'rgba(0,0,0,0.42)';
      gEmi.fillRect(gx + 2, gy + 2, gw - 4, gh * 0.32);
    }
  }
}

/**
 * 1024×1024 High-Detail Skyscraper Glass Curtain Wall (4 bays × 4 floors).
 */
function buildGlassCurtainTexture(
  variant: 'blue' | 'charcoal',
  aniso: number
): FacadePbrSet {
  const S = 1024;
  const [cCol, gCol] = makeCanvas(S, S);
  const [cRgh, gRgh] = makeCanvas(S, S);
  const [cBmp, gBmp] = makeCanvas(S, S);
  const [cEmi, gEmi] = makeCanvas(S, S);
  const rand = seededRand(variant === 'blue' ? 1011 : 2022);

  gCol.fillStyle = variant === 'blue' ? '#253240' : '#1e2228';
  gCol.fillRect(0, 0, S, S);
  gRgh.fillStyle = '#787878';
  gRgh.fillRect(0, 0, S, S);
  gBmp.fillStyle = '#e0e0e0';
  gBmp.fillRect(0, 0, S, S);
  gEmi.fillStyle = '#000000';
  gEmi.fillRect(0, 0, S, S);

  const cols = 4;
  const rows = 4;
  const cellW = S / cols;
  const cellH = S / rows;

  for (let r = 0; r < rows; r++) {
    const y0 = r * cellH;
    const spandrelH = 62;
    const spGrad = gCol.createLinearGradient(0, y0 + cellH - spandrelH, 0, y0 + cellH);
    if (variant === 'blue') {
      spGrad.addColorStop(0, '#5a738c');
      spGrad.addColorStop(0.18, '#3f546a');
      spGrad.addColorStop(0.85, '#2b3b4c');
      spGrad.addColorStop(1, '#1d2834');
    } else {
      spGrad.addColorStop(0, '#6a727d');
      spGrad.addColorStop(0.18, '#464c56');
      spGrad.addColorStop(0.85, '#2d3138');
      spGrad.addColorStop(1, '#1c1f24');
    }
    gCol.fillStyle = spGrad;
    gCol.fillRect(0, y0 + cellH - spandrelH, S, spandrelH);

    // Metallic horizontal transom & shadow groove
    gCol.fillStyle = variant === 'blue' ? '#8ca6bf' : '#969faa';
    gCol.fillRect(0, y0 + cellH - spandrelH, S, 5);
    gCol.fillStyle = 'rgba(0,0,0,0.45)';
    gCol.fillRect(0, y0 + cellH - 4, S, 4);
    gBmp.fillStyle = '#ffffff';
    gBmp.fillRect(0, y0 + cellH - spandrelH, S, 8);

    // Subtle vertical rain/weathering streaks along spandrel
    for (let s = 0; s < 16; s++) {
      gCol.fillStyle = 'rgba(0,0,0,0.08)';
      gCol.fillRect(rand() * S, y0 + cellH - spandrelH, 4 + rand() * 8, spandrelH);
    }

    for (let c = 0; c < cols; c++) {
      const x0 = c * cellW;
      const padX = 13;
      const padTop = 10;
      const gx = x0 + padX;
      const gy = y0 + padTop;
      const gw = cellW - padX * 2;
      const gh = cellH - spandrelH - padTop - 6;

      // Raised metallic mullion bevel
      gCol.fillStyle = variant === 'blue' ? '#4f6275' : '#4a5059';
      gCol.fillRect(x0 + 2, y0, 4, cellH);

      drawRealisticWindowInterior(gCol, gEmi, gx, gy, gw, gh, rand, variant);

      // Center architectural mullion + transom divider
      gCol.fillStyle = variant === 'blue' ? '#243242' : '#20242b';
      gCol.fillRect(gx + gw * 0.5 - 3, gy, 6, gh);
      gCol.fillRect(gx, gy + gh * 0.22, gw, 4);
      gEmi.fillStyle = '#000000';
      gEmi.fillRect(gx + gw * 0.5 - 3, gy, 6, gh);
      gEmi.fillRect(gx, gy + gh * 0.22, gw, 4);

      gRgh.fillStyle = '#121212'; // mirror-gloss glass
      gRgh.fillRect(gx, gy, gw, gh);
      gBmp.fillStyle = '#363636'; // recessed pane
      gBmp.fillRect(gx, gy, gw, gh);
    }
  }

  return {
    map: toTexture(cCol, aniso, true),
    roughnessMap: toTexture(cRgh, aniso, false),
    bumpMap: toTexture(cBmp, aniso, false),
    emissiveMap: toTexture(cEmi, aniso, true),
    tileWidthM: 12.0,
    tileHeightM: 14.4,
  };
}

/**
 * 1024×1024 Photorealistic Aged Brick & Carved Stone Mid-Rise Facade.
 */
function buildBrickFacadeTexture(aniso: number): FacadePbrSet {
  const S = 1024;
  const [cCol, gCol] = makeCanvas(S, S);
  const [cRgh, gRgh] = makeCanvas(S, S);
  const [cBmp, gBmp] = makeCanvas(S, S);
  const [cEmi, gEmi] = makeCanvas(S, S);
  const rand = seededRand(3033);

  gCol.fillStyle = '#a89c8e';
  gCol.fillRect(0, 0, S, S);
  gRgh.fillStyle = '#e6e6e6';
  gRgh.fillRect(0, 0, S, S);
  gBmp.fillStyle = '#525252';
  gBmp.fillRect(0, 0, S, S);
  gEmi.fillStyle = '#000000';
  gEmi.fillRect(0, 0, S, S);

  // Realistic staggered masonry bricks with multi-tone kiln variation
  const brickH = 12;
  const brickW = 34;
  for (let row = 0; row < S / brickH; row++) {
    const y = row * brickH;
    const offset = (row & 1) === 0 ? 0 : brickW * 0.5;
    for (let x = -brickW; x < S + brickW; x += brickW) {
      const v = rand();
      const darkKiln = rand() > 0.88 ? 0.72 : 1.0;
      const r = Math.round((128 + v * 46) * darkKiln);
      const g = Math.round((56 + v * 26) * darkKiln);
      const b = Math.round((42 + v * 18) * darkKiln);
      gCol.fillStyle = `rgb(${r},${g},${b})`;
      gCol.fillRect(x + offset + 1.5, y + 1.5, brickW - 3, brickH - 2.5);
      const bv = Math.round(158 + v * 58);
      gBmp.fillStyle = `rgb(${bv},${bv},${bv})`;
      gBmp.fillRect(x + offset + 1.5, y + 1.5, brickW - 3, brickH - 2.5);
    }
  }

  // Subtle ambient weathering & vertical soot/rain wash
  for (let i = 0; i < 36; i++) {
    gCol.fillStyle = 'rgba(24,18,14,0.065)';
    gCol.fillRect(rand() * S, 0, 14 + rand() * 34, S);
  }

  const cols = 4;
  const rows = 4;
  const cellW = S / cols;
  const cellH = S / rows;

  for (let r = 0; r < rows; r++) {
    const y0 = r * cellH;
    // Carved limestone horizontal belt course with drop shadow
    gCol.fillStyle = '#cfc5b4';
    gCol.fillRect(0, y0 + cellH - 22, S, 20);
    gCol.fillStyle = '#eae2d4';
    gCol.fillRect(0, y0 + cellH - 22, S, 4);
    gCol.fillStyle = 'rgba(0,0,0,0.34)';
    gCol.fillRect(0, y0 + cellH - 2, S, 6);
    gBmp.fillStyle = '#f8f8f8';
    gBmp.fillRect(0, y0 + cellH - 22, S, 20);

    for (let c = 0; c < cols; c++) {
      const x0 = c * cellW;
      const wx = x0 + 50;
      const wy = y0 + 38;
      const ww = cellW - 100;
      const wh = cellH - 92;

      // Carved stone lintel & projecting sill + realistic rain-runoff stains below sill corners
      gCol.fillStyle = '#d8d0c0';
      gCol.fillRect(wx - 12, wy - 18, ww + 24, 18);
      gCol.fillRect(wx - 14, wy + wh, ww + 28, 16);
      gCol.fillStyle = 'rgba(0,0,0,0.36)';
      gCol.fillRect(wx - 12, wy + wh + 16, ww + 24, 9);
      // Rain runoff streaks under corners of sill
      const stainL = gCol.createLinearGradient(0, wy + wh + 16, 0, wy + wh + 46);
      stainL.addColorStop(0, 'rgba(20,16,12,0.28)');
      stainL.addColorStop(1, 'rgba(20,16,12,0.0)');
      gCol.fillStyle = stainL;
      gCol.fillRect(wx - 10, wy + wh + 16, 16, 30);
      gCol.fillRect(wx + ww - 6, wy + wh + 16, 16, 30);

      gBmp.fillStyle = '#ffffff';
      gBmp.fillRect(wx - 12, wy - 18, ww + 24, 18);
      gBmp.fillRect(wx - 14, wy + wh, ww + 28, 16);

      // Deep dark recessed casing
      gCol.fillStyle = '#1e2126';
      gCol.fillRect(wx, wy, ww, wh);
      gBmp.fillStyle = '#1e1e1e';
      gBmp.fillRect(wx, wy, ww, wh);

      drawRealisticWindowInterior(gCol, gEmi, wx + 8, wy + 8, ww - 16, wh - 16, rand, 'warm');

      gRgh.fillStyle = '#181818';
      gRgh.fillRect(wx + 8, wy + 8, ww - 16, wh - 16);

      // Traditional double-hung sash mullions
      gCol.fillStyle = '#ded8cb';
      gCol.fillRect(wx + 8, wy + wh * 0.5 - 3, ww - 16, 6);
      gCol.fillRect(wx + ww * 0.5 - 2.5, wy + 8, 5, wh - 16);
      gEmi.fillStyle = '#000000';
      gEmi.fillRect(wx + 8, wy + wh * 0.5 - 3, ww - 16, 6);
      gEmi.fillRect(wx + ww * 0.5 - 2.5, wy + 8, 5, wh - 16);
    }
  }

  return {
    map: toTexture(cCol, aniso, true),
    roughnessMap: toTexture(cRgh, aniso, false),
    bumpMap: toTexture(cBmp, aniso, false),
    emissiveMap: toTexture(cEmi, aniso, true),
    tileWidthM: 12.8,
    tileHeightM: 14.4,
  };
}

/**
 * 1024×1024 Limestone Beaux-Arts & Modern Architectural Concrete + Balcony Facades.
 */
function buildStoneOrConcreteFacade(
  kind: 'limestone' | 'concreteModern',
  aniso: number
): FacadePbrSet {
  const S = 1024;
  const [cCol, gCol] = makeCanvas(S, S);
  const [cRgh, gRgh] = makeCanvas(S, S);
  const [cBmp, gBmp] = makeCanvas(S, S);
  const [cEmi, gEmi] = makeCanvas(S, S);
  const rand = seededRand(kind === 'limestone' ? 4044 : 5055);
  const isLime = kind === 'limestone';

  gCol.fillStyle = isLime ? '#d5cdbe' : '#b7bec6';
  gCol.fillRect(0, 0, S, S);
  gRgh.fillStyle = isLime ? '#d4d4d4' : '#c6c6c6';
  gRgh.fillRect(0, 0, S, S);
  gBmp.fillStyle = '#b4b4b4';
  gBmp.fillRect(0, 0, S, S);
  gEmi.fillStyle = '#000000';
  gEmi.fillRect(0, 0, S, S);

  const panelH = isLime ? 64 : 128;
  const panelW = isLime ? 128 : 256;
  for (let y = 0; y < S; y += panelH) {
    for (let x = 0; x < S; x += panelW) {
      const delta = (rand() - 0.5) * 16;
      const r = Math.round((isLime ? 214 : 182) + delta);
      const g = Math.round((isLime ? 205 : 188) + delta);
      const b = Math.round((isLime ? 189 : 196) + delta);
      gCol.fillStyle = `rgb(${r},${g},${b})`;
      gCol.fillRect(x + 2, y + 2, panelW - 4, panelH - 4);
      // Precast concrete form-tie dots
      if (!isLime) {
        gCol.fillStyle = 'rgba(40,44,50,0.28)';
        gCol.fillRect(x + 26, y + 26, 5, 5);
        gCol.fillRect(x + panelW - 31, y + 26, 5, 5);
        gCol.fillRect(x + 26, y + panelH - 31, 5, 5);
        gCol.fillRect(x + panelW - 31, y + panelH - 31, 5, 5);
      }
    }
    gCol.fillStyle = 'rgba(45,42,38,0.22)';
    gCol.fillRect(0, y, S, 3);
    gBmp.fillStyle = '#626262';
    gBmp.fillRect(0, y, S, 4);
  }
  for (let x = 0; x < S; x += panelW) {
    gCol.fillStyle = 'rgba(45,42,38,0.18)';
    gCol.fillRect(x, 0, 3, S);
    gBmp.fillStyle = '#6c6c6c';
    gBmp.fillRect(x, 0, 4, S);
  }

  // Fine stone/concrete mineral grain
  for (let i = 0; i < 16000; i++) {
    const v = (isLime ? 185 : 155) + Math.round(rand() * 44);
    gCol.fillStyle = `rgba(${v},${v},${v - 4},0.18)`;
    gCol.fillRect(rand() * S, rand() * S, 2, 2);
  }

  const cols = isLime ? 4 : 3;
  const rows = 4;
  const cellW = S / cols;
  const cellH = S / rows;

  for (let r = 0; r < rows; r++) {
    const y0 = r * cellH;
    gCol.fillStyle = isLime ? '#c0b6a4' : '#89909a';
    gCol.fillRect(0, y0 + cellH - 24, S, 22);
    gCol.fillStyle = 'rgba(255,255,255,0.24)';
    gCol.fillRect(0, y0 + cellH - 24, S, 4);
    gCol.fillStyle = 'rgba(0,0,0,0.32)';
    gCol.fillRect(0, y0 + cellH - 2, S, 6);
    gBmp.fillStyle = '#f2f2f2';
    gBmp.fillRect(0, y0 + cellH - 24, S, 22);

    for (let c = 0; c < cols; c++) {
      const x0 = c * cellW;
      const padX = isLime ? 44 : 26;
      const wx = x0 + padX;
      const wy = y0 + 30;
      const ww = cellW - padX * 2;
      const wh = cellH - 72;

      gCol.fillStyle = isLime ? '#2b3036' : '#23282e';
      gCol.fillRect(wx, wy, ww, wh);
      gBmp.fillStyle = '#242424';
      gBmp.fillRect(wx, wy, ww, wh);

      drawRealisticWindowInterior(
        gCol,
        gEmi,
        wx + 8,
        wy + 8,
        ww - 16,
        wh - 16,
        rand,
        isLime ? 'warm' : 'charcoal'
      );

      gRgh.fillStyle = '#181818';
      gRgh.fillRect(wx + 8, wy + 8, ww - 16, wh - 16);

      if (!isLime) {
        // Warm cedar balcony soffit + tinted glass railing
        gCol.fillStyle = '#8b5e3c';
        gCol.fillRect(wx + 8, wy + 8, ww - 16, 16);
        gCol.fillStyle = 'rgba(175,212,238,0.28)';
        gCol.fillRect(wx + 8, wy + wh - 56, ww - 16, 48);
        gCol.fillStyle = '#d4dce4';
        gCol.fillRect(wx + 8, wy + wh - 58, ww - 16, 5);
      } else {
        gCol.fillStyle = '#3b4048';
        gCol.fillRect(wx + ww * 0.5 - 3, wy + 8, 6, wh - 16);
        gCol.fillRect(wx + 8, wy + wh * 0.34, ww - 16, 5);
        gEmi.fillStyle = '#000000';
        gEmi.fillRect(wx + ww * 0.5 - 3, wy + 8, 6, wh - 16);
      }
    }
  }

  return {
    map: toTexture(cCol, aniso, true),
    roughnessMap: toTexture(cRgh, aniso, false),
    bumpMap: toTexture(cBmp, aniso, false),
    emissiveMap: toTexture(cEmi, aniso, true),
    tileWidthM: 12.8,
    tileHeightM: 14.4,
  };
}

/**
 * 1024×512 Detailed Ground-Floor Storefronts (café, boutique, bank, illuminated signage & glass).
 */
function buildStorefrontTexture(aniso: number): FacadePbrSet {
  const W = 1024;
  const H = 512;
  const [cCol, gCol] = makeCanvas(W, H);
  const [cRgh, gRgh] = makeCanvas(W, H);
  const [cBmp, gBmp] = makeCanvas(W, H);
  const [cEmi, gEmi] = makeCanvas(W, H);

  gCol.fillStyle = '#32363e';
  gCol.fillRect(0, 0, W, H);
  gRgh.fillStyle = '#929292';
  gRgh.fillRect(0, 0, W, H);
  gBmp.fillStyle = '#d4d4d4';
  gBmp.fillRect(0, 0, W, H);
  gEmi.fillStyle = '#000000';
  gEmi.fillRect(0, 0, W, H);

  // Realistic dark recessed shopfront glazing (muted reflections in daylight, warm interior shelves at night)
  gCol.fillStyle = '#5e5b55';
  gCol.fillRect(0, 0, W, 44);
  gCol.fillStyle = '#2d2c2a';
  gCol.fillRect(0, 44, W, 10);

  const shops = [
    { name: 'BELASCO COFFEE', signBg: '#23282e', signFg: '#e8e2d2', awning: '#2a3c4c', glow: '#d8b482' },
    { name: 'WESTCOAST BANK', signBg: '#25272b', signFg: '#d8e0e8', awning: '#313842', glow: '#c8d6e4' },
    { name: 'MARKET & DELI', signBg: '#2b2422', signFg: '#ebd6b8', awning: '#4e2b28', glow: '#d8ae7e' },
  ];
  const bayW = W / shops.length;

  for (let i = 0; i < shops.length; i++) {
    const sh = shops[i];
    const x0 = i * bayW;

    // Dressed limestone pilasters separating bays
    gCol.fillStyle = '#757168';
    gCol.fillRect(x0, 54, 18, H - 54);
    gCol.fillRect(x0 + bayW - 18, 54, 18, H - 54);
    gCol.fillStyle = 'rgba(0,0,0,0.22)';
    gCol.fillRect(x0 + 18, 54, 4, H - 54);

    // Subtle matte signboard fascia
    gCol.fillStyle = sh.signBg;
    gCol.fillRect(x0 + 20, 60, bayW - 40, 48);
    gCol.font = 'bold 22px sans-serif';
    gCol.textAlign = 'center';
    gCol.textBaseline = 'middle';
    gCol.fillStyle = sh.signFg;
    gCol.fillText(sh.name, x0 + bayW * 0.5, 84);

    gEmi.font = 'bold 22px sans-serif';
    gEmi.textAlign = 'center';
    gEmi.textBaseline = 'middle';
    gEmi.fillStyle = '#a89a84';
    gEmi.fillText(sh.name, x0 + bayW * 0.5, 84);

    // Fabric storefront awning with soft shadow underneath
    gCol.fillStyle = sh.awning;
    gCol.fillRect(x0 + 20, 114, bayW - 40, 32);
    gCol.fillStyle = 'rgba(255,255,255,0.12)';
    for (let sx = x0 + 24; sx < x0 + bayW - 24; sx += 24) {
      gCol.fillRect(sx, 114, 10, 32);
    }
    gCol.fillStyle = 'rgba(0,0,0,0.42)';
    gCol.fillRect(x0 + 20, 146, bayW - 40, 14);

    // Deep realistic glazed storefront (sky tint reflection + dark interior shelving, never flat yellow!)
    const wx = x0 + 24;
    const wy = 160;
    const ww = bayW - 48;
    const wh = 282;
    const wGrad = gCol.createLinearGradient(wx, wy, wx + ww * 0.3, wy + wh);
    wGrad.addColorStop(0, '#5a6672');
    wGrad.addColorStop(0.35, '#2b323a');
    wGrad.addColorStop(1, '#14171c');
    gCol.fillStyle = wGrad;
    gCol.fillRect(wx, wy, ww, wh);

    // Diagonal sky reflection sheen across shop window
    gCol.fillStyle = 'rgba(220,234,248,0.11)';
    gCol.beginPath();
    gCol.moveTo(wx, wy);
    gCol.lineTo(wx + ww * 0.52, wy);
    gCol.lineTo(wx + ww * 0.14, wy + wh);
    gCol.lineTo(wx, wy + wh);
    gCol.closePath();
    gCol.fill();

    // Subtle interior illumination strictly for night emissive map (broken up by mullions & lower bulkhead)
    const eGrad = gEmi.createLinearGradient(wx, wy, wx, wy + wh);
    eGrad.addColorStop(0, sh.glow);
    eGrad.addColorStop(0.55, '#594836');
    eGrad.addColorStop(1, '#181410');
    gEmi.fillStyle = eGrad;
    gEmi.fillRect(wx + 10, wy + 18, ww - 20, wh - 40);
    gEmi.fillStyle = '#000000';
    gEmi.fillRect(wx + 10, wy + wh * 0.64, ww - 20, wh * 0.36);

    gRgh.fillStyle = '#141414';
    gRgh.fillRect(wx, wy, ww, wh);
    gBmp.fillStyle = '#303030';
    gBmp.fillRect(wx, wy, ww, wh);

    // Dark anodized aluminum mullions & glass door frame
    gCol.fillStyle = '#1d2126';
    gCol.fillRect(wx + ww * 0.33, wy, 7, wh);
    gCol.fillRect(wx + ww * 0.67, wy, 7, wh);
    gCol.fillRect(wx, wy + wh * 0.24, ww, 5);
    gEmi.fillStyle = '#000000';
    gEmi.fillRect(wx + ww * 0.33, wy, 8, wh);
    gEmi.fillRect(wx + ww * 0.67, wy, 8, wh);
    gEmi.fillRect(wx, wy + wh * 0.24, ww, 6);
    gCol.fillStyle = '#bcc4cc';
    gCol.fillRect(wx + ww * 0.67 + 14, wy + wh * 0.48, 4, 34);

    // Weathered stone kickplate bulkhead
    gCol.fillStyle = '#68655e';
    gCol.fillRect(x0 + 18, 444, bayW - 36, 68);
  }

  return {
    map: toTexture(cCol, aniso, true),
    roughnessMap: toTexture(cRgh, aniso, false),
    bumpMap: toTexture(cBmp, aniso, false),
    emissiveMap: toTexture(cEmi, aniso, true),
    tileWidthM: 18.0,
    tileHeightM: 4.4,
  };
}

function buildCityAsphaltTextures(aniso: number): {
  map: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const S = 1024;
  const [cCol, gCol] = makeCanvas(S, S);
  const [cRgh, gRgh] = makeCanvas(S, S);
  const [cBmp, gBmp] = makeCanvas(S, S);
  const rand = seededRand(606);

  // Base weathered sun-bleached West Coast USA concrete/asphalt (matches realistic BeamNG Belasco street tone)
  gCol.fillStyle = '#62666c';
  gCol.fillRect(0, 0, S, S);
  gRgh.fillStyle = '#dadada';
  gRgh.fillRect(0, 0, S, S);
  gBmp.fillStyle = '#828282';
  gBmp.fillRect(0, 0, S, S);

  // 1. Broad weathered sun-worn tonal blotches & concrete paving slabs
  for (let i = 0; i < 64; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const rad = 54 + rand() * 140;
    const lighter = rand() > 0.42;
    const alpha = 0.045 + rand() * 0.075;
    const colStr = lighter
      ? `rgba(146, 150, 156, ${alpha.toFixed(3)})`
      : `rgba(54, 58, 64, ${(alpha * 1.15).toFixed(3)})`;
    const rghStr = lighter
      ? `rgba(236, 236, 236, ${(alpha * 1.2).toFixed(3)})`
      : `rgba(176, 176, 176, ${(alpha * 1.2).toFixed(3)})`;
    for (const ox of [-S, 0, S]) {
      for (const oy of [-S, 0, S]) {
        const px = x + ox;
        const py = y + oy;
        if (px + rad < 0 || px - rad > S || py + rad < 0 || py - rad > S) continue;
        const gr = gCol.createRadialGradient(px, py, 2, px, py, rad);
        gr.addColorStop(0, colStr);
        gr.addColorStop(1, 'rgba(0,0,0,0)');
        gCol.fillStyle = gr;
        gCol.fillRect(px - rad, py - rad, rad * 2, rad * 2);

        const grR = gRgh.createRadialGradient(px, py, 2, px, py, rad);
        grR.addColorStop(0, rghStr);
        grR.addColorStop(1, 'rgba(0,0,0,0)');
        gRgh.fillStyle = grR;
        gRgh.fillRect(px - rad, py - rad, rad * 2, rad * 2);
      }
    }
  }

  // 2. Realistic tire-polished wheel tracks + subtle darker oil center strip
  const trackBands = [S * 0.24, S * 0.76];
  for (const tx of trackBands) {
    const gr = gCol.createLinearGradient(tx - 88, 0, tx + 88, 0);
    gr.addColorStop(0, 'rgba(130,134,140,0)');
    gr.addColorStop(0.5, 'rgba(130,134,140,0.12)');
    gr.addColorStop(1, 'rgba(130,134,140,0)');
    gCol.fillStyle = gr;
    gCol.fillRect(tx - 88, 0, 176, S);

    const grR = gRgh.createLinearGradient(tx - 88, 0, tx + 88, 0);
    grR.addColorStop(0, 'rgba(155,155,155,0)');
    grR.addColorStop(0.5, 'rgba(155,155,155,0.20)');
    grR.addColorStop(1, 'rgba(155,155,155,0)');
    gRgh.fillStyle = grR;
    gRgh.fillRect(tx - 88, 0, 176, S);
  }
  const oilGrad = gCol.createLinearGradient(S * 0.5 - 64, 0, S * 0.5 + 64, 0);
  oilGrad.addColorStop(0, 'rgba(42,44,48,0)');
  oilGrad.addColorStop(0.5, 'rgba(42,44,48,0.10)');
  oilGrad.addColorStop(1, 'rgba(42,44,48,0)');
  gCol.fillStyle = oilGrad;
  gCol.fillRect(S * 0.5 - 64, 0, 128, S);

  // Subtle weathered concrete road expansion joint seams
  gCol.strokeStyle = 'rgba(38, 40, 44, 0.36)';
  gCol.lineWidth = 2.2;
  gBmp.strokeStyle = '#3c3c3c';
  gBmp.lineWidth = 3.0;
  for (const sy of [S * 0.25, S * 0.75]) {
    gCol.beginPath(); gCol.moveTo(0, sy); gCol.lineTo(S, sy); gCol.stroke();
    gBmp.beginPath(); gBmp.moveTo(0, sy); gBmp.lineTo(S, sy); gBmp.stroke();
  }

  // 3. Multi-scale crushed stone aggregate (sun-bleached quartz & weathered basalt grit)
  for (let i = 0; i < 14000; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const tone = rand();
    const v =
      tone > 0.84
        ? 124 + Math.round(rand() * 38)
        : tone > 0.32
          ? 84 + Math.round(rand() * 30)
          : 54 + Math.round(rand() * 22);
    const warm = Math.round((rand() - 0.5) * 6);
    const w = 1.6 + rand() * 2.6;
    const h = 1.4 + rand() * 2.4;
    gCol.fillStyle = `rgb(${v + warm},${v + 1},${v + 2 - warm})`;
    gCol.fillRect(x, y, w, h);

    const bv = tone > 0.84 ? 176 + Math.round(rand() * 58) : tone > 0.32 ? 118 + Math.round(rand() * 54) : 56 + Math.round(rand() * 42);
    gBmp.fillStyle = `rgb(${bv},${bv},${bv})`;
    gBmp.fillRect(x, y, w, h);

    const rv = tone > 0.84 ? 176 + Math.round(rand() * 34) : 200 + Math.round(rand() * 44);
    gRgh.fillStyle = `rgb(${rv},${rv},${rv})`;
    gRgh.fillRect(x, y, w, h);
  }

  // Fine high-frequency mineral grain (1–2px)
  for (let i = 0; i < 38000; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const spark = rand() > 0.92;
    const v = spark ? 152 + Math.round(rand() * 38) : 64 + Math.round(rand() * 48);
    const sz = spark ? 1.2 : 1.0 + (rand() > 0.75 ? 0.9 : 0);
    gCol.fillStyle = `rgb(${v},${v + 1},${v + 2})`;
    gCol.fillRect(x, y, sz, sz);
    const bv = spark ? 215 : 82 + Math.round(rand() * 108);
    gBmp.fillStyle = `rgb(${bv},${bv},${bv})`;
    gBmp.fillRect(x, y, sz, sz);
  }

  // 4. Glossy dark tar sealant repair lines & hairline cracks
  for (let k = 0; k < 10; k++) {
    const isTarSeal = k < 5;
    let cx = rand() * S;
    let cy = rand() * S;
    const pts: Array<[number, number]> = [[cx, cy]];
    const segs = isTarSeal ? 8 : 5;
    const dir = rand() * Math.PI * 2;
    for (let s = 0; s < segs; s++) {
      const ang = dir + (rand() - 0.5) * 1.1;
      const len = (isTarSeal ? 38 : 22) + rand() * (isTarSeal ? 56 : 30);
      cx += Math.cos(ang) * len;
      cy += Math.sin(ang) * len;
      pts.push([cx, cy]);
    }
    const drawStroke = (ctx: CanvasRenderingContext2D, style: string, width: number) => {
      ctx.strokeStyle = style;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const ox of [-S, 0, S]) {
        for (const oy of [-S, 0, S]) {
          ctx.beginPath();
          ctx.moveTo(pts[0][0] + ox, pts[0][1] + oy);
          for (let i = 1; i < pts.length; i++) {
            ctx.lineTo(pts[i][0] + ox, pts[i][1] + oy);
          }
          ctx.stroke();
        }
      }
    };
    if (isTarSeal) {
      drawStroke(gCol, 'rgba(14, 16, 19, 0.72)', 4.2);
      drawStroke(gRgh, 'rgba(68, 68, 68, 0.82)', 4.8); // smooth glossy tar strip
      drawStroke(gBmp, 'rgba(165, 165, 165, 0.55)', 3.8);
    } else {
      drawStroke(gCol, 'rgba(12, 13, 16, 0.58)', 1.5);
      drawStroke(gBmp, 'rgba(24, 24, 24, 0.75)', 1.8); // recessed hairline crack
    }
  }

  return {
    map: toTexture(cCol, aniso, true),
    roughness: toTexture(cRgh, aniso, false),
    bump: toTexture(cBmp, aniso, false),
  };
}

function buildSidewalkTextures(aniso: number): {
  map: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const S = 512;
  const [cCol, gCol] = makeCanvas(S, S);
  const [cBmp, gBmp] = makeCanvas(S, S);
  const rand = seededRand(707);

  gCol.fillStyle = '#b4b2ac';
  gCol.fillRect(0, 0, S, S);
  gBmp.fillStyle = '#b8b8b8';
  gBmp.fillRect(0, 0, S, S);

  const cells = 4;
  const step = S / cells;
  for (let r = 0; r < cells; r++) {
    for (let c = 0; c < cells; c++) {
      const shade = 166 + Math.round((rand() - 0.5) * 18);
      gCol.fillStyle = `rgb(${shade},${shade - 1},${shade - 4})`;
      gCol.fillRect(c * step + 2, r * step + 2, step - 4, step - 4);
    }
  }
  for (let i = 0; i < 6500; i++) {
    const v = 148 + Math.round(rand() * 44);
    gCol.fillStyle = `rgba(${v},${v},${v},0.34)`;
    gCol.fillRect(rand() * S, rand() * S, 2, 2);
  }
  gCol.strokeStyle = 'rgba(65,63,58,0.55)';
  gCol.lineWidth = 3;
  gBmp.strokeStyle = '#3c3c3c';
  gBmp.lineWidth = 4;
  for (let i = 0; i <= cells; i++) {
    const p = i * step;
    gCol.beginPath(); gCol.moveTo(p, 0); gCol.lineTo(p, S); gCol.stroke();
    gCol.beginPath(); gCol.moveTo(0, p); gCol.lineTo(S, p); gCol.stroke();
    gBmp.beginPath(); gBmp.moveTo(p, 0); gBmp.lineTo(p, S); gBmp.stroke();
    gBmp.beginPath(); gBmp.moveTo(0, p); gBmp.lineTo(S, p); gBmp.stroke();
  }

  return {
    map: toTexture(cCol, aniso, true),
    bump: toTexture(cBmp, aniso, false),
  };
}

/**
 * Realistic deciduous tree bark (vertical furrowed ridges + bump) &
 * crisp alpha-cutout botanical foliage sprig card (overlapping sunlit/shaded leaves + twigs).
 */
function buildTreeTextures(aniso: number): {
  barkMap: THREE.CanvasTexture;
  barkBump: THREE.CanvasTexture;
  leafClusterMap: THREE.CanvasTexture;
} {
  const BS = 256;
  const [cBark, gBark] = makeCanvas(BS, BS);
  const [cBarkB, gBarkB] = makeCanvas(BS, BS);
  const randB = seededRand(1111);

  gBark.fillStyle = '#4c3a2b';
  gBark.fillRect(0, 0, BS, BS);
  gBarkB.fillStyle = '#707070';
  gBarkB.fillRect(0, 0, BS, BS);

  for (let x = 0; x < BS; x += 4) {
    const tone = 56 + Math.round(randB() * 42);
    gBark.fillStyle = `rgb(${tone + 18},${tone + 6},${tone - 6})`;
    gBark.fillRect(x, 0, 3, BS);
    const bv = 90 + Math.round(randB() * 110);
    gBarkB.fillStyle = `rgb(${bv},${bv},${bv})`;
    gBarkB.fillRect(x, 0, 3, BS);
  }
  for (let i = 0; i < 120; i++) {
    const fx = randB() * BS;
    const fy = randB() * BS;
    gBark.fillStyle = 'rgba(22,16,12,0.45)';
    gBark.fillRect(fx, fy, 2 + randB() * 3, 18 + randB() * 42);
    gBarkB.fillStyle = '#262626';
    gBarkB.fillRect(fx, fy, 2 + randB() * 3, 18 + randB() * 42);
  }

  // 512×512 Alpha-Cutout Botanical Leaf Cluster (natural organic silhouette — zero blocky blobs!)
  const LS = 512;
  const [cLeaf, gLeaf] = makeCanvas(LS, LS);
  const randL = seededRand(2222);
  gLeaf.clearRect(0, 0, LS, LS);

  // Woody central twigs radiating outward
  gLeaf.strokeStyle = '#4e3c2b';
  gLeaf.lineCap = 'round';
  const twigs: [number, number, number, number, number][] = [
    [256, 460, 256, 120, 9],
    [256, 360, 115, 225, 6],
    [256, 350, 395, 215, 6],
    [256, 260, 140, 130, 5],
    [256, 250, 378, 125, 5],
    [256, 190, 200, 75, 4],
    [256, 190, 315, 78, 4],
  ];
  for (const [x0, y0, x1, y1, lw] of twigs) {
    gLeaf.lineWidth = lw;
    gLeaf.beginPath();
    gLeaf.moveTo(x0, y0);
    gLeaf.lineTo(x1, y1);
    gLeaf.stroke();
  }

  // Draw ~220 individual overlapping serrated leaves with dark inner occlusion -> sunlit outer tips
  const drawLeaf = (cx: number, cy: number, ang: number, len: number, wid: number, light: number) => {
    gLeaf.save();
    gLeaf.translate(cx, cy);
    gLeaf.rotate(ang);
    const r = Math.round(34 + light * 56);
    const g = Math.round(74 + light * 74);
    const b = Math.round(24 + light * 32);
    gLeaf.fillStyle = `rgb(${r},${g},${b})`;
    gLeaf.beginPath();
    gLeaf.moveTo(0, -len * 0.5);
    gLeaf.quadraticCurveTo(wid, -len * 0.1, 0, len * 0.5);
    gLeaf.quadraticCurveTo(-wid, -len * 0.1, 0, -len * 0.5);
    gLeaf.fill();

    // Subtle central leaf vein highlight
    gLeaf.strokeStyle = `rgba(${Math.min(255, r + 35)},${Math.min(255, g + 40)},${Math.min(255, b + 20)},0.45)`;
    gLeaf.lineWidth = 1.2;
    gLeaf.beginPath();
    gLeaf.moveTo(0, -len * 0.42);
    gLeaf.lineTo(0, len * 0.42);
    gLeaf.stroke();
    gLeaf.restore();
  };

  for (let i = 0; i < 240; i++) {
    const a = randL() * Math.PI * 2;
    const rad = Math.sqrt(randL()) * 192;
    const cx = 256 + Math.cos(a) * rad * (0.86 + randL() * 0.22);
    const cy = 248 + Math.sin(a) * rad * (0.88 + randL() * 0.18);
    // Keep organic airy silhouette
    if (cx < 32 || cx > LS - 32 || cy < 28 || cy > LS - 38) continue;
    const light = Math.min(1, Math.max(0, (1 - cy / LS) * 0.65 + (rad / 200) * 0.25 + (randL() - 0.35) * 0.35));
    const len = 34 + randL() * 28;
    const wid = len * (0.34 + randL() * 0.14);
    drawLeaf(cx, cy, a + (randL() - 0.5) * 1.1, len, wid, light);
  }

  return {
    barkMap: toTexture(cBark, aniso, true),
    barkBump: toTexture(cBarkB, aniso, false),
    leafClusterMap: toTexture(cLeaf, aniso, true, false),
  };
}

/**
 * Soft warm radial sodium-vapor / LED streetlamp ground light pool texture (additive blend at night!).
 */
function buildLightPoolTexture(): THREE.CanvasTexture {
  const S = 256;
  const [c, g] = makeCanvas(S, S);
  const grad = g.createRadialGradient(S * 0.5, S * 0.5, 4, S * 0.5, S * 0.5, S * 0.49);
  grad.addColorStop(0.0, 'rgba(255, 226, 168, 0.92)');
  grad.addColorStop(0.28, 'rgba(255, 198, 118, 0.48)');
  grad.addColorStop(0.62, 'rgba(255, 168, 84, 0.14)');
  grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  return toTexture(c, 1, true, false);
}

function buildRoofAndGrassTextures(aniso: number): {
  roofMap: THREE.CanvasTexture;
  parkGrassMap: THREE.CanvasTexture;
} {
  const S = 256;
  const [cRoof, gRoof] = makeCanvas(S, S);
  const randR = seededRand(808);
  gRoof.fillStyle = '#5d6066';
  gRoof.fillRect(0, 0, S, S);
  for (let i = 0; i < 4000; i++) {
    const v = 76 + Math.round(randR() * 34);
    gRoof.fillStyle = `rgb(${v},${v},${v + 2})`;
    gRoof.fillRect(randR() * S, randR() * S, 2, 2);
  }
  gRoof.fillStyle = 'rgba(30,32,36,0.28)';
  for (let y = 0; y < S; y += 32) gRoof.fillRect(0, y, S, 2);

  const [cGrass, gGrass] = makeCanvas(S, S);
  const randG = seededRand(909);
  gGrass.fillStyle = '#4a7338';
  gGrass.fillRect(0, 0, S, S);
  for (let i = 0; i < 6000; i++) {
    const r = 56 + Math.round(randG() * 32);
    const g = 98 + Math.round(randG() * 46);
    const b = 42 + Math.round(randG() * 24);
    gGrass.fillStyle = `rgb(${r},${g},${b})`;
    gGrass.fillRect(randG() * S, randG() * S, 2, 3);
  }

  return {
    roofMap: toTexture(cRoof, aniso, true),
    parkGrassMap: toTexture(cGrass, aniso, true),
  };
}

/**
 * Dressed grey ashlar stone-block retaining wall (Belasco / West Coast USA signature streetscape).
 */
function buildStoneWallTextures(aniso: number): {
  stoneWallMap: THREE.CanvasTexture;
  stoneWallBump: THREE.CanvasTexture;
} {
  const S = 512;
  const [cCol, gCol] = makeCanvas(S, S);
  const [cBmp, gBmp] = makeCanvas(S, S);
  const rand = seededRand(1212);

  gCol.fillStyle = '#6f716e';
  gCol.fillRect(0, 0, S, S);
  gBmp.fillStyle = '#383838';
  gBmp.fillRect(0, 0, S, S);

  const rows = 6;
  const cols = 4;
  const bh = S / rows;
  const bw = S / cols;
  const mortar = 5;

  for (let r = 0; r < rows; r++) {
    const xOff = (r % 2) * (bw * 0.5);
    for (let c = -1; c <= cols; c++) {
      const x = c * bw + xOff;
      const y = r * bh;
      const shade = 148 + Math.round((rand() - 0.5) * 28);
      const warm = Math.round((rand() - 0.5) * 8);
      gCol.fillStyle = `rgb(${shade + warm},${shade + 1},${shade - 2 - warm})`;
      gCol.fillRect(x + mortar, y + mortar, bw - mortar * 2, bh - mortar * 2);

      // Subtle top highlight bevel & bottom shadow on each ashlar block
      gCol.fillStyle = 'rgba(255,255,255,0.12)';
      gCol.fillRect(x + mortar, y + mortar, bw - mortar * 2, 4);
      gCol.fillStyle = 'rgba(0,0,0,0.18)';
      gCol.fillRect(x + mortar, y + bh - mortar - 4, bw - mortar * 2, 4);

      const bv = 172 + Math.round((rand() - 0.5) * 40);
      gBmp.fillStyle = `rgb(${bv},${bv},${bv})`;
      gBmp.fillRect(x + mortar, y + mortar, bw - mortar * 2, bh - mortar * 2);
    }
  }
  for (let i = 0; i < 6000; i++) {
    const v = 115 + Math.round(rand() * 55);
    gCol.fillStyle = `rgba(${v},${v},${v},0.20)`;
    gCol.fillRect(rand() * S, rand() * S, 2, 2);
  }

  return {
    stoneWallMap: toTexture(cCol, aniso, true),
    stoneWallBump: toTexture(cBmp, aniso, false),
  };
}

export function createCityTextureAtlas(maxAnisotropy = 4): CityTextureAtlas {
  const facades: Record<BuildingStyleId, FacadePbrSet> = {
    glassBlue: buildGlassCurtainTexture('blue', maxAnisotropy),
    glassCharcoal: buildGlassCurtainTexture('charcoal', maxAnisotropy),
    brickWarm: buildBrickFacadeTexture(maxAnisotropy),
    limestone: buildStoneOrConcreteFacade('limestone', maxAnisotropy),
    concreteModern: buildStoneOrConcreteFacade('concreteModern', maxAnisotropy),
  };
  const storefront = buildStorefrontTexture(maxAnisotropy);
  const asphalt = buildCityAsphaltTextures(maxAnisotropy);
  const sidewalk = buildSidewalkTextures(maxAnisotropy);
  const { roofMap, parkGrassMap } = buildRoofAndGrassTextures(maxAnisotropy);
  const { stoneWallMap, stoneWallBump } = buildStoneWallTextures(maxAnisotropy);
  const { barkMap, barkBump, leafClusterMap } = buildTreeTextures(maxAnisotropy);
  const lightPoolMap = buildLightPoolTexture();

  const allTex: THREE.Texture[] = [
    ...Object.values(facades).flatMap((f) => [f.map, f.roughnessMap, f.bumpMap, f.emissiveMap]),
    storefront.map,
    storefront.roughnessMap,
    storefront.bumpMap,
    storefront.emissiveMap,
    asphalt.map,
    asphalt.roughness,
    asphalt.bump,
    sidewalk.map,
    sidewalk.bump,
    roofMap,
    stoneWallMap,
    stoneWallBump,
    parkGrassMap,
    barkMap,
    barkBump,
    leafClusterMap,
    lightPoolMap,
  ];

  return {
    facades,
    storefront,
    asphaltMap: asphalt.map,
    asphaltRoughness: asphalt.roughness,
    asphaltBump: asphalt.bump,
    sidewalkMap: sidewalk.map,
    sidewalkBump: sidewalk.bump,
    roofMap,
    stoneWallMap,
    stoneWallBump,
    parkGrassMap,
    barkMap,
    barkBump,
    leafClusterMap,
    lightPoolMap,
    dispose() {
      for (const t of allTex) t.dispose();
    },
  };
}
