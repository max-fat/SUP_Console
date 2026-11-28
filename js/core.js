// SUP Console — core logic (no DOM). Works in the browser and in Node (tests).
//
// Flash layout of the Sup 400-in-1 / 500-in-1 (OneBus VT0x / VT3xx) handhelds:
//   0x000000-0x07FFFF  menu region: boot code, TFT init, menus, test program  (kept as is)
//   0x078000-0x07FFFF  menu block (CPU $8000-$FFFF): names, list entries, launch parameters
//   0x080000-...       game data (PRG / CHR), placed here by this tool
//
// Only the menu's list data (+ a few small code patches) inside the menu region is rewritten.
// Every supported menu version is a "model" (MODELS below) with its own reader / writer / patches.

export const KB = 1024;
export const MB = 1024 * KB;
export const MENU_END = 0x80000;           // first 512 KiB: menu region
export const MAX_GAMES = 500;
export const ROWS = 10;
export const LINE = 21;                    // a list line: number, '.', name
export const FONT = new Set(' !"&\'-./0123456789:@ABCDEFGHIJKLMNOPQRSTUVWXYZ');

const HEADER = 0xCE6B;                     // 16 bytes copied to $0600
const ENTRIES = 0xCE7B;                    // 4 bytes per entry: name ptr (2), launch row, sequence
const ENTRIES_END = 0xD64B;                // 500 entries
const PARAMS = 0xB000;                     // 8 launch bytes per row ($B800 + 8*row for entries 256+)
const NAMES = 0x8000;                      // names, ASCII, $FF-terminated (bank $3C)
const NAMES_END = 0xA000;
export const NAMES_SIZE = NAMES_END - NAMES;

/** CPU address of the English menu block -> file offset */
export const f = (cpu) => 0x70000 + cpu;

const hex = (s) => Uint8Array.from(s.match(/../g).map((b) => parseInt(b, 16)));

// (CPU address, original bytes, new bytes, description)
export const PATCHES = [
  [0xFF89, hex('A2348E0741'), hex('4C7DFB'), 'включение сразу в английское меню (без выбора языка)'],
  [0xA940, hex('A519F011'), hex('4C55A9'), 'без переадресации пунктов ≥ 313 → пункт − 313'],
  [0xA960, hex('A518C90C'), hex('60'), 'без особых параметров запуска для пункта 13'],
  [0xF9D5, hex('AD2703'), hex('4CE4F9'), 'без «горячих клавиш» при старте (запускали фиксированные игры)'],
];

// Reset code ($FFD9..) of this handheld: stored with opcode bits 4<->5 swapped on the real unit.
const RESET_AT = 0x7FFD9;
const RESET_EMU = hex('EAEAA9D08D3441A9DC8D2D41A9818D3741A9058D1C41');
const RESET_UNIT = hex('DADA99D08D344199DC8D2D4199818D374199058D1C41');

// ------------------------------------------------------------------------------------------- bit swaps
/**
 * Data-line swaps of the 16-bit flash: bit j of the even byte <-> bit j of the odd byte of each word
 * (D j <-> D j+8) for every bit j set in `mask`. The operation is its own inverse.
 */
export function swapBits(data, mask, out = data) {
  if (!mask) { if (out !== data) out.set(data); return out; }
  const n = data.length & ~1;
  for (let i = 0; i < n; i += 2) {
    const a = data[i], b = data[i + 1];
    const d = (a ^ b) & mask;
    out[i] = a ^ d; out[i + 1] = b ^ d;
  }
  if (data.length & 1) out[n] = data[n];
  return out;
}

export function swapLabel(mask) {
  if (!mask) return 'нет';
  const bits = [];
  for (let j = 0; j < 8; j++) if (mask & (1 << j)) bits.push(j);
  return bits.map((j) => 'D' + j).join(',') + ' ↔ ' + bits.map((j) => 'D' + (j + 8)).join(',');
}

/** swap masks tried by the detection: none, every single bit, every pair of neighbouring bits */
export const SWAP_CANDIDATES = (() => {
  const c = [0];
  for (let j = 0; j < 7; j++) c.push(3 << j);
  for (let j = 0; j < 8; j++) c.push(1 << j);
  return c;
})();

