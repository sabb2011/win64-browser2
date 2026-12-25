/* Дисковый поток. Обслуживает очередь запросов QEMU прямо из общей памяти.
   Чтение: кэш в ОЗУ + упреждающее чтение. Запись: сразу в ОЗУ, на накопитель в фоне.
   Контрольная точка атомарна: новые блоки пишутся в свободные места, потом переключается
   индекс. Если вкладка закроется посреди записи, диск откроется на прошлой точке целым. */
'use strict';
const CH = 131072, DIRTY_MAX = 64 << 20, MAGIC = 0x57504332;
const READ = 0, WRITE = 1, FLUSH = 2, TRUNC = 3, SIZE = 4;

class Disk {
  constructor(o) {                       // {base, handle, size, data, idx:[a,b], budget}
    Object.assign(this, o); this.baseSize = this.size;
    this.cache = new Map(); this.clean = 0; this.dirty = new Set();
    this.map = new Int32Array(0); this.free = []; this.slots = 0; this.seq = 0; this.next = -1; this.last = 0;
    this.fr = this.base ? new FileReaderSync() : null; this.sizeChanged = false;
    if (this.idx) this.loadIndex();
  }
  hash(a) { let h = 2166136261; for (let i = 0; i < a.length; i++) h = Math.imul(h ^ a[i], 16777619); return h | 0 }
  loadIndex() {
    let best = null;
    for (const h of this.idx) {
      const n = h.getSize(); if (n < 32) continue;
      const b = new ArrayBuffer(n); h.read(new Uint8Array(b), { at: 0 });
      const i = new Int32Array(b, 0, 8), f = new Float64Array(b, 16, 2);
      if (i[0] !== MAGIC || f[1] !== this.baseSize || 32 + i[2] * 4 > n) continue;
      const m = new Int32Array(b, 32, i[2]);
      if (this.hash(m) !== i[3] || (best && best.seq > i[1])) continue;
      best = { seq: i[1], size: f[0], map: m.slice() };
    }
    if (!best) return;
    this.seq = best.seq; this.size = best.size; this.map = best.map;
    const used = new Set(); for (const s of this.map) if (s) { used.add(s - 1); if (s > this.slots) this.slots = s }
    for (let s = 0; s < this.slots; s++) if (!used.has(s)) this.free.push(s);
  }
  slot(c) { return c < this.map.length ? this.map[c] : 0 }
  rawBase(at, n) {                       // n байт исходного образа, хвост за концом = нули
    const out = new Uint8Array(n), m = Math.min(n, this.baseSize - at);
    if (m > 0) this.handle ? this.handle.read(out.subarray(0, m), { at }) : out.set(new Uint8Array(this.fr.readAsArrayBuffer(this.base.slice(at, at + m))));
    return out;
  }
  put(c, buf) { this.cache.set(c, buf); this.clean++ }
  evict() {
    let over = this.clean - this.budget; if (over <= 0) return;
    for (const c of this.cache.keys()) { if (this.dirty.has(c)) continue; this.cache.delete(c); this.clean--; if (--over <= 0) break }
  }
  load(c, ahead) {                       // промах: читаем сразу пачкой
    const s = this.slot(c);
    if (s) {
      const b = new Uint8Array(CH); this.data.read(b, { at: (s - 1) * CH }); this.put(c, b);
      for (let k = 1; k < ahead; k++) { const q = this.slot(c + k); if (!q || this.cache.has(c + k)) break; const x = new Uint8Array(CH); this.data.read(x, { at: (q - 1) * CH }); this.put(c + k, x) }
      return b;
    }
    let n = 1; const end = Math.ceil(this.baseSize / CH);
    while (n < ahead && c + n < end && !this.cache.has(c + n) && !this.slot(c + n)) n++;
    const big = this.rawBase(c * CH, n * CH);
    if (n === 1) { this.put(c, big); return big }
    for (let k = 0; k < n; k++) this.put(c + k, big.slice(k * CH, (k + 1) * CH));
    return this.cache.get(c);
  }
  get(c, ahead) {
    const b = this.cache.get(c);
    if (b) { hits++; this.cache.delete(c); this.cache.set(c, b); return b }
    miss++; return this.load(c, ahead);
  }
  read(off, len, p) {
    const seq = off === this.next; this.next = off + len; this.stream = seq;
    while (len > 0) {
      const c = Math.floor(off / CH), i = off % CH, n = Math.min(len, CH - i);
      const b = this.get(c, seq ? 16 : Math.max(2, Math.ceil(len / CH)));
      U8.set(n === CH ? b : b.subarray(i, i + n), p); off += n; p += n; len -= n;
    }
    this.evict();
  }
  write(off, len, p) {
    if (this.fail && this.dirty.size * CH > 4 * DIRTY_MAX) throw this.fail;
    if (off + len > this.size) { this.size = off + len; this.sizeChanged = true }
    while (len > 0) {
      const c = Math.floor(off / CH), i = off % CH, n = Math.min(len, CH - i);
      let b = this.cache.get(c);
      if (!b) { if (n === CH) this.put(c, b = new Uint8Array(CH)); else b = this.load(c, 1) }
      b.set(U8.subarray(p, p + n), i);
      if (!this.dirty.has(c)) { this.dirty.add(c); this.clean-- }
      off += n; p += n; len -= n;
    }
    this.evict();
  }
  prefetch() {                           // простой при последовательном чтении: готовим следующий кусок
    if (!this.stream || this.next < 0) return; this.stream = false;
    const c = Math.floor(this.next / CH) + 1; if (c * CH < this.size && !this.cache.has(c)) { this.load(c, 16); this.evict() }
  }
  commit() {
    if (!this.idx || (!this.dirty.size && !this.sizeChanged)) return;
    this.last = performance.now(); const old = [], took = [];
    try {
      const need = Math.max(Math.ceil(this.size / CH), this.map.length), m = new Int32Array(need); m.set(this.map);
      for (const c of [...this.dirty].sort((a, b) => a - b)) {
        const s = this.free.length ? this.free.pop() : this.slots++; took.push(s);
        if (this.data.write(this.cache.get(c), { at: s * CH }) !== CH) throw Error('нет места');
        if (m[c]) old.push(m[c] - 1); m[c] = s + 1;
      }
      this.data.flush();
      const b = new ArrayBuffer(32 + need * 4), i = new Int32Array(b, 0, 8);
      i[0] = MAGIC; i[1] = this.seq + 1; i[2] = need; i[3] = this.hash(m); new Float64Array(b, 16, 2).set([this.size, this.baseSize]); new Int32Array(b, 32).set(m);
      const h = this.idx[(this.seq + 1) & 1]; if (h.write(new Uint8Array(b), { at: 0 }) !== b.byteLength) throw Error('нет места'); h.truncate(b.byteLength); h.flush();
      this.seq++; this.map = m; this.free.push(...old); this.clean += this.dirty.size; this.dirty.clear(); this.sizeChanged = false; this.fail = null; ctl[3] = 0; this.evict();
    } catch (e) { this.free.push(...took); this.fail = e; ctl[3] = 1 }
  }
}

