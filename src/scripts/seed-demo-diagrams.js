import { deflateSync } from 'node:zlib';

import { config } from '#config/index.js';
import { saveLocalImage } from '#modules/media/local-storage.js';

/**
 * Tiny educational PNGs for the demo seed (local media driver only).
 * Shapes are simple but labelled so stems can say "In the figure…".
 */

const DIGITS = {
  ' ': ['000', '000', '000', '000', '000'],
  A: ['010', '101', '111', '101', '101'],
  B: ['110', '101', '110', '101', '110'],
  C: ['011', '100', '100', '100', '011'],
  D: ['110', '101', '101', '101', '110'],
  E: ['111', '100', '110', '100', '111'],
  F: ['111', '100', '110', '100', '100'],
  G: ['011', '100', '101', '101', '011'],
  H: ['101', '101', '111', '101', '101'],
  I: ['111', '010', '010', '010', '111'],
  L: ['100', '100', '100', '100', '111'],
  M: ['101', '111', '101', '101', '101'],
  N: ['101', '111', '111', '101', '101'],
  O: ['010', '101', '101', '101', '010'],
  P: ['110', '101', '110', '100', '100'],
  R: ['110', '101', '110', '101', '101'],
  S: ['011', '100', '010', '001', '110'],
  T: ['111', '010', '010', '010', '010'],
  V: ['101', '101', '101', '101', '010'],
  W: ['101', '101', '101', '111', '101'],
  X: ['101', '101', '010', '101', '101'],
  Y: ['101', '101', '010', '010', '010'],
  Z: ['111', '001', '010', '100', '111'],
  '0': ['010', '101', '101', '101', '010'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['110', '001', '010', '100', '111'],
  '3': ['110', '001', '010', '001', '110'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '110', '001', '110'],
  '6': ['011', '100', '110', '101', '010'],
  '7': ['111', '001', '010', '010', '010'],
  '8': ['010', '101', '010', '101', '010'],
  '9': ['010', '101', '011', '001', '110'],
  '°': ['010', '101', '010', '000', '000'],
  '∠': ['001', '010', '100', '010', '001'],
  '+': ['000', '010', '111', '010', '000'],
  '-': ['000', '000', '111', '000', '000'],
  '=': ['000', '111', '000', '111', '000'],
  '/': ['001', '001', '010', '100', '100'],
  '(': ['001', '010', '010', '010', '001'],
  ')': ['100', '010', '010', '010', '100'],
  ',': ['000', '000', '000', '010', '100'],
  '.': ['000', '000', '000', '000', '010'],
  ':': ['000', '010', '000', '010', '000'],
  '²': ['110', '001', '010', '100', '111'],
  '₃': ['110', '001', '010', '001', '110'],
};

function createCanvas(width, height, bg = [248, 250, 252]) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const i = row + 1 + x * 4;
      raw[i] = bg[0];
      raw[i + 1] = bg[1];
      raw[i + 2] = bg[2];
      raw[i + 3] = 255;
    }
  }

  const set = (x, y, rgb = [15, 23, 42]) => {
    const xi = Math.round(x);
    const yi = Math.round(y);
    if (xi < 0 || yi < 0 || xi >= width || yi >= height) return;
    const i = yi * stride + 1 + xi * 4;
    raw[i] = rgb[0];
    raw[i + 1] = rgb[1];
    raw[i + 2] = rgb[2];
    raw[i + 3] = 255;
  };

  const line = (x0, y0, x1, y1, rgb, thickness = 2) => {
    // Round first — float endpoints (e.g. regular polygons) never meet x === x1.
    let x = Math.round(x0);
    let y = Math.round(y0);
    const targetX = Math.round(x1);
    const targetY = Math.round(y1);
    const dx = Math.abs(targetX - x);
    const dy = Math.abs(targetY - y);
    const sx = x < targetX ? 1 : -1;
    const sy = y < targetY ? 1 : -1;
    let err = dx - dy;
    for (;;) {
      for (let ox = -thickness + 1; ox < thickness; ox += 1) {
        for (let oy = -thickness + 1; oy < thickness; oy += 1) set(x + ox, y + oy, rgb);
      }
      if (x === targetX && y === targetY) break;
      const e2 = 2 * err;
      if (e2 > -dy) {
        err -= dy;
        x += sx;
      }
      if (e2 < dx) {
        err += dx;
        y += sy;
      }
    }
  };

  const fillRect = (x, y, w, h, rgb) => {
    for (let yy = y; yy < y + h; yy += 1) {
      for (let xx = x; xx < x + w; xx += 1) set(xx, yy, rgb);
    }
  };

  const circle = (cx, cy, r, rgb, fill = false) => {
    for (let yy = -r; yy <= r; yy += 1) {
      for (let xx = -r; xx <= r; xx += 1) {
        const d = xx * xx + yy * yy;
        if (fill ? d <= r * r : Math.abs(d - r * r) <= r) set(cx + xx, cy + yy, rgb);
      }
    }
  };

  const text = (sx, sy, value, rgb = [15, 23, 42], scale = 2) => {
    let cursor = sx;
    for (const ch of String(value).toUpperCase()) {
      const glyph = DIGITS[ch] ?? DIGITS['?'];
      if (!glyph) {
        cursor += 4 * scale;
        continue;
      }
      for (let row = 0; row < glyph.length; row += 1) {
        for (let col = 0; col < glyph[row].length; col += 1) {
          if (glyph[row][col] === '1') {
            fillRect(cursor + col * scale, sy + row * scale, scale, scale, rgb);
          }
        }
      }
      cursor += (glyph[0].length + 1) * scale;
    }
  };

  return { width, height, raw, set, line, fillRect, circle, text };
}

