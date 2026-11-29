import * as C from './core.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = {
  dump: null,        // { fileName, raw, hadHeader, detection, swapMask, menu, resetForm }
  nes: [],           // [{ id, nes, name, selected }]
  chipMB: 8,
  chipManual: false,
  lastPlan: null,
};
let nextId = 1;

// ------------------------------------------------------------------------------------------- helpers
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 3200);
}
function msg(el, kind, text) {
  el.innerHTML = text ? `<div class="msg ${kind}">${esc(text)}</div>` : '';
}
function readFile(file) {
  return file.arrayBuffer().then((b) => new Uint8Array(b));
}
const kb = (n) => `${n / 1024} КБ`;
const isPow2 = (n) => n > 0 && (n & (n - 1)) === 0;

function download(data, name) {
  const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function setupDrop(zone, input, onFiles) {
  input.addEventListener('change', () => { if (input.files.length) onFiles([...input.files]); input.value = ''; });
  zone.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); zone.classList.add('drag'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault(); e.stopPropagation();
    zone.classList.remove('drag'); document.body.classList.remove('dragging');
    if (e.dataTransfer.files.length) onFiles([...e.dataTransfer.files]);
  });
}

/** menu model of the loaded dump (SUP 400-in-1 by default) */
const model = () => (state.dump && state.dump.menu ? state.dump.menu.model : C.MODEL_400);

// ------------------------------------------------------------------------------------------- step 1: dump
async function loadDump(file) {
  const dumpMsg = $('dumpMsg');
  try {
    const bytes = await readFile(file);
    const { data, hadHeader, tail } = C.normalizeDump(bytes);
    if (data.length < C.MENU_END) throw new Error(`файл слишком мал (${C.fmtSize(data.length)}): нужен полный дамп, минимум 512 КБ`);
    const raw = data.slice();
    const detection = C.detectSwap(raw);
    state.dump = { fileName: file.name, raw, hadHeader, tail, detection, swapMask: detection.best.mask };
    if (!state.chipManual) {
      let mb = Math.max(1, Math.min(16, raw.length / C.MB));
      if (!isPow2(mb)) mb = 2 ** Math.ceil(Math.log2(mb));
      state.chipMB = Math.min(16, mb);
      $('chipSelect').value = String(state.chipMB);
    }
    analyseDump();
    toast(`Дамп загружен: ${file.name}`);
  } catch (e) {
    state.dump = null;
    msg(dumpMsg, 'err', 'Не удалось прочитать дамп: ' + e.message);
    $('dumpInfo').classList.remove('hidden');
    ['dName', 'dSize', 'dSwap', 'dModel', 'dMenu', 'dReset'].forEach((id) => { $(id).textContent = '—'; });
    $('dName').textContent = file.name;
  }
  render();
}

