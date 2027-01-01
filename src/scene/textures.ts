import * as THREE from 'three';

export interface ProceduralTextureSet {
  bmwRoundel: THREE.CanvasTexture;
  paintFlakeBump: THREE.CanvasTexture;
  carbonColor: THREE.CanvasTexture;
  carbonBump: THREE.CanvasTexture;
  brakeRotorColor: THREE.CanvasTexture;
  brakeRotorBump: THREE.CanvasTexture;
  tireTreadColor: THREE.CanvasTexture;
  tireTreadBump: THREE.CanvasTexture;
  tireSidewallColor: THREE.CanvasTexture;
  tireSidewallBump: THREE.CanvasTexture;
  caliperLogo: THREE.CanvasTexture;
  licensePlate: THREE.CanvasTexture;
  m4Badge: THREE.CanvasTexture;
  darkRadiatorMesh: THREE.CanvasTexture;
  contactShadow: THREE.CanvasTexture;
  wheelShadow: THREE.CanvasTexture;
  floorGrainBump: THREE.CanvasTexture;
  floorRoughnessMap: THREE.CanvasTexture;
  gridMapLight: THREE.CanvasTexture;
  gridMapDark: THREE.CanvasTexture;
  wallFrontFace: THREE.CanvasTexture;
  wallConcrete: THREE.CanvasTexture;
  crackedWindshield: THREE.CanvasTexture;
  steamPuff: THREE.CanvasTexture;
  dispose: () => void;
}

function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

function configureTexture(
  canvas: HTMLCanvasElement,
  anisotropy: number,
  isColor: boolean,
  repeat?: [number, number]
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = Math.min(16, Math.max(1, anisotropy));
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  if (repeat) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat[0], repeat[1]);
  }
  tex.needsUpdate = true;
  return tex;
}

function buildBmwRoundel(anisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const cx = size / 2;
  const cy = size / 2;
  const [canvas, ctx] = makeCanvas(size, size);

  ctx.clearRect(0, 0, size, size);

  // Outer fine brushed chrome bezel
  const outerGrad = ctx.createLinearGradient(0, 0, size, size);
  outerGrad.addColorStop(0, '#e8eef5');
  outerGrad.addColorStop(0.5, '#8c96a4');
  outerGrad.addColorStop(1, '#f4f7fb');
  ctx.beginPath();
  ctx.arc(cx, cy, 248, 0, Math.PI * 2);
  ctx.fillStyle = outerGrad;
  ctx.fill();

  // Deep gloss-black ring
  ctx.beginPath();
  ctx.arc(cx, cy, 232, 0, Math.PI * 2);
  ctx.fillStyle = '#090b0e';
  ctx.fill();

  // Inner metallic ring
  ctx.beginPath();
  ctx.arc(cx, cy, 152, 0, Math.PI * 2);
  ctx.fillStyle = '#d5dde7';
  ctx.fill();

  const innerR = 142;
  const drawQuad = (start: number, end: number, color: string) => {
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, innerR, start, end);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  };

  drawQuad(Math.PI, Math.PI * 1.5, '#0066b1');
  drawQuad(Math.PI * 1.5, Math.PI * 2, '#f5f8fc');
  drawQuad(0, Math.PI * 0.5, '#0066b1');
  drawQuad(Math.PI * 0.5, Math.PI, '#f5f8fc');

  ctx.strokeStyle = '#c8d2de';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(cx - innerR, cy);
  ctx.lineTo(cx + innerR, cy);
  ctx.moveTo(cx, cy - innerR);
  ctx.lineTo(cx, cy + innerR);
  ctx.stroke();

  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 54px "Outfit", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const letters = [
    { ch: 'B', angle: -Math.PI * 0.77 },
    { ch: 'M', angle: -Math.PI * 0.5 },
    { ch: 'W', angle: -Math.PI * 0.23 },
  ];
  const textRadius = 192;
  for (const item of letters) {
    ctx.save();
    ctx.translate(cx + Math.cos(item.angle) * textRadius, cy + Math.sin(item.angle) * textRadius);
    ctx.rotate(item.angle + Math.PI / 2);
    ctx.fillText(item.ch, 0, 0);
    ctx.restore();
  }

  return configureTexture(canvas, anisotropy, true);
}

/**
 * Fine metallic automotive paint flake micro-texture so clearcoated paint shows subtle
 * real-world metallic depth without looking like flat clay.
 */
function buildPaintFlakeBump(anisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const [canvas, ctx] = makeCanvas(size, size);
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);

  let seed = 9137;
  const next = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Multi-scale automotive metallic micro-flakes: dense fine metallic dust + bright directional aluminum sparkles
  for (let i = 0; i < 42000; i++) {
    const x = Math.floor(next() * size);
    const y = Math.floor(next() * size);
    const isGlint = next() > 0.88;
    const v = isGlint ? Math.floor(178 + next() * 76) : Math.floor(82 + next() * 94);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(x, y, isGlint ? 1.4 : 1.1, isGlint ? 1.4 : 1.1);
  }

  return configureTexture(canvas, anisotropy, false, [22, 22]);
}

/**
 * High-resolution 512x512 2x2 diagonal twill woven carbon fiber with crisp filament sheen
 * so the weave reads cleanly up close on roof, mirrors, splitter & diffuser while staying dark near-black!
 */