let U8, I32, F64, ctl, hits = 0, miss = 0;
/* ctl: 0 просьба записать всё, 1 ответ, 2 МБ/с, 3 ошибка записи, 4 несохранённые КБ, 5 % попаданий, 6 МБ прочитано, 7 МБ записано */
function serve(ring, disks) {
  const H = ring >>> 2; let bytes = 0, rd = 0, wr = 0, t0 = performance.now();
  for (;;) {
    const tail = I32[H + 1];
    if (Atomics.load(I32, H) === tail) {
      for (const d of disks) d.prefetch();
      if (Atomics.load(I32, H) === tail) {
        const now = performance.now(), ask = Atomics.load(ctl, 0) !== Atomics.load(ctl, 1);
        for (const d of disks) if (ask || (d.dirty.size && now - d.last > 2000)) d.commit();
        if (ask) { Atomics.store(ctl, 1, Atomics.load(ctl, 0)); Atomics.notify(ctl, 1) }
        Atomics.wait(I32, H, tail, 250);
      }
    } else {
      const r = Atomics.load(I32, H + 4 + ((tail >>> 0) % 256)) >>> 0; Atomics.store(I32, H + 1, tail + 1);
      const w = r >>> 2, op = I32[w], d = disks[I32[w + 1]], off = F64[(r + 8) / 8], len = I32[w + 4], buf = I32[w + 5] >>> 0; let ok = 1;
      try {
        if (!d) throw Error('нет диска');
        if (op === READ) { d.read(off, len, buf); rd += len; bytes += len }
        else if (op === WRITE) { d.write(off, len, buf); wr += len; bytes += len }
        else if (op === TRUNC) { d.size = off; d.sizeChanged = true }
        else if (op === SIZE) F64[(r + 24) / 8] = d.size;
      } catch (e) { ok = 2; console.error('disk', op, off, len, e) }
      Atomics.store(I32, w + 8, ok); Atomics.notify(I32, w + 8);
      const fl = I32[H + 2] >>> 2, wk = I32[H + 3] >>> 2; if (fl && !Atomics.exchange(I32, fl, 1)) { Atomics.add(I32, wk, 1); Atomics.notify(I32, wk) }
      if (d && d.idx && d.dirty.size * CH > DIRTY_MAX && !d.fail) d.commit();
    }
    const now = performance.now();
    if (now - t0 > 500) {
      ctl[2] = bytes / (now - t0) / 1048.576; ctl[4] = disks.reduce((a, d) => a + (d.idx ? d.dirty.size : 0), 0) * 128; ctl[5] = hits + miss ? 100 * hits / (hits + miss) : 0;
      ctl[6] = rd / 1048576; ctl[7] = wr / 1048576; bytes = 0; t0 = now;
    }
  }
}

