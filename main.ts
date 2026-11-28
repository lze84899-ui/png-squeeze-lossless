// png-squeeze: a small lossless PNG re-encoder written for this contest.
// It decodes each 1280x720 RGBA screenshot, picks the cheapest faithful
// representation (palette / grey / grey+alpha / RGB / RGBA, plus a tRNS
// key form when every non-opaque pixel shares one fully transparent
// colour), chooses row filters by screening, and writes the winner with
// zlib level 9. Everything is deterministic: fixed candidate order,
// total-order tie-breaks, no clock, no environment, no randomness.
//
// Input:  /input/<id>/image.png   Output: /output/<id>/image.png
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { constants, deflateSync, inflateSync } from 'node:zlib';

// ---------------------------------------------------------------- CRC32

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32Of(type: Uint8Array, data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < type.length; i++) c = CRC_TABLE[(c ^ type[i]) & 0xff] ^ (c >>> 8);
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunkBytes(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(0, data.length);
  const tb = new Uint8Array(4);
  for (let i = 0; i < 4; i++) tb[i] = type.charCodeAt(i);
  out.set(tb, 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32Of(tb, data));
  return out;
}

// ---------------------------------------------------------------- decode

interface Decoded {
  width: number;
  height: number;
  rgba: Uint8Array;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buf: Uint8Array): Decoded {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (buf[i] !== sig[i]) throw new Error('not a PNG');
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colourType = 0;
  let interlace = 0;
  let plte: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idatParts: Uint8Array[] = [];
  let idatLen = 0;
  while (pos + 8 <= buf.length) {
    const view = new DataView(buf.buffer, buf.byteOffset + pos, 8);
    const len = view.getUint32(0);
    const type = String.fromCharCode(buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      width = dv.getUint32(0);
      height = dv.getUint32(4);
      bitDepth = data[8];
      colourType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') {
      plte = data.slice();
    } else if (type === 'tRNS') {
      trns = data.slice();
    } else if (type === 'IDAT') {
      idatParts.push(data);
      idatLen += data.length;
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  if (bitDepth !== 8) throw new Error('bit depth is not 8');
  if (interlace !== 0) throw new Error('interlaced PNG');
  const channels = colourType === 0 ? 1 : colourType === 2 ? 3 : colourType === 3 ? 1 : colourType === 4 ? 2 : colourType === 6 ? 4 : 0;
  if (channels === 0) throw new Error('unsupported colour type ' + colourType);
  const idat = new Uint8Array(idatLen);
  let at = 0;
  for (const part of idatParts) {
    idat.set(part, at);
    at += part.length;
  }
  const raw = inflateSync(idat);
  const stride = width * channels;
  const samples = new Uint8Array(height * stride);
  // Unfilter each row into samples.
  for (let y = 0; y < height; y++) {
    const src = y * (stride + 1);
    const filter = raw[src];
    const cur = raw.subarray(src + 1, src + 1 + stride);
    const dst = y * stride;
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? samples[dst + x - channels] : 0;
      const up = prev === null ? 0 : prev[x];
      const upLeft = x >= channels && prev !== null ? prev[x - channels] : 0;
      let pred = 0;
      if (filter === 0) pred = 0;
      else if (filter === 1) pred = left;
      else if (filter === 2) pred = up;
      else if (filter === 3) pred = (left + up) >> 1;
      else if (filter === 4) pred = paethPredictor(left, up, upLeft);
      else throw new Error('bad filter ' + filter);
      samples[dst + x] = (cur[x] + pred) & 0xff;
    }
  }
  // Expand samples to RGBA.
  const rgba = new Uint8Array(width * height * 4);
  if (colourType === 6) {
    rgba.set(samples);
  } else if (colourType === 2) {
    for (let i = 0, s = 0, d = 0; i < width * height; i++, s += 3, d += 4) {
      rgba[d] = samples[s];
      rgba[d + 1] = samples[s + 1];
      rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = 255;
    }
  } else if (colourType === 0) {
    for (let i = 0, d = 0; i < width * height; i++, d += 4) {
      const g = samples[i];
      rgba[d] = g;
      rgba[d + 1] = g;
      rgba[d + 2] = g;
      rgba[d + 3] = 255;
    }
  } else if (colourType === 4) {
    for (let i = 0, s = 0, d = 0; i < width * height; i++, s += 2, d += 4) {
      const g = samples[s];
      rgba[d] = g;
      rgba[d + 1] = g;
      rgba[d + 2] = g;
      rgba[d + 3] = samples[s + 1];
    }
  } else {
    // Palette.
    if (plte === null) throw new Error('palette PNG without PLTE');
    for (let i = 0, d = 0; i < width * height; i++, d += 4) {
      const idx = samples[i];
      rgba[d] = plte[idx * 3];
      rgba[d + 1] = plte[idx * 3 + 1];
      rgba[d + 2] = plte[idx * 3 + 2];
      rgba[d + 3] = trns !== null && idx < trns.length ? trns[idx] : 255;
    }
  }
  return { width, height, rgba };
}

// ---------------------------------------------------------------- analyse

interface Colour {
  key: number;
  r: number;
  g: number;
  b: number;
  a: number;
  count: number;
}

function analyse(rgba: Uint8Array): { opaque: boolean; grey: boolean; colours: Colour[] | null } {
  const n = rgba.length >>> 2;
  let opaque = true;
  let grey = true;
  const counts = new Map<number, number>();
  let many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    const r = rgba[d];
    const g = rgba[d + 1];
    const b = rgba[d + 2];
    const a = rgba[d + 3];
    if (a !== 255) opaque = false;
    if (r !== g || r !== b) grey = false;
    if (!many) {
      const key = (((r << 24) | (g << 16) | (b << 8) | a) >>> 0);
      const prev = counts.get(key);
      if (prev === undefined) {
        if (counts.size >= 256) many = true;
        else counts.set(key, 1);
      } else {
        counts.set(key, prev + 1);
      }
    }
  }
  if (many) return { opaque, grey, colours: null };
  const colours: Colour[] = [];
  for (const [key, count] of counts) {
    colours.push({ key, r: (key >>> 24) & 0xff, g: (key >>> 16) & 0xff, b: (key >>> 8) & 0xff, a: key & 0xff, count });
  }
  return { opaque, grey, colours };
}

