/**
 * Lightweight standalone QR Code generator (Byte mode, EC Level L, Versions 1-6)
 * Renders directly onto an HTMLCanvasElement with zero external dependencies.
 */
(function (global) {
  'use strict';

  // GF(256) log/exp tables for Reed-Solomon (primitive poly 0x11d)
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    EXP[i] = EXP[i - 255];
  }

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function rsGeneratorPoly(ecLen) {
    let poly = [1];
    for (let i = 0; i < ecLen; i++) {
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

  function rsEncode(data, ecLen) {
    const gen = rsGeneratorPoly(ecLen);
    const res = new Uint8Array(data.length + ecLen);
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

  // Version specs for EC Level L: [version, size, dataCodewords, ecPerBlock, blocks, alignmentCenters]
  const VERSIONS = [
    { ver: 1, size: 21, dataCw: 19, ecCw: 7, blocks: 1, align: [] },
    { ver: 2, size: 25, dataCw: 34, ecCw: 10, blocks: 1, align: [6, 18] },
    { ver: 3, size: 29, dataCw: 55, ecCw: 15, blocks: 1, align: [6, 22] },
    { ver: 4, size: 33, dataCw: 80, ecCw: 20, blocks: 1, align: [6, 26] },
    { ver: 5, size: 37, dataCw: 108, ecCw: 26, blocks: 1, align: [6, 30] },
    { ver: 6, size: 41, dataCw: 136, ecCw: 18, blocks: 2, align: [6, 34] },
  ];

  function selectVersion(byteLen) {
    for (const v of VERSIONS) {
      // 4 bits mode + 8 bits length + 8*byteLen + 4 bits terminator
      const neededBits = 12 + byteLen * 8;
      if (Math.ceil(neededBits / 8) <= v.dataCw) return v;
    }
    return VERSIONS[VERSIONS.length - 1];
  }

  function buildCodewords(bytes, spec) {
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };

    // Byte mode (0100)
    pushBits(0b0100, 4);
    pushBits(bytes.length, 8);
    for (const b of bytes) pushBits(b, 8);

    const maxBits = spec.dataCw * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    pushBits(0, termLen);
    while (bits.length % 8 !== 0) bits.push(0);

    const data = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
      data.push(byte);
    }

    const pads = [0xec, 0x11];
    let padIdx = 0;
    while (data.length < spec.dataCw) {
      data.push(pads[padIdx % 2]);
      padIdx++;
    }

    // Split into blocks & compute EC
    const blockSize = Math.floor(spec.dataCw / spec.blocks);
    const dataBlocks = [];
    const ecBlocks = [];
    for (let b = 0; b < spec.blocks; b++) {
      const slice = data.slice(b * blockSize, (b + 1) * blockSize);
      dataBlocks.push(slice);
      ecBlocks.push(Array.from(rsEncode(slice, spec.ecCw)));
    }

    const result = [];
    for (let i = 0; i < blockSize; i++) {
      for (let b = 0; b < spec.blocks; b++) result.push(dataBlocks[b][i]);
    }
    for (let i = 0; i < spec.ecCw; i++) {
      for (let b = 0; b < spec.blocks; b++) result.push(ecBlocks[b][i]);
    }
    return result;
  }

  function createMatrix(spec) {
    const n = spec.size;
    const mat = Array.from({ length: n }, () => new Int8Array(n).fill(-1));
    const isFunc = Array.from({ length: n }, () => new Uint8Array(n));

    const setFunc = (r, c, val) => {
      if (r >= 0 && r < n && c >= 0 && c < n) {
        mat[r][c] = val ? 1 : 0;
        isFunc[r][c] = 1;
      }
    };

    const drawFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr;
          const c = c0 + dc;
          if (r < 0 || r >= n || c < 0 || c >= n) continue;
          const on =
            dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 ||
              (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setFunc(r, c, on ? 1 : 0);
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, n - 7);
    drawFinder(n - 7, 0);

    // Timing patterns
    for (let i = 8; i < n - 8; i++) {
      const bit = i % 2 === 0 ? 1 : 0;
      setFunc(6, i, bit);
      setFunc(i, 6, bit);
    }

    // Dark module
    setFunc(n - 8, 8, 1);

    // Alignment patterns
    if (spec.align.length >= 2) {
      for (const r of spec.align) {
        for (const c of spec.align) {
          if (isFunc[r][c]) continue;
          for (let dr = -2; dr <= 2; dr++) {
            for (let dc = -2; dc <= 2; dc++) {
              const on = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
              setFunc(r + dr, c + dc, on ? 1 : 0);
            }
          }
        }
      }
    }

    // Reserve format info cells
    for (let i = 0; i < 9; i++) {
      if (!isFunc[8][i]) isFunc[8][i] = 1;
      if (!isFunc[i][8]) isFunc[i][8] = 1;
    }
    for (let i = n - 8; i < n; i++) {
      if (!isFunc[8][i]) isFunc[8][i] = 1;
      if (!isFunc[i][8]) isFunc[i][8] = 1;
    }

    return { mat, isFunc };
  }

  function placeData(mat, isFunc, codewords) {
    const n = mat.length;
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    let up = true;

    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let i = 0; i < n; i++) {
        const r = up ? n - 1 - i : i;
        for (let lr = 0; lr < 2; lr++) {
          const c = right - lr;
          if (!isFunc[r][c]) {
            let bit = 0;
            if (bitIdx < totalBits) {
              bit = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
              bitIdx++;
            }
            // Apply mask 0: (r + c) % 2 === 0
            if ((r + c) % 2 === 0) bit ^= 1;
            mat[r][c] = bit;
          }
        }
      }
      up = !up;
    }

    // Format info for EC Level L (01) + Mask 0 (000) -> precomputed 15-bit BCH: 0x77c4
    const formatBits = 0x77c4;
    for (let i = 0; i < 6; i++) {
      const bit = (formatBits >> i) & 1;
      mat[8][n - 1 - i] = bit;
      mat[i][8] = bit;
    }
    mat[8][n - 7] = (formatBits >> 6) & 1;
    mat[8][n - 8] = (formatBits >> 7) & 1;
    mat[7][8] = (formatBits >> 6) & 1;
    mat[8][8] = (formatBits >> 7) & 1;
    mat[8][7] = (formatBits >> 8) & 1;
    for (let i = 9; i < 15; i++) {
      const bit = (formatBits >> i) & 1;
      mat[8][14 - i] = bit;
      mat[n - 15 + i][8] = bit;
    }
  }

  function renderQRToCanvas(canvas, text) {
    if (!canvas) return;
    const encoder = new TextEncoder();
    const bytes = encoder.encode(text);
    const spec = selectVersion(bytes.length);
    const codewords = buildCodewords(bytes.slice(0, spec.dataCw), spec);
    const { mat, isFunc } = createMatrix(spec);
    placeData(mat, isFunc, codewords);

    const ctx = canvas.getContext('2d');
    const size = canvas.width;
    const quiet = 2;
    const modules = spec.size + quiet * 2;
    const cell = size / modules;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);

    ctx.fillStyle = '#0f172a';
    for (let r = 0; r < spec.size; r++) {
      for (let c = 0; c < spec.size; c++) {
        if (mat[r][c] === 1) {
          ctx.fillRect(
            Math.floor((c + quiet) * cell),
            Math.floor((r + quiet) * cell),
            Math.ceil(cell),
            Math.ceil(cell)
          );
        }
      }
    }
  }

  global.IdeaVoteQR = {
    render: renderQRToCanvas,
  };
})(window);