/* Имя снимка хранит конфигурацию машины: ready.m1024.c1 */
function qcowInfo(d) {
  const get = (at, n) => { const o = new Uint8Array(n); for (let k = 0; k < n;) { const c = Math.floor((at + k) / CH), i = (at + k) % CH, m = Math.min(n - k, CH - i); o.set((d.cache.get(c) || d.load(c, 1)).subarray(i, i + m), k); k += m } return new DataView(o.buffer) };
  const h = get(0, 72); if (h.getUint32(0) !== 0x514649fb) return { format: 'raw', snaps: [] };
  let at = Number(h.getBigUint64(64)); const snaps = [];
  for (let k = h.getUint32(60); k > 0; k--) {
    const e = get(at, 40), id = e.getUint16(12), nm = e.getUint16(14), ex = e.getUint32(36);
    snaps.push(new TextDecoder().decode(new Uint8Array(get(at + 40 + ex + id, nm).buffer))); at = Math.ceil((at + 40 + ex + id + nm) / 8) * 8;
  }
  return { format: 'qcow2', snaps, version: h.getUint32(4) };
}

let disks = [];
onmessage = async ({ data: m }) => {
  try {
    if (m.open) {
      const root = await navigator.storage?.getDirectory?.().catch(() => null), sync = async n => { // прошлая страница может ещё пару секунд держать файл
        const f = await root.getFileHandle(n, { create: true });
        for (let i = 0; ; i++) try { return await f.createSyncAccessHandle() } catch (e) { if (i > 25 || e.name !== 'NoModificationAllowedError') throw e; await new Promise(r => setTimeout(r, 200)) }
      };
      ctl = new Int32Array(m.ctl);
      for (const s of m.open) {
        const o = { slotsOnly: !!s.built, base: s.file || null, handle: null, size: s.file ? s.file.size : 0, budget: Math.floor((m.cache || 256 << 20) / CH) };
        if (s.stored) { o.handle = await sync(s.stored); o.size = o.handle.getSize() }
        if (s.key && root) try { o.data = await sync(s.key + '.data'); o.idx = [await sync(s.key + '.a'), await sync(s.key + '.b')] } catch (e) { if (e.name === 'NoModificationAllowedError') throw Error('эта система уже открыта в другой вкладке'); o.idx = null }
        disks.push(new Disk(o));
      }
      postMessage({ opened: disks.map(d => ({ ...qcowInfo(d), persistent: !!d.idx, changed: d.seq > 0 })) });
    }
    if (m.prepare) await prepare(m.prepare);
    if (m.run) { U8 = new Uint8Array(m.run); I32 = new Int32Array(m.run); F64 = new Float64Array(m.run); serve(m.ring, disks) }
  } catch (e) { postMessage({ error: e.message || String(e) }) }
};

/* ---------- подготовка Windows прямо в браузере ---------- */
const say = (step, p) => postMessage({ step, p });