/** The single fully transparent colour the image may key with tRNS, or null. */
function transparentKey(rgba: Uint8Array, grey: boolean): { greyValue: number; r: number; g: number; b: number } | null {
  let found = false;
  let gv = 0;
  let kr = 0;
  let kg = 0;
  let kb = 0;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    if (grey) {
      if (!found) {
        gv = rgba[d];
        found = true;
      } else if (rgba[d] !== gv) return null;
    } else {
      if (!found) {
        kr = rgba[d];
        kg = rgba[d + 1];
        kb = rgba[d + 2];
        found = true;
      } else if (rgba[d] !== kr || rgba[d + 1] !== kg || rgba[d + 2] !== kb) return null;
    }
  }
  if (!found) return null;
  // No opaque pixel may carry the key colour.
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    if (grey) {
      if (rgba[d] === gv) return null;
    } else if (rgba[d] === kr && rgba[d + 1] === kg && rgba[d + 2] === kb) return null;
  }
  return { greyValue: gv, r: kr, g: kg, b: kb };
}

// ---------------------------------------------------------------- palette

function luminance(c: Colour): number {
  return 299 * c.r + 587 * c.g + 114 * c.b;
}

function mortonCode(r: number, g: number, b: number): number {
  let m = 0;
  for (let i = 0; i < 8; i++) {
    m |= ((r >> i) & 1) << (3 * i);
    m |= ((g >> i) & 1) << (3 * i + 1);
    m |= ((b >> i) & 1) << (3 * i + 2);
  }
  return m >>> 0;
}