function buildCarbonFiber(anisotropy: number): {
  color: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const size = 512;
  const [cCanvas, cCtx] = makeCanvas(size, size);
  const [bCanvas, bCtx] = makeCanvas(size, size);

  cCtx.fillStyle = '#040507';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#181818';
  bCtx.fillRect(0, 0, size, size);

  const cell = 32;
  const count = size / cell;
  for (let y = 0; y < count; y++) {
    for (let x = 0; x < count; x++) {
      const phase = (x + y) % 4;
      const isWarp = phase < 2;
      const px = x * cell;
      const py = y * cell;

      const grad = isWarp
        ? cCtx.createLinearGradient(px, py, px + cell, py)
        : cCtx.createLinearGradient(px, py, px, py + cell);

      if (isWarp) {
        grad.addColorStop(0, '#040507');
        grad.addColorStop(0.20, '#2a3340');
        grad.addColorStop(0.5, '#586678');
        grad.addColorStop(0.80, '#2a3340');
        grad.addColorStop(1, '#040507');
      } else {
        grad.addColorStop(0, '#040507');
        grad.addColorStop(0.24, '#181e27');
        grad.addColorStop(0.5, '#2d3644');
        grad.addColorStop(0.76, '#181e27');
        grad.addColorStop(1, '#040507');
      }
      cCtx.fillStyle = grad;
      cCtx.fillRect(px + 1, py + 1, cell - 2, cell - 2);

      // Fine individual carbon filament lines inside each tow for photorealistic close-zoom readability
      cCtx.strokeStyle = isWarp ? 'rgba(155, 172, 195, 0.24)' : 'rgba(105, 120, 140, 0.16)';
      cCtx.lineWidth = 1;
      for (let f = 4; f < cell - 2; f += 5) {
        cCtx.beginPath();
        if (isWarp) {
          cCtx.moveTo(px + 2, py + f);
          cCtx.lineTo(px + cell - 2, py + f);
        } else {
          cCtx.moveTo(px + f, py + 2);
          cCtx.lineTo(px + f, py + cell - 2);
        }
        cCtx.stroke();
      }

      const bGrad = isWarp
        ? bCtx.createLinearGradient(px, py, px + cell, py)
        : bCtx.createLinearGradient(px, py, px, py + cell);
      bGrad.addColorStop(0, '#101010');
      bGrad.addColorStop(0.5, isWarp ? '#fafafa' : '#b2b2b2');
      bGrad.addColorStop(1, '#101010');
      bCtx.fillStyle = bGrad;
      bCtx.fillRect(px + 1, py + 1, cell - 2, cell - 2);
    }
  }

  return {
    color: configureTexture(cCanvas, anisotropy, true, [5, 5]),
    bump: configureTexture(bCanvas, anisotropy, false, [5, 5]),
  };
}

function buildBrakeRotor(anisotropy: number): {
  color: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const size = 512;
  const cx = size / 2;
  const cy = size / 2;
  const [cCanvas, cCtx] = makeCanvas(size, size);
  const [bCanvas, bCtx] = makeCanvas(size, size);

  cCtx.fillStyle = '#aeb6c2';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#909090';
  bCtx.fillRect(0, 0, size, size);

  // Machined concentric friction wear grooves on cast-steel swept rotor face
  for (let r = 104; r < 248; r += 1.8) {
    const shade = 166 + Math.round(Math.sin(r * 0.72) * 18 + Math.cos(r * 0.28) * 14);
    cCtx.strokeStyle = `rgb(${shade}, ${shade + 4}, ${shade + 9})`;
    cCtx.lineWidth = 1.6;
    cCtx.beginPath();
    cCtx.arc(cx, cy, r, 0, Math.PI * 2);
    cCtx.stroke();

    const bShade = 136 + Math.round(Math.sin(r * 0.9) * 32);
    bCtx.strokeStyle = `rgb(${bShade},${bShade},${bShade})`;
    bCtx.lineWidth = 1.5;
    bCtx.beginPath();
    bCtx.arc(cx, cy, r, 0, Math.PI * 2);
    bCtx.stroke();
  }

  // Outer ventilated rotor rim bevel
  cCtx.strokeStyle = '#6d7580';
  cCtx.lineWidth = 6;
  cCtx.beginPath();
  cCtx.arc(cx, cy, 248, 0, Math.PI * 2);
  cCtx.stroke();

  // Dark anodized two-piece aluminum rotor bell hat + floating bobbins
  cCtx.beginPath();
  cCtx.arc(cx, cy, 102, 0, Math.PI * 2);
  cCtx.fillStyle = '#20252e';
  cCtx.fill();
  cCtx.strokeStyle = '#606976';
  cCtx.lineWidth = 4;
  cCtx.stroke();

  for (let b = 0; b < 10; b++) {
    const ba = (b / 10) * Math.PI * 2;
    const bx = cx + Math.cos(ba) * 90;
    const by = cy + Math.sin(ba) * 90;
    cCtx.beginPath();
    cCtx.arc(bx, by, 5.2, 0, Math.PI * 2);
    cCtx.fillStyle = '#9aa3b0';
    cCtx.fill();
    bCtx.beginPath();
    bCtx.arc(bx, by, 5.6, 0, Math.PI * 2);
    bCtx.fillStyle = '#e5e5e5';
    bCtx.fill();
  }

  // High-contrast curved ventilation slots alternating with cross-drilled cooling holes
  const slotCount = 9;
  for (let i = 0; i < slotCount; i++) {
    const a0 = ((i + 0.5) / slotCount) * Math.PI * 2;
    const a1 = a0 + 0.24;
    for (const [ctx, col, w] of [
      [cCtx, '#1c2027', 4.2] as const,
      [bCtx, '#101010', 5.0] as const,
    ]) {
      ctx.strokeStyle = col;
      ctx.lineWidth = w;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a0) * 120, cy + Math.sin(a0) * 120);
      ctx.lineTo(cx + Math.cos(a1) * 234, cy + Math.sin(a1) * 234);
      ctx.stroke();
    }
  }

  // Authentic curved cross-drilled M-Compound rotor holes with crisp chamfered edge
  const holeRows = 18;
  for (let i = 0; i < holeRows; i++) {
    const baseAngle = (i / holeRows) * Math.PI * 2;
    for (let h = 0; h < 4; h++) {
      const r = 124 + h * 31;
      const a = baseAngle + h * 0.082;
      const hx = cx + Math.cos(a) * r;
      const hy = cy + Math.sin(a) * r;

      cCtx.beginPath();
      cCtx.arc(hx, hy, 6.4, 0, Math.PI * 2);
      cCtx.fillStyle = '#dce2ea';
      cCtx.fill();

      cCtx.beginPath();
      cCtx.arc(hx, hy, 4.8, 0, Math.PI * 2);
      cCtx.fillStyle = '#0d1014';
      cCtx.fill();

      bCtx.beginPath();
      bCtx.arc(hx, hy, 5.6, 0, Math.PI * 2);
      bCtx.fillStyle = '#080808';
      bCtx.fill();
    }
  }

  return {
    color: configureTexture(cCanvas, anisotropy, true),
    bump: configureTexture(bCanvas, anisotropy, false),
  };
}

