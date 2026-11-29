/**
 * Dependency-free byte-mode QR encoder (ISO/IEC 18004): level M, versions 1..6
 * only — v7+ adds version-info blocks and a handoff URL fits in v6.
 */

const MAX_VERSION = 6;

/** Data codewords at level M, indexed by version (1-based). */
const DATA_CODEWORDS_M = [0, 16, 28, 44, 64, 86, 108];

/** EC codewords per block and block counts at level M, by version. */
const EC_BLOCKS_M = [
  { ecPerBlock: 0, blocks: 0 },
  { ecPerBlock: 10, blocks: 1 },
  { ecPerBlock: 16, blocks: 1 },
  { ecPerBlock: 26, blocks: 1 },
  { ecPerBlock: 18, blocks: 2 },
  { ecPerBlock: 24, blocks: 2 },
  { ecPerBlock: 16, blocks: 4 },
];

/** Alignment-pattern centres by version. */
const ALIGNMENT_CENTRES: number[][] = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34]];

/* ---- GF(256), QR primitive polynomial 0x11D ---- */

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
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!;
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a]! + LOG[b]!]!;
}

export function generatorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let d = 0; d < degree; d++) {
    // Descending degree: ecCodewords relies on gen[0] === 1; ascending gives a wrong remainder.
    const next = new Uint8Array(poly.length + 1);
    for (let i = 0; i < poly.length; i++) {
      next[i] = next[i]! ^ poly[i]!;
      next[i + 1] = next[i + 1]! ^ gfMul(poly[i]!, EXP[d]!);
    }
    poly = next;
  }
  return poly;
}

export function ecCodewords(data: Uint8Array, count: number): Uint8Array {
  const gen = generatorPoly(count);
  const rem = new Uint8Array(data.length + count);
  rem.set(data);
  for (let i = 0; i < data.length; i++) {
    const factor = rem[i]!;
    if (factor === 0) continue;
    for (let j = 0; j < gen.length; j++) rem[i + j] = rem[i + j]! ^ gfMul(gen[j]!, factor);
  }
  return rem.slice(data.length);
}

/** Smallest version whose level-M capacity holds `byteLength`. */
export function pickVersion(byteLength: number): number {
  for (let v = 1; v <= MAX_VERSION; v++) {
    if (Math.ceil((4 + 8 + byteLength * 8) / 8) <= DATA_CODEWORDS_M[v]!) return v;
  }
  throw new Error(`payload of ${byteLength} bytes exceeds version ${MAX_VERSION} at level M`);
}

type Grid = { size: number; mod: Int8Array; fixed: Uint8Array };

const sizeOf = (version: number) => version * 4 + 17;

function set(g: Grid, x: number, y: number, dark: boolean, fixed = true): void {
  g.mod[y * g.size + x] = dark ? 1 : 0;
  if (fixed) g.fixed[y * g.size + x] = 1;
}

function placeFinders(g: Grid): void {
  for (const [ox, oy] of [[0, 0], [g.size - 7, 0], [0, g.size - 7]] as const) {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const x = ox + dx;
        const y = oy + dy;
        if (x < 0 || y < 0 || x >= g.size || y >= g.size) continue;
        const inRing = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6;
        const dark =
          inRing &&
          (dx === 0 || dx === 6 || dy === 0 || dy === 6 ||
            (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
        set(g, x, y, dark);
      }
    }
  }
}

function placeTiming(g: Grid): void {
  for (let i = 8; i < g.size - 8; i++) {
    set(g, i, 6, i % 2 === 0);
    set(g, 6, i, i % 2 === 0);
  }
}