// ------------------------------------------------------------------------------------------- menu list
const eq = (a, off, b) => { for (let i = 0; i < b.length; i++) if (a[off + i] !== b[i]) return false; return true; };

/** SUP 400-in-1: read the English list of a logical image. Returns null when it is not this menu. */
function readMenu400(img) {
  if (img.length < MENU_END) return null;
  const h = img.subarray(f(HEADER), f(HEADER) + 16);
  const count = h[0] | (h[1] << 8);
  const ent = h[8] | (h[9] << 8);
  if (count < 1 || count > MAX_GAMES || h[2] || h[3] || h[4] !== ROWS || ent < 0x8000 || ent + 4 * count > 0x10000) return null;
  const remap = eq(img, f(0xA940), PATCHES[1][1]);
  const games = [];
  let good = 0, total = 0;
  for (let k = 0; k < count; k++) {
    const src = remap && k >= 313 ? k - 313 : k;
    const e = f(ent) + 4 * src;
    const ptr = img[e] | (img[e + 1] << 8), row = img[e + 2];
    let name = '';
    if (ptr >= 0x8000) {
      for (let a = f(ptr); a < MENU_END && img[a] !== 0xFF && name.length < 32; a++) {
        const ch = String.fromCharCode(img[a]);
        total++; if (FONT.has(ch.toUpperCase())) good++;
        name += img[a] >= 0x20 && img[a] < 0x7F ? ch : '·';
      }
    }
    const table = src >= 256 ? 0xB800 : 0xB000;
    const p = img.slice(f(table) + 8 * row, f(table) + 8 * row + 8);
    games.push({ n: k + 1, sameAs: src !== k ? src + 1 : 0, name, row, params: p, ...windows(p) });
  }
  return { count, remap, games, textScore: total ? good / total : 0, patches: patchState(img, PATCHES) };
}

const patchState = (img, list) => list.map(([cpu, old, neu]) => eq(img, f(cpu), neu) ? 'new' : eq(img, f(cpu), old) ? 'old' : 'unknown');

/** read the game list of a logical (un-swapped) image with every known model. Returns null when none matches. */
export function readMenu(img) {
  if (img.length < MENU_END) return null;
  let best = null;
  for (const model of MODELS) {
    const m = model.read(img);
    if (m && (!best || m.textScore > best.textScore)) best = { ...m, model };
  }
  return best;
}

function scoreImage(img) {
  const m = readMenu(img);
  if (!m) return { score: 0, menu: null };
  const patchOk = m.patches.filter((p) => p !== 'unknown').length;
  return { score: 10 + 100 * m.textScore + 10 * patchOk, menu: m };
}

/** detect the data-bit swap of a raw dump. Works on the menu region only. */
export function detectSwap(raw) {
  const region = raw.subarray(0, MENU_END);
  const tmp = new Uint8Array(MENU_END);
  const results = SWAP_CANDIDATES.map((mask) => ({ mask, ...scoreImage(swapBits(region, mask, tmp)) }));
  let best = results[0];
  for (const r of results) if (r.score > best.score) best = r;   // ties keep the earlier (simpler) candidate
  return { best, results };
}

/** what the dump's reset code looks like (only for the known 400-in-1 variant) */
export function resetCodeForm(img) {
  if (eq(img, RESET_AT, RESET_UNIT)) return 'unit';
  if (eq(img, RESET_AT, RESET_EMU)) return 'emu';
  return 'unknown';
}
export function setResetCodeForm(img, form) {
  img.set(form === 'unit' ? RESET_UNIT : RESET_EMU, RESET_AT);
}

// ------------------------------------------------------------------------------------------- OneBus
const PRG_MASK = [0x3F, 0x1F, 0x0F, 0x07, 0x03, 0x01, 0x00, 0xFF];
const CHR_MASKS = { 0: [0xFF, 0x00], 1: [0x7F, 0x80], 2: [0x3F, 0xC0], 4: [0x1F, 0xE0], 5: [0x0F, 0xF0], 6: [0x07, 0xF8], 3: [0xFF, 0x00], 7: [0xFF, 0x00] };
const CHR_MASK_LIST = { 0: 0xFF, 1: 0x7F, 2: 0x3F, 3: 0x3F, 4: 0x1F, 5: 0x0F, 6: 0x07, 7: 0x07 };
const PRG_MODE = { [16 * KB]: 0x05, [32 * KB]: 0x04, [64 * KB]: 0x03, [128 * KB]: 0x02, [256 * KB]: 0x01, [512 * KB]: 0x00 };
const CHR_MODE = { [8 * KB]: 0x06, [16 * KB]: 0x05, [32 * KB]: 0x04, [64 * KB]: 0x02, [128 * KB]: 0x01, [256 * KB]: 0x00 };