type PaletteOrder = 'count' | 'luminance' | 'morton';

function orderPalette(colours: Colour[], order: PaletteOrder): Colour[] {
  return [...colours].sort((x, y) => {
    const tx = x.a === 255 ? 1 : 0;
    const ty = y.a === 255 ? 1 : 0;
    if (tx !== ty) return tx - ty;
    if (tx === 0 && x.a !== y.a) return x.a - y.a;
    if (order === 'luminance') {
      const d = luminance(x) - luminance(y);
      if (d !== 0) return d;
    } else if (order === 'morton') {
      const d = mortonCode(x.r, x.g, x.b) - mortonCode(y.r, y.g, y.b);
      if (d !== 0) return d;
    } else {
      const d = y.count - x.count;
      if (d !== 0) return d;
    }
    return x.key - y.key;
  });
}

function paletteForm(rgba: Uint8Array, colours: Colour[], order: PaletteOrder): { indices: Uint8Array; plte: Uint8Array; trns: Uint8Array | null } {
  const entries = orderPalette(colours, order);
  const index = new Map<number, number>();
  entries.forEach((c, i) => index.set(c.key, i));
  const plte = new Uint8Array(entries.length * 3);
  let lastTransparent = -1;
  entries.forEach((c, i) => {
    plte[i * 3] = c.r;
    plte[i * 3 + 1] = c.g;
    plte[i * 3 + 2] = c.b;
    if (c.a !== 255) lastTransparent = i;
  });
  const trns = lastTransparent < 0 ? null : Uint8Array.from(entries.slice(0, lastTransparent + 1), (c) => c.a);
  const n = rgba.length >>> 2;
  const indices = new Uint8Array(n);
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    const key = (((rgba[d] << 24) | (rgba[d + 1] << 16) | (rgba[d + 2] << 8) | rgba[d + 3]) >>> 0);
    indices[i] = index.get(key) as number;
  }
  return { indices, plte, trns };
}

function channelSamples(rgba: Uint8Array, colourType: number): Uint8Array {
  const n = rgba.length >>> 2;
  if (colourType === 6) return rgba;
  const ch = colourType === 0 ? 1 : colourType === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (colourType === 0) out[s] = rgba[d];
    else if (colourType === 4) {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 3];
    } else {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 1];
      out[s + 2] = rgba[d + 2];
    }
  }
  return out;
}

// ---------------------------------------------------------------- filters

function filterRow(type: number, cur: Uint8Array, prev: Uint8Array | null, bpp: number, out: Uint8Array): void {
  const n = cur.length;
  if (type === 0) {
    out.set(cur);
    return;
  }
  for (let x = 0; x < n; x++) {
    const left = x >= bpp ? cur[x - bpp] : 0;
    const up = prev === null ? 0 : prev[x];
    let pred = 0;
    if (type === 1) pred = left;
    else if (type === 2) pred = up;
    else if (type === 3) pred = (left + up) >> 1;
    else pred = paethPredictor(left, up, x >= bpp && prev !== null ? prev[x - bpp] : 0);
    out[x] = (cur[x] - pred) & 0xff;
  }
}

function signedSum(row: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    sum += v < 128 ? v : 256 - v;
  }
  return sum;
}

function pairsCount(row: Uint8Array, seen: Uint32Array, stamp: number): number {
  let n = 0;
  for (let i = 1; i < row.length; i++) {
    const pair = (row[i - 1] << 8) | row[i];
    if (seen[pair] !== stamp) {
      seen[pair] = stamp;
      n++;
    }
  }
  return n;
}

type FilterChoice = number | 'minsum' | 'pairs' | 'brute';

