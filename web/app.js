const $ = i => document.getElementById(i), EV = { KEY: 1, ABS: 2, BTN: 3, WHEEL: 4, SAVE: 5, PAUSE: 6, RESUME: 7, RESET: 8, POWER: 9 };
const say = (t, ok) => { $('msg').textContent = t; $('msg').className = ok ? 'ok' : '' };
const store = { get: () => { try { return JSON.parse(localStorage.systems || '[]') } catch { return [] } }, set: v => { try { localStorage.systems = JSON.stringify(v) } catch {} } };
const gb = n => (n / 2 ** 30).toLocaleString('ru', { maximumFractionDigits: 1 }) + ' ГБ';
const phone = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || navigator.maxTouchPoints > 1 && innerWidth < 1000;
const mem = 768;
let file = null, M = null, st = 0, worker = null, ctl = null, conf = null;

if (!self.crossOriginIsolated && 'serviceWorker' in navigator && isSecureContext) {
  await navigator.serviceWorker.register('sw.js'); await navigator.serviceWorker.ready;
  if (!sessionStorage.iso) { sessionStorage.iso = 1; location.reload(); await new Promise(() => {}) }
}
if (!self.crossOriginIsolated) { say('Браузер не разрешил общую память. Откройте страницу через server.py (http://localhost:8064) или по HTTPS, не двойным щелчком по файлу.'); $('pick').disabled = true }
else try { delete sessionStorage.iso } catch {}

/* ---------- выбор образа ---------- */
async function choose(f) {
  if (!f) return; file = null; $('act').hidden = $('iso').hidden = true;
  const h = new Uint8Array(await f.slice(0, 4).arrayBuffer()), q = h[0] === 0x51 && h[1] === 0x46 && h[2] === 0x49 && h[3] === 0xfb;
  const iso = new TextDecoder().decode(await f.slice(32769, 32774).arrayBuffer()) === 'CD001';
  if (iso && !q) return prepareUi(f);
  file = f; say(`${f.name}, ${gb(f.size)}`, true); $('act').hidden = false; $('keep').hidden = !navigator.storage?.getDirectory;
}
$('pick').onchange = e => choose(e.target.files[0]);
addEventListener('dragover', e => { e.preventDefault(); $('drop').classList.add('over') });
addEventListener('dragleave', () => $('drop').classList.remove('over'));
addEventListener('drop', e => { e.preventDefault(); $('drop').classList.remove('over'); if (!M) choose(e.dataTransfer.files[0]) });
const keyOf = f => { let h = 5381; for (const c of f.name + f.size + f.lastModified) h = Math.imul(h, 33) ^ c.charCodeAt(0); return 'w' + (h >>> 0).toString(36) };
$('run').onclick = () => boot({ file, key: keyOf(file), name: file.name });
$('keep').onclick = async () => {
  const key = keyOf(file), p = $('prog'); $('run').disabled = $('keep').disabled = true;
  try {
    await navigator.storage.persist?.(); const e = await navigator.storage.estimate();
    if (e.quota - e.usage < Math.min(9.5 * 2 ** 30, file.size * 1.1)) throw Error(`браузер даёт только ${gb(e.quota - e.usage)}`);
    const root = await navigator.storage.getDirectory(), w = await (await root.getFileHandle(key + '.img', { create: true })).createWritable();
    let n = 0; p.hidden = false;
    await file.stream().pipeThrough(new TransformStream({ transform(c, t) { n += c.length; p.value = n / file.size; t.enqueue(c) } })).pipeTo(w);
    store.set([...store.get().filter(s => s.key !== key), { key, name: file.name, size: file.size }]); p.hidden = true;
    boot({ stored: key + '.img', key, name: file.name });
  } catch (x) { p.hidden = true; say('Не удалось сохранить: ' + x.message + '. Можно запустить без сохранения.') }
  $('run').disabled = $('keep').disabled = false;
};
function drawSaved() {
  $('saved').replaceChildren(...store.get().map(s => {
    const d = document.createElement('div'), b = document.createElement('b'), g = document.createElement('button'), x = document.createElement('button');
    b.textContent = `${s.name}, ${gb(s.size)}` + (s.setup ? ', настройка не закончена' : ''); g.innerHTML = '<svg><use href="#i-play"/></svg>Продолжить'; g.className = 'go'; g.onclick = () => boot({ stored: s.built ? null : s.key + '.img', key: s.key, name: s.name, built: s.built, setup: s.setup });
    x.innerHTML = '<svg><use href="#i-del"/></svg>'; x.ariaLabel = x.title = 'Удалить'; x.className = 'alt';
    x.onclick = async () => {
      if (!x.dataset.sure) { const old = x.innerHTML; x.dataset.sure = 1; x.textContent = 'Точно удалить?'; return setTimeout(() => { x.innerHTML = old; delete x.dataset.sure }, 4000) }
      await wipe(s.key);
      store.set(store.get().filter(k => k.key !== s.key)); drawSaved();
    };
    d.append(b, g, x); return d;
  }));
}
drawSaved();