/** what the menu's launch stub writes to the OneBus registers for the 8 launch bytes */
export function stubRegisters(p) {
  const r = {};
  r.mirror = p[6] & 0x80 ? 'H' : 'V';
  r[0x410B] = p[6] & 0x7F;
  if ((p[6] & 0x0F) === 4) [r[0x4107], r[0x4108], r[0x4109], r[0x410A]] = [0, 1, 2, 3].map((k) => (p[3] + k) & 0xFF);
  else { r[0x4107] = r[0x4109] = p[3]; r[0x4108] = r[0x410A] = (p[3] + 1) & 0xFF; }
  r[0x2018] = p[5] & 0xF0;
  r[0x4118] = p[0] ? 0x80 : 0;
  r[0x4100] = ((p[0] << 3) | p[4]) & 0xFF;
  r[0x201A] = p[2];
  return r;
}

/** flash windows (PRG / CHR address + size) selected by 8 launch bytes */
export function windows(p) {
  const w = windowsOf(stubRegisters(p));
  if (w.prgSize === 0x4000 && (p[6] & 0x0F) !== 5) w.mapper = 4;
  return w;
}

/** flash windows selected by a set of OneBus register values */
export function windowsOf(r) {
  const m = PRG_MASK[r[0x410B] & 7];
  const prgAt = ((r[0x410A] & ~m & 0xFF) | ((r[0x4100] >> 4) << 8)) * 0x2000;
  const prgSize = (m + 1) * 0x2000;
  let chrAt = null, chrSize = 0;
  if (!(r[0x4118] & 0x80)) {
    const im = CHR_MASK_LIST[r[0x201A] & 7], mm = 0xFF & ~im;
    chrAt = (((r[0x4100] & 0x0F) << 11) | (((r[0x2018] >> 4) & 7) << 8) | (r[0x201A] & mm)) * 0x400;
    chrSize = (im + 1) * 0x400;
  }
  const mapper = prgSize <= 0x8000 && prgSize >= 0x4000 && (chrSize === 0x2000 || chrAt === null) ? 0 : 4;
  return { prgAt, prgSize, chrAt, chrSize, mirror: r.mirror, mapper };
}

/** flash addresses -> the 8 launch bytes */
export function encode(prgAt, prgSize, chrAt, chrSize, mirror, chrRam) {
  if (!(prgSize in PRG_MODE)) throw new Error(`PRG ${prgSize / KB} КБ не поддерживается`);
  if (prgAt % prgSize) throw new Error('PRG не выровнен');
  const mode = PRG_MODE[prgSize];
  const outerPrg = Math.floor(prgAt / 0x200000);
  const bank = (prgAt % 0x200000) / 0x2000;
  if (outerPrg > 7) throw new Error('PRG за пределами 16 МБ');
  let p0, p2, p5, outerChr;
  if (chrRam) { p0 = 1; p2 = 0x06; p5 = 0; outerChr = 0; }
  else {
    if (!(chrSize in CHR_MODE)) throw new Error(`CHR ${chrSize / KB} КБ не поддерживается`);
    if (chrAt % chrSize) throw new Error('CHR не выровнен');
    const c = chrAt / 0x400;
    outerChr = c >> 11;
    if (outerChr > 7) throw new Error('CHR за пределами 16 МБ');
    const cm = CHR_MODE[chrSize], mm = CHR_MASKS[cm][1];
    p2 = (c & 0xFF & mm) | cm;
    p5 = ((c >> 8) & 7) << 4;
    p0 = 0;
  }
  return Uint8Array.from([p0, 0, p2, bank, (outerPrg << 4) | outerChr, p5, mode | (mirror === 'H' ? 0x80 : 0), 0]);
}