function placeAlignment(g: Grid, version: number): void {
  const centres = ALIGNMENT_CENTRES[version]!;
  for (const cy of centres) {
    for (const cx of centres) {
      const nearFinder =
        (cx <= 8 && cy <= 8) || (cx <= 8 && cy >= g.size - 9) || (cx >= g.size - 9 && cy <= 8);
      if (nearFinder) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          set(g, cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }
}

/** BCH(15,5) format information for level M (bits 00) and a mask. */
export function formatBits(mask: number): number {
  const data = (0b00 << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return (((data << 10) | rem) ^ 0x5412) & 0x7fff;
}

function placeFormat(g: Grid, mask: number): void {
  const bits = formatBits(mask);
  for (let i = 0; i < 15; i++) {
    const dark = ((bits >>> i) & 1) === 1;
    if (i < 6) set(g, 8, i, dark);
    else if (i === 6) set(g, 8, 7, dark);
    else if (i === 7) set(g, 8, 8, dark);
    else if (i === 8) set(g, 7, 8, dark);
    else set(g, 14 - i, 8, dark);
    if (i < 8) set(g, g.size - 1 - i, 8, dark);
    else set(g, 8, g.size - 15 + i, dark);
  }
  set(g, 8, g.size - 8, true); // always dark
}

function placeData(g: Grid, bits: number[]): void {
  let i = 0;
  let upward = true;
  for (let right = g.size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < g.size; step++) {
      const y = upward ? g.size - 1 - step : step;
      for (const x of [right, right - 1]) {
        if (g.fixed[y * g.size + x]) continue;
        set(g, x, y, i < bits.length && bits[i] === 1, false);
        i++;
      }
    }
    upward = !upward;
  }
}

function maskAt(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

function penalty(g: Grid): number {
  const n = g.size;
  const at = (x: number, y: number) => g.mod[y * n + x] === 1;
  let score = 0;
  for (let a = 0; a < n; a++) {
    for (const horizontal of [true, false]) {
      let run = 1;
      for (let i = 1; i < n; i++) {
        const cur = horizontal ? at(i, a) : at(a, i);
        const prev = horizontal ? at(i - 1, a) : at(a, i - 1);
        if (cur === prev) run++;
        else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
      if (run >= 5) score += run - 2;
    }
  }
  for (let y = 0; y < n - 1; y++) {
    for (let x = 0; x < n - 1; x++) {
      const a = at(x, y);
      if (a === at(x + 1, y) && a === at(x, y + 1) && a === at(x + 1, y + 1)) score += 3;
    }
  }
  const pat = [true, false, true, true, true, false, true, false, false, false, false];
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      for (const horizontal of [true, false]) {
        let hit = true;
        for (let k = 0; k < pat.length; k++) {
          const xx = horizontal ? x + k : x;
          const yy = horizontal ? y : y + k;
          if (xx >= n || yy >= n || at(xx, yy) !== pat[k]) {
            hit = false;
            break;
          }
        }
        if (hit) score += 40;
      }
    }
  }
  let dark = 0;
  for (let i = 0; i < n * n; i++) if (g.mod[i] === 1) dark++;
  score += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
  return score;
}

/** `text` as a QR matrix; `true` is a dark module, row-major, no quiet zone. */
export function qrMatrix(text: string): { size: number; version: number; dark: boolean[] } {
  const bytes = new TextEncoder().encode(text);
  const version = pickVersion(bytes.length);
  const capacity = DATA_CODEWORDS_M[version]!;

  const bitList: number[] = [];
  const put = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bitList.push((value >>> i) & 1);
  };
  put(0b0100, 4); // byte mode
  put(bytes.length, 8); // versions 1..9 use an 8-bit length in byte mode
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, capacity * 8 - bitList.length)); // terminator
  while (bitList.length % 8 !== 0) bitList.push(0);

  const data = new Uint8Array(capacity);
  const written = bitList.length / 8;
  for (let i = 0; i < written; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bitList[i * 8 + b]!;
    data[i] = byte;
  }
  for (let i = written, alt = 0; i < capacity; i++, alt++) data[i] = alt % 2 === 0 ? 0xec : 0x11;

  const layout = EC_BLOCKS_M[version]!;
  const perBlock = capacity / layout.blocks;
  const blocks: Uint8Array[] = [];
  const ecs: Uint8Array[] = [];
  for (let b = 0; b < layout.blocks; b++) {
    const block = data.slice(b * perBlock, (b + 1) * perBlock);
    blocks.push(block);
    ecs.push(ecCodewords(block, layout.ecPerBlock));
  }

  const interleaved: number[] = [];
  for (let i = 0; i < perBlock; i++) for (const b of blocks) interleaved.push(b[i]!);
  for (let i = 0; i < layout.ecPerBlock; i++) for (const e of ecs) interleaved.push(e[i]!);

  const bits: number[] = [];
  for (const byte of interleaved) for (let i = 7; i >= 0; i--) bits.push((byte >>> i) & 1);

  let best: Grid | null = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const size = sizeOf(version);
    const g: Grid = { size, mod: new Int8Array(size * size), fixed: new Uint8Array(size * size) };
    placeFinders(g);
    placeTiming(g);
    placeAlignment(g, version);
    placeFormat(g, mask); // reserved before data, so data never lands on it
    placeData(g, bits);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (g.fixed[y * size + x]) continue;
        if (maskAt(mask, x, y)) g.mod[y * size + x] = g.mod[y * size + x]! ^ 1;
      }
    }
    const score = penalty(g);
    if (score < bestScore) {
      bestScore = score;
      best = g;
    }
  }

  const g = best!;
  return { size: g.size, version, dark: Array.from(g.mod, (m) => m === 1) };
}

/** The matrix as a standalone SVG. `quiet` is in modules; the standard asks 4. */
export function qrSvg(text: string, opts: { quiet?: number; dark?: string } = {}): string {
  const quiet = opts.quiet ?? 4;
  const dark = opts.dark ?? "#221F1A";
  const { size, dark: mods } = qrMatrix(text);
  const total = size + quiet * 2;
  let path = "";
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (mods[y * size + x]) path += `M${x + quiet} ${y + quiet}h1v1h-1z`;
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" ` +
    `shape-rendering="crispEdges" role="img" aria-label="QR code">` +
    `<rect width="${total}" height="${total}" fill="#fff"/>` +
    `<path d="${path}" fill="${dark}"/></svg>`
  );
}