function buildTireTread(anisotropy: number): {
  color: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const size = 512;
  const [cCanvas, cCtx] = makeCanvas(size, size);
  const [bCanvas, bCtx] = makeCanvas(size, size);

  cCtx.fillStyle = '#262a31';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#c8c8c8';
  bCtx.fillRect(0, 0, size, size);

  // 4 deep longitudinal Michelin Pilot Sport 4S rain channels
  const grooves = [110, 198, 314, 402];
  cCtx.fillStyle = '#090a0d';
  bCtx.fillStyle = '#101010';
  for (const x of grooves) {
    cCtx.fillRect(x - 13, 0, 26, size);
    bCtx.fillRect(x - 13, 0, 26, size);
  }

  // Asymmetric high-contrast diagonal shoulder blocks & center rib sipes
  for (let y = -64; y < size + 64; y += 26) {
    for (const [ctx, col, w] of [
      [cCtx, '#0b0d10', 8] as const,
      [bCtx, '#161616', 9] as const,
    ]) {
      ctx.strokeStyle = col;
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(100, y + 20);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(size, y + 10);
      ctx.lineTo(size - 100, y + 28);
      ctx.stroke();

      ctx.lineWidth = w - 2;
      ctx.beginPath();
      ctx.moveTo(124, y + 6);
      ctx.lineTo(186, y + 18);
      ctx.moveTo(212, y);
      ctx.lineTo(300, y + 14);
      ctx.moveTo(328, y + 12);
      ctx.lineTo(390, y + 2);
      ctx.stroke();
    }
  }

  return {
    color: configureTexture(cCanvas, anisotropy, true, [1, 10]),
    bump: configureTexture(bCanvas, anisotropy, false, [1, 10]),
  };
}

/**
 * Molded Michelin Pilot Sport 4S tire sidewall ribs, velvet finish band, and crisp subtle markings.
 */
function buildTireSidewall(anisotropy: number): {
  color: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const size = 512;
  const cx = size / 2;
  const cy = size / 2;
  const [cCanvas, cCtx] = makeCanvas(size, size);
  const [bCanvas, bCtx] = makeCanvas(size, size);

  cCtx.fillStyle = '#181b20';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#787878';
  bCtx.fillRect(0, 0, size, size);

  // Subtle dark velvet outer band & molded concentric bead rings
  cCtx.strokeStyle = '#111317';
  cCtx.lineWidth = 26;
  cCtx.beginPath();
  cCtx.arc(cx, cy, 218, 0, Math.PI * 2);
  cCtx.stroke();

  for (const r of [190, 200, 234, 244]) {
    cCtx.strokeStyle = '#2b3038';
    cCtx.lineWidth = 2.5;
    cCtx.beginPath();
    cCtx.arc(cx, cy, r, 0, Math.PI * 2);
    cCtx.stroke();

    bCtx.strokeStyle = '#b8b8b8';
    bCtx.lineWidth = 3;
    bCtx.beginPath();
    bCtx.arc(cx, cy, r, 0, Math.PI * 2);
    bCtx.stroke();
  }

  // Subtle shoulder tread notches wrapping onto outer sidewall perimeter
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    for (const [ctx, col] of [
      [cCtx, '#2d323b'] as const,
      [bCtx, '#d0d0d0'] as const,
    ]) {
      ctx.strokeStyle = col;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * 242, cy + Math.sin(a) * 242);
      ctx.lineTo(cx + Math.cos(a + 0.025) * 255, cy + Math.sin(a + 0.025) * 255);
      ctx.stroke();
    }
  }

  // Subtle embossed radial sidewall markings ("MICHELIN PILOT SPORT 4S · 275/35 ZR19")
  const stamps = ['MICHELIN', 'PILOT SPORT 4S', '275/35 ZR19', 'PILOT SPORT 4S'];
  for (const [ctx, col] of [
    [cCtx, '#424954'] as const,
    [bCtx, '#dcdcdc'] as const,
  ]) {
    ctx.fillStyle = col;
    ctx.font = '700 13px "Outfit", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let s = 0; s < stamps.length; s++) {
      const str = stamps[s];
      const startAngle = s * (Math.PI / 2) - str.length * 0.024;
      for (let i = 0; i < str.length; i++) {
        const a = startAngle + i * 0.050;
        ctx.save();
        ctx.translate(cx + Math.cos(a) * 218, cy + Math.sin(a) * 218);
        ctx.rotate(a + Math.PI / 2);
        ctx.fillText(str[i], 0, 0);
        ctx.restore();
      }
    }
  }

  return {
    color: configureTexture(cCanvas, anisotropy, true),
    bump: configureTexture(bCanvas, anisotropy, false),
  };
}

/**
 * Crisp BMW ///M logo decal for the outer face of the M Compound 6-piston monobloc brake calipers.
 */
function buildCaliperLogo(anisotropy: number): THREE.CanvasTexture {
  const w = 256;
  const h = 96;
  const [canvas, ctx] = makeCanvas(w, h);
  ctx.clearRect(0, 0, w, h);

  const drawSlant = (x: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x + 18, 18);
    ctx.lineTo(x + 38, 18);
    ctx.lineTo(x + 20, 78);
    ctx.lineTo(x, 78);
    ctx.closePath();
    ctx.fill();
  };
  drawSlant(26, '#00a8e8');
  drawSlant(52, '#003d99');
  drawSlant(78, '#ff2a2a');

  ctx.fillStyle = '#f1f5f9';
  ctx.font = '800 62px "Outfit", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('M', 124, 52);

  return configureTexture(canvas, anisotropy, true);
}