/** decode the launch bytes again and check that the game's banks are where they must be at power-on */
export function checkRoundtrip(p, prgAt, prgSize, chrAt, chrRam, mirror, mapper) {
  const r = stubRegisters(p);
  const m = PRG_MASK[r[0x410B] & 7];
  const bank = (inner) => ((inner & m) | (r[0x410A] & ~m & 0xFF) | ((r[0x4100] >> 4) << 8));
  const c000 = r[0x410B] & 0x40 ? r[0x4109] : 0xFE;
  const prg = [r[0x4107], r[0x4108], c000, 0xFF].map((v) => bank(v) * 0x2000);
  const n = prgSize / 0x2000;
  const banks = n === 2 ? [0, 1, 0, 1] : [0, 1, n - 2, n - 1];
  const eprg = banks.map((b) => prgAt + b * 0x2000);
  let ok = prg.every((v, i) => v === eprg[i]);
  if (!chrRam) {
    const [im, mm] = CHR_MASKS[r[0x201A] & 7];
    const base = ((r[0x4100] & 0x0F) << 11) | (((r[0x2018] >> 4) & 7) << 8);
    const c = [0, 2, 4, 5, 6, 7];
    const inner = [c[0] & 0xFE, c[0] | 1, c[1] & 0xFE, c[1] | 1, c[2], c[3], c[4], c[5]];
    inner.forEach((v, k) => { if ((base | (v & im) | (r[0x201A] & mm)) * 0x400 !== chrAt + k * 0x400) ok = false; });
  } else if (!(r[0x4118] & 0x80)) ok = false;
  if (mapper === 0 && r.mirror !== mirror) ok = false;
  if (!ok) throw new Error('внутренняя ошибка: параметры запуска не совпадают с размещением');
}

// ------------------------------------------------------------------------------------------- NES files
export const MAPPER_NAMES = {
  0: 'NROM', 1: 'MMC1', 2: 'UxROM', 3: 'CNROM', 4: 'MMC3', 5: 'MMC5', 7: 'AxROM', 9: 'MMC2', 10: 'MMC4',
  11: 'Color Dreams', 66: 'GxROM', 69: 'FME-7', 71: 'Camerica', 206: 'Namco 108',
};

/** parse an iNES / NES 2.0 file */
export function parseNes(data, fileName = '?') {
  if (data.length < 16 || data[0] !== 0x4E || data[1] !== 0x45 || data[2] !== 0x53 || data[3] !== 0x1A)
    throw new Error('не iNES файл (нет заголовка "NES␚")');
  const h = data.subarray(0, 16);
  const nes2 = (h[7] & 0x0C) === 0x08;
  let prgN = h[4], chrN = h[5];
  if (nes2) { prgN |= (h[9] & 0x0F) << 8; chrN |= (h[9] & 0xF0) << 4; }
  const mapper = (h[6] >> 4) | (h[7] & 0xF0) | (nes2 ? (h[8] & 0x0F) << 8 : 0);
  const trainer = !!(h[6] & 4);
  let off = 16 + (trainer ? 512 : 0);
  const prg = data.slice(off, off + prgN * 16 * KB); off += prgN * 16 * KB;
  const chr = data.slice(off, off + chrN * 8 * KB);
  if (prg.length !== prgN * 16 * KB) throw new Error('файл короче, чем указано в заголовке (PRG)');
  if (chr.length !== chrN * 8 * KB) throw new Error('файл короче, чем указано в заголовке (CHR)');
  if (!prg.length) throw new Error('нет PRG-ROM');
  const nes = {
    fileName, fileSize: data.length, nes2, mapper, mapperName: MAPPER_NAMES[mapper] || '',
    mirror: h[6] & 1 ? 'V' : 'H', fourScreen: !!(h[6] & 8), battery: !!(h[6] & 2), trainer,
    prg, chr, chrRam: chr.length === 0,
  };
  nes.problem = nesProblem(nes);
  return nes;
}

export function nesProblem(nes) {
  if (nes.mapper !== 0 && nes.mapper !== 4) return `маппер ${nes.mapper} не поддерживается (только 0 NROM и 4 MMC3)`;
  if (nes.prg.length > 512 * KB) return 'PRG больше 512 КБ';
  if (nes.chr.length > 256 * KB) return 'CHR больше 256 КБ';
  return '';
}