/* ---------- подготовка Windows из ISO ---------- */
let isoFile = null;
const busy = v => { for (const i of ['pick', 'run', 'keep', 'make']) $(i).disabled = v };
const ask = (w, msg, on) => new Promise((ok, no) => { w.onerror = e => no(Error(e.message)); w.onmessage = ({ data: d }) => { if (d.error) no(Error(d.error)); else if (d.step) on?.(d); else ok(d) }; w.postMessage(msg) });
const openMsg = o => ({ ctl: new SharedArrayBuffer(64), cache: 64 << 20, open: [o] });
async function prepareUi(f) {
  isoFile = f; busy(true); say('Читаю ISO…', true); const w = new Worker('disk.js');
  try {
    await ask(w, openMsg({ built: true })); const r = await ask(w, { prepare: { iso: f, list: true } });
    $('ed').replaceChildren(...r.images.map(i => new Option(i.name + ' (' + i.lang + ')', i.n, false, i.n === r.best))); $('ed').value = r.best;
    if (r.bad.length) say(`Этот ISO изменён: у файла ${r.bad.join(' и ')} не сходится подпись Microsoft. Скорее всего, это пересборка, и Windows из неё не загрузится. Нужен оригинальный образ.`); else say(`${f.name}, ${gb(f.size)}. Подпись Microsoft в порядке.`, true);
    $('iso').hidden = false;
  } catch (e) { say('Не подходит: ' + e.message + '.') }
  w.terminate(); busy(false);
}
$('make').onclick = async () => {
  if (!navigator.storage?.getDirectory) return say('Этот браузер не умеет хранить большие файлы. Откройте страницу в Chrome.');
  const e = await navigator.storage.estimate(), free = e.quota - e.usage, key = 'w' + Date.now().toString(36), name = $('ed').selectedOptions[0].text.replace(/ \([^(]*\)$/, ''), p = $('prog');
  // Chrome нарочно сообщает не больше 10 ГБ, поэтому точнее проверить нельзя
  if (free < 9.5 * 2 ** 30) return say(`Нужно 11 ГБ свободного места, браузер даёт ${gb(free)}. Освободите память телефона.`);
  await navigator.storage.persist?.().catch(() => {}); busy(true); p.hidden = false; const lock = await wake(), w = new Worker('disk.js');
  try {
    await ask(w, openMsg({ built: true, key }));
    const r = await ask(w, { prepare: { iso: isoFile, edition: +$('ed').value, key: $('pkey').value.trim() } }, d => { p.value = d.p; say(d.step + (d.p ? `: ${Math.floor(d.p * 100)}%` : '…'), true) });
    w.terminate(); store.set([...store.get(), { key, name, size: r.prepared.size, built: true, setup: true }]); p.hidden = true; lock?.release?.();
    boot({ key, name, built: true, setup: true });
  } catch (x) { w.terminate(); p.hidden = true; await wipe(key); say('Подготовка остановилась: ' + x.message + '.') }
  busy(false);
};
const wipe = async key => { const r = await navigator.storage.getDirectory(); for (const e of ['.img', '.data', '.a', '.b']) await r.removeEntry(key + e).catch(() => {}) };
const wake = () => navigator.wakeLock?.request('screen').catch(() => null);

/* ---------- запуск ---------- */
async function boot(src) {
  if (M || worker) return; $('run').disabled = $('keep').disabled = true;
  try {
    say('Открываю диск…', true); worker = new Worker('disk.js');
    const once = () => new Promise((ok, no) => { worker.onmessage = e => e.data.error ? no(Error(e.data.error)) : ok(e.data); worker.onerror = e => no(Error(e.message)) });
    const cs = new SharedArrayBuffer(64); ctl = new Int32Array(cs);
    const cache = (phone ? Math.min(256, (navigator.deviceMemory || 4) * 32) : 768) * 2 ** 20, w = once();
    worker.postMessage({ ctl: cs, cache, open: [{ file: src.file, stored: src.stored, key: src.key, built: src.built }] });
    const info = (await w).opened[0], ready = info.snaps.filter(s => /^ready\.m\d+\.c\d+(\.[ab])?$/.test(s)).pop(), m = ready?.match(/m(\d+)\.c(\d+)/);
    conf = { name: src.name, mem: m ? +m[1] : mem, cpu: m ? +m[2] : +'1', ready, persistent: info.persistent, slot: /\.a$/.test(ready) ? 0 : 1 };
    say('Загружаю движок…', true);
    const bin = async n => { const r = await fetch(n); if (!r.ok) throw Error('нет файла ' + n); return new Uint8Array(await r.arrayBuffer()) };
    const names = ['bios-256k.bin', 'vgabios-stdvga.bin', 'kvmvapic.bin'], bios = await Promise.all(names.map(n => bin('bios/' + n)));
    const { default: init } = await import('./qemu.js');
    $('home').hidden = true; $('pc').hidden = false; $('wait').textContent = ready ? 'Открываю рабочий стол из снимка…' : 'Включаю компьютер…';
    const args = ['-L', '/pack', '-M', 'pc-i440fx-8.2', '-cpu', 'qemu64', '-accel', 'tcg,tb-size=256' + (conf.cpu > 1 ? ',thread=multi' : ''), '-m', conf.mem + 'M', '-smp', '' + conf.cpu,
      '-nodefaults', '-vga', 'std', '-display', 'none', '-rtc', 'base=localtime', '-object', 'main-loop,id=ml,thread-pool-max=8',
      '-chardev', 'file,id=s0,path=/com1.log', '-device', 'isa-serial,chardev=s0', '-device', 'ich9-ahci,id=ahci', '-drive', `id=hd,if=none,format=${info.format},file=webfile:0,cache=writeback${info.format === 'qcow2' ? ',l2-cache-size=16M,cache-clean-interval=0' : ''}`, '-device', 'ide-hd,drive=hd,bus=ahci.0',
      '-device', 'usb-ehci,id=ehci', '-device', 'usb-tablet,bus=ehci.0'];
    if (ready) args.push('-loadvm', ready);
    const log = []; self.qlog = log; self.qconf = conf;
    const mod = { arguments: args, mainScriptUrlOrBlob: new URL('qemu.js', location.href).href, locateFile: f => f.endsWith('.wasm') ? 'qemu.wasm' : f.endsWith('.worker.js') ? 'qemu.worker.js' : f,
      preRun: [m => { m.FS.mkdir('/pack'); names.forEach((n, i) => m.FS.writeFile('/pack/' + n, bios[i])) }],
      print: t => log.push(t), printErr: t => { log.push(t); console.warn(t) },
      onAbort: t => dead('Движок остановился: ' + t), onExit: c => dead('Компьютер выключен' + (c ? ` (код ${c}): ${log.slice(-2).join(' ')}` : '')),
      onRuntimeInitialized() { mod._webpc_opt(phone ? 800 : 300, phone ? 12000 : 30000); worker.postMessage({ run: mod.HEAP8?.buffer || mod.wasmMemory.buffer, ring: mod._webpc_ring() }) } };
    M = await init(mod); st = M._webpc_state() >> 2; self.qM = M; requestAnimationFrame(draw); $('c').focus(); wake(); if (src.setup) finish(src);
  } catch (e) { worker?.terminate(); worker = null; $('home').hidden = false; $('pc').hidden = true; $('run').disabled = $('keep').disabled = false; say('Не запустилось: ' + e.message) }
}
/* Пока Windows настраивает себя: каждые 5 минут делаем снимок, чтобы закрытая вкладка ничего не испортила.
   Готовность рабочего стола Windows сама сообщает через последовательный порт. */
const nap = ms => new Promise(r => setTimeout(r, ms));
async function save() { // пишем по очереди в a и b, прошлый снимок удаляется только после готовности нового
  const S = () => M.HEAP32, slot = conf.slot ^ 1; if (S()[st + 5] === 1) return false;
  S()[st + 5] = 1; push(EV.SAVE, conf.mem, conf.cpu, slot); while (S()[st + 5] === 1) await nap(200);
  const ok = S()[st + 5] === 2; if (ok) conf.slot = slot; setTimeout(() => { if (S()[st + 5] > 1) S()[st + 5] = 0 }, 4000); return ok;
}
async function finish(src) {
  // первый снимок почти сразу: к нему безопасно вернуться, если вкладка закроется в первые минуты
  const t0 = Date.now(), bar = $('setup'); bar.hidden = false; let last = Date.now() - 275000, seen = 0, still = 0;
  for (;;) {
    await nap(2000); let txt = ''; try { txt = M.FS.readFile('/com1.log', { encoding: 'utf8' }) } catch {}
    const S = M.HEAP32, ex = S[st + 8]; still = ex === seen && S[st + 6] && !S[st + 9] ? still + 1 : 0; seen = ex;
    bar.firstChild.textContent = `Windows настраивает себя сама, идёт ${Math.round((Date.now() - t0) / 60000)} мин. Не закрывайте вкладку и не гасите экран.`;
    bar.lastChild.textContent = still > 20 ? 'Похоже, Windows зависла. Нажмите сюда и пришлите скриншот.' : `${S[st + 9] ? 'Windows ждёт' : 'Процессор работает'}, с диска прочитано ${ctl[6]} МБ, записано ${ctl[7]} МБ. Чёрный экран может держаться несколько минут.`;
    if (txt.includes('READY')) break;
    if (Date.now() - last > 300000) { await save(); last = Date.now() }
  }
  bar.firstChild.textContent = 'Рабочий стол готов, делаю снимок…'; const ok = await save(); await flush();
  if (ok) store.set(store.get().map(s => s.key === src.key ? { ...s, setup: false } : s));
  bar.firstChild.textContent = ok ? 'Готово. В следующий раз Windows откроется за несколько секунд.' : 'Снимок не удался, попробуйте кнопку «Сделать снимок».'; self.qready = ok; setTimeout(() => bar.hidden = true, 8000);
}
const dead = t => { $('wait').textContent = t; $('stat').textContent = '' };
const push = (t, a = 0, b = 0, c = 0) => M && M._webpc_push(t, a, b, c);

/* ---------- экран ---------- */
const cv = $('c'), cx = cv.getContext('2d', { alpha: false, desynchronized: true }); let img = null, px = null, seen = -1, buf = null, t0 = 0, frames = 0;
function draw(t) {
  requestAnimationFrame(draw);
  if (buf !== M.HEAP32.buffer) buf = M.HEAP32.buffer;
  const S = M.HEAP32, p = S[st] >>> 0, w = S[st + 1], h = S[st + 2], sd = S[st + 3] >> 2, n = S[st + 4];
  if (p && n !== seen && w && h) {
    seen = n; frames++; if (!img || cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; img = cx.createImageData(w, h); px = new Uint32Array(img.data.buffer) }
    const src = new Uint32Array(buf, p, sd * h);
    for (let y = 0, o = 0; y < h; y++) for (let x = 0, i = y * sd; x < w; x++, i++, o++) { const v = src[i]; px[o] = 0xff000000 | (v & 0xff00) | (v >>> 16 & 255) | (v & 255) << 16 }
    cx.putImageData(img, 0, 0); if (!conf.shown && S[st + 6]) { conf.shown = 1; $('wait').textContent = '' }
  }
  if (t - t0 > 1000) {
    t0 = t; const d = ctl, s = S[st + 5]; self.qfps = frames; frames = 0;
    $('stat').textContent = (d[3] ? 'Место в браузере кончилось, изменения не сохраняются. ' : '') + `Диск ${d[2]} МБ/с` + (conf.persistent ? (d[4] > 1024 ? `, сохраняю ${Math.round(d[4] / 1024)} МБ` : ', всё сохранено') : ', без сохранения');
    $('snap').disabled = s === 1;
  }
}

/* ---------- клавиатура: коды набора 1, расширенные +0x80 ---------- */
const K = {}; 'Escape Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal Backspace Tab KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight Enter ControlLeft KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Backquote ShiftLeft Backslash KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight NumpadMultiply AltLeft Space CapsLock F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 NumLock ScrollLock Numpad7 Numpad8 Numpad9 NumpadSubtract Numpad4 Numpad5 Numpad6 NumpadAdd Numpad1 Numpad2 Numpad3 Numpad0 NumpadDecimal'.split(' ').forEach((c, i) => K[c] = i + 1);
Object.assign(K, { IntlBackslash: 0x56, F11: 0x57, F12: 0x58, NumpadEnter: 0x9c, ControlRight: 0x9d, NumpadDivide: 0xb5, AltRight: 0xb8, Home: 0xc7, ArrowUp: 0xc8, PageUp: 0xc9, ArrowLeft: 0xcb, ArrowRight: 0xcd, End: 0xcf, ArrowDown: 0xd0, PageDown: 0xd1, Insert: 0xd2, Delete: 0xd3, MetaLeft: 0xdb, MetaRight: 0xdc, ContextMenu: 0xdd });
const held = new Set(), key = (k, d) => { if (!k) return; d ? held.add(k) : held.delete(k); push(EV.KEY, k, d ? 1 : 0) }, tap = (...a) => { a.forEach(k => key(k, 1)); setTimeout(() => a.reverse().forEach(k => key(k, 0)), 60) };
const live = e => M && !$('pc').hidden && K[e.code] && !(e.target.closest?.('input'));
addEventListener('keydown', e => { if (live(e)) { e.preventDefault(); key(K[e.code], 1) } }); addEventListener('keyup', e => { if (live(e)) { e.preventDefault(); key(K[e.code], 0) } });
const letGo = () => { [...held].forEach(k => key(k, 0)); mods.clear(); paint() }; addEventListener('blur', letGo);

/* ---------- экранная клавиатура: настоящая раскладка ПК, на клавишах обе раскладки сразу ----------
   Ctrl, Alt, Shift, Win: касание держит клавишу до следующей, двойное касание закрепляет. */
const mods = new Map(), keysBox = $('keys'), MOD = { 0x1d: 'Ctrl', 0x38: 'Alt', 0x2a: 'Shift', 0xdb: 'Win' }; let fn = false, lastMod = [0, 0];
const ic = n => `<svg><use href="#i-${n}"/></svg>`, esc = c => c.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const rowOf = (en, ru, from) => [...en].map((c, i) => [from + i, c.toUpperCase(), ru[i].toUpperCase()]);
function drawKeys() {
  const num = fn ? [...Array(12)].map((_, i) => [i < 10 ? 0x3b + i : 0x4d + i, 'F' + (i + 1), 0, 'f']) : [...'1234567890-='].map((c, i) => [i + 2, c, '!@#$%^&*()_+'[i]]);
  const rows = [
    [[1, 'Esc', 0, 'f'], [15, ic('tab'), 0, 'f', 'Tab'], [41, '`', 'Ё'], [43, '\\', '|'], [0xc7, 'Home', 0, 'f s'], [0xcf, 'End', 0, 'f'], [0xc9, 'Pg↑', 0, 'f', 'Page Up'], [0xd1, 'Pg↓', 0, 'f', 'Page Down'], [0xcb, ic('l'), 0, 'f', 'Влево'], [0xc8, ic('u'), 0, 'f', 'Вверх'], [0xd0, ic('d'), 0, 'f', 'Вниз'], [0xcd, ic('r'), 0, 'f', 'Вправо']],
    num, rowOf('qwertyuiop[]', 'йцукенгшщзхъ', 16), [...rowOf("asdfghjkl;'", 'фывапролджэ', 30), [28, ic('enter'), 0, 'f', 'Enter']],
    [[0x2a, ic('shift'), 0, 'f', 'Shift'], ...rowOf('zxcvbnm,./', 'ячсмитьбю.', 44), [14, ic('back'), 0, 'f', 'Стереть']],
    [['fn', 'Fn', 0, 'f'], [0x1d, 'Ctrl', 0, 'f'], [0xdb, ic('win'), 0, 'f', 'Win'], [0x38, 'Alt', 0, 'f'], [57, '', 0, 'sp', 'Пробел'], ['lang', ic('lang'), 0, 'w3 f', 'Сменить язык'], [0xd3, 'Del', 0, 'w3 f']]];
  keysBox.innerHTML = rows.map(r => '<div>' + r.map(([k, t, sub, cl = '', name]) => `<button tabindex="-1" data-k="${k}" class="${cl}${sub ? ' two' : ''}" aria-label="${esc(name || t).replace(/"/g, '&quot;')}">${sub ? `<b>${esc(t)}</b><small>${esc(sub)}</small>` : t}</button>`).join('') + '</div>').join('');
  paint();
}
function paint() { for (const b of keysBox.querySelectorAll('button')) { const m = mods.get(+b.dataset.k); b.classList.toggle('arm', m === 1 || b.dataset.k === 'fn' && fn); b.classList.toggle('lock', m === 2) } }
const freeMods = () => { let ch = false; for (const [k, v] of mods) if (v === 1) { key(k, 0); mods.delete(k); ch = true } if (ch) paint() };
keysBox.onpointerdown = e => {
  e.preventDefault(); const b = e.target.closest('button'); if (!b || !M) return; navigator.vibrate?.(8); const id = b.dataset.k, k = +id;
  if (id === 'fn') { fn = !fn; return drawKeys() }
  if (id === 'lang') { letGo(); return tap(0x38, 0x2a) }
  if (MOD[k]) {
    const now = performance.now(), v = mods.get(k), twice = lastMod[0] === k && now - lastMod[1] < 350; lastMod = [k, now];
    if (v === 1 && twice) mods.set(k, 2); else if (v) { key(k, 0); mods.delete(k) } else { key(k, 1); mods.set(k, 1) }
    return paint();
  }
  b.setPointerCapture(e.pointerId); b.classList.add('down'); key(k, 1); let rep = 0; const wait = setTimeout(() => rep = setInterval(() => push(EV.KEY, k, 1), 70), 450);
  const up = () => { clearTimeout(wait); clearInterval(rep); b.classList.remove('down'); key(k, 0); freeMods(); b.onpointerup = b.onpointercancel = b.onlostpointercapture = null };
  b.onpointerup = b.onpointercancel = b.onlostpointercapture = up;
};
keysBox.oncontextmenu = e => e.preventDefault(); drawKeys();
let tt = 0; const toast = t => { $('toast').textContent = t; $('toast').classList.add('on'); clearTimeout(tt); tt = setTimeout(() => $('toast').classList.remove('on'), 2200) };
const icon = (b, n, label) => { $(b).querySelector('use').setAttribute('href', '#i-' + n); $(b).ariaLabel = $(b).title = label };

/* ---------- мышь и касания: касание = щелчок, удержание = правая кнопка, два пальца = прокрутка ---------- */
const pos = e => { const r = cv.getBoundingClientRect(), c = (v, m) => Math.max(0, Math.min(32767, Math.round(v / m * 32767))); push(EV.ABS, c(e.clientX - r.left, r.width), c(e.clientY - r.top, r.height)) };
const fingers = new Map(); let hold = 0, down = false, two = 0;
cv.onpointerdown = e => {
  e.preventDefault(); if (e.pointerType === 'mouse') { cv.focus(); cv.setPointerCapture(e.pointerId); pos(e); return push(EV.BTN, e.button, 1) }
  cv.setPointerCapture(e.pointerId); fingers.set(e.pointerId, e); if (fingers.size > 1) { clearTimeout(hold); hold = 0; two = e.clientY; if (down) { push(EV.BTN, 0, 0); down = false } return }
  pos(e); two = 0; hold = setTimeout(() => { hold = 0; push(EV.BTN, 2, 1); setTimeout(() => push(EV.BTN, 2, 0), 60) }, 550);
};
cv.onpointermove = e => {
  if (e.pointerType === 'mouse') return pos(e.getCoalescedEvents?.().at(-1) || e); const s = fingers.get(e.pointerId); if (!s) return;
  if (fingers.size > 1) { if (Math.abs(e.clientY - two) > 24) { push(EV.WHEEL, e.clientY > two ? -1 : 1); two = e.clientY } return }
  if (two) return; if (hold && Math.hypot(e.clientX - s.clientX, e.clientY - s.clientY) > 8) { clearTimeout(hold); hold = 0; push(EV.BTN, 0, 1); down = true } if (down) pos(e);
};
cv.onpointerup = cv.onpointercancel = e => {
  if (e.pointerType === 'mouse') { pos(e); return push(EV.BTN, e.button, 0) } fingers.delete(e.pointerId); if (two) return;
  if (hold) { clearTimeout(hold); hold = 0; push(EV.BTN, 0, 1); setTimeout(() => push(EV.BTN, 0, 0), 50) } else if (down) { push(EV.BTN, 0, 0); down = false }
};
cv.oncontextmenu = e => e.preventDefault(); cv.addEventListener('wheel', e => { e.preventDefault(); push(EV.WHEEL, e.deltaY < 0 ? -1 : 1) }, { passive: false });

/* ---------- сведения для скриншота: касание строки состояния ---------- */
const VERSION = '4';
const hex = v => (v >>> 0).toString(16).padStart(8, '0');
function details() {
  const S = M?.HEAP32, w = $('info'); if (!S) return; w.hidden = !w.hidden; if (w.hidden) return;
  const show = () => { if (w.hidden) return; w.textContent = `Версия страницы: ${VERSION}\nСистема: ${conf.name}, память ${conf.mem} МБ\nСнимок при запуске: ${conf.ready || 'нет'}\nЭкран: ${S[st + 1]}×${S[st + 2]}, кадров ${S[st + 4]}\nВыполнено блоков: ${S[st + 8] >>> 0}\nПроцессор: ${S[st + 6] ? S[st + 9] ? 'ждёт' : 'работает' : 'на паузе'}, адрес ${hex(S[st + 11])}${hex(S[st + 10])}\nПамять движка: ${S[st + 7]} МБ\nДиск: прочитано ${ctl[6]} МБ, записано ${ctl[7]} МБ${ctl[3] ? ', ошибка записи' : ''}\n${(self.qlog || []).slice(-6).join('\n')}`; setTimeout(show, 1000) }; show();
}
$('setup').onclick = $('stat').onclick = $('info').onclick = details; $('ver').textContent = 'Версия ' + VERSION;

/* ---------- кнопки ---------- */
$('cad').onclick = () => { tap(0x1d, 0x38, 0xd3); toast('Ctrl+Alt+Del') }; $('win').onclick = () => tap(0xdb);
$('kbb').onclick = () => { const v = keysBox.hidden; keysBox.hidden = !v; $('kbb').classList.toggle('on', v); if (!v) letGo() };
$('full').onclick = () => document.fullscreenElement ? document.exitFullscreen() : $('pc').requestFullscreen?.().catch(() => toast('Браузер не разрешил полный экран'));
document.onfullscreenchange = () => document.fullscreenElement ? icon('full', 'unfull', 'Выйти из полного экрана') : icon('full', 'full', 'Весь экран');
$('snap').onclick = async () => { if (!M || $('snap').disabled) return; toast('Делаю снимок…'); toast(await save() ? 'Снимок готов' : 'Снимок не удался') };
$('pause').onclick = () => { if (!M) return; const on = M.HEAP32[st + 6]; push(on ? EV.PAUSE : EV.RESUME); on ? icon('pause', 'play', 'Продолжить') : icon('pause', 'pause', 'Пауза'); toast(on ? 'Пауза' : 'Работает') };
const flush = async () => { const n = Atomics.add(ctl, 0, 1) + 1; for (let i = 0; i < 300 && Atomics.load(ctl, 1) !== n; i++) await new Promise(r => setTimeout(r, 50)); return !ctl[3] };
self.qflush = flush;
let leave = 0, force = false;
$('off').onclick = async () => {
  if (force || !M) return location.reload();
  if (!leave) { leave = setTimeout(() => { leave = 0; $('off').classList.remove('sure') }, 3000); $('off').classList.add('sure'); return toast('Нажмите ещё раз, чтобы выйти. Диск сохранится') }
  clearTimeout(leave); $('off').disabled = true; toast('Сохраняю диск…');
  if (await flush()) { worker.terminate(); location.reload() } else { $('off').disabled = false; force = true; toast('Не хватает места, диск не сохранён. Ещё одно касание закроет без сохранения') }
};
addEventListener('beforeunload', e => { if (ctl && conf?.persistent && ctl[4] > 0 && !$('off').disabled) e.preventDefault() });
addEventListener('visibilitychange', () => { if (document.hidden && ctl) Atomics.add(ctl, 0, 1) });