function filteredData(samples: Uint8Array, width: number, height: number, bpp: number, choice: FilterChoice): Uint8Array {
  const stride = width * bpp;
  const out = new Uint8Array(height * (stride + 1));
  const trials: Uint8Array[] = [];
  for (let t = 0; t < 5; t++) {
    const row = new Uint8Array(stride + 1);
    row[0] = t;
    trials.push(row);
  }
  const seen = new Uint32Array(65536);
  let stamp = 0;
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    if (typeof choice === 'number') {
      out[at] = choice;
      filterRow(choice, cur, prev, bpp, out.subarray(at + 1, at + 1 + stride));
      continue;
    }
    let type = 0;
    let best = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRow(t, cur, prev, bpp, trials[t].subarray(1));
      let cost: number;
      if (choice === 'minsum') cost = signedSum(trials[t].subarray(1));
      else if (choice === 'pairs') cost = pairsCount(trials[t].subarray(1), seen, ++stamp);
      else {
        const before = out.subarray(Math.max(0, at - 32768), at);
        cost = deflateSync(trials[t], before.length === 0 ? { level: 6, memLevel: 9 } : { level: 6, memLevel: 9, dictionary: before }).length;
      }
      if (cost < best) {
        best = cost;
        type = t;
      }
    }
    out.set(trials[type], at);
  }
  return out;
}

// ---------------------------------------------------------------- encode

interface Form {
  colourType: number;
  bpp: number;
  samples: Uint8Array;
  plte: Uint8Array | null;
  trns: Uint8Array | null;
  label: string;
}

function chunkOverhead(form: Form): number {
  // Signature 8 + IHDR 25 + optional PLTE/tRNS + IDAT 12 + IEND 12.
  let n = 8 + 25 + 12 + 12;
  if (form.plte !== null) n += 12 + form.plte.length;
  if (form.trns !== null) n += 12 + form.trns.length;
  return n;
}

const SCREEN_OPTS = { level: 6, memLevel: 8, strategy: constants.Z_DEFAULT_STRATEGY };