/** 'Contra (USA) (Rev 1).nes' -> 'Contra'; 'Legend_of_Zelda,_The_(U)_[!].nes' -> 'The Legend of Zelda' */
export function titleFromFile(fileName) {
  const base = fileName.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '');
  let t = base.replace(/_/g, ' ');
  for (;;) { const u = t.replace(/\s*(\([^()]*\)|\[[^[\]]*\])/g, ' '); if (u === t) break; t = u; }
  t = t.replace(/\s*[([].*$/, '');
  t = t.split(/\s+/).filter(Boolean).join(' ');
  t = t.replace(/[\s-]+(v\d+(\.\d+)*[a-z]?|rev\.?\s*[a-z0-9]+)$/i, '').replace(/^[\s-]+|[\s-]+$/g, '');
  const m = t.match(/^(.*?),\s*(the|a|an)$/i);
  if (m) t = `${m[2]} ${m[1]}`;
  return t || base;
}

export const nameRoom = (n, model = MODEL_400) => model.nameRoom(n);   // n: 1-based game number

/** the name as the menu can show it */
export function cleanName(raw, n, model = MODEL_400) {
  let name = (raw || '').toUpperCase();
  name = [...name].map((c) => (model.font.has(c) ? c : ' ')).join('').split(/\s+/).filter(Boolean).join(' ');
  const room = nameRoom(n, model);
  if (name.length > room) name = name.slice(0, room).trimEnd();
  return name || `GAME ${n}`;
}

export function padPow2(data, lo) {
  let size = lo;
  while (size < data.length) size *= 2;
  if (size === data.length) return data;
  const out = new Uint8Array(size).fill(0xFF);
  if (data.length < lo) {
    if (size % data.length === 0) for (let o = 0; o < size; o += data.length) out.set(data, o);
    else out.set(data);
    return out;
  }
  const need = size - data.length;
  out.set(data); out.set(data.subarray(data.length - need), data.length);   // repeat the end: MMC3 fixed banks stay last
  return out;
}

/** PRG / CHR as stored in the flash */
export function storedParts(nes) {
  return { prg: padPow2(nes.prg, 0x4000), chr: nes.chr.length ? padPow2(nes.chr, 0x2000) : null };
}

// ------------------------------------------------------------------------------------------- building
function fnv(d) {
  let h = 0x811C9DC5;
  for (let i = 0; i < d.length; i += 7) { h ^= d[i]; h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16) + ':' + d.length;
}
const same = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };

/**
 * plan the flash: names, unique PRG/CHR blocks, placement. Does not build the image.
 * games: [{ name, nes }] in menu order.  Returns { games, blocks, used, area, fits, errors, namesBytes }.
 */
export function plan(games, chipSize, model = MODEL_400) {
  const errors = [];
  const area = chipSize - MENU_END;
  if (games.length > model.maxGames) errors.push(`слишком много игр: ${games.length} (максимум ${model.maxGames} для ${model.label})`);
  if (!games.length) errors.push('не выбрано ни одной игры');
  const blocks = [];                         // unique data blocks
  const find = (d) => {
    const key = fnv(d);
    let b = blocks.find((x) => x.key === key && same(x.data, d));
    if (!b) { b = { key, data: d, size: d.length, at: -1, users: [] }; blocks.push(b); }
    return b;
  };
  let namesBytes = 0;
  const out = games.map((g, i) => {
    const name = cleanName(g.name, i + 1, model);
    namesBytes += name.length + 1;
    const { prg, chr } = storedParts(g.nes);
    const pb = find(prg); pb.users.push(`${i + 1} PRG`);
    let cb = null;
    if (chr) { cb = find(chr); cb.users.push(`${i + 1} CHR`); }
    return { name, nes: g.nes, prgBlock: pb, chrBlock: cb };
  });
  if (namesBytes > model.namesSize) errors.push(`названия занимают ${namesBytes} байт, доступно ${model.namesSize} (сократите названия)`);
  // power-of-two blocks, largest first, packed one after another: always aligned, no gaps
  const order = [...blocks].sort((a, b) => b.size - a.size);
  let at = MENU_END;
  for (const b of order) { b.at = at; at += b.size; }
  const used = at - MENU_END;
  const fits = at <= chipSize;
  if (!fits) errors.push(`игры не помещаются: нужно ${fmtSize(used)}, доступно ${fmtSize(area)} (лишние ${fmtSize(used - area)})`);
  if (at > 16 * MB) errors.push('OneBus адресует не больше 16 МБ');
  return { games: out, blocks, used, area, fits, errors, namesBytes, model };
}