function analyseDump() {
  const d = state.dump;
  const logical = C.swapBits(d.raw.subarray(0, C.MENU_END), d.swapMask, new Uint8Array(C.MENU_END));
  d.menu = C.readMenu(logical);
  d.resetForm = C.resetCodeForm(logical);
  d.patchError = '';
  if (d.menu && d.menu.patches.includes('unknown')) {
    d.patchError = 'Код меню отличается от известной версии — список прочитан, но сборка новой прошивки для этой версии не поддерживается.';
  }

  $('dumpInfo').classList.remove('hidden');
  $('dumpDrop').classList.add('loaded');
  $('dumpDrop').querySelector('.drop-title').textContent = `Загружен: ${d.fileName} — нажмите или перетащите, чтобы заменить`;
  const notes = [];
  if (d.hadHeader) notes.push('снят NES-заголовок 16 Б');
  if (d.tail) notes.push('служебные 256 Б в конце файла программатора отделены и будут добавлены при сохранении');
  $('dName').textContent = d.fileName + (notes.length ? ` (${notes.join('; ')})` : '');
  const sz = d.raw.length;
  $('dSize').innerHTML = `${esc(C.fmtSize(sz))} <span class="muted">(${sz.toLocaleString('ru-RU')} байт)</span>` +
    (isPow2(sz) ? '' : ' <span class="warn">— размер не степень двойки</span>');

  // swap select
  const sel = $('swapSelect');
  sel.innerHTML = C.SWAP_CANDIDATES.map((m) => {
    const tag = m === d.detection.best.mask && d.detection.best.menu ? ' (определено)' : '';
    return `<option value="${m}" ${m === d.swapMask ? 'selected' : ''}>${esc(m ? C.swapLabel(m) : 'Без свайпа')}${tag}</option>`;
  }).join('');
  const auto = d.swapMask === d.detection.best.mask;
  if (!d.menu) $('dSwap').innerHTML = '<span class="err">не удалось определить</span>';
  else if (!d.swapMask) $('dSwap').innerHTML = `<span class="ok">не требуется</span>${auto ? '' : ' <span class="warn">(вручную)</span>'}`;
  else $('dSwap').innerHTML = `<span class="warn">требуется: ${esc(C.swapLabel(d.swapMask))}</span>${auto ? '' : ' (вручную)'}`;

  $('dModel').innerHTML = d.menu ? `<span class="ok">${esc(d.menu.model.label)}</span> <span class="muted">(определено автоматически)</span>` : '<span class="err">не определена</span>';
  if (d.menu) {
    const uniq = d.menu.games.filter((g) => !g.sameAs).length;
    $('dMenu').innerHTML = `<span class="ok">найдено</span> · ${d.menu.count} пунктов` + (uniq !== d.menu.count ? ` (${uniq} уникальных)` : '') +
      (d.menu.patches.every((p) => p === 'new') ? ' · <span class="muted">уже собрано этим инструментом</span>' : '');
  } else {
    $('dMenu').innerHTML = '<span class="err">список игр не найден</span>';
  }
  const is400 = d.menu && d.menu.model.id === 'sup400';
  $('dReset').innerHTML = !is400 && d.menu ? '<span class="muted">сохраняется как есть</span>' : {
    unit: '<span class="ok">формат консоли</span> <span class="muted">(опкоды 4↔5)</span>',
    emu: '<span class="warn">формат эмулятора</span>',
    unknown: '<span class="muted">неизвестный вариант (сохраняется как есть)</span>',
  }[d.resetForm];

  if (!d.menu) {
    msg($('dumpMsg'), 'err', 'В дампе не найден список игр известного меню (SUP 400-in-1, SUP 500-in-1) ни с одним вариантом свайпа битов. Возможно, это другая модель консоли (например, SUP 800-in-1 пока не поддерживается), неполный или повреждённый дамп, или нестандартная перестановка линий данных.');
  } else if (d.patchError) {
    msg($('dumpMsg'), 'warn', d.patchError);
  } else if (is400 && d.resetForm === 'emu') {
    msg($('dumpMsg'), 'warn', 'Код сброса в дампе в «эмуляторном» виде (без перестановки битов опкодов). Если дамп снят с консоли — всё в порядке; если он подготовлен для эмулятора, отметьте опцию в шаге 3.');
  } else msg($('dumpMsg'), '', '');

  // original games list
  const tb = $('origTable').querySelector('tbody');
  if (d.menu) {
    $('origCount').textContent = d.menu.count;
    tb.innerHTML = d.menu.games.map((g) => {
      const inDump = (a, n) => a !== null && a + n <= d.raw.length;
      const prgIn = inDump(g.prgAt, g.prgSize), chrIn = g.chrAt === null || inDump(g.chrAt, g.chrSize);
      return `<tr>
        <td class="num-c">${g.n}</td>
        <td><b>${esc(g.name)}</b>${g.sameAs ? ` <span class="tag">= #${g.sameAs}</span>` : ''}</td>
        <td><span class="tag m${g.mapper}">${g.mapper} · ${g.mapper ? 'MMC3' : 'NROM'}</span></td>
        <td>${kb(g.prgSize)}</td>
        <td>${g.chrAt === null ? 'CHR-RAM' : kb(g.chrSize)}</td>
        <td>${g.mirror}</td>
        <td class="mono ${prgIn ? '' : 'warn'}">${C.hex6(g.prgAt)}</td>
        <td class="mono ${chrIn ? '' : 'warn'}">${g.chrAt === null ? '—' : C.hex6(g.chrAt)}</td>
      </tr>`;
    }).join('');
  } else {
    $('origCount').textContent = '0';
    tb.innerHTML = '<tr><td colspan="8" class="muted">Список не найден</td></tr>';
  }
}

// ------------------------------------------------------------------------------------------- step 2: nes
async function addNes(files) {
  const errors = [];
  let added = 0, skipped = 0;
  for (const file of files) {
    if (/\.bin$/i.test(file.name) && files.length === 1) { loadDump(file); return; }
    try {
      const data = await readFile(file);
      if (data.length >= 16 + C.MENU_END && data[0] === 0x4E && data[1] === 0x45 && data[2] === 0x53 && data[3] === 0x1A &&
          ((data[6] >> 4) | (data[7] & 0xF0) | ((data[8] & 0x0F) << 8)) === 256) { loadDump(file); continue; }   // full-flash .nes (OneBus)
      const nes = C.parseNes(data, file.name);
      if (state.nes.some((x) => x.nes.fileName === file.name && x.nes.fileSize === nes.fileSize)) { skipped++; continue; }
      state.nes.push({ id: nextId++, nes, name: C.titleFromFile(file.name), selected: !nes.problem });
      added++;
    } catch (e) {
      errors.push(`${file.name}: ${e.message}`);
    }
  }
  msg($('nesMsg'), errors.length ? 'err' : '', errors.length ? 'Не удалось добавить:\n' + errors.join('\n') : '');
  if (added) toast(`Добавлено игр: ${added}` + (skipped ? `, пропущено повторов: ${skipped}` : ''));
  else if (skipped) toast(`Эти файлы уже в списке (${skipped})`);
  render();
}

function selectedGames() {
  return state.nes.filter((x) => x.selected && !x.nes.problem);
}

function renderNes() {
  $('nesBlock').classList.toggle('hidden', !state.nes.length);
  const tb = $('nesTable').querySelector('tbody');
  const sel = selectedGames();
  const posOf = new Map(sel.map((x, i) => [x.id, i + 1]));
  const plan = state.lastPlan;
  const planById = new Map();
  if (plan) sel.forEach((x, i) => planById.set(x.id, plan.games[i]));
  const seen = new Set();

  tb.innerHTML = state.nes.map((x, idx) => {
    const n = x.nes, pos = posOf.get(x.id);
    const bad = !!n.problem;
    const shown = pos ? C.cleanName(x.name, pos, model()) : '';
    const typed = (x.name || '').toUpperCase().split(/\s+/).filter(Boolean).join(' ');
    let note = '';
    if (pos && shown !== typed) note = `в меню: «${shown}»`;
    const stored = C.storedParts(n);
    let mem = (stored.prg.length + (stored.chr ? stored.chr.length : 0));
    let memTxt = C.fmtSize(mem);
    const pg = planById.get(x.id);
    if (pg) {
      const shared = [];
      if (seen.has(pg.prgBlock)) shared.push('PRG'); else seen.add(pg.prgBlock);
      if (pg.chrBlock) { if (seen.has(pg.chrBlock)) shared.push('CHR'); else seen.add(pg.chrBlock); }
      if (shared.length) memTxt += ` <span class="tag" title="Одинаковые данные хранятся один раз">общие ${shared.join('+')}</span>`;
    }
    const flags = [n.battery ? '<span class="tag" title="Сохранения на батарейке не сохраняются после выключения">SRAM</span>' : '',
      n.trainer ? '<span class="tag" title="Трейнер будет отброшен">trainer</span>' : '',
      n.nes2 ? '<span class="tag">NES 2.0</span>' : ''].join('');
    return `<tr class="${bad ? 'bad' : x.selected ? '' : 'off'}" data-id="${x.id}">
      <td class="c-chk"><input type="checkbox" class="row-chk" ${x.selected && !bad ? 'checked' : ''} ${bad ? 'disabled' : ''} title="${bad ? esc(n.problem) : 'Включить в прошивку'}"></td>
      <td class="num-c">${pos || '—'}</td>
      <td>${bad ? `<b>${esc(x.name)}</b>` : `<input class="name-in" value="${esc(x.name)}" maxlength="40" spellcheck="false">`}
        ${note ? `<span class="name-note">${esc(note)}</span>` : ''}</td>
      <td><span class="tag ${n.mapper === 0 ? 'm0' : n.mapper === 4 ? 'm4' : 'mx'}">${n.mapper}${n.mapperName ? ' · ' + esc(n.mapperName) : ''}</span></td>
      <td>${kb(n.prg.length)}</td>
      <td>${n.chrRam ? 'CHR-RAM' : kb(n.chr.length)}</td>
      <td>${n.fourScreen ? '4' : n.mirror}</td>
      <td class="file-c" title="${esc(n.fileName)}">${esc(n.fileName)} <span class="muted">· ${C.fmtSize(n.fileSize)}</span>${flags}</td>
      ${bad ? `<td class="reason">${esc(n.problem)}</td>` : `<td>${memTxt}</td>`}
      <td><div class="row-act">
        <button class="icon-btn up" title="Выше" ${idx === 0 ? 'disabled' : ''}>↑</button>
        <button class="icon-btn down" title="Ниже" ${idx === state.nes.length - 1 ? 'disabled' : ''}>↓</button>
        <button class="icon-btn del" title="Удалить">✕</button>
      </div></td>
    </tr>`;
  }).join('');

  const total = state.nes.length, bad = state.nes.filter((x) => x.nes.problem).length;
  $('nesSummary').textContent = `Файлов: ${total} · отмечено: ${sel.length}` + (bad ? ` · не поддерживается: ${bad}` : '');
  const chkAll = $('chkAll');
  const selectable = state.nes.filter((x) => !x.nes.problem);
  chkAll.checked = selectable.length > 0 && selectable.every((x) => x.selected);
  chkAll.indeterminate = !chkAll.checked && selectable.some((x) => x.selected);
}

// table events (delegated)
$('nesTable').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-id]');
  if (!tr) return;
  const i = state.nes.findIndex((x) => x.id === +tr.dataset.id);
  if (i < 0) return;
  if (e.target.classList.contains('row-chk')) { state.nes[i].selected = e.target.checked; render(); return; }
  if (e.target.classList.contains('up') && i > 0) [state.nes[i - 1], state.nes[i]] = [state.nes[i], state.nes[i - 1]];
  else if (e.target.classList.contains('down') && i < state.nes.length - 1) [state.nes[i + 1], state.nes[i]] = [state.nes[i], state.nes[i + 1]];
  else if (e.target.classList.contains('del')) state.nes.splice(i, 1);
  else return;
  render();
});
$('nesTable').addEventListener('input', (e) => {
  if (!e.target.classList.contains('name-in')) return;
  const tr = e.target.closest('tr[data-id]');
  const x = state.nes.find((y) => y.id === +tr.dataset.id);
  x.name = e.target.value;
  renderCapacity();
});
$('nesTable').addEventListener('change', (e) => {
  if (e.target.classList.contains('name-in')) render();   // refresh notes after editing
});

$('chkAll').addEventListener('change', (e) => { state.nes.forEach((x) => { if (!x.nes.problem) x.selected = e.target.checked; }); render(); });
$('selAll').addEventListener('click', () => { state.nes.forEach((x) => { if (!x.nes.problem) x.selected = true; }); render(); });
$('selNone').addEventListener('click', () => { state.nes.forEach((x) => { x.selected = false; }); render(); });
$('sortAZ').addEventListener('click', () => { state.nes.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })); render(); });
$('clearAll').addEventListener('click', () => {
  if (state.nes.length && confirm('Удалить все NES-файлы из списка?')) { state.nes = []; msg($('nesMsg'), '', ''); render(); }
});

// ------------------------------------------------------------------------------------------- step 3: capacity + save
function currentPlan() {
  const sel = selectedGames();
  return C.plan(sel.map((x) => ({ name: x.name, nes: x.nes })), state.chipMB * C.MB, model());
}

function renderCapacity() {
  const chip = state.chipMB * C.MB;
  const p = currentPlan();
  state.lastPlan = p;
  const used = p.used;
  const menuPct = (C.MENU_END / chip) * 100;
  const fitUsed = Math.min(used, p.area);
  const gamesPct = (fitUsed / chip) * 100;
  const overPct = used > p.area ? Math.min(100, ((used - p.area) / chip) * 100) : 0;
  $('segMenu').style.width = menuPct + '%';
  $('segGames').style.width = (overPct ? gamesPct - Math.min(gamesPct, overPct) : gamesPct) + '%';
  $('segOver').style.width = Math.min(overPct, gamesPct) + '%';
  $('segGames').classList.toggle('full', used <= p.area && used / p.area > 0.9);
  $('bar').classList.toggle('overflow', used > p.area);
  const totalUsed = C.MENU_END + used;
  const pct = Math.round((totalUsed / chip) * 1000) / 10;
  $('barText').innerHTML = used > p.area
    ? `<span class="err">Переполнение: ${C.fmtSize(totalUsed)} из ${C.fmtSize(chip)} (+${C.fmtSize(used - p.area)})</span>`
    : `${C.fmtSize(totalUsed)} из ${C.fmtSize(chip)} · ${pct}%`;
  const md = model();
  $('mGames').innerHTML = `<span class="${p.games.length > md.maxGames ? 'err' : ''}">${p.games.length} / ${md.maxGames}</span>`;
  $('mNames').innerHTML = `<span class="${p.namesBytes > md.namesSize ? 'err' : ''}">${p.namesBytes} / ${md.namesSize} Б</span>`;
  $('mFree').innerHTML = used > p.area ? '<span class="err">0</span>' : C.fmtSize(p.area - used);

  const d = state.dump;
  if (d) {
    $('chipNote').innerHTML = chip !== d.raw.length
      ? `<span class="warn">Отличается от размера дампа (${esc(C.fmtSize(d.raw.length))}) — убедитесь, что микросхема такого объёма.</span>`
      : `как у дампа`;
  } else $('chipNote').textContent = '';

  // build readiness
  const problems = [];
  if (!d) problems.push('Загрузите дамп (шаг 1).');
  else if (!d.menu) problems.push('В дампе не найден список игр — сборка невозможна.');
  else if (d.patchError) problems.push(d.patchError);
  for (const e of p.errors) problems.push(e[0].toUpperCase() + e.slice(1) + '.');
  const ready = problems.length === 0;
  $('saveBtn').disabled = !ready;
  $('saveEmuBtn').disabled = !ready;
  msg($('buildMsg'), ready ? 'ok' : (d ? 'err' : 'warn'), ready
    ? `Готово к сборке: ${p.games.length} игр, ${C.fmtSize(used)} данных игр.` + (d.swapMask ? ` К файлу будет применён свайп ${C.swapLabel(d.swapMask)}.` : '')
    : problems.join('\n'));
  $('resetFixRow').classList.toggle('hidden', !(d && d.menu && d.menu.model.id === 'sup400' && d.resetForm === 'emu'));
  return p;
}

function renderNav() {
  const d = state.dump, sel = selectedGames().length;
  const set = (id, done, active) => { $(id).className = done ? 'done' : active ? 'active' : ''; };
  set('nav1', d && d.menu, !d);
  set('nav2', sel > 0, d && !sel);
  set('nav3', false, d && d.menu && sel > 0);
}

function render() {
  renderCapacity();
  renderNes();
  renderNav();
  $('layoutSpoiler').classList.add('hidden');
}

function doBuild(forEmulator) {
  const d = state.dump;
  const sel = selectedGames();
  try {
    const r = C.build({
      raw: d.raw, swapMask: d.swapMask, chipSize: state.chipMB * C.MB,
      games: sel.map((x) => ({ name: x.name, nes: x.nes })),
      resetForm: $('resetFix').checked && d.resetForm === 'emu' ? 'unit' : null,
      model: model(),
    });
    const base = d.fileName.replace(/\.[^.]*$/, '');
    if (forEmulator) {
      // emulator image: data bits un-swapped, reset code in plain (emulator) form
      const img = r.logical;
      if (C.resetCodeForm(img) === 'unit') C.setResetCodeForm(img, 'emu');
      download(img, `${base}_custom_emu.bin`);
      toast('Сохранена версия для эмулятора');
    } else {
      let out = r.image;
      if (d.tail && out.length === d.raw.length) {          // keep the programmer's file layout (array + 256 B)
        out = new Uint8Array(r.image.length + d.tail.length);
        out.set(r.image); out.set(d.tail, r.image.length);
      }
      download(out, `${base}_custom.bin`);
      toast('Прошивка сохранена');
    }
    msg($('buildMsg'), 'ok', `Собрано: ${r.plan.games.length} игр, ${C.fmtSize(r.plan.used)} данных игр в ${C.fmtSize(state.chipMB * C.MB)}.\n` +
      `В первых 512 КБ изменено ${r.changed.toLocaleString('ru-RU')} байт (только таблица меню и патчи), остальное — байт-в-байт из дампа.` +
      (d.swapMask && !forEmulator ? `\nПрименён свайп битов: ${C.swapLabel(d.swapMask)}.` : ''));
    const tb = $('layoutTable').querySelector('tbody');
    tb.innerHTML = r.plan.games.map((g, i) => `<tr>
      <td class="num-c">${i + 1}</td><td><b>${esc(g.name)}</b></td>
      <td class="mono">${C.hex6(g.prgAt)} · ${kb(g.prgBlock.size)}</td>
      <td class="mono">${g.chrBlock ? `${C.hex6(g.chrAt)} · ${kb(g.chrBlock.size)}` : 'CHR-RAM'}</td>
      <td class="mono">${[...g.params].map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ')}</td></tr>`).join('');
    $('layoutSpoiler').classList.remove('hidden');
  } catch (e) {
    msg($('buildMsg'), 'err', 'Ошибка сборки: ' + e.message);
  }
}

// ------------------------------------------------------------------------------------------- wiring
setupDrop($('dumpDrop'), $('dumpInput'), (files) => loadDump(files[0]));
setupDrop($('nesDrop'), $('nesInput'), addNes);
$('swapSelect').addEventListener('change', (e) => {
  state.dump.swapMask = +e.target.value;
  analyseDump(); render();
});
$('chipSelect').addEventListener('change', (e) => { state.chipMB = +e.target.value; state.chipManual = true; render(); });
$('saveBtn').addEventListener('click', () => doBuild(false));
$('saveEmuBtn').addEventListener('click', () => doBuild(true));

// dropping anywhere on the page: .nes -> games, other -> dump
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; document.body.classList.add('dragging'); });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
  const files = [...e.dataTransfer.files];
  const nes = files.filter((f) => /\.nes$/i.test(f.name));
  const other = files.filter((f) => !/\.nes$/i.test(f.name));
  if (nes.length) addNes(nes);
  if (other.length) loadDump(other[0]);
});

render();