function encodeImage(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const { opaque, grey, colours } = analyse(rgba);
  const forms: Form[] = [];
  const seenForms = new Set<string>();
  const pushForm = (f: Form): void => {
    if (seenForms.has(f.label)) return;
    seenForms.add(f.label);
    forms.push(f);
  };
  if (colours !== null) {
    for (const order of ['count', 'luminance', 'morton'] as PaletteOrder[]) {
      const p = paletteForm(rgba, colours, order);
      pushForm({ colourType: 3, bpp: 1, samples: p.indices, plte: p.plte, trns: p.trns, label: 'pal-' + order });
    }
  }
  const key = transparentKey(rgba, grey);
  if (grey) {
    if (opaque) {
      pushForm({ colourType: 0, bpp: 1, samples: channelSamples(rgba, 0), plte: null, trns: null, label: 'ch0' });
    } else if (key !== null) {
      const trns = new Uint8Array(2);
      trns[0] = 0;
      trns[1] = key.greyValue;
      pushForm({ colourType: 0, bpp: 1, samples: channelSamples(rgba, 0), plte: null, trns, label: 'ch0t' });
      pushForm({ colourType: 4, bpp: 2, samples: channelSamples(rgba, 4), plte: null, trns: null, label: 'ch4' });
    } else {
      pushForm({ colourType: 4, bpp: 2, samples: channelSamples(rgba, 4), plte: null, trns: null, label: 'ch4' });
    }
  } else {
    if (opaque) {
      pushForm({ colourType: 2, bpp: 3, samples: channelSamples(rgba, 2), plte: null, trns: null, label: 'ch2' });
    } else if (key !== null) {
      const trns = new Uint8Array(6);
      trns[0] = 0;
      trns[1] = key.r;
      trns[2] = 0;
      trns[3] = key.g;
      trns[4] = 0;
      trns[5] = key.b;
      pushForm({ colourType: 2, bpp: 3, samples: channelSamples(rgba, 2), plte: null, trns, label: 'ch2t' });
      pushForm({ colourType: 6, bpp: 4, samples: rgba, plte: null, trns: null, label: 'ch6' });
    } else {
      pushForm({ colourType: 6, bpp: 4, samples: rgba, plte: null, trns: null, label: 'ch6' });
    }
  }

  // Screen every form with a small set of filter choices at zlib level 6.
  interface Screened {
    form: Form;
    data: Uint8Array;
    total: number;
  }
  const screened: Screened[] = [];
  forms.forEach((form, fi) => {
    const choices: FilterChoice[] = form.colourType === 3 ? [0, 'minsum', 'pairs'] : [0, 1, 2, 3, 4, 'minsum', 'pairs'];
    choices.forEach((choice, ci) => {
      const data = filteredData(form.samples, width, height, form.bpp, choice);
      const total = deflateSync(data, SCREEN_OPTS).length + chunkOverhead(form);
      screened.push({ form, data, total });
    });
  });
  screened.sort((a, b) => a.total - b.total || a.form.colourType - b.form.colourType);

  // Brute-force filter search on the winning form. Both the screened
  // winner and the brute stream go to the final comparison, since the
  // level-6 screening rank can differ from the level-9 rank.
  const winner = screened[0];
  const bruteData = filteredData(winner.form.samples, width, height, winner.form.bpp, 'brute');
  const bruteTotal = deflateSync(bruteData, SCREEN_OPTS).length + chunkOverhead(winner.form);
  const finalists: Screened[] = [winner, { form: winner.form, data: bruteData, total: bruteTotal }];
  // Also carry close runner-up screened streams into the final comparison.
  for (const s of screened) {
    if (finalists.length >= 4) break;
    if (s.total > winner.total * 1.1) break;
    if (finalists.some((f) => f.data === s.data)) continue;
    finalists.push(s);
  }

  // Final compression: try the strongest zlib settings on each finalist
  // stream and keep the smallest complete file.
  let best: { bytes: number; stream: Uint8Array; form: Form } | null = null;
  const finalOpts = [
    { level: 9, memLevel: 9, strategy: constants.Z_DEFAULT_STRATEGY },
    { level: 9, memLevel: 9, strategy: constants.Z_FILTERED },
    { level: 9, memLevel: 8, strategy: constants.Z_DEFAULT_STRATEGY },
  ];
  for (const cand of finalists) {
    for (const opts of finalOpts) {
      const stream = deflateSync(cand.data, opts);
      const bytes = stream.length + chunkOverhead(cand.form);
      if (best === null || bytes < best.bytes) best = { bytes, stream: new Uint8Array(stream), form: cand.form };
    }
  }
  if (best === null) throw new Error('no candidate');
  const form = best.form;

  // Assemble the PNG: signature, IHDR, PLTE, tRNS, one IDAT, IEND.
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width);
  ihdrView.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = form.colourType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const parts: Uint8Array[] = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunkBytes('IHDR', ihdr)];
  if (form.plte !== null) parts.push(chunkBytes('PLTE', form.plte));
  if (form.trns !== null) parts.push(chunkBytes('tRNS', form.trns));
  parts.push(chunkBytes('IDAT', best.stream));
  parts.push(chunkBytes('IEND', new Uint8Array(0)));
  let totalLen = 0;
  for (const p of parts) totalLen += p.length;
  const png = new Uint8Array(totalLen);
  let off = 0;
  for (const p of parts) {
    png.set(p, off);
    off += p.length;
  }
  return png;
}

// ---------------------------------------------------------------- main

const INPUT_DIR = '/input';
const OUTPUT_DIR = '/output';

for (const id of readdirSync(INPUT_DIR).sort()) {
  const decoded = decodePng(new Uint8Array(readFileSync(join(INPUT_DIR, id, 'image.png'))));
  const png = encodeImage(decoded.rgba, decoded.width, decoded.height);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'image.png'), png);
}