/** apply the menu patches (checking the original bytes) */
export function applyPatches(img, list = PATCHES) {
  for (const [cpu, old, neu, why] of list) {
    const o = f(cpu);
    if (eq(img, o, neu)) continue;
    if (!eq(img, o, old)) throw new Error(`код меню по адресу $${cpu.toString(16).toUpperCase()} отличается от известного (${why}) — эта версия прошивки не поддерживается`);
    img.set(neu, o);
  }
}

/** SUP 400-in-1: write header, names, entries and launch table */
export function writeList(img, games) {
  const n = games.length;
  const blob = []; const ptrs = [];
  for (const g of games) {
    ptrs.push(NAMES + blob.length);
    for (const c of g.name) blob.push(c.charCodeAt(0));
    blob.push(0xFF);
  }
  if (blob.length > NAMES_SIZE) throw new Error('названия не помещаются в 8 КБ');
  img.fill(0xFF, f(NAMES), f(NAMES_END));
  img.set(blob, f(NAMES));
  const ent = new Uint8Array(ENTRIES_END - ENTRIES).fill(0xFF);
  const par = new Uint8Array(0x1000).fill(0xFF);
  games.forEach((g, k) => {
    ent.set([ptrs[k] & 0xFF, ptrs[k] >> 8, k & 0xFF, k & 0xFF], 4 * k);
    par.set(g.params, 8 * k);
  });
  img.set(ent, f(ENTRIES));
  img.set(par, f(PARAMS));
  const h = f(HEADER);
  img[h] = n & 0xFF; img[h + 1] = n >> 8; img[h + 2] = 0; img[h + 3] = 0;
  img[h + 4] = ROWS;
  img[h + 8] = ENTRIES & 0xFF; img[h + 9] = ENTRIES >> 8;
  img[h + 14] = n & 0xFF; img[h + 15] = n >> 8;
}

/**
 * build the new flash image.
 *   raw       original dump (as read from the chip)
 *   swapMask  data-bit swap of the dump (0 = none)
 *   games     [{ name, nes }]
 *   chipSize  output size in bytes
 *   resetForm optional 'unit' / 'emu' to rewrite the reset code's opcode form
 * Returns { image (swapped back like the dump, ready to flash), logical (for emulators), plan, changed }.
 */
export function build({ raw, swapMask, games, chipSize, resetForm = null, model = MODEL_400 }) {
  const p = plan(games, chipSize, model);
  if (p.errors.length) throw new Error(p.errors.join('\n'));
  const img = new Uint8Array(chipSize).fill(0xFF);
  swapBits(raw.subarray(0, MENU_END), swapMask, img.subarray(0, MENU_END));
  applyPatches(img, model.patches);
  for (const g of p.games) {
    g.prgAt = g.prgBlock.at;
    g.chrAt = g.chrBlock ? g.chrBlock.at : null;
    const mirror = g.nes.mirror;
    g.params = encode(g.prgAt, g.prgBlock.size, g.chrAt, g.chrBlock ? g.chrBlock.size : 0, mirror, !g.chrBlock);
    checkRoundtrip(g.params, g.prgAt, g.prgBlock.size, g.chrAt, !g.chrBlock, mirror, g.nes.mapper);
    if (model.launchBytes) g.params = model.launchBytes(g.params);
  }
  model.write(img, p.games);
  if (resetForm && model.id === 'sup400') setResetCodeForm(img, resetForm);
  for (const b of p.blocks) img.set(b.data, b.at);
  const logical = img.slice();
  swapBits(img, swapMask);
  let changed = 0;
  for (let i = 0; i < MENU_END; i++) if (img[i] !== raw[i]) changed++;
  return { image: img, logical, plan: p, changed };
}

