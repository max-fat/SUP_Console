// Node test for the SUP 500-in-1 menu: node tests/sup500.test.mjs <500-in-1 dump> <carts dir> <out dir>
import fs from 'node:fs';
import path from 'node:path';
import * as C from '../js/core.js';

const [dumpFile, cartsDir, outDir] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const assert = (c, m) => { if (!c) { console.error('FAIL:', m); process.exit(1); } console.log('ok  ', m); };

const n = C.normalizeDump(new Uint8Array(fs.readFileSync(dumpFile)));
const det = C.detectSwap(n.data);
const menu = det.best.menu;
assert(menu && menu.model.id === 'sup500', `model detected: ${menu ? menu.model.label : 'none'}, swap ${C.swapLabel(det.best.mask)}`);
assert(menu.count > 0 && menu.patches.every((p) => p !== 'unknown'), `menu: ${menu.count} items, first "${menu.games[0].name}"`);

const files = fs.readdirSync(cartsDir).filter((f) => f.endsWith('.nes')).sort();
const games = files.map((f) => ({ name: C.titleFromFile(f), nes: C.parseNes(new Uint8Array(fs.readFileSync(path.join(cartsDir, f))), f) }))
  .filter((g) => !g.nes.problem);
games.push({ name: 'dup of first', nes: games[0].nes });
const r = C.build({ raw: n.data, swapMask: det.best.mask, games, chipSize: n.data.length, model: menu.model });
console.log(`built: ${r.plan.games.length} games, used ${C.fmtSize(r.plan.used)}, changed in first 512K: ${r.changed} bytes`);

// only the menu block (0x78000-0x7FFFF) differs from the dump in the first 512K
const orig = C.swapBits(n.data.subarray(0, C.MENU_END), det.best.mask, new Uint8Array(C.MENU_END));
let outside = 0;
for (let i = 0; i < 0x78000; i++) if (orig[i] !== r.logical[i]) outside++;
assert(outside === 0, 'first 480K identical to the dump');

const back = C.readMenu(r.logical.subarray(0, C.MENU_END));
assert(back.model.id === 'sup500' && back.count === games.length && !back.remap, `read back: ${back.count} items, no remap`);
assert(back.patches.every((p) => p === 'new'), 'all patches applied');
back.games.forEach((g, i) => {
  const pg = r.plan.games[i];
  assert(g.name === pg.name && g.prgAt === pg.prgAt && g.prgSize === pg.prgBlock.size &&
    (pg.chrBlock ? g.chrAt === pg.chrAt && g.chrSize === pg.chrBlock.size : g.chrAt === null), `item ${i + 1} "${g.name}" points to its data`);
});
assert(C.detectSwap(r.image).best.mask === det.best.mask, 'output keeps the dump\'s bit swap');

fs.writeFileSync(path.join(outDir, 'sup500_custom.bin'), r.image);
fs.writeFileSync(path.join(outDir, 'sup500_custom_emu.bin'), r.logical);
console.log('all tests passed');