function encodePng(canvas) {
  const { width, height, raw } = canvas;
  const compressed = deflateSync(raw);

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', compressed),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crcBuf]);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const INK = [30, 41, 59];
const ACCENT = [14, 116, 144];
const SOFT = [226, 232, 240];
const WARN = [180, 83, 9];

const RECIPES = {
  'right-triangle-abc': (c) => {
    c.line(60, 220, 280, 220, INK, 3);
    c.line(60, 220, 60, 80, INK, 3);
    c.line(60, 80, 280, 220, INK, 3);
    c.fillRect(60, 200, 18, 18, SOFT);
    c.line(60, 200, 78, 200, INK, 2);
    c.line(78, 200, 78, 220, INK, 2);
    c.text(48, 60, 'A', ACCENT, 3);
    c.text(286, 210, 'B', ACCENT, 3);
    c.text(30, 230, 'C', ACCENT, 3);
    c.text(120, 235, '12 cm', INK, 2);
    c.text(8, 140, '5 cm', INK, 2);
  },
  'isosceles-angles': (c) => {
    c.line(180, 40, 60, 220, INK, 3);
    c.line(180, 40, 300, 220, INK, 3);
    c.line(60, 220, 300, 220, INK, 3);
    c.text(172, 16, 'A', ACCENT, 3);
    c.text(40, 230, 'B', ACCENT, 3);
    c.text(300, 230, 'C', ACCENT, 3);
    c.text(168, 120, '70°', WARN, 2);
    c.text(90, 180, '?', ACCENT, 3);
    c.text(240, 180, '?', ACCENT, 3);
  },
  'circle-chord': (c) => {
    c.circle(180, 140, 90, INK, false);
    c.circle(180, 140, 3, ACCENT, true);
    c.line(110, 90, 250, 190, ACCENT, 3);
    c.text(100, 70, 'A', ACCENT, 3);
    c.text(250, 195, 'B', ACCENT, 3);
    c.text(186, 130, 'O', INK, 2);
    c.line(180, 140, 250, 190, SOFT, 2);
  },
  'xy-line-graph': (c) => {
    c.line(40, 220, 320, 220, INK, 2);
    c.line(40, 220, 40, 30, INK, 2);
    c.line(40, 180, 280, 60, ACCENT, 3);
    c.circle(100, 160, 4, WARN, true);
    c.circle(220, 100, 4, WARN, true);
    c.text(300, 230, 'X', INK, 2);
    c.text(20, 20, 'Y', INK, 2);
    c.text(90, 170, 'P', ACCENT, 2);
    c.text(226, 86, 'Q', ACCENT, 2);
  },
  'bar-chart-marks': (c) => {
    c.line(40, 220, 320, 220, INK, 2);
    c.line(40, 220, 40, 30, INK, 2);
    c.fillRect(70, 140, 40, 80, ACCENT);
    c.fillRect(140, 100, 40, 120, [8, 145, 178]);
    c.fillRect(210, 160, 40, 60, [14, 116, 144]);
    c.fillRect(280, 80, 40, 140, WARN);
    c.text(78, 230, 'A', INK, 2);
    c.text(148, 230, 'B', INK, 2);
    c.text(218, 230, 'C', INK, 2);
    c.text(288, 230, 'D', INK, 2);
    c.text(10, 20, 'MARKS', INK, 2);
  },
  'number-line': (c) => {
    c.line(30, 130, 330, 130, INK, 3);
    for (let i = 0; i <= 10; i += 1) {
      const x = 30 + i * 30;
      c.line(x, 120, x, 140, INK, 2);
      c.text(x - 4, 150, String(i), INK, 2);
    }
    c.circle(150, 130, 6, WARN, true);
    c.text(136, 90, 'P', ACCENT, 3);
  },
  'plant-cell': (c) => {
    c.fillRect(50, 40, 260, 200, [220, 252, 231]);
    c.line(50, 40, 310, 40, INK, 3);
    c.line(310, 40, 310, 240, INK, 3);
    c.line(310, 240, 50, 240, INK, 3);
    c.line(50, 240, 50, 40, INK, 3);
    c.circle(180, 140, 35, ACCENT, false);
    c.circle(180, 140, 12, WARN, true);
    c.fillRect(70, 60, 50, 70, [167, 243, 208]);
    c.text(160, 100, 'N', INK, 2);
    c.text(78, 90, 'V', INK, 2);
    c.text(120, 250, 'PLANT CELL', INK, 2);
  },
  'human-heart-flow': (c) => {
    c.circle(150, 120, 55, [254, 202, 202], true);
    c.circle(210, 120, 55, [254, 202, 202], true);
    c.line(150, 70, 150, 40, ACCENT, 3);
    c.line(210, 70, 210, 40, WARN, 3);
    c.text(120, 20, 'A', ACCENT, 3);
    c.text(210, 20, 'B', WARN, 3);
    c.text(130, 180, 'HEART', INK, 2);
  },
  'benzene-ring': (c) => {
    const cx = 180;
    const cy = 140;
    const r = 70;
    const pts = [];
    for (let i = 0; i < 6; i += 1) {
      const a = (Math.PI / 3) * i - Math.PI / 2;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    for (let i = 0; i < 6; i += 1) {
      const [x0, y0] = pts[i];
      const [x1, y1] = pts[(i + 1) % 6];
      c.line(x0, y0, x1, y1, INK, 3);
    }
    c.circle(cx, cy, 28, ACCENT, false);
    c.text(150, 250, 'C6H6', INK, 2);
  },
  'water-molecule': (c) => {
    c.circle(180, 100, 28, ACCENT, true);
    c.circle(120, 170, 20, [239, 68, 68], true);
    c.circle(240, 170, 20, [239, 68, 68], true);
    c.line(160, 120, 130, 155, INK, 3);
    c.line(200, 120, 230, 155, INK, 3);
    c.text(170, 92, 'O', [255, 255, 255], 2);
    c.text(112, 164, 'H', [255, 255, 255], 2);
    c.text(232, 164, 'H', [255, 255, 255], 2);
  },
  'series-circuit': (c) => {
    c.line(60, 80, 60, 200, INK, 3);
    c.line(60, 80, 280, 80, INK, 3);
    c.line(280, 80, 280, 200, INK, 3);
    c.line(60, 200, 120, 200, INK, 3);
    c.line(200, 200, 280, 200, INK, 3);
    c.fillRect(120, 190, 80, 20, SOFT);
    c.line(120, 190, 200, 190, INK, 2);
    c.line(120, 210, 200, 210, INK, 2);
    c.circle(60, 140, 14, WARN, false);
    c.text(48, 132, '+', WARN, 2);
    c.text(140, 220, 'R', ACCENT, 3);
    c.text(40, 110, 'V', INK, 2);
  },
  'convex-lens-rays': (c) => {
    c.line(40, 140, 320, 140, SOFT, 2);
    c.line(180, 40, 180, 240, ACCENT, 3);
    c.line(160, 50, 180, 40, ACCENT, 2);
    c.line(160, 230, 180, 240, ACCENT, 2);
    c.line(200, 50, 180, 40, ACCENT, 2);
    c.line(200, 230, 180, 240, ACCENT, 2);
    c.line(60, 80, 180, 140, INK, 2);
    c.line(180, 140, 300, 200, INK, 2);
    c.line(60, 140, 300, 140, INK, 2);
    c.text(168, 20, 'L', ACCENT, 3);
    c.text(50, 60, 'O', INK, 2);
    c.text(300, 210, 'I', INK, 2);
  },
  'velocity-time': (c) => {
    c.line(40, 220, 320, 220, INK, 2);
    c.line(40, 220, 40, 30, INK, 2);
    c.line(40, 180, 140, 80, ACCENT, 3);
    c.line(140, 80, 240, 80, ACCENT, 3);
    c.line(240, 80, 300, 180, ACCENT, 3);
    c.text(300, 230, 'T', INK, 2);
    c.text(10, 20, 'V', INK, 2);
    c.text(150, 55, 'CONST', WARN, 2);
  },
  'food-chain': (c) => {
    c.fillRect(40, 110, 60, 40, [187, 247, 208]);
    c.fillRect(140, 110, 60, 40, [254, 215, 170]);
    c.fillRect(240, 110, 70, 40, [254, 202, 202]);
    c.line(100, 130, 140, 130, INK, 3);
    c.line(200, 130, 240, 130, INK, 3);
    c.text(48, 122, 'GRASS', INK, 2);
    c.text(150, 122, 'DEER', INK, 2);
    c.text(250, 122, 'LION', INK, 2);
  },
  'india-rivers': (c) => {
    c.fillRect(100, 40, 160, 220, [219, 234, 254]);
    c.line(120, 60, 140, 120, ACCENT, 3);
    c.line(140, 120, 200, 150, ACCENT, 3);
    c.line(160, 80, 220, 180, WARN, 3);
    c.text(110, 50, 'A', ACCENT, 3);
    c.text(210, 170, 'B', WARN, 3);
    c.text(130, 270, 'RIVERS', INK, 2);
  },
  'option-triangle': (c) => {
    c.line(40, 200, 180, 40, INK, 3);
    c.line(180, 40, 320, 200, INK, 3);
    c.line(40, 200, 320, 200, INK, 3);
  },
  'option-square': (c) => {
    c.line(80, 60, 280, 60, INK, 3);
    c.line(280, 60, 280, 220, INK, 3);
    c.line(280, 220, 80, 220, INK, 3);
    c.line(80, 220, 80, 60, INK, 3);
  },
  'option-rectangle': (c) => {
    c.line(50, 90, 310, 90, INK, 3);
    c.line(310, 90, 310, 190, INK, 3);
    c.line(310, 190, 50, 190, INK, 3);
    c.line(50, 190, 50, 90, INK, 3);
  },
  'option-circle': (c) => {
    c.circle(180, 140, 80, INK, false);
  },
  'option-pentagon': (c) => {
    const pts = [];
    for (let i = 0; i < 5; i += 1) {
      const a = ((Math.PI * 2) / 5) * i - Math.PI / 2;
      pts.push([180 + 80 * Math.cos(a), 140 + 80 * Math.sin(a)]);
    }
    for (let i = 0; i < 5; i += 1) c.line(...pts[i], ...pts[(i + 1) % 5], INK, 3);
  },
  'option-hexagon': (c) => {
    const pts = [];
    for (let i = 0; i < 6; i += 1) {
      const a = (Math.PI / 3) * i - Math.PI / 2;
      pts.push([180 + 80 * Math.cos(a), 140 + 80 * Math.sin(a)]);
    }
    for (let i = 0; i < 6; i += 1) c.line(...pts[i], ...pts[(i + 1) % 6], INK, 3);
  },
  'option-ch4': (c) => {
    c.circle(180, 140, 24, ACCENT, true);
    c.text(170, 132, 'C', [255, 255, 255], 2);
    for (const [x, y] of [
      [180, 60],
      [100, 180],
      [260, 180],
      [180, 220],
    ]) {
      c.line(180, 140, x, y, INK, 2);
      c.circle(x, y, 16, [239, 68, 68], true);
      c.text(x - 6, y - 6, 'H', [255, 255, 255], 2);
    }
  },
  'option-co2': (c) => {
    c.circle(100, 140, 20, [239, 68, 68], true);
    c.circle(180, 140, 26, ACCENT, true);
    c.circle(260, 140, 20, [239, 68, 68], true);
    c.line(120, 140, 154, 140, INK, 3);
    c.line(206, 140, 240, 140, INK, 3);
    c.text(92, 132, 'O', [255, 255, 255], 2);
    c.text(170, 132, 'C', [255, 255, 255], 2);
    c.text(252, 132, 'O', [255, 255, 255], 2);
  },
  'option-h2o': (c) => {
    RECIPES['water-molecule'](c);
  },
  'option-nh3': (c) => {
    c.circle(180, 100, 26, ACCENT, true);
    c.text(170, 92, 'N', [255, 255, 255], 2);
    for (const [x, y] of [
      [110, 180],
      [180, 200],
      [250, 180],
    ]) {
      c.line(180, 120, x, y, INK, 2);
      c.circle(x, y, 16, [239, 68, 68], true);
      c.text(x - 6, y - 6, 'H', [255, 255, 255], 2);
    }
  },
  'option-mito': (c) => {
    c.fillRect(60, 90, 240, 100, [254, 243, 199]);
    c.line(60, 90, 300, 90, INK, 3);
    c.line(300, 90, 300, 190, INK, 3);
    c.line(300, 190, 60, 190, INK, 3);
    c.line(60, 190, 60, 90, INK, 3);
    c.line(80, 120, 140, 160, ACCENT, 2);
    c.line(140, 160, 200, 120, ACCENT, 2);
    c.line(200, 120, 260, 160, ACCENT, 2);
    c.text(120, 210, 'MITOCHONDRION', INK, 2);
  },
  'option-nucleus': (c) => {
    c.circle(180, 140, 70, ACCENT, false);
    c.circle(180, 140, 25, WARN, true);
    c.text(150, 230, 'NUCLEUS', INK, 2);
  },
  'option-ribosome': (c) => {
    c.circle(150, 140, 35, ACCENT, true);
    c.circle(210, 140, 28, WARN, true);
    c.text(120, 220, 'RIBOSOME', INK, 2);
  },
  'option-golgi': (c) => {
    for (let i = 0; i < 4; i += 1) {
      c.fillRect(80 + i * 8, 80 + i * 28, 180, 18, [191, 219, 254]);
      c.line(80 + i * 8, 80 + i * 28, 260 + i * 8, 80 + i * 28, INK, 2);
    }
    c.text(120, 230, 'GOLGI', INK, 2);
  },
};

const ALTS = {
  'right-triangle-abc': 'Right triangle ABC with right angle at C; AC = 5 cm, BC = 12 cm',
  'isosceles-angles': 'Triangle ABC with angle A = 70° and base angles unmarked',
  'circle-chord': 'Circle with centre O and chord AB',
  'xy-line-graph': 'Straight-line graph on Cartesian axes through points P and Q',
  'bar-chart-marks': 'Bar chart of marks for categories A, B, C and D',
  'number-line': 'Number line from 0 to 10 with point P marked at 4',
  'plant-cell': 'Plant cell diagram with vacuole (V) and nucleus (N) labelled',
  'human-heart-flow': 'Heart schematic with vessels A and B labelled',
  'benzene-ring': 'Benzene ring structural formula C6H6',
  'water-molecule': 'Ball-and-stick model of a water molecule',
  'series-circuit': 'Series circuit with cell V and resistor R',
  'convex-lens-rays': 'Ray diagram for a convex lens L forming image I of object O',
  'velocity-time': 'Velocity–time graph with a constant-velocity middle segment',
  'food-chain': 'Food chain: grass → deer → lion',
  'india-rivers': 'Outline map with rivers A and B marked',
  'option-triangle': 'Triangle shape',
  'option-square': 'Square shape',
  'option-rectangle': 'Rectangle shape',
  'option-circle': 'Circle shape',
  'option-pentagon': 'Regular pentagon',
  'option-hexagon': 'Regular hexagon',
  'option-ch4': 'Methane molecule CH4',
  'option-co2': 'Carbon dioxide molecule CO2',
  'option-h2o': 'Water molecule H2O',
  'option-nh3': 'Ammonia molecule NH3',
  'option-mito': 'Mitochondrion organelle',
  'option-nucleus': 'Cell nucleus',
  'option-ribosome': 'Ribosome',
  'option-golgi': 'Golgi apparatus',
};

/**
 * Builds and stores diagram PNGs for the given subject. Returns a map of
 * diagramKey → media reference usable in question stems/options.
 * When media is not the local driver, returns an empty map (callers skip image variants).
 */
export async function buildDemoDiagrams(subjectId) {
  if (config.media.driver !== 'local') return new Map();

  const media = new Map();
  for (const [key, paint] of Object.entries(RECIPES)) {
    const canvas = createCanvas(360, 280);
    paint(canvas);
    const buffer = encodePng(canvas);
    const stored = await saveLocalImage(buffer, {
      subjectId: String(subjectId),
      fileName: `demo-${key}.png`,
    });
    media.set(key, {
      url: stored.url,
      fileId: stored.fileId,
      filePath: stored.filePath,
      width: stored.width,
      height: stored.height,
      alt: ALTS[key] ?? key,
    });
  }
  return media;
}

export function mediaEnabledForSeed() {
  return config.media.driver === 'local';
}
