// Node test: node tests/core.test.mjs <stripped 512K base> <carts dir> <out dir>
import fs from 'node:fs';
import path from 'node:path';
import * as C from '../js/core.js';

const [base, cartsDir, outDir] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const assert = (c, m) => { if (!c) { console.error('FAIL:', m); process.exit(1); } console.log('ok  ', m); };

const logical = new Uint8Array(8 * C.MB).fill(0xFF);
logical.set(fs.readFileSync(base));
for (const mask of [0, 0x06, 0x03, 0x40]) {
  const raw = C.swapBits(logical.slice(), mask);
  const det = C.detectSwap(raw);
  assert(det.best.mask === mask, `swap detected as ${C.swapLabel(det.best.mask)} (expected ${C.swapLabel(mask)})`);
}
const mask = 0x06;
const raw = C.swapBits(logical.slice(), mask);
const menu = C.readMenu(C.swapBits(raw.slice(0, C.MENU_END), mask));
assert(menu && menu.count === 400 && menu.remap, `menu list read: ${menu.count} entries, first "${menu.games[0].name}"`);
assert(C.resetCodeForm(logical) === 'emu', 'reset code form: emu');

const files = fs.readdirSync(cartsDir).filter((f) => f.endsWith('.nes')).sort();
const games = files.map((f) => ({ name: C.titleFromFile(f), nes: C.parseNes(new Uint8Array(fs.readFileSync(path.join(cartsDir, f))), f) }));
games.push({ name: 'dup of first', nes: games[0].nes });
const r = C.build({ raw, swapMask: mask, games, chipSize: 8 * C.MB });
console.log(`built: ${r.plan.games.length} games, used ${C.fmtSize(r.plan.used)}, changed in first 512K: ${r.changed} bytes`);
assert(r.changed > 0 && r.changed < 0x8000, 'only the menu table changed in the first 512K');
// outside the menu tables the raw bytes are identical
const t0 = 0x78000, t1 = 0x7E000;
let outside = 0;
for (let i = 0; i < C.MENU_END; i++) if ((i < t0 || i >= t1) && i < 0x7F000 && r.image[i] !== raw[i]) outside++;
assert(outside === 0, 'no changes outside the English menu block');
const back = C.readMenu(C.swapBits(r.image.slice(0, C.MENU_END), mask));
assert(back.count === games.length && !back.remap, 'rebuilt list readable');
back.games.forEach((g, i) => {
  const pg = r.plan.games[i];
  if (g.prgAt !== pg.prgAt || g.chrAt !== pg.chrAt || g.name !== pg.name) { console.error(g, pg); process.exit(1); }
});
console.log('ok   decoded windows match the placement');
assert(C.titleFromFile('Legend_of_Zelda,_The_(U)_(PRG1)_[!].nes') === 'The Legend of Zelda', 'title cleaning');
assert(C.cleanName('Dr. Mario (x)', 5) === 'DR. MARIO X', 'name cleaning');

fs.writeFileSync(path.join(outDir, 'out_unit.bin'), r.image);
fs.writeFileSync(path.join(outDir, 'out_emu.bin'), r.logical);
const csv = ['game,name,file,mapper,prg_addr,prg_kb,chr_addr,chr_kb,mirroring,chr_ram'];
r.plan.games.forEach((g, i) => csv.push([i + 1, g.name, g.nes.fileName, g.nes.mapper, C.hex6(g.prgAt), g.prgBlock.size / 1024,
  g.chrBlock ? C.hex6(g.chrAt) : '', g.chrBlock ? g.chrBlock.size / 1024 : 0, g.nes.mirror, g.chrBlock ? 0 : 1].join(',')));
fs.writeFileSync(path.join(outDir, 'out_emu_games.csv'), csv.join('\n') + '\n');
console.log('all tests passed');