function buildLicensePlate(anisotropy: number): THREE.CanvasTexture {
  const w = 512;
  const h = 112;
  const [canvas, ctx] = makeCanvas(w, h);

  ctx.fillStyle = '#eef1f5';
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = '#14171c';
  ctx.lineWidth = 6;
  ctx.strokeRect(4, 4, w - 8, h - 8);

  // EU blue strip
  ctx.fillStyle = '#003399';
  ctx.fillRect(7, 7, 54, h - 14);

  ctx.fillStyle = '#ffcc00';
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(34 + Math.cos(a) * 14, 34 + Math.sin(a) * 14, 2, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = '#ffffff';
  ctx.font = '700 28px "Outfit", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('D', 34, 82);

  ctx.fillStyle = '#0d1014';
  ctx.font = '700 66px "Outfit", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('M', 110, 59);

  // Bavarian registration seals
  ctx.beginPath();
  ctx.arc(164, 35, 10, 0, Math.PI * 2);
  ctx.fillStyle = '#d94d36';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(164, 73, 12, 0, Math.PI * 2);
  ctx.fillStyle = '#0066b1';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(164, 73, 5.5, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  ctx.fillStyle = '#0d1014';
  ctx.font = '700 62px "Outfit", sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('BM 4024', 194, 59);

  return configureTexture(canvas, anisotropy, true);
}

function buildM4Badge(anisotropy: number): THREE.CanvasTexture {
  const w = 256;
  const h = 96;
  const [canvas, ctx] = makeCanvas(w, h);

  ctx.fillStyle = '#090b0f';
  ctx.fillRect(0, 0, w, h);

  const drawSlant = (x: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x + 14, 16);
    ctx.lineTo(x + 32, 16);
    ctx.lineTo(x + 16, 80);
    ctx.lineTo(x - 2, 80);
    ctx.closePath();
    ctx.fill();
  };
  drawSlant(18, '#009ada');
  drawSlant(40, '#003b8e');
  drawSlant(62, '#e2231a');

  // Black-chrome Competition M4 lettering
  ctx.fillStyle = '#cfd6e0';
  ctx.font = '700 58px "Outfit", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('M4', 108, 52);

  return configureTexture(canvas, anisotropy, true);
}

/**
 * Deep, dark air-duct radiator mesh (very dark obsidian, NO bright gray honeycomb walls!).
 */
function buildDarkRadiatorMesh(anisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size, size);

  // Deep recessed intercooler void behind crisp chamfered honeycomb slats
  ctx.fillStyle = '#040608';
  ctx.fillRect(0, 0, size, size);

  // Recessed metallic intercooler core rows visible faintly inside apertures
  ctx.strokeStyle = '#141922';
  ctx.lineWidth = 2;
  for (let y = 0; y < size; y += 10) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }

  // Sculpted dark satin hexagonal automotive grille mesh with subtle specular ridge highlights
  const hexR = 14;
  const dx = hexR * 1.5;
  const dy = hexR * Math.sqrt(3);
  for (let row = -1; row < size / dy + 2; row++) {
    for (let col = -1; col < size / dx + 2; col++) {
      const cx = col * dx;
      const cy = row * dy + (col % 2 === 0 ? 0 : dy * 0.5);
      ctx.beginPath();
      for (let s = 0; s < 6; s++) {
        const a = (s * Math.PI) / 3;
        const px = cx + Math.cos(a) * (hexR - 2.0);
        const py = cy + Math.sin(a) * (hexR - 2.0);
        if (s === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.strokeStyle = '#1c222c';
      ctx.lineWidth = 3.6;
      ctx.stroke();
      ctx.strokeStyle = '#2d3644';
      ctx.lineWidth = 1.0;
      ctx.stroke();
    }
  }

  return configureTexture(canvas, anisotropy, true, [4, 4]);
}

function buildContactShadow(innerOpacity: number): THREE.CanvasTexture {
  const w = 256;
  const h = 512;
  const [canvas, ctx] = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const data = img.data;

  // Exact C1-continuous 2D rounded-box SDF in meters matching the 2.58m x 5.26m plane
  const planeHalfW = 2.58 * 0.5;
  const planeHalfL = 5.26 * 0.5;
  const bodyHalfW = 0.84; // Tucked right beneath rocker sills (~1.68m core width)
  const bodyHalfL = 2.02; // Tucked cleanly beneath front splitter & rear diffuser
  const cornerR = 0.34;

  const smoothstep = (e0: number, e1: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };

  for (let py = 0; py < h; py++) {
    const v = ((py + 0.5) / h) * 2 - 1;
    const mz = v * planeHalfL;
    const edgeFadeV = 1 - smoothstep(0.84, 0.995, Math.abs(v));

    for (let px = 0; px < w; px++) {
      const u = ((px + 0.5) / w) * 2 - 1;
      const mx = u * planeHalfW;
      const edgeFadeU = 1 - smoothstep(0.82, 0.995, Math.abs(u));

      const qx = Math.abs(mx) - (bodyHalfW - cornerR);
      const qz = Math.abs(mz) - (bodyHalfL - cornerR);
      const sdf =
        Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - cornerR;

      let alpha: number;
      if (sdf <= 0) {
        // Continuous ramp from sill perimeter (0.76) into deep under-floorpan occlusion core (0.96)
        const depth = smoothstep(0, -0.35, sdf);
        alpha = 0.76 + depth * 0.20;
      } else {
        // Smooth dual-lobe Gaussian penumbra (continuous with 0.76 at sdf = 0)
        const tightPenumbra = Math.exp(-sdf * sdf * 15.0) * 0.58;
        const softAmbient = Math.exp(-sdf * sdf * 4.2) * 0.18;
        alpha = tightPenumbra + softAmbient;
      }

      const finalA = Math.max(0, Math.min(1, alpha * edgeFadeU * edgeFadeV * innerOpacity));
      const idx = (py * w + px) * 4;
      data[idx] = 2;
      data[idx + 1] = 4;
      data[idx + 2] = 8;
      data[idx + 3] = Math.round(finalA * 255);
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Crisp high-contrast per-tire rubber-to-asphalt contact AO shadow decal
 * so all 4 tires press firmly onto the ground (zero floating look in day or night!).
 */
function buildWheelContactShadow(): THREE.CanvasTexture {
  const size = 256;
  const cx = size * 0.5;
  const cy = size * 0.5;
  const [canvas, ctx] = makeCanvas(size, size);
  ctx.clearRect(0, 0, size, size);

  // Soft outer tire-arch shadow skirt
  const outer = ctx.createRadialGradient(cx, cy, size * 0.08, cx, cy, size * 0.48);
  outer.addColorStop(0.0, 'rgba(2, 3, 6, 0.78)');
  outer.addColorStop(0.45, 'rgba(2, 4, 8, 0.52)');
  outer.addColorStop(0.75, 'rgba(3, 5, 10, 0.18)');
  outer.addColorStop(1.0, 'rgba(3, 5, 10, 0)');
  ctx.fillStyle = outer;
  ctx.fillRect(0, 0, size, size);

  // Tight dark elongated tire-tread contact patch right where rubber touches concrete
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(0.62, 1.0);
  const core = ctx.createRadialGradient(0, 0, size * 0.03, 0, 0, size * 0.34);
  core.addColorStop(0.0, 'rgba(0, 1, 3, 0.98)');
  core.addColorStop(0.42, 'rgba(1, 2, 5, 0.92)');
  core.addColorStop(0.72, 'rgba(2, 4, 8, 0.44)');
  core.addColorStop(1.0, 'rgba(2, 4, 8, 0)');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(0, 0, size * 0.34, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function buildFloorGrain(anisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const [canvas, ctx] = makeCanvas(size, size);
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);

  let seed = 4219;
  const next = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Broad poured-concrete trowel undulations so raking sunlight catches gentle macro surface relief
  for (let i = 0; i < 420; i++) {
    const x = next() * size;
    const y = next() * size;
    const rad = 14 + next() * 34;
    const v = Math.floor(114 + next() * 28);
    const g = ctx.createRadialGradient(x, y, 1, x, y, rad);
    g.addColorStop(0, `rgba(${v},${v},${v},0.22)`);
    g.addColorStop(1, `rgba(128,128,128,0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  // Fine mineral concrete / tarmac aggregate pebbles & micro-pores
  for (let i = 0; i < 28000; i++) {
    const x = next() * size;
    const y = next() * size;
    const v = Math.floor(72 + next() * 116);
    const r = 1.0 + next() * 1.9;
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(x, y, r, r);
  }

  return configureTexture(canvas, anisotropy, false, [42, 42]);
}

/**
 * Physically-varying concrete/tarmac PBR roughness map (smooth worn sheen patches vs matte mineral pores)
 * so grazing golden-hour sunlight catches realistic UE5 / CraSH.Lab specular glints across the floor!
 */
function buildFloorRoughness(anisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const [canvas, ctx] = makeCanvas(size, size);
  ctx.fillStyle = 'rgb(226,226,226)'; // ~0.89 base roughness: dry matte concrete
  ctx.fillRect(0, 0, size, size);

  let seed = 1831;
  const next = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Smooth worn concrete sheen variation & subtle tire-polished patches
  for (let i = 0; i < 320; i++) {
    const x = next() * size;
    const y = next() * size;
    const rad = 18 + next() * 48;
    const v = next() > 0.45 ? Math.floor(172 + next() * 34) : Math.floor(228 + next() * 24);
    const g = ctx.createRadialGradient(x, y, 2, x, y, rad);
    g.addColorStop(0, `rgba(${v},${v},${v},0.32)`);
    g.addColorStop(1, `rgba(226,226,226,0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  // Fine aggregate micro-roughness speckle
  for (let i = 0; i < 18000; i++) {
    const x = next() * size;
    const y = next() * size;
    const v = Math.floor(178 + next() * 70);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(x, y, 1.5, 1.5);
  }

  return configureTexture(canvas, anisotropy, false, [36, 36]);
}

function buildGridTile(
  anisotropy: number,
  isLight: boolean
): THREE.CanvasTexture {
  const size = 1024;
  const [canvas, ctx] = makeCanvas(size, size);

  // Photorealistic architectural proving-ground poured concrete slab tone (warm sunlit concrete vs deep dark tarmac!)
  ctx.fillStyle = isLight ? '#ccc9c2' : '#181c22';
  ctx.fillRect(0, 0, size, size);

  // Subtle checkerboard quadrant tint (5m x 5m alternating concrete pour variation — preserves exact GridMap layout!)
  ctx.fillStyle = isLight ? '#bebab0' : '#14181e';
  ctx.fillRect(0, 0, size / 2, size / 2);
  ctx.fillRect(size / 2, size / 2, size / 2, size / 2);

  let seed = isLight ? 7331 : 2197;
  const next = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Natural poured-concrete surface weathering blotches & subtle oil/mineral tonal depth (CraSH.Lab pad look!)
  for (let i = 0; i < 300; i++) {
    const x = next() * size;
    const y = next() * size;
    const rad = 28 + next() * 82;
    const lighter = next() > 0.5;
    const a = isLight ? 0.05 + next() * 0.06 : 0.04 + next() * 0.045;
    const g = ctx.createRadialGradient(x, y, 4, x, y, rad);
    g.addColorStop(
      0,
      isLight
        ? lighter
          ? `rgba(246, 242, 234, ${a})`
          : `rgba(88, 86, 80, ${a})`
        : lighter
          ? `rgba(110, 126, 148, ${a})`
          : `rgba(4, 6, 9, ${a * 1.4})`
    );
    g.addColorStop(1, 'rgba(128,128,128,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  // Dense multi-scale mineral aggregate grain so concrete reads crisp and physical up close
  for (let i = 0; i < 24000; i++) {
    const x = next() * size;
    const y = next() * size;
    const alpha = isLight ? 0.035 + next() * 0.055 : 0.04 + next() * 0.06;
    ctx.fillStyle = isLight
      ? next() > 0.52
        ? `rgba(255,250,242,${alpha})`
        : `rgba(52,50,46,${alpha})`
      : next() > 0.52
        ? `rgba(170,185,208,${alpha})`
        : `rgba(0,0,0,${alpha * 1.4})`;
    const s = 1.2 + next() * 1.6;
    ctx.fillRect(x, y, s, s);
  }

  // Test-pad weathering: beige dust drifts, grey-brown stains and
  // faint tire scuffs so the pad reads as used concrete, not a clean
  // render plane (reference crash-test footage). Light tile only;
  // the dark tile keeps its night look.
  if (isLight) {
    for (let i = 0; i < 90; i++) {
      const x = next() * size;
      const y = next() * size;
      const rad = 30 + next() * 130;
      const dust = next() > 0.42;
      const g = ctx.createRadialGradient(x, y, 2, x, y, rad);
      g.addColorStop(0, dust ? `rgba(196, 182, 152, ${0.05 + next() * 0.07})` : `rgba(96, 92, 84, ${0.05 + next() * 0.08})`);
      g.addColorStop(1, 'rgba(160,152,138,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    // Darker oil/tyre stains, small and sparse
    for (let i = 0; i < 36; i++) {
      const x = next() * size;
      const y = next() * size;
      const rad = 8 + next() * 30;
      const g = ctx.createRadialGradient(x, y, 1, x, y, rad);
      g.addColorStop(0, `rgba(58, 56, 50, ${0.08 + next() * 0.10})`);
      g.addColorStop(1, 'rgba(58,56,50,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    // Faint curved tire scuff arcs
    ctx.lineCap = 'round';
    for (let i = 0; i < 14; i++) {
      const x = next() * size;
      const y = next() * size;
      const rad = 60 + next() * 220;
      const a0 = next() * Math.PI * 2;
      ctx.strokeStyle = `rgba(70, 68, 62, ${0.05 + next() * 0.06})`;
      ctx.lineWidth = 5 + next() * 7;
      ctx.beginPath();
      ctx.arc(x, y, rad, a0, a0 + 0.4 + next() * 0.9);
      ctx.stroke();
    }
  }

  // Subtle concrete hairline micro-seams inside 5m slabs for UE5 architectural realism
  ctx.strokeStyle = isLight ? 'rgba(65, 63, 58, 0.14)' : 'rgba(6, 8, 12, 0.35)';
  ctx.lineWidth = 1.2;
  for (let c = 0; c < 6; c++) {
    let cx = next() * size;
    let cy = next() * size;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    for (let s = 0; s < 5; s++) {
      cx += (next() - 0.5) * 90;
      cy += (next() - 0.5) * 90;
      ctx.lineTo(cx, cy);
    }
    ctx.stroke();
  }

  // 1m minor grid lines (10 cells across 1024px = 102.4px per meter)
  const step1m = size / 10;
  ctx.strokeStyle = isLight ? 'rgba(62, 68, 76, 0.22)' : 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 2;
  for (let i = 1; i < 10; i++) {
    if (i === 5) continue;
    const pos = Math.round(i * step1m) + 0.5;
    ctx.beginPath();
    ctx.moveTo(pos, 0);
    ctx.lineTo(pos, size);
    ctx.moveTo(0, pos);
    ctx.lineTo(size, pos);
    ctx.stroke();
  }

  // 5m mid expansion-joint groove (dark recessed concrete joint + soft sunlit edge highlight)
  const mid = size / 2;
  ctx.strokeStyle = isLight ? 'rgba(38, 42, 48, 0.50)' : 'rgba(4, 6, 10, 0.72)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(mid, 0);
  ctx.lineTo(mid, size);
  ctx.moveTo(0, mid);
  ctx.lineTo(size, mid);
  ctx.stroke();
  if (isLight) {
    ctx.strokeStyle = 'rgba(248, 245, 238, 0.24)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(mid + 3, 0);
    ctx.lineTo(mid + 3, size);
    ctx.moveTo(0, mid + 3);
    ctx.lineTo(size, mid + 3);
    ctx.stroke();
  }

  // 10m major concrete slab expansion joint boundary (crisp realistic slab border)
  ctx.strokeStyle = isLight ? 'rgba(28, 32, 38, 0.76)' : 'rgba(195, 208, 224, 0.42)';
  ctx.lineWidth = 7;
  ctx.strokeRect(0, 0, size, size);

  // Subtle orange proving-ground calibration corner cross-marks at every 10m intersection
  ctx.fillStyle = isLight ? '#c65a24' : '#f97316'; // worn, desaturated paint
  const tickLen = 28;
  const tickW = 6;
  ctx.fillRect(0, 0, tickLen, tickW);
  ctx.fillRect(0, 0, tickW, tickLen);
  ctx.fillRect(size - tickLen, 0, tickLen, tickW);
  ctx.fillRect(size - tickW, 0, tickW, tickLen);
  ctx.fillRect(0, size - tickW, tickLen, tickW);
  ctx.fillRect(0, size - tickLen, tickW, tickLen);
  ctx.fillRect(size - tickLen, size - tickW, tickLen, tickW);
  ctx.fillRect(size - tickW, size - tickLen, tickW, tickLen);

  // Chipped paint on the corner marks: concrete-coloured speckle eats
  // into the orange so markings read worn, not freshly printed.
  if (isLight) {
    for (let i = 0; i < 260; i++) {
      const corner = Math.floor(next() * 4);
      const cx = corner % 2 === 0 ? next() * 34 : size - next() * 34;
      const cy = corner < 2 ? next() * 12 : size - next() * 12;
      const swap = next() > 0.5;
      ctx.fillStyle = `rgba(204, 201, 194, ${0.35 + next() * 0.45})`;
      ctx.fillRect(swap ? cy : cx, swap ? cx : cy, 1.5 + next() * 3, 1.5 + next() * 3);
    }
  }

  // 60 x 60 repeats over 600m x 600m floor = exact 10m per tile, 1m per minor grid square!
  return configureTexture(canvas, anisotropy, true, [60, 60]);
}

function buildWallConcrete(anisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const [canvas, ctx] = makeCanvas(size, size);

  ctx.fillStyle = '#aeb6bf';
  ctx.fillRect(0, 0, size, size);

  // Architectural poured concrete tonal bands
  let seed = 5501;
  const next = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 4500; i++) {
    const x = next() * size;
    const y = next() * size;
    const v = Math.floor(150 + next() * 48);
    ctx.fillStyle = `rgba(${v},${v + 2},${v + 5},0.35)`;
    ctx.fillRect(x, y, 2 + next() * 5, 2 + next() * 3);
  }

  // Subtle horizontal & vertical formwork seams
  ctx.strokeStyle = 'rgba(55, 65, 78, 0.32)';
  ctx.lineWidth = 2;
  for (let y = 128; y < size; y += 128) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }
  for (let x = 256; x < size; x += 256) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, size);
    ctx.stroke();
  }

  // Formwork tie-rod holes
  ctx.fillStyle = 'rgba(45, 52, 62, 0.55)';
  for (let y = 64; y < size; y += 128) {
    for (let x = 64; x < size; x += 128) {
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  return configureTexture(canvas, anisotropy, true, [4, 2]);
}

function buildWallFrontFace(anisotropy: number): THREE.CanvasTexture {
  const w = 1024;
  const h = 512;
  const [canvas, ctx] = makeCanvas(w, h);

  // Clean architectural concrete backing
  ctx.fillStyle = '#c2c9d2';
  ctx.fillRect(0, 0, w, h);

  let seed = 8821;
  const next = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 6500; i++) {
    const x = next() * w;
    const y = next() * h;
    const v = Math.floor(165 + next() * 45);
    ctx.fillStyle = `rgba(${v},${v + 2},${v + 4},0.28)`;
    ctx.fillRect(x, y, 3, 3);
  }

  // Architectural vertical precast panel seams
  ctx.strokeStyle = 'rgba(51, 65, 85, 0.35)';
  ctx.lineWidth = 2;
  for (let x = 128; x < w; x += 128) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(0, 170);
  ctx.lineTo(w, 170);
  ctx.moveTo(0, 340);
  ctx.lineTo(w, 340);
  ctx.stroke();

  // Top dark technical header band with crisp "100 M" calibration telemetry header
  ctx.fillStyle = '#141922';
  ctx.fillRect(0, 0, w, 74);
  ctx.fillStyle = '#f97316';
  ctx.fillRect(0, 74, w, 10);

  ctx.fillStyle = '#f8fafc';
  ctx.font = '800 40px "Outfit", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('100 M  ·  IMPACT & CALIBRATION BARRIER', w / 2, 38);

  // Lower yellow & black high-contrast safety chevron stripe band
  const bandTop = h - 108;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, bandTop, w, 108);
  ctx.clip();
  ctx.fillStyle = '#f5b800';
  ctx.fillRect(0, bandTop, w, 108);
  ctx.fillStyle = '#12151a';
  const stripeW = 46;
  for (let x = -140; x < w + 140; x += stripeW * 2) {
    ctx.beginPath();
    ctx.moveTo(x, h);
    ctx.lineTo(x + stripeW, h);
    ctx.lineTo(x + stripeW + 92, bandTop);
    ctx.lineTo(x + 92, bandTop);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Thin crisp dark divider above chevron band
  ctx.fillStyle = '#12151a';
  ctx.fillRect(0, bandTop - 6, w, 6);

  // Center automotive crash/photogrammetry calibration bullseye target (black & yellow quadrants)
  const cx = w / 2;
  const cy = 242;
  const targetR = 92;

  ctx.beginPath();
  ctx.arc(cx, cy, targetR + 12, 0, Math.PI * 2);
  ctx.fillStyle = '#141922';
  ctx.fill();

  const drawQ = (start: number, end: number, col: string) => {
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, targetR, start, end);
    ctx.closePath();
    ctx.fillStyle = col;
    ctx.fill();
  };
  drawQ(0, Math.PI * 0.5, '#f5b800');
  drawQ(Math.PI * 0.5, Math.PI, '#12151a');
  drawQ(Math.PI, Math.PI * 1.5, '#f5b800');
  drawQ(Math.PI * 1.5, Math.PI * 2, '#12151a');

  // Center crosshair lines spanning horizontally across wall center
  ctx.strokeStyle = '#141922';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(cx - 260, cy);
  ctx.lineTo(cx - targetR - 20, cy);
  ctx.moveTo(cx + targetR + 20, cy);
  ctx.lineTo(cx + 260, cy);
  ctx.stroke();

  // Bold flanking "100m" distance numerals on left & right concrete panels so it reads clearly from 100m away!
  ctx.fillStyle = '#141922';
  ctx.font = '800 72px "Outfit", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('100m', 190, cy);
  ctx.fillText('100m', w - 190, cy);

  return configureTexture(canvas, anisotropy, true);
}

export function createLaneMarkerTexture(
  label: string,
  anisotropy: number,
  isLight: boolean,
  fontPx = 116
): THREE.CanvasTexture {
  const w = 512;
  const h = 256;
  const [canvas, ctx] = makeCanvas(w, h);
  ctx.clearRect(0, 0, w, h);

  // Horizontal crisp distance bar + high-contrast text painted directly onto grid lane
  const fg = isLight ? 'rgba(15, 23, 42, 0.82)' : 'rgba(241, 245, 249, 0.85)';
  const accent = '#f97316';

  ctx.fillStyle = accent;
  ctx.fillRect(24, 24, w - 48, 14);
  ctx.fillRect(24, h - 38, w - 48, 14);

  ctx.fillStyle = fg;
  // Auto-fit long lane names ("40% OFFSET LOW") inside the stencil.
  let fitPx = fontPx;
  ctx.font = `800 ${fitPx}px "Outfit", sans-serif`;
  const textW = ctx.measureText(label).width;
  if (textW > w - 64) {
    fitPx = Math.max(40, Math.floor(fitPx * ((w - 64) / textW)));
    ctx.font = `800 ${fitPx}px "Outfit", sans-serif`;
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, w / 2, h / 2 + 4);

  return configureTexture(canvas, anisotropy, true);
}

export function createDistanceBoardTexture(
  label: string,
  anisotropy: number
): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const [canvas, ctx] = makeCanvas(w, h);

  ctx.fillStyle = '#11161f';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#f97316';
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, w - 8, h - 8);

  ctx.fillStyle = '#f8fafc';
  ctx.font = '800 66px "Outfit", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, w / 2, h / 2 + 3);

  return configureTexture(canvas, anisotropy, true);
}

function buildCrackedWindshield(anisotropy: number): THREE.CanvasTexture {
  const size = 1024;
  const [canvas, ctx] = makeCanvas(size, size);

  // Subtle translucent automotive safety glass tint so undamaged areas stay crystal-clear & see-through!
  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = 'rgba(20, 34, 42, 0.34)';
  ctx.fillRect(0, 0, size, size);

  let seed = 6193;
  const next = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Two realistic Euro NCAP laminated spiderweb fracture hubs (lower driver & cowl stress zones)
  const hubs = [
    { x: size * 0.34, y: size * 0.68, maxR: size * 0.48, rays: 34 },
    { x: size * 0.66, y: size * 0.72, maxR: size * 0.38, rays: 26 },
  ];

  for (const hub of hubs) {
    // Translucent frosted PVB delamination haze around impact core
    const coreGrad = ctx.createRadialGradient(hub.x, hub.y, 4, hub.x, hub.y, hub.maxR * 0.34);
    coreGrad.addColorStop(0, 'rgba(242, 248, 255, 0.82)');
    coreGrad.addColorStop(0.28, 'rgba(222, 236, 248, 0.44)');
    coreGrad.addColorStop(0.68, 'rgba(205, 224, 240, 0.14)');
    coreGrad.addColorStop(1, 'rgba(195, 218, 240, 0)');
    ctx.fillStyle = coreGrad;
    ctx.beginPath();
    ctx.arc(hub.x, hub.y, hub.maxR * 0.34, 0, Math.PI * 2);
    ctx.fill();

    const angles: number[] = [];
    for (let i = 0; i < hub.rays; i++) {
      const a = (i / hub.rays) * Math.PI * 2 + (next() - 0.5) * 0.12;
      angles.push(a);
      const len = hub.maxR * (0.48 + next() * 0.62);
      ctx.strokeStyle = `rgba(245, 250, 255, ${0.55 + next() * 0.38})`;
      ctx.lineWidth = 1.0 + next() * 1.6;
      ctx.beginPath();
      ctx.moveTo(hub.x, hub.y);
      let cx = hub.x;
      let cy = hub.y;
      const segs = 10;
      for (let s = 1; s <= segs; s++) {
        const r = (len * s) / segs;
        const jitter = (next() - 0.5) * 0.085;
        cx = hub.x + Math.cos(a + jitter) * r;
        cy = hub.y + Math.sin(a + jitter) * r;
        ctx.lineTo(cx, cy);
      }
      ctx.stroke();
    }

    // Fine concentric laminated glass stress rings
    for (let ring = 1; ring <= 14; ring++) {
      const baseR = hub.maxR * (0.04 + ring * 0.064);
      ctx.strokeStyle = `rgba(236, 246, 255, ${Math.max(0.18, 0.82 - ring * 0.048)})`;
      ctx.lineWidth = ring <= 4 ? 1.5 : 0.9;
      ctx.beginPath();
      for (let i = 0; i <= angles.length; i++) {
        const a = angles[i % angles.length];
        const r = baseR * (0.88 + next() * 0.24);
        const px = hub.x + Math.cos(a) * r;
        const py = hub.y + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
  }

  return configureTexture(canvas, anisotropy, true);
}

function buildSteamPuff(): THREE.CanvasTexture {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size, size);
  ctx.clearRect(0, 0, size, size);

  // Wispy multi-octave turbulent vapor/smoke cloud with ultra-soft feathered perimeter (zero hard circle edges!)
  const lobes = [
    { x: 0.50, y: 0.50, r: 0.34, a: 0.30 },
    { x: 0.36, y: 0.44, r: 0.25, a: 0.24 },
    { x: 0.64, y: 0.45, r: 0.24, a: 0.22 },
    { x: 0.45, y: 0.34, r: 0.22, a: 0.20 },
    { x: 0.56, y: 0.63, r: 0.22, a: 0.20 },
    { x: 0.33, y: 0.58, r: 0.18, a: 0.16 },
    { x: 0.67, y: 0.58, r: 0.18, a: 0.15 },
    { x: 0.48, y: 0.48, r: 0.16, a: 0.22 },
    { x: 0.41, y: 0.53, r: 0.15, a: 0.17 },
    { x: 0.59, y: 0.49, r: 0.14, a: 0.16 },
    { x: 0.52, y: 0.38, r: 0.14, a: 0.15 },
  ];

  for (const l of lobes) {
    const cx = l.x * size;
    const cy = l.y * size;
    const rad = l.r * size;
    const grad = ctx.createRadialGradient(cx, cy, rad * 0.04, cx, cy, rad);
    grad.addColorStop(0, `rgba(255, 255, 255, ${l.a})`);
    grad.addColorStop(0.35, `rgba(245, 248, 252, ${l.a * 0.58})`);
    grad.addColorStop(0.68, `rgba(232, 238, 246, ${l.a * 0.18})`);
    grad.addColorStop(1, 'rgba(225, 234, 244, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createProceduralTextures(maxAnisotropy: number): ProceduralTextureSet {
  const bmwRoundel = buildBmwRoundel(maxAnisotropy);
  const paintFlakeBump = buildPaintFlakeBump(maxAnisotropy);
  const carbon = buildCarbonFiber(maxAnisotropy);
  const rotor = buildBrakeRotor(maxAnisotropy);
  const tireTread = buildTireTread(maxAnisotropy);
  const tireSidewall = buildTireSidewall(maxAnisotropy);
  const caliperLogo = buildCaliperLogo(maxAnisotropy);
  const licensePlate = buildLicensePlate(maxAnisotropy);
  const m4Badge = buildM4Badge(maxAnisotropy);
  const darkRadiatorMesh = buildDarkRadiatorMesh(maxAnisotropy);
  const contactShadow = buildContactShadow(0.98);
  const wheelShadow = buildWheelContactShadow();
  const floorGrainBump = buildFloorGrain(maxAnisotropy);
  const floorRoughnessMap = buildFloorRoughness(maxAnisotropy);
  const gridMapLight = buildGridTile(maxAnisotropy, true);
  const gridMapDark = buildGridTile(maxAnisotropy, false);
  const wallFrontFace = buildWallFrontFace(maxAnisotropy);
  const wallConcrete = buildWallConcrete(maxAnisotropy);
  const crackedWindshield = buildCrackedWindshield(maxAnisotropy);
  const steamPuff = buildSteamPuff();

  const all = [
    bmwRoundel,
    paintFlakeBump,
    carbon.color,
    carbon.bump,
    rotor.color,
    rotor.bump,
    tireTread.color,
    tireTread.bump,
    tireSidewall.color,
    tireSidewall.bump,
    caliperLogo,
    licensePlate,
    m4Badge,
    darkRadiatorMesh,
    contactShadow,
    wheelShadow,
    floorGrainBump,
    floorRoughnessMap,
    gridMapLight,
    gridMapDark,
    wallFrontFace,
    wallConcrete,
    crackedWindshield,
    steamPuff,
  ];

  return {
    bmwRoundel,
    paintFlakeBump,
    carbonColor: carbon.color,
    carbonBump: carbon.bump,
    brakeRotorColor: rotor.color,
    brakeRotorBump: rotor.bump,
    tireTreadColor: tireTread.color,
    tireTreadBump: tireTread.bump,
    tireSidewallColor: tireSidewall.color,
    tireSidewallBump: tireSidewall.bump,
    caliperLogo,
    licensePlate,
    m4Badge,
    darkRadiatorMesh,
    contactShadow,
    wheelShadow,
    floorGrainBump,
    floorRoughnessMap,
    gridMapLight,
    gridMapDark,
    wallFrontFace,
    wallConcrete,
    crackedWindshield,
    steamPuff,
    dispose: () => {
      for (const t of all) t.dispose();
    },
  };
}
