'use strict';

/**
 * Pure-JS QR Code SVG generator (Byte mode, ECC Level L, Versions 1-6).
 * Generates scannable QR codes completely offline with zero external dependencies.
 */
(function (global) {
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  }

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsEncode(data, ecCount) {
    const gen = rsGeneratorPoly(ecCount);
    const res = new Uint8Array(data.length + ecCount);
    res.set(data, 0);
    for (let i = 0; i < data.length; i++) {
      const coef = res[i];
      if (coef !== 0) {
        for (let j = 0; j < gen.length; j++) {
          res[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return res.slice(data.length);
  }

  // Versions 1..6 ECC Level L
  const VERSIONS = [
    null,
    { size: 21, blocks: [[19, 7]], align: [] },
    { size: 25, blocks: [[34, 10]], align: [6, 18] },
    { size: 29, blocks: [[55, 15]], align: [6, 22] },
    { size: 33, blocks: [[80, 20]], align: [6, 26] },
    { size: 37, blocks: [[108, 26]], align: [6, 30] },
    { size: 41, blocks: [[68, 18], [68, 18]], align: [6, 34] },
  ];

  function encodeData(bytes) {
    let ver = 1;
    while (ver < VERSIONS.length) {
      const cap = VERSIONS[ver].blocks.reduce((s, b) => s + b[0], 0);
      // 4 bits mode + 8 bits length + payload + 4 bits terminator
      if (bytes.length + 2 <= cap) break;
      ver++;
    }
    if (ver >= VERSIONS.length) {
      throw new Error('URL quá dài để tạo mã QR');
    }

    const spec = VERSIONS[ver];
    const totalDataBytes = spec.blocks.reduce((s, b) => s + b[0], 0);
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };

    pushBits(0b0100, 4); // Byte mode
    pushBits(bytes.length, 8);
    for (const b of bytes) pushBits(b, 8);
    const maxBits = totalDataBytes * 8;
    pushBits(0, Math.min(4, maxBits - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);

    const dataCodewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
      dataCodewords.push(byte);
    }
    let padIdx = 0;
    while (dataCodewords.length < totalDataBytes) {
      dataCodewords.push(padIdx % 2 === 0 ? 0xec : 0x11);
      padIdx++;
    }

    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (const [dCount, ecCount] of spec.blocks) {
      const slice = dataCodewords.slice(offset, offset + dCount);
      offset += dCount;
      dataBlocks.push(slice);
      ecBlocks.push(Array.from(rsEncode(slice, ecCount)));
    }

    const interleaved = [];
    const maxD = Math.max(...dataBlocks.map((b) => b.length));
    for (let i = 0; i < maxD; i++) {
      for (const b of dataBlocks) if (i < b.length) interleaved.push(b[i]);
    }
    const maxEc = Math.max(...ecBlocks.map((b) => b.length));
    for (let i = 0; i < maxEc; i++) {
      for (const b of ecBlocks) if (i < b.length) interleaved.push(b[i]);
    }

    return { ver, spec, codewords: interleaved };
  }

  function buildMatrix(ver, spec, codewords) {
    const n = spec.size;
    const modules = Array.from({ length: n }, () => Array(n).fill(null));
    const isFunc = Array.from({ length: n }, () => Array(n).fill(false));

    const setFunc = (r, c, val) => {
      if (r >= 0 && r < n && c >= 0 && c < n) {
        modules[r][c] = val;
        isFunc[r][c] = true;
      }
    };

    const drawFinder = (r0, c0) => {
      for (let r = -1; r <= 7; r++) {
        for (let c = -1; c <= 7; c++) {
          const rr = r0 + r;
          const cc = c0 + c;
          if (rr < 0 || rr >= n || cc < 0 || cc >= n) continue;
          const inBox = r >= 0 && r <= 6 && c >= 0 && c <= 6;
          const val =
            inBox &&
            (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
          setFunc(rr, cc, val);
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, n - 7);
    drawFinder(n - 7, 0);

    // Timing patterns
    for (let i = 8; i < n - 8; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    // Alignment patterns
    const pos = spec.align;
    for (const r of pos) {
      for (const c of pos) {
        if (isFunc[r][c]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const val = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
            setFunc(r + dr, c + dc, val);
          }
        }
      }
    }

    // Dark module & reserve format info areas
    setFunc(n - 8, 8, true);
    for (let i = 0; i < 9; i++) {
      if (!isFunc[8][i]) isFunc[8][i] = true;
      if (!isFunc[i][8]) isFunc[i][8] = true;
    }
    for (let i = n - 8; i < n; i++) {
      if (!isFunc[8][i]) isFunc[8][i] = true;
      if (!isFunc[i][8]) isFunc[i][8] = true;
    }

    // Place data bits
    const allBits = [];
    for (const cw of codewords) {
      for (let b = 7; b >= 0; b--) allBits.push((cw >> b) & 1);
    }

    let bitIdx = 0;
    let up = true;
    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < n; vert++) {
        const r = up ? n - 1 - vert : vert;
        for (let dx = 0; dx < 2; dx++) {
          const c = right - dx;
          if (!isFunc[r][c]) {
            modules[r][c] = bitIdx < allBits.length ? allBits[bitIdx] === 1 : false;
            bitIdx++;
          }
        }
      }
      up = !up;
    }

    // Choose best mask (0..7)
    let bestMask = 0;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      const m = applyMaskAndFormat(modules, isFunc, n, mask);
      const score = penaltyScore(m, n);
      if (score < bestScore) {
        bestScore = score;
        bestMask = mask;
      }
    }

    return applyMaskAndFormat(modules, isFunc, n, bestMask);
  }

  function maskCond(mask, r, c) {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return false;
    }
  }

  function formatBits(mask) {
    // ECC Level L = 01
    const data = (0b01 << 3) | mask;
    let rem = data << 10;
    const gen = 0b10100110111;
    for (let i = 4; i >= 0; i--) {
      if ((rem >> (i + 10)) & 1) rem ^= gen << i;
    }
    return ((data << 10) | rem) ^ 0b101010000010010;
  }

  function applyMaskAndFormat(base, isFunc, n, mask) {
    const out = base.map((row, r) =>
      row.map((val, c) => (isFunc[r][c] ? Boolean(val) : Boolean(val) !== maskCond(mask, r, c)))
    );

    const fmt = formatBits(mask);
    for (let i = 0; i < 6; i++) out[8][i] = ((fmt >> (14 - i)) & 1) === 1;
    out[8][7] = ((fmt >> 8) & 1) === 1;
    out[8][8] = ((fmt >> 7) & 1) === 1;
    out[7][8] = ((fmt >> 6) & 1) === 1;
    for (let i = 0; i < 6; i++) out[5 - i][8] = ((fmt >> (5 - i)) & 1) === 1;

    for (let i = 0; i < 8; i++) out[8][n - 1 - i] = ((fmt >> i) & 1) === 1;
    for (let i = 0; i < 7; i++) out[n - 1 - i][8] = ((fmt >> (14 - i)) & 1) === 1;

    return out;
  }

  function penaltyScore(m, n) {
    let score = 0;
    for (let r = 0; r < n; r++) {
      let run = 1;
      for (let c = 1; c < n; c++) {
        if (m[r][c] === m[r][c - 1]) run++;
        else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
        }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (let c = 0; c < n; c++) {
      let run = 1;
      for (let r = 1; r < n; r++) {
        if (m[r][c] === m[r - 1][c]) run++;
        else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
        }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    return score;
  }

  function renderQrSvg(text) {
    try {
      const bytes = new TextEncoder().encode(text);
      const { ver, spec, codewords } = encodeData(bytes);
      const matrix = buildMatrix(ver, spec, codewords);
      const n = matrix.length;
      const quiet = 2;
      const size = n + quiet * 2;
      let pathD = '';
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          if (matrix[r][c]) {
            pathD += `M${c + quiet},${r + quiet}h1v1h-1z`;
          }
        }
      }
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#ffffff"/><path d="${pathD}" fill="#111827"/></svg>`;
    } catch {
      return '<div style="font-size:11px;color:#333;text-align:center;">QR quá dài</div>';
    }
  }

  global.SyncTuneQR = { renderQrSvg };
})(window);
