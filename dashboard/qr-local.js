(function (global) {
  "use strict";

  const ALIGNMENT_CENTERS = [
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50],
    [6, 30, 54],
    [6, 32, 58],
    [6, 34, 62],
    [6, 26, 46, 66],
    [6, 26, 48, 70]
  ];

  // ISO/IEC 18004 EC Level M tables for Versions 1..15:
  // [version, dataCodewords, ecPerBlock, g1Blocks, g1DataCw, g2Blocks, g2DataCw]
  const VERSION_M_SPECS = [
    [1, 16, 10, 1, 16, 0, 0],
    [2, 28, 16, 1, 28, 0, 0],
    [3, 44, 26, 1, 44, 0, 0],
    [4, 64, 18, 2, 32, 0, 0],
    [5, 86, 24, 2, 43, 0, 0],
    [6, 108, 16, 4, 27, 0, 0],
    [7, 124, 18, 4, 31, 0, 0],
    [8, 154, 22, 2, 38, 2, 39],
    [9, 182, 22, 3, 36, 2, 37],
    [10, 216, 26, 4, 43, 1, 44],
    [11, 254, 30, 1, 50, 4, 51],
    [12, 290, 22, 6, 36, 2, 37],
    [13, 334, 22, 8, 37, 1, 38],
    [14, 365, 24, 4, 40, 5, 41],
    [15, 415, 24, 5, 41, 5, 42]
  ];

  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGaloisField() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) {
      GF_EXP[i] = GF_EXP[i - 255];
    }
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(ecCount) {
    let poly = [1];
    for (let i = 0; i < ecCount; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(dataBytes, ecCount) {
    const gen = rsGeneratorPoly(ecCount);
    const res = new Array(ecCount).fill(0);
    for (let i = 0; i < dataBytes.length; i++) {
      const factor = dataBytes[i] ^ res[0];
      res.shift();
      res.push(0);
      for (let j = 0; j < ecCount; j++) {
        res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
    return res;
  }

  function utf8Bytes(str) {
    if (typeof TextEncoder !== "undefined") {
      return Array.from(new TextEncoder().encode(String(str)));
    }
    const encoded = unescape(encodeURIComponent(String(str)));
    const out = [];
    for (let i = 0; i < encoded.length; i++) out.push(encoded.charCodeAt(i));
    return out;
  }

  function pushBits(bits, val, count) {
    for (let i = count - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  }

  function bchFormatBits(ecLevelBits, maskPattern) {
    const data = (ecLevelBits << 3) | maskPattern;
    let rem = data << 10;
    const gen = 0x537;
    for (let i = 14; i >= 10; i--) {
      if ((rem >>> i) & 1) {
        rem ^= gen << (i - 10);
      }
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function bchVersionBits(version) {
    let rem = version << 12;
    const gen = 0x1f25;
    for (let i = 17; i >= 12; i--) {
      if ((rem >>> i) & 1) {
        rem ^= gen << (i - 12);
      }
    }
    return (version << 12) | rem;
  }

  function buildFunctionMatrix(version) {
    const size = 17 + version * 4;
    const modules = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    function setFunc(r, c, val) {
      if (r < 0 || c < 0 || r >= size || c >= size) return;
      modules[r][c] = val ? 1 : 0;
      isFunc[r][c] = 1;
    }

    function placeFinder(top, left) {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = top + dr;
          const c = left + dc;
          if (r < 0 || c < 0 || r >= size || c >= size) continue;
          const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const dark =
            inBox &&
            (dr === 0 ||
              dr === 6 ||
              dc === 0 ||
              dc === 6 ||
              (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setFunc(r, c, dark ? 1 : 0);
        }
      }
    }

    placeFinder(0, 0);
    placeFinder(0, size - 7);
    placeFinder(size - 7, 0);

    const centers = ALIGNMENT_CENTERS[version - 1] || [];
    for (let i = 0; i < centers.length; i++) {
      for (let j = 0; j < centers.length; j++) {
        if ((i === 0 && j === 0) || (i === 0 && j === centers.length - 1) || (i === centers.length - 1 && j === 0)) {
          continue;
        }
        const cr = centers[i];
        const cc = centers[j];
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            setFunc(cr + dr, cc + dc, dark ? 1 : 0);
          }
        }
      }
    }

    for (let i = 8; i < size - 8; i++) {
      const dark = i % 2 === 0 ? 1 : 0;
      if (!isFunc[6][i]) setFunc(6, i, dark);
      if (!isFunc[i][6]) setFunc(i, 6, dark);
    }

    // Dark module & reserve format info areas
    setFunc(size - 8, 8, 1);
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        if (!isFunc[8][i]) setFunc(8, i, 0);
        if (!isFunc[i][8]) setFunc(i, 8, 0);
      }
    }
    for (let i = size - 8; i < size; i++) {
      if (!isFunc[8][i]) setFunc(8, i, 0);
    }
    for (let i = size - 7; i < size; i++) {
      if (!isFunc[i][8]) setFunc(i, 8, 0);
    }

    // Reserve version info areas for v >= 7
    if (version >= 7) {
      const vBits = bchVersionBits(version);
      for (let i = 0; i < 18; i++) {
        const bit = (vBits >>> i) & 1;
        const a = Math.floor(i / 3);
        const b = size - 11 + (i % 3);
        setFunc(a, b, bit);
        setFunc(b, a, bit);
      }
    }

    return { size, modules, isFunc };
  }

  function applyFormatBits(modules, size, maskPattern) {
    // EC Level M indicator is 00 (binary 0)
    const fmt = bchFormatBits(0, maskPattern);
    for (let i = 0; i <= 5; i++) modules[8][i] = (fmt >>> (14 - i)) & 1;
    modules[8][7] = (fmt >>> 8) & 1;
    modules[8][8] = (fmt >>> 7) & 1;
    modules[7][8] = (fmt >>> 6) & 1;
    for (let i = 9; i < 15; i++) modules[14 - i][8] = (fmt >>> (14 - i)) & 1;

    for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = (fmt >>> i) & 1;
    for (let i = 8; i < 15; i++) modules[size - 15 + i][8] = (fmt >>> i) & 1;
    modules[size - 8][8] = 1;
  }

  function maskCondition(mask, r, c) {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2 + (r * c) % 3) === 0;
      case 6: return (((r * c) % 2 + (r * c) % 3) % 2) === 0;
      case 7: return (((r + c) % 2 + (r * c) % 3) % 2) === 0;
      default: return false;
    }
  }

  function penaltyScore(modules, size) {
    let penalty = 0;
    // Rule 1: adjacent runs >= 5
    for (let r = 0; r < size; r++) {
      let runLen = 1;
      for (let c = 1; c < size; c++) {
        if (modules[r][c] === modules[r][c - 1]) {
          runLen++;
        } else {
          if (runLen >= 5) penalty += 3 + (runLen - 5);
          runLen = 1;
        }
      }
      if (runLen >= 5) penalty += 3 + (runLen - 5);
    }
    for (let c = 0; c < size; c++) {
      let runLen = 1;
      for (let r = 1; r < size; r++) {
        if (modules[r][c] === modules[r - 1][c]) {
          runLen++;
        } else {
          if (runLen >= 5) penalty += 3 + (runLen - 5);
          runLen = 1;
        }
      }
      if (runLen >= 5) penalty += 3 + (runLen - 5);
    }
    // Rule 2: 2x2 blocks
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = modules[r][c];
        if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
          penalty += 3;
        }
      }
    }
    // Rule 3: finder-like 1:1:3:1:1 patterns
    function checkFinderRun(line) {
      const len = line.length;
      for (let i = 0; i <= len - 11; i++) {
        if (
          line[i] === 1 && line[i + 1] === 0 && line[i + 2] === 1 && line[i + 3] === 1 && line[i + 4] === 1 &&
          line[i + 5] === 0 && line[i + 6] === 1 && line[i + 7] === 0 && line[i + 8] === 0 && line[i + 9] === 0 && line[i + 10] === 0
        ) penalty += 40;
        if (
          line[i] === 0 && line[i + 1] === 0 && line[i + 2] === 0 && line[i + 3] === 0 && line[i + 4] === 1 &&
          line[i + 5] === 0 && line[i + 6] === 1 && line[i + 7] === 1 && line[i + 8] === 1 && line[i + 9] === 0 && line[i + 10] === 1
        ) penalty += 40;
      }
    }
    for (let r = 0; r < size; r++) checkFinderRun(modules[r]);
    for (let c = 0; c < size; c++) {
      const col = new Uint8Array(size);
      for (let r = 0; r < size; r++) col[r] = modules[r][c];
      checkFinderRun(col);
    }
    // Rule 4: dark ratio balance
    let dark = 0;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) dark += modules[r][c];
    }
    const pct = (dark * 100) / (size * size);
    const prev5 = Math.floor(pct / 5) * 5;
    const next5 = Math.ceil(pct / 5) * 5;
    penalty += Math.min(Math.abs(prev5 - 50) / 5, Math.abs(next5 - 50) / 5) * 10;
    return penalty;
  }

  function encodeMatrix(text) {
    const raw = utf8Bytes(text);
    let spec = null;
    for (let i = 0; i < VERSION_M_SPECS.length; i++) {
      const s = VERSION_M_SPECS[i];
      const countBits = s[0] <= 9 ? 8 : 16;
      const overheadBits = 4 + countBits;
      const neededBytes = Math.ceil((overheadBits + raw.length * 8) / 8);
      if (neededBytes <= s[1]) {
        spec = s;
        break;
      }
    }
    if (!spec) {
      throw new Error("QR payload exceeds Version 15 capacity");
    }

    const [version, dataCapCw, ecPerBlock, g1Count, g1DataCw, g2Count, g2DataCw] = spec;
    const countBits = version <= 9 ? 8 : 16;
    const bits = [];
    pushBits(bits, 0b0100, 4);
    pushBits(bits, raw.length, countBits);
    for (let i = 0; i < raw.length; i++) pushBits(bits, raw[i], 8);

    const totalBitsCap = dataCapCw * 8;
    const termLen = Math.min(4, totalBitsCap - bits.length);
    for (let i = 0; i < termLen; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    const padBytes = [0xec, 0x11];
    let pIdx = 0;
    while (bits.length < totalBitsCap) {
      pushBits(bits, padBytes[pIdx % 2], 8);
      pIdx++;
    }

    const dataBytes = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      dataBytes.push(b);
    }

    const blocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (let b = 0; b < g1Count; b++) {
      const slice = dataBytes.slice(offset, offset + g1DataCw);
      offset += g1DataCw;
      blocks.push(slice);
      ecBlocks.push(rsRemainder(slice, ecPerBlock));
    }
    for (let b = 0; b < g2Count; b++) {
      const slice = dataBytes.slice(offset, offset + g2DataCw);
      offset += g2DataCw;
      blocks.push(slice);
      ecBlocks.push(rsRemainder(slice, ecPerBlock));
    }

    const interleaved = [];
    const maxDataCw = Math.max(g1DataCw, g2DataCw);
    for (let i = 0; i < maxDataCw; i++) {
      for (let b = 0; b < blocks.length; b++) {
        if (i < blocks[b].length) interleaved.push(blocks[b][i]);
      }
    }
    for (let i = 0; i < ecPerBlock; i++) {
      for (let b = 0; b < ecBlocks.length; b++) {
        interleaved.push(ecBlocks[b][i]);
      }
    }

    const codeBits = [];
    for (let i = 0; i < interleaved.length; i++) pushBits(codeBits, interleaved[i], 8);

    const { size, modules, isFunc } = buildFunctionMatrix(version);
    const dataModules = Array.from({ length: size }, () => new Uint8Array(size));
    let bitIdx = 0;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < size; step++) {
        const r = upward ? size - 1 - step : step;
        for (let lr = 0; lr < 2; lr++) {
          const c = right - lr;
          if (!isFunc[r][c]) {
            dataModules[r][c] = bitIdx < codeBits.length ? codeBits[bitIdx] : 0;
            bitIdx++;
          }
        }
      }
      upward = !upward;
    }

    let bestMask = 0;
    let bestScore = Infinity;
    let bestGrid = null;

    for (let mask = 0; mask < 8; mask++) {
      const trial = modules.map((row) => new Uint8Array(row));
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (!isFunc[r][c]) {
            const bit = dataModules[r][c];
            trial[r][c] = maskCondition(mask, r, c) ? bit ^ 1 : bit;
          }
        }
      }
      applyFormatBits(trial, size, mask);
      const score = penaltyScore(trial, size);
      if (score < bestScore) {
        bestScore = score;
        bestMask = mask;
        bestGrid = trial;
      }
    }

    return { version, size, mask: bestMask, modules: bestGrid };
  }

  function toDataUrl(text, targetPx) {
    const px = Number(targetPx) > 0 ? Number(targetPx) : 240;
    const { size, modules } = encodeMatrix(text);
    const quiet = 4;
    const totalModules = size + quiet * 2;

    if (typeof document === "undefined") {
      return "";
    }
    const scale = Math.max(2, Math.floor(px / totalModules));
    const canvasSize = totalModules * scale;
    const canvas = document.createElement("canvas");
    canvas.width = canvasSize;
    canvas.height = canvasSize;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvasSize, canvasSize);
    ctx.fillStyle = "#0b1528";
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (modules[r][c]) {
          ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
        }
      }
    }
    return canvas.toDataURL("image/png");
  }

  global.BusTrackerLocalQr = {
    encodeMatrix,
    toDataUrl,
    _internal: { buildFunctionMatrix, VERSION_M_SPECS }
  };
})(typeof window !== "undefined" ? window : globalThis);