/* Файлы на установочном DVD лежат в UDF цельными кусками: находим место файла и читаем его из ISO на лету. */
function udfFind(iso, paths) {
  const fr = new FileReaderSync(), sec = (n, c = 1) => { const b = fr.readAsArrayBuffer(iso.slice(n * 2048, (n + c) * 2048)); if (b.byteLength < c * 2048) throw Error('ISO обрезан: скачайте его заново'); return new DataView(b) };
  const u16 = (v, o) => v.getUint16(o, true), u32 = (v, o) => v.getUint32(o, true);
  const a = sec(256); if (u16(a, 0) !== 2) throw Error('это не установочный диск Windows'); let part = 0, fsd = 0;
  for (let n = u32(a, 20), e = n + u32(a, 16) / 2048; n < e; n++) { const v = sec(n), t = u16(v, 0); if (t === 5) part = u32(v, 188); if (t === 6) fsd = u32(v, 252); if (t === 8) break }
  const icb = lb => { // куски файла: [сектор, байт]
    const v = sec(part + lb), t = u16(v, 0); if (t !== 261 && t !== 266) throw Error('ISO повреждён'); const base = t === 261 ? 168 : 208, ea = u32(v, base), ad = u32(v, base + 4), kind = u16(v, 34) & 7, size = Number(v.getBigUint64(56, true)), ext = [];
    if (kind === 3) return { size, data: new Uint8Array(v.buffer.slice(base + 8 + ea, base + 8 + ea + size)) };
    for (let o = base + 8 + ea, e = o + ad; o < e; o += kind === 0 ? 8 : 16) { const l = u32(v, o) & 0x3fffffff; if (!l) break; ext.push([part + u32(v, o + 4), l]) }
    return { size, ext };
  };
  const bytes = f => { if (f.data) return f.data; const o = new Uint8Array(f.size); let k = 0; for (const [n, l] of f.ext) { o.set(new Uint8Array(fr.readAsArrayBuffer(iso.slice(n * 2048, n * 2048 + Math.min(l, f.size - k)))), k); k += l } return o };
  const list = f => { const b = bytes(f), v = new DataView(b.buffer, b.byteOffset), r = {}; for (let o = 0; o + 38 <= b.length;) { const nl = b[o + 19], iu = u16(v, o + 36), p = o + 38 + iu; if (nl) { let s = ''; if (b[p] === 16) for (let k = 1; k < nl; k += 2) s += String.fromCharCode(b[p + k] << 8 | b[p + k + 1]); else for (let k = 1; k < nl; k++) s += String.fromCharCode(b[p + k]); r[s.toLowerCase()] = u32(v, o + 24) } o += (38 + iu + nl + 3) & ~3 } return r };
  const root = list(icb(u32(sec(part + fsd), 404)));
  return paths.map(p => { let d = root, f = null; for (const n of p.split('/')) { if (!(n in d)) return null; f = icb(d[n]); if (n !== p.split('/').pop()) d = list(f) } return { ...f, bytes: () => bytes(f) } });
}

/* qcow2, где таблицы заполнены заранее и данные лежат подряд: раздел пишется обычным смещением,
   а QEMU потом может хранить в том же файле снимок рабочего стола. */
function makeQcow(d, virt) {
  const C = 65536, data = virt / C, l2 = Math.ceil(data / 8192), l1 = Math.ceil(l2 * 8 / C) || 1; let rb = 1, rt = 1, H;
  for (;;) { H = 1 + l1 + l2 + rt + rb; const need = Math.ceil((H + data) / 32768); if (need <= rb) break; rb = need; rt = Math.ceil(rb * 8 / C) }
  const cl = () => new DataView(new ArrayBuffer(C)), wr = (n, v) => { U8 = new Uint8Array(v.buffer); d.write(n * C, C, 0) }, COPIED = 1n << 63n, oL1 = 1, oL2 = 1 + l1, oRT = oL2 + l2, oRB = oRT + rt;
  const h = cl(); h.setUint32(0, 0x514649fb); h.setUint32(4, 3); h.setUint32(20, 16); h.setBigUint64(24, BigInt(virt)); h.setUint32(36, l2); h.setBigUint64(40, BigInt(oL1 * C)); h.setBigUint64(48, BigInt(oRT * C)); h.setUint32(56, rt); h.setUint32(96, 4); h.setUint32(100, 104); wr(0, h);
  for (let k = 0; k < l1; k++) { const v = cl(); for (let i = 0; i < 8192 && k * 8192 + i < l2; i++) v.setBigUint64(i * 8, BigInt((oL2 + k * 8192 + i) * C) | COPIED); wr(oL1 + k, v) }
  for (let k = 0; k < l2; k++) { const v = cl(); for (let i = 0; i < 8192 && k * 8192 + i < data; i++) v.setBigUint64(i * 8, BigInt(H + k * 8192 + i) * BigInt(C) | COPIED); wr(oL2 + k, v) }
  for (let k = 0; k < rt; k++) { const v = cl(); for (let i = 0; i < 8192 && k * 8192 + i < rb; i++) v.setBigUint64(i * 8, BigInt((oRB + k * 8192 + i) * C)); wr(oRT + k, v) }
  for (let k = 0; k < rb; k++) { const v = cl(); for (let i = 0; i < 32768 && k * 32768 + i < H + data; i++) v.setUint16(i * 2, 1); wr(oRB + k, v) }
  d.size = (H + data) * C; d.sizeChanged = true; return H * C;
}