// ------------------------------------------------------------------------------------------- SUP 500-in-1
// Menu of the "500 IN 1" handheld (same family as RetroFC / Sup 400in1 VT3xx). Menu block bank $3C-$3F = 0x78000:
//   $A000      header: count (2), alt. count (2), layout bytes          (bank $3D, file 0x7A000)
//   $A010      names, ASCII, $00-terminated, the N-th string is item N  (up to $AFFF)
//   $8000      entries, 5 bytes: launch-set index (2), poke address (2), poke value  (500 entries)
//   $E2C5      380 pointers to the launch sets ($C000 + 9*i)
//   $C000      launch sets, 9 bytes: $4100, $2018, $201A, $410B, $4107-$410A, flags (bit 7 CHR-RAM, bit 0 H-mirroring)
// Original quirks patched out: items >= 340 show / start item - 320, item 12 starts via a special path,
// a Chinese list (separate graphics) and a 20-game mode selected by a pin.
const S5 = { HEADER: 0xA000, NAMES: 0xA010, NAMES_END: 0xB000, ENTRIES: 0x8000, ENTRY: 5, SLOTS: 500, PTRS: 0xE2C5, SETS: 0xC000, MAX: 380 };
export const FONT500 = new Set(" &'-.0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
export const PATCHES500 = [
  [0xDF07, hex('A59938E954'), hex('4C24DF'), 'без переадресации названий пунктов ≥ 341 → пункт − 320'],
  [0xE10A, hex('AD6D0438E954'), hex('4C30E1'), 'без переадресации запуска пунктов ≥ 341 → пункт − 320'],
  [0xEA9F, hex('AD6E04'), hex('60'), 'без особого запуска для пункта 12'],
  [0xD9DA, hex('AD7905'), hex('A901EA'), 'всегда английский список (китайский — отдельная графика)'],
  [0xD9E7, hex('AD7905'), hex('A901EA'), 'всегда английский список'],
  [0xDBF8, hex('AD7905'), hex('A901EA'), 'всегда английский список'],
  [0xE9EB, hex('AD7905'), hex('A901EA'), 'курсор выбора языка на ENGLISH'],
  [0xF5D3, hex('A901'), hex('A900'), 'всегда основной список (не режим на 20 игр)'],
];

const regsOf500 = (b) => ({
  0x4100: (b[0] & 0x77) | ((b[8] & 0x80) >> 4), 0x2018: b[1], 0x201A: b[2], 0x410B: b[3],
  0x4107: b[4], 0x4108: b[5], 0x4109: b[6], 0x410A: b[7], 0x4118: b[8] & 0x80, mirror: b[8] & 0x0F ? 'H' : 'V',
});

function readMenu500(img) {
  const h = f(S5.HEADER);
  const count = img[h] | (img[h + 1] << 8);
  if (count < 1 || count > S5.SLOTS) return null;
  for (let i = 0; i < 4; i++) if ((img[f(S5.PTRS) + 2 * i] | (img[f(S5.PTRS) + 2 * i + 1] << 8)) !== S5.SETS + 9 * i) return null;
  const patches = patchState(img, PATCHES500);
  if (patches.filter((x) => x === 'unknown').length > 2) return null;
  const remap = eq(img, f(0xDF07), PATCHES500[0][1]);
  // names
  const names = [];
  let good = 0, total = 0;
  for (let a = f(S5.NAMES); a < f(S5.NAMES_END) && names.length < S5.SLOTS;) {
    let name = '';
    for (; a < f(S5.NAMES_END) && img[a] !== 0 && name.length < 40; a++) {
      const ch = String.fromCharCode(img[a]);
      total++; if (FONT500.has(ch)) good++;
      name += img[a] >= 0x20 && img[a] < 0x7F ? ch : '·';
    }
    a++;
    names.push(name);
  }
  const games = [];
  for (let k = 0; k < count; k++) {
    const src = remap && k >= 340 ? k - 320 : k;
    const e = f(S5.ENTRIES) + S5.ENTRY * src;
    const set = img[e] | (img[e + 1] << 8);
    let params = new Uint8Array(9).fill(0xFF), w = { prgAt: 0, prgSize: 0, chrAt: null, chrSize: 0, mirror: 'V', mapper: 4 };
    if (set < S5.MAX) {
      const ptr = img[f(S5.PTRS) + 2 * set] | (img[f(S5.PTRS) + 2 * set + 1] << 8);
      if (ptr >= 0x8000 && ptr <= 0xFFF7) { params = img.slice(f(ptr), f(ptr) + 9); w = windowsOf(regsOf500(params)); }
    }
    games.push({ n: k + 1, sameAs: src !== k ? src + 1 : 0, name: names[src] ?? '', row: set, params, ...w });
  }
  return { count, remap, games, textScore: total ? good / total : 0, patches };
}

/** 8 launch bytes of the 400-in-1 format -> 9-byte launch set of the 500-in-1 */
function launchBytes500(p) {
  const r = stubRegisters(p);
  return Uint8Array.from([r[0x4100] & 0x77, r[0x2018], r[0x201A], r[0x410B], r[0x4107], r[0x4108], r[0x4109], r[0x410A],
    (r[0x4118] & 0x80) | (r.mirror === 'H' ? 1 : 0)]);
}

function writeList500(img, games) {
  const n = games.length;
  if (n > S5.MAX) throw new Error(`не больше ${S5.MAX} игр`);
  const blob = [];
  for (const g of games) { for (const c of g.name) blob.push(c.charCodeAt(0)); blob.push(0); }
  if (blob.length > S5.NAMES_END - S5.NAMES) throw new Error('названия не помещаются');
  img.fill(0xFF, f(S5.NAMES), f(S5.NAMES_END));
  img.set(blob, f(S5.NAMES));
  const ent = new Uint8Array(S5.ENTRY * S5.SLOTS);           // unused entries: set 0, no poke
  games.forEach((g, k) => ent.set([k & 0xFF, k >> 8, 0, 0, 0], S5.ENTRY * k));
  img.set(ent, f(S5.ENTRIES));
  img.fill(0xFF, f(S5.SETS), f(S5.SETS) + 9 * S5.MAX);
  games.forEach((g, k) => img.set(g.params, f(S5.SETS) + 9 * k));
  img[f(S5.HEADER)] = n & 0xFF; img[f(S5.HEADER) + 1] = n >> 8;
}

// ------------------------------------------------------------------------------------------- models
export const MODEL_400 = {
  id: 'sup400', label: 'SUP 400-in-1', maxGames: MAX_GAMES, namesSize: NAMES_SIZE, font: FONT,
  nameRoom: (n) => LINE - String(n).length - 1, read: readMenu400, write: writeList, patches: PATCHES,
  fontText: 'A–Z 0–9 пробел ! " & \' - . / : @',
};
export const MODEL_500 = {
  id: 'sup500', label: 'SUP 500-in-1', maxGames: S5.MAX, namesSize: S5.NAMES_END - S5.NAMES, font: FONT500,
  nameRoom: (n) => 19 - Math.max(2, String(n).length), read: readMenu500, write: writeList500, patches: PATCHES500, launchBytes: launchBytes500,
  fontText: 'A–Z 0–9 пробел & \' - .',
};
export const MODELS = [MODEL_400, MODEL_500];

export function fmtSize(n) {
  if (n >= MB && n % (MB / 4) === 0) return `${+(n / MB).toFixed(2)} МБ`;
  if (n >= MB) return `${(n / MB).toFixed(2)} МБ`;
  if (n >= KB) return `${+(n / KB).toFixed(n % KB ? 1 : 0)} КБ`;
  return `${n} Б`;
}

export const hex6 = (n) => '0x' + n.toString(16).toUpperCase().padStart(6, '0');

/** strip a 16-byte NES header from a dump saved as .nes (mapper 256) */
/**
 * Programmers (e.g. XGecu T48/T56) often append 256 bytes after the main array (TSOP56 S29GL / TC58FVM7 dumps:
 * 8 MiB + 256 B, 64 MiB + 256 B). That tail is cut off for the analysis and appended unchanged when saving, so the
 * output file has the same size and layout as the dump.
 */
export function normalizeDump(data) {
  let header = null, tail = null;
  if (data.length >= 16 + MENU_END && data[0] === 0x4E && data[1] === 0x45 && data[2] === 0x53 && data[3] === 0x1A) {
    header = data.slice(0, 16); data = data.subarray(16);
  }
  const body = data.length - 256;
  if (body >= MENU_END && (body & (body - 1)) === 0) { tail = data.slice(body); data = data.subarray(0, body); }
  return { data, hadHeader: !!header, header, tail };
}