const xml = s => s.replace(/[<>&"']/g, c => `&#${c.charCodeAt(0)};`);
const COMP = 'processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS" xmlns:wcm="http://schemas.microsoft.com/WMIConfig/2002/State"';

/* Подпись внутри exe: хеш файла (без самой подписи и контрольной суммы) должен лежать в блоке сертификата.
   Возвращает 'ok', 'changed' (файл правили после подписания) или 'none' (подписи нет). */
async function signature(f) {
  const v = new DataView(f.buffer, f.byteOffset, f.length), pe = v.getUint32(60, true), opt = pe + 24, dir = opt + (v.getUint16(opt, true) === 0x20b ? 144 : 128);
  const at = v.getUint32(dir, true), n = v.getUint32(dir + 4, true); if (!at || !n || at + n > f.length) return 'none';
  const body = new Uint8Array(at - 12); body.set(f.subarray(0, opt + 64)); body.set(f.subarray(opt + 68, dir), opt + 64); body.set(f.subarray(dir + 8, at), dir - 4);
  const cert = f.subarray(at, at + n), has = h => { for (let i = 0; i + h.length <= cert.length; i++) { let k = 0; while (k < h.length && cert[i + k] === h[k]) k++; if (k === h.length) return true } return false };
  for (const a of ['SHA-1', 'SHA-256']) if (has(new Uint8Array(await crypto.subtle.digest(a, body)))) return 'ok';
  return 'changed';
}
async function bootFiles(M, idx) {
  M.FS.mkdirTree('/x'); M._prep_boot_files(idx); const g = n => { try { return M.FS.readFile('/x/' + n) } catch { return null } };
  const bad = []; for (const n of ['winload.exe', 'ntoskrnl.exe']) { const f = g(n), s = f ? await signature(f).catch(() => 'none') : 'none'; if (s !== 'ok') bad.push(n) }
  return { bootmgr: g('bootmgr'), bad };
}

async function prepare(o) {
  const d = disks[0]; say('Читаю ISO', 0);
  const [wim, esd, mgr] = udfFind(o.iso, ['sources/install.wim', 'sources/install.esd', 'bootmgr']), img = wim || esd;
  if (!img || !mgr) throw Error('в этом ISO нет установочных файлов Windows');
  for (let k = 1; k < img.ext.length; k++) if (img.ext[k][0] * 2048 !== img.ext[k - 1][0] * 2048 + img.ext[k - 1][1]) throw Error('необычный ISO: файл install.wim разорван');
  importScripts('prep.js');
  const M = await PrepModule({ images: [], fail: '', onprog: p => say('Распаковываю Windows', p / 1000), print() {}, printErr: t => console.warn(t) }), FS = M.FS;
  const file = (path, size, read, write) => { FS.writeFile(path, ''); const n = FS.lookupPath(path).node, ga = n.node_ops.getattr; n.node_ops = { ...n.node_ops, getattr: x => ({ ...ga(x), size }), setattr() {} };
    n.stream_ops = { read: (s, b, at, len, pos) => { len = Math.max(0, Math.min(len, size - pos)); if (len) read(b, at, len, pos); return len }, write: (s, b, at, len, pos) => { write(b, at, len, pos); return len }, llseek: (s, off, w) => w === 1 ? s.position + off : w === 2 ? size + off : off, fsync() { return 0 } } };
  const fr = new FileReaderSync(), base = img.ext[0][0] * 2048, W = 4 << 20; const win = new Map();
  file('/install.wim', img.size, (b, at, len, pos) => { while (len > 0) { const w = Math.floor(pos / W); let c = win.get(w); if (!c) { c = new Uint8Array(fr.readAsArrayBuffer(o.iso.slice(base + w * W, base + Math.min((w + 1) * W, img.size)))); win.set(w, c); if (win.size > 6) win.delete(win.keys().next().value) } const i = pos % W, n = Math.min(len, W - i); b.set(c.subarray(i, i + n), at); at += n; pos += n; len -= n } }, () => { throw Error('ro') });
  if (M._prep_info()) throw Error(M.fail);
  const im = M.images.map(i => ({ n: i[0], name: i[6] || i[1], ed: i[2], arch: i[3], lang: i[4] || 'en-US', bytes: +i[5], ver: `${i[7]}.${i[8]}` })).filter(i => i.arch === '9');
  if (!im.length) throw Error('это 32-битная Windows, нужен 64-битный ISO');
  const want = ['professional', 'ultimate', 'enterprise', 'home', 'standard'], pick = im.find(i => i.n === o.edition) || [...im].sort((a, b) => { const r = i => { const k = want.findIndex(w => (i.name + i.ed).toLowerCase().includes(w)); return k < 0 ? 9 : k }; return r(a) - r(b) })[0];
  const boot = await bootFiles(M, pick.n);
  if (o.list) { postMessage({ images: im, best: pick.n, bad: boot.bad }); return }
  const virt = 24 * 2 ** 30, H = makeQcow(d, virt), at = H + 2 ** 20;
  FS.mkdirTree('/add/Boot'); FS.mkdirTree('/add/Windows/Panther'); FS.mkdirTree('/add/Windows/Setup/Scripts');
  const get = async n => new Uint8Array(await (await fetch('boot/' + n)).arrayBuffer());
  // загрузчик той же версии, что и сама Windows (как делает bcdboot): из корня ISO он бывает старее и не признаёт новую подпись winload.exe
  FS.writeFile('/add/bootmgr', boot.bootmgr || mgr.bytes()); FS.writeFile('/add/Boot/BCD', await get('BCD')); FS.writeFile('/add/Windows/Panther/unattend.xml', new TextDecoder().decode(await get('unattend.xml')).replaceAll('@C>', COMP + '>').replace('@KEY', o.key ? `<ProductKey>${xml(o.key)}</ProductKey>` : '').replace('@LANG', xml(pick.lang))); FS.writeFile('/add/Windows/Setup/Scripts/tune.cmd', await get('tune.cmd'));
  file('/vol', virt - 2 ** 21, (b, a, n, pos) => { U8 = b; d.read(at + pos, n, a) }, (b, a, n, pos) => { U8 = b; d.write(at + pos, n, a); if (d.dirty.size * CH > DIRTY_MAX) { d.commit(); if (d.fail) throw Error('кончилось место') } });
  say('Форматирую диск', 0);
  let r; try { r = M._prep_apply(pick.n) } catch (e) { throw d.fail ? Error('в браузере не хватило места: освободите память телефона') : e }
  if (r) throw d.fail ? Error('в браузере не хватило места: освободите память телефона') : Error(M.fail);
  const mbr = await get('boot.img'), v = new DataView(mbr.buffer), n = virt / 512; mbr.fill(0, 440, 510); crypto.getRandomValues(mbr.subarray(440, 444));
  mbr.set([0x80, 0x20, 0x21, 0, 7, 0xfe, 0xff, 0xff], 446); v.setUint32(454, 2048, true); v.setUint32(458, n - 4096, true); mbr[510] = 0x55; mbr[511] = 0xaa;
  const core = await get('core.img'), head = new Uint8Array(512 + core.length); head.set(mbr); head.set(core, 512); U8 = head; d.write(H, head.length, 0);
  d.commit(); if (d.fail) throw Error('в браузере не хватило места'); d.next = -1;
  postMessage({ prepared: { name: pick.name, size: d.slots * CH } });
}
