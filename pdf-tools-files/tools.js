// Pagelark web tools. Everything here runs in the visitor's browser. No file is sent anywhere.
const BASE = new URL('./', import.meta.url).href;
const MAX_PIXELS = 16000000; // iPhone browsers refuse bigger canvases
const $ = (s, r = document) => r.querySelector(s);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const ICONS = {
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>', down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  turn: '<path d="M20 11a8 8 0 1 0-2.3 6.3M20 4v7h-7"/>', remove: '<path d="M6 6l12 12M18 6L6 18"/>'
};
class Say extends Error {}          // errors with wording meant for the visitor

/* ---------- libraries, loaded only once a file is chosen ---------- */
const once = {};
const script = src => once[src] ||= new Promise((ok, no) => {
  const s = el('script', { src: BASE + src, onload: ok, onerror: () => { delete once[src]; no(new Say('Part of this page did not load. Check your connection and try again.')); } });
  document.head.append(s);
});
const pdfLib = async () => { await script('pdf-lib.min.js'); return window.PDFLib; };
const zipLib = async () => { await script('jszip.min.js'); return window.JSZip; };
const pdfJs = async () => {
  const m = await import('./pdf.js');
  m.GlobalWorkerOptions.workerSrc = BASE + 'pdf.worker.js';
  return m;
};

/* ---------- helpers ---------- */
const size = n => n >= 1e6 ? (n / 1e6).toFixed(n < 1e7 ? 2 : 1).replace(/\.?0+$/, '') + ' MB' : Math.max(1, Math.round(n / 1000)) + ' KB';
const stem = name => name.replace(/\.[^.]+$/, '') || 'document';
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const isPdf = f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
const isImage = f => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|gif|bmp)$/i.test(f.name);
const picked = name => $(`input[name="${name}"]:checked`)?.value;
// Lets the page redraw. When the tab is hidden, timers are slowed to one a second, so use a message instead.
const breathe = () => new Promise(r => { if (!document.hidden) return setTimeout(r); const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); });
const toBlob = (c, type, q) => new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Say('Your browser ran out of memory. Try fewer or smaller files.')), type, q));
function canvas(w, h) { const c = el('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; }
function drop(c) { c.width = c.height = 0; } // frees memory straight away on phones

async function openForEdit(file) {
  const { PDFDocument, EncryptedPDFError } = await pdfLib();
  try { return await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false }); }
  catch (e) {
    if (e instanceof EncryptedPDFError || /encrypt/i.test(e.message)) throw new Say(`“${file.name}” is locked with a password or permissions. Save an unlocked copy first.`);
    throw new Say(`“${file.name}” could not be opened. It may be damaged, or not really a PDF.`);
  }
}
async function openForView(file) {
  const lib = await pdfJs();
  try {
    return await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), cMapUrl: BASE + 'cmaps/', cMapPacked: true, standardFontDataUrl: BASE + 'standard_fonts/', isEvalSupported: false }).promise;
  } catch (e) {
    if (e.name === 'PasswordException') throw new Say(`“${file.name}” needs a password to open. Save an unlocked copy first.`);
    throw new Say(`“${file.name}” could not be opened. It may be damaged, or not really a PDF.`);
  }
}
async function drawPage(page, scale) {
  const base = page.getViewport({ scale: 1 });
  scale = Math.min(scale, Math.sqrt(MAX_PIXELS / (base.width * base.height)));
  const view = page.getViewport({ scale });
  const c = canvas(view.width, view.height);
  const ctx = c.getContext('2d', { alpha: false });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: view }).promise;
  return c;
}

/* ---------- photos ---------- */
function exifOrientation(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 4 || v.getUint16(0) !== 0xffd8) return 1;
  let p = 2;
  while (p + 4 < b.length) {
    const mark = v.getUint16(p), len = v.getUint16(p + 2);
    if (mark === 0xffda || (mark & 0xff00) !== 0xff00) break;
    if (mark === 0xffe1 && p + 18 < b.length && v.getUint32(p + 4) === 0x45786966) {
      const t = p + 10, le = v.getUint16(t) === 0x4949, ifd = t + v.getUint32(t + 4, le);
      if (ifd + 2 > b.length) return 1;
      for (let i = 0, n = v.getUint16(ifd, le); i < n && ifd + 14 + i * 12 <= b.length; i++)
        if (v.getUint16(ifd + 2 + i * 12, le) === 0x112) return v.getUint16(ifd + 10 + i * 12, le);
      return 1;
    }
    p += 2 + len;
  }
  return 1;
}
async function decode(file) {
  const url = URL.createObjectURL(file);
  try { const i = new Image(); i.src = url; await i.decode(); return i; }
  catch { throw new Say(/\.hei[cf]$/i.test(file.name) ? `Your browser can’t read “${file.name}” because it is an iPhone HEIC photo. Save it as JPG first, or open this page in Safari.` : `“${file.name}” is not a picture this browser can read.`); }
  finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
async function addPhotoPage(doc, file, { turn = 0, paper = 'fit', margin = 0, small = false } = {}) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8, png = bytes[0] === 0x89 && bytes[1] === 0x50;
  let pic;
  if (!turn && !small && ((jpeg && exifOrientation(bytes) === 1) || (png && bytes.length < 3e6)))
    try { pic = jpeg ? await doc.embedJpg(bytes) : await doc.embedPng(bytes); } catch { pic = null; }
  if (!pic) {
    const img = await decode(file), side = turn % 180 !== 0;
    const k = Math.min(1, (small ? 1800 : 4000) / Math.max(img.naturalWidth, img.naturalHeight), Math.sqrt(MAX_PIXELS / (img.naturalWidth * img.naturalHeight)));
    const w = img.naturalWidth * k, h = img.naturalHeight * k, c = canvas(side ? h : w, side ? w : h), g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.translate(c.width / 2, c.height / 2); g.rotate(turn * Math.PI / 180); g.drawImage(img, -w / 2, -h / 2, w, h);
    pic = await doc.embedJpg(await (await toBlob(c, 'image/jpeg', small ? 0.72 : 0.92)).arrayBuffer());
    drop(c);
  }
  const wide = pic.width > pic.height;
  let W, H;
  if (paper === 'fit') { const k = 842 / Math.max(pic.width, pic.height); W = pic.width * k + margin * 2; H = pic.height * k + margin * 2; }
  else { [W, H] = paper === 'letter' ? [612, 792] : [595.28, 841.89]; if (wide) [W, H] = [H, W]; }
  const k = Math.min((W - margin * 2) / pic.width, (H - margin * 2) / pic.height), w = pic.width * k, h = pic.height * k;
  doc.addPage([W, H]).drawImage(pic, { x: (W - w) / 2, y: (H - h) / 2, width: w, height: h });
}

/* ---------- shared page parts ---------- */
const ui = { drop: $('#drop'), input: $('#file'), panel: $('#panel'), status: $('#status'), go: $('#go'), done: $('#done'), list: $('#files') };
let busy = false, links = [], ready = () => true;
function say(text, bad) { ui.status.className = 'status' + (bad ? ' bad' : ''); ui.status.textContent = text; }
function progress(text, part) {
  if (!$('.bar', ui.status)) { ui.status.className = 'status'; ui.status.replaceChildren(el('span'), el('div', { className: 'bar' }, el('i'))); }
  $('span', ui.status).textContent = text; $('i', ui.status).style.width = Math.round(part * 100) + '%';
}
function fail(e) { console.error(e); say(e instanceof Say ? e.message : 'Something went wrong with this file. Nothing was changed. Try again, or try a smaller file.', true); }
function clearDone() { ui.done.hidden = true; links.forEach(URL.revokeObjectURL); links = []; }
const link = blob => { const u = URL.createObjectURL(blob); links.push(u); return u; };
function showDone(title, note, blob, name, label = 'Download PDF') {
  clearDone(); say('');
  $('#done-title').textContent = title; $('#done-note').textContent = note;
  const row = $('#done-row'); row.replaceChildren();
  if (blob) {
    row.append(el('a', { className: 'btn', href: link(blob), download: name, textContent: label }));
    const file = new File([blob], name, { type: blob.type });
    if (matchMedia('(pointer:coarse)').matches && navigator.canShare?.({ files: [file] }))
      row.append(el('button', { className: 'btn second', type: 'button', textContent: 'Share', onclick: () => navigator.share({ files: [file] }).catch(() => {}) }));
  }
  ui.done.hidden = false; ui.done.focus({ preventScroll: true }); ui.done.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' });
}
async function run(job) {
  if (busy) return;
  busy = true; clearDone(); ui.panel.inert = ui.drop.inert = true; if (ui.go) ui.go.disabled = true;
  try { await job(); } catch (e) { fail(e); }
  busy = false; ui.panel.inert = ui.drop.inert = false; if (ui.go) ui.go.disabled = !ready();
}
function takeFiles(onFiles) {
  const send = l => { const f = [...l]; if (f.length && !busy) { clearDone(); say(''); Promise.resolve(onFiles(f)).catch(fail); } };
  ui.input.onchange = () => { const f = [...ui.input.files]; ui.input.value = ''; send(f); };
  addEventListener('dragover', e => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); ui.drop.classList.add('over'); } });
  addEventListener('dragleave', e => { if (!e.relatedTarget) ui.drop.classList.remove('over'); });
  addEventListener('drop', e => { if (e.dataTransfer?.files.length) { e.preventDefault(); ui.drop.classList.remove('over'); send(e.dataTransfer.files); } });
  ui.panel.addEventListener('change', clearDone);
}
const opened = text => { ui.drop.classList.add('slim'); $('.btn', ui.drop).textContent = text; ui.panel.hidden = false; };

// A list the visitor can put in order
function orderList({ min, turnable }) {
  const items = [];
  ready = () => items.length >= min;
  function draw() {
    ui.list.replaceChildren(...items.map((it, i) => {
      const pic = el('div', { className: 'pic' });
      if (it.url) { const im = el('img', { src: it.url, alt: '', onerror: () => pic.replaceChildren('IMG') }); im.style.transform = `rotate(${it.turn}deg)`; pic.append(im); } else pic.append('PDF');
      const act = (k, label, off, fn) => { const b = el('button', { className: 'icon', type: 'button', disabled: off, innerHTML: `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[k]}</svg>`, onclick: () => { clearDone(); fn(); draw(); const row = ui.list.children[items.indexOf(it)]; const again = row && $(`[data-k=${k}]:enabled`, row); (again || row && $('.icon:enabled', row) || ui.input).focus(); } }); b.dataset.k = k; b.setAttribute('aria-label', `${label} ${it.file.name}`); b.title = label; return b; };
      const move = d => () => { items.splice(i, 1); items.splice(i + d, 0, it); };
      const icons = el('div', { className: 'icons' });
      if (turnable) icons.append(act('turn', 'Rotate', false, () => { it.turn = (it.turn + 90) % 360; }));
      icons.append(act('up', 'Move up', i === 0, move(-1)), act('down', 'Move down', i === items.length - 1, move(1)),
        act('remove', 'Remove', false, () => { items.splice(i, 1); if (it.url) URL.revokeObjectURL(it.url); }));
      return el('li', {}, pic, el('div', { className: 'name' }, el('b', { textContent: it.file.name }), el('span', { textContent: size(it.file.size) })), icons);
    }));
    ui.go.disabled = !ready();
    ui.panel.hidden = !items.length;
  }
  return { items, add(files) { for (const file of files) items.push({ file, turn: 0, url: isPdf(file) ? null : URL.createObjectURL(file) }); draw(); } };
}

/* ---------- the tools ---------- */
const tools = {
  jpg() {
    const list = orderList({ min: 1, turnable: true });
    takeFiles(files => {
      const good = files.filter(f => isImage(f) && !isPdf(f));
      if (good.length) { opened('Add more photos'); list.add(good); }
      if (good.length < files.length) say('Only pictures can go in here. Other files were left out.', true);
    });
    ui.go.onclick = () => run(async () => {
      const { PDFDocument } = await pdfLib(), doc = await PDFDocument.create(), n = list.items.length;
      for (const [i, it] of list.items.entries()) {
        progress(`Adding photo ${i + 1} of ${n}`, i / n); await breathe();
        await addPhotoPage(doc, it.file, { turn: it.turn, paper: picked('paper'), margin: +picked('margin'), small: $('#small').checked });
      }
      const out = new Blob([await doc.save()], { type: 'application/pdf' });
      showDone('Your PDF is ready', `${plural(n, 'page')}, ${size(out.size)}.`, out, n === 1 ? stem(list.items[0].file.name) + '.pdf' : 'photos.pdf');
    });
  },

  merge() {
    const list = orderList({ min: 2 });
    takeFiles(files => {
      const good = files.filter(f => isPdf(f) || isImage(f));
      if (good.length) { opened('Add more files'); list.add(good); }
      if (good.length < files.length) say('Only PDFs and pictures can be merged here. Other files were left out.', true);
      else if (list.items.length === 1) say('Add at least one more file to merge.');
    });
    ui.go.onclick = () => run(async () => {
      const { PDFDocument } = await pdfLib(), doc = await PDFDocument.create(), n = list.items.length;
      for (const [i, { file }] of list.items.entries()) {
        progress(`Adding file ${i + 1} of ${n}`, i / n); await breathe();
        if (!isPdf(file)) { await addPhotoPage(doc, file, { paper: 'a4' }); continue; }
        const src = await openForEdit(file);
        flattenForm(src);
        (await doc.copyPages(src, src.getPageIndices())).forEach(p => doc.addPage(p));
      }
      const out = new Blob([await doc.save()], { type: 'application/pdf' });
      showDone('Your PDF is ready', `${n} files joined into ${plural(doc.getPageCount(), 'page')}, ${size(out.size)}.`, out, 'merged.pdf');
    });
  },

  split() {
    let file, total = 0, view, watch, on = new Set();
    const box = $('#range'), grid = $('#pages');
    ready = () => !!file && (picked('how') === 'each' || on.size > 0);
    const text = () => { const a = [...on].sort((x, y) => x - y), out = []; for (let i = 0; i < a.length; i++) { let j = i; while (a[j + 1] === a[j] + 1) j++; out.push(j > i ? `${a[i]}-${a[j]}` : a[i]); i = j; } return out.join(', '); };
    const paint = () => { [...grid.children].forEach((b, i) => b.setAttribute('aria-pressed', on.has(i + 1))); ui.go.disabled = !ready(); };
    box.oninput = () => {
      clearDone(); on = new Set(); let wrong = false;
      for (const part of box.value.split(/[,;\s]+(?![-–])/).filter(Boolean)) {
        const m = part.match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/); if (!m) { wrong = true; continue; }
        let a = +m[1], b = +(m[2] || m[1]); if (a > b) [a, b] = [b, a];
        if (a < 1 || b > total) wrong = true;
        for (let p = Math.max(1, a); p <= Math.min(b, total); p++) on.add(p);
      }
      say(wrong ? `Use page numbers from 1 to ${total}, like 1-3, 5.` : '', wrong); paint();
    };
    document.querySelectorAll('input[name=how]').forEach(r => r.onchange = () => { $('#choose').hidden = picked('how') === 'each'; ui.go.textContent = picked('how') === 'each' ? 'Split every page' : 'Save chosen pages'; ui.go.disabled = !ready(); });
    takeFiles(async files => {
      const f = files.find(isPdf); if (!f) throw new Say('Choose a PDF file.');
      say('Opening…');
      const v = await openForView(f);
      watch?.disconnect(); view?.destroy(); view = v; file = f; total = v.numPages; on = new Set(); box.value = '';
      opened('Choose a different PDF'); say('');
      $('#picked').textContent = `${f.name}, ${plural(total, 'page')}, ${size(f.size)}`;
      let chain = Promise.resolve();
      watch = new IntersectionObserver(es => es.forEach(e => {
        if (!e.isIntersecting) return; watch.unobserve(e.target);
        chain = chain.then(async () => { if (view !== v) return; const p = await v.getPage(+e.target.dataset.n), s = p.getViewport({ scale: 1 }); const c = await drawPage(p, 240 / Math.max(s.width, s.height)); $('.sheet', e.target).replaceChildren(c); }).catch(() => {});
      }), { root: grid, rootMargin: '300px' });
      grid.replaceChildren(...Array.from({ length: total }, (_, i) => {
        const b = el('button', { type: 'button', onclick: () => { clearDone(); say(''); on.has(i + 1) ? on.delete(i + 1) : on.add(i + 1); box.value = text(); paint(); } }, el('div', { className: 'sheet' }), `${i + 1}`);
        b.dataset.n = i + 1; b.setAttribute('aria-label', `Page ${i + 1}`); watch.observe(b); return b;
      }));
      paint();
    });
    ui.go.onclick = () => run(async () => {
      progress('Splitting', 0); await breathe();
      const { PDFDocument } = await pdfLib(), src = await openForEdit(file), name = stem(file.name);
      flattenForm(src);
      const make = async idx => { const d = await PDFDocument.create(); (await d.copyPages(src, idx)).forEach(p => d.addPage(p)); return d.save(); };
      if (picked('how') === 'pick') {
        const idx = [...on].sort((a, b) => a - b).map(p => p - 1);
        const out = new Blob([await make(idx)], { type: 'application/pdf' });
        showDone('Your pages are ready', `${plural(idx.length, 'page')}, ${size(out.size)}. The original file has not changed.`, out, `${name}-pages.pdf`);
      } else {
        const Zip = await zipLib(), zip = new Zip(), pad = String(total).length;
        for (let i = 0; i < total; i++) { progress(`Page ${i + 1} of ${total}`, i / total); await breathe(); zip.file(`${name}-${String(i + 1).padStart(pad, '0')}.pdf`, await make([i])); }
        const out = await zip.generateAsync({ type: 'blob', mimeType: 'application/zip' });
        showDone('Your pages are ready', `${plural(total, 'PDF')} in one ZIP file, ${size(out.size)}. The original file has not changed.`, out, `${name}-pages.zip`, 'Download ZIP');
      }
    });
  },

  tojpg() {
    let file; const grid = $('#pages'); ready = () => !!file;
    takeFiles(async files => {
      const f = files.find(isPdf); if (!f) throw new Say('Choose a PDF file.');
      file = f; opened('Choose a different PDF'); $('#picked').textContent = `${f.name}, ${size(f.size)}`; ui.go.disabled = false;
    });
    ui.go.onclick = () => run(async () => {
      grid.replaceChildren(); progress('Opening', 0);
      const doc = await openForView(file), n = doc.numPages, dpi = +picked('dpi'), name = stem(file.name), pad = String(n).length, out = [];
      try {
        for (let i = 1; i <= n; i++) {
          progress(`Page ${i} of ${n}`, (i - 1) / n); await breathe();
          const page = await doc.getPage(i), c = await drawPage(page, dpi / 72);
          out.push({ name: n === 1 ? `${name}.jpg` : `${name}-${String(i).padStart(pad, '0')}.jpg`, blob: await toBlob(c, 'image/jpeg', 0.9) });
          drop(c); page.cleanup();
        }
      } finally { doc.destroy(); }
      if (n === 1) showDone('Your picture is ready', `1 JPG, ${size(out[0].blob.size)}.`, out[0].blob, out[0].name, 'Download JPG');
      else {
        const Zip = await zipLib(), zip = new Zip(); out.forEach(o => zip.file(o.name, o.blob, { compression: 'STORE' }));
        const all = await zip.generateAsync({ type: 'blob', mimeType: 'application/zip' });
        showDone('Your pictures are ready', `${n} JPGs, ${size(all.size)} in total. Take them all, or tap the ones you want below.`, all, `${name}-jpg.zip`, 'Download all as ZIP');
        grid.replaceChildren(...out.map((o, i) => { const u = link(o.blob), a = el('a', { href: u, download: o.name }, el('div', { className: 'sheet' }, el('img', { src: u, alt: '', loading: 'lazy' })), `Page ${i + 1}`); a.setAttribute('aria-label', `Download page ${i + 1}`); return a; }));
      }
    });
  },

  compress() {
    let file; ready = () => !!file;
    takeFiles(async files => {
      const f = files.find(isPdf); if (!f) throw new Say('Choose a PDF file.');
      file = f; opened('Choose a different PDF'); $('#picked').textContent = `${f.name}, ${size(f.size)}`; ui.go.disabled = false;
    });
    const limits = () => { $('#flat').hidden = !+picked('goal'); };
    document.querySelectorAll('input[name=goal]').forEach(r => r.onchange = limits); limits();
    ui.go.onclick = () => run(async () => {
      const goal = +picked('goal') * 1000, steps = [[2000, 0.75], [1600, 0.65], [1350, 0.58], [1150, 0.5], [1000, 0.45], [880, 0.4], [800, 0.36], [800, 0.28]];
      let best = null, flat = false, tries = 0, over = -1, fits = -1;
      if (goal && file.size <= goal) { showDone('It is already small enough', `Your PDF is ${size(file.size)}, which is under ${size(goal)}. You can send it as it is.`); return; }
      for (let i = goal ? 0 : 1; i < steps.length; i++) {
        const bytes = await shrink(file, ...steps[i], goal ? `Try ${++tries}: ` : '');
        if (!best || bytes.length < best.length) best = bytes;
        if (!goal || best.length <= goal) { fits = i; break; }
        over = i;
        // a long way off: skip ahead, but always finish on the smallest setting
        if (bytes.length > goal * 2 && i < steps.length - 3) i++;
      }
      // small limits: the steps are coarse, so look between the last two for the sharpest version that still fits
      if (goal && goal <= 200000 && fits > 0 && over >= 0) {
        for (let lo = over, hi = fits, n = 0; n < 4; n++) {
          const t = (lo + hi) / 2, a = steps[Math.floor(t)], b = steps[Math.ceil(t)], f = t - Math.floor(t), mix = j => a[j] + (b[j] - a[j]) * f;
          const bytes = await shrink(file, Math.round(mix(0)), mix(1), `Try ${++tries}: `);
          if (bytes.length <= goal) { hi = t; if (bytes.length > best.length) best = bytes; } else lo = t;
        }
      }
      if (goal && best.length > goal && $('#pics').checked) {
        for (const s of [[150, 0.65], [110, 0.55], [85, 0.45]]) {
          const bytes = await flatten(file, ...s);
          if (bytes.length < best.length) { best = bytes; flat = true; }
          if (best.length <= goal) break;
        }
      }
      if (best.length >= file.size * 0.97) { showDone('This PDF is already small', `It is ${size(file.size)} and there is almost nothing left to remove, so we made no new file.${goal && !$('#pics').checked ? ' To go further, tick “Turn pages into pictures” and try again.' : ''}`); return; }
      const out = new Blob([best], { type: 'application/pdf' }), saved = Math.round((1 - out.size / file.size) * 100);
      const miss = goal && out.size > goal, pics = flat ? ' The pages are now pictures, so the text can’t be selected.' : '';
      showDone(miss ? 'Smaller, but still over your limit' : 'Your smaller PDF is ready',
        `${size(file.size)} is now ${size(out.size)}, which is ${saved}% smaller.${pics}${miss ? ` We could not reach ${size(goal)}.${$('#pics').checked ? ' Try splitting it into two files.' : ' Tick “Turn pages into pictures” to go further.'}` : ' Open it and check it is clear enough before you send it.'}`, out, `${stem(file.name)}-small.pdf`);
    });
  }
};

// Filled-in form answers are drawn onto the page so that they survive being copied to a new file
function flattenForm(doc) {
  try { const form = doc.getForm(); if (!form.getFields().length) return; form.flatten(); } catch (e) { console.warn('Form left as it was', e); }
  // pdf-lib leaves links to the removed boxes behind, so clear them out
  const name = window.PDFLib.PDFName.of('Annots');
  for (const p of doc.getPages()) { const a = p.node.lookup(name); if (a?.size) for (let i = a.size() - 1; i >= 0; i--) if (!a.lookup(i)) a.remove(i); }
}

/* ---------- making PDFs smaller ---------- */
// Redraws the pictures inside the PDF at a lower size. Text and lines are not touched.
async function shrink(file, maxSide, quality, prefix) {
  const doc = await openForEdit(file), { PDFName, PDFRawStream, PDFRef, PDFArray, PDFNumber, decodePDFRawStream } = await pdfLib();
  const N = s => PDFName.of(s), all = doc.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream && o.dict.lookup(N('Subtype')) === N('Image'));
  const masks = new Set();
  for (const [, o] of all) for (const k of ['SMask', 'Mask']) { const r = o.dict.get(N(k)); if (r instanceof PDFRef) masks.add(r.toString()); }
  for (const [i, [ref, o]] of all.entries()) {
    progress(`${prefix}picture ${i + 1} of ${all.length}`.replace(/^./, c => c.toUpperCase()), i / all.length); await breathe();
    try {
      const d = o.dict;
      if (masks.has(ref.toString()) || o.contents.length < 15000 || d.get(N('Decode')) || d.get(N('ImageMask')) || d.lookup(N('Mask')) instanceof PDFArray) continue;
      let filter = d.lookup(N('Filter')); if (filter instanceof PDFArray) { if (filter.size() !== 1) continue; filter = filter.lookup(0); }
      const w = d.lookup(N('Width')).asNumber(), h = d.lookup(N('Height')).asNumber();
      const parts = colours(d.lookup(N('ColorSpace')), N, PDFArray);
      if (!parts || w * h > 60e6) continue;
      let source;
      if (filter === N('DCTDecode')) source = await createImageBitmap(new Blob([withoutExif(o.contents)], { type: 'image/jpeg' }));
      else if (filter === N('FlateDecode') && d.lookup(N('BitsPerComponent'))?.asNumber() === 8 && w * h <= MAX_PIXELS) source = pixels(decodePDFRawStream(o).decode(), w, h, parts, d.lookup(N('DecodeParms')), N, PDFArray);
      if (!source) continue;
      const k = Math.min(1, maxSide / Math.max(w, h)), c = canvas(w * k, h * k), g = c.getContext('2d', { alpha: false });
      g.imageSmoothingQuality = 'high'; g.drawImage(source, 0, 0, c.width, c.height);
      source.close ? source.close() : drop(source);
      const bytes = new Uint8Array(await (await toBlob(c, 'image/jpeg', quality)).arrayBuffer());
      const cw = c.width, ch = c.height; drop(c);
      if (bytes.length > o.contents.length * 0.92) continue;
      d.set(N('Width'), PDFNumber.of(cw)); d.set(N('Height'), PDFNumber.of(ch)); d.set(N('BitsPerComponent'), PDFNumber.of(8));
      d.set(N('Filter'), N('DCTDecode')); d.delete(N('DecodeParms'));
      if (parts !== 3) d.set(N('ColorSpace'), N('DeviceRGB'));
      doc.context.assign(ref, PDFRawStream.of(d, bytes));
    } catch (e) { console.warn('One picture was left as it was', e); }
  }
  progress('Saving', 1); await breathe();
  return doc.save({ useObjectStreams: true, updateFieldAppearances: false });
}
function colours(cs, N, PDFArray) {
  if (cs === N('DeviceRGB')) return 3;
  if (cs === N('DeviceGray')) return 1;
  if (cs instanceof PDFArray) {
    const kind = cs.lookup(0);
    if (kind === N('ICCBased')) { const n = cs.lookup(1).dict.lookup(N('N')).asNumber(); return n === 3 || n === 1 ? n : 0; }
    if (kind === N('CalRGB')) return 3;
    if (kind === N('CalGray')) return 1;
  }
  return 0; // print colours and palettes are left alone
}
function withoutExif(b) { // PDF readers ignore the camera's rotation note, so the browser must too
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), keep = [b.subarray(0, 2)]; let p = 2;
  while (p + 4 < b.length) {
    const m = v.getUint16(p); if (m === 0xffda || (m & 0xff00) !== 0xff00) break;
    const end = p + 2 + v.getUint16(p + 2); if (m !== 0xffe1) keep.push(b.subarray(p, end)); p = end;
  }
  keep.push(b.subarray(p)); return new Blob(keep);
}
function pixels(raw, w, h, n, parms, N, PDFArray) {
  if (parms instanceof PDFArray) parms = parms.lookup(0);
  const pred = parms?.lookup?.(N('Predictor'))?.asNumber() || 1, row = w * n;
  if (pred > 1) {
    if (pred < 10 || (parms.lookup(N('Columns'))?.asNumber() || 1) !== w || (parms.lookup(N('Colors'))?.asNumber() || 1) !== n) return null;
    const out = new Uint8Array(row * h);
    for (let y = 0, s = 0; y < h; y++) {
      const t = raw[s++], o = y * row;
      for (let x = 0; x < row; x++) {
        const a = x >= n ? out[o + x - n] : 0, b = y ? out[o + x - row] : 0, c = x >= n && y ? out[o + x - row - n] : 0;
        let add = 0;
        if (t === 1) add = a; else if (t === 2) add = b; else if (t === 3) add = (a + b) >> 1;
        else if (t === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        out[o + x] = raw[s++] + add;
      }
    }
    raw = out;
  }
  if (raw.length < row * h) return null;
  const c = canvas(w, h), g = c.getContext('2d'), im = g.createImageData(w, h), d = im.data;
  for (let i = 0, p = 0; i < w * h; i++) { const o = i * 4; if (n === 3) { d[o] = raw[p++]; d[o + 1] = raw[p++]; d[o + 2] = raw[p++]; } else d[o] = d[o + 1] = d[o + 2] = raw[p++]; d[o + 3] = 255; }
  g.putImageData(im, 0, 0); return c;
}
// Last resort: each page becomes one picture
async function flatten(file, dpi, quality) {
  const { PDFDocument } = await pdfLib(), src = await openForView(file), out = await PDFDocument.create();
  try {
    for (let i = 1; i <= src.numPages; i++) {
      progress(`Turning page ${i} of ${src.numPages} into a picture`, (i - 1) / src.numPages); await breathe();
      const page = await src.getPage(i), v = page.getViewport({ scale: 1 }), c = await drawPage(page, dpi / 72);
      const pic = await out.embedJpg(await (await toBlob(c, 'image/jpeg', quality)).arrayBuffer()); drop(c); page.cleanup();
      out.addPage([v.width, v.height]).drawImage(pic, { x: 0, y: 0, width: v.width, height: v.height });
    }
  } finally { src.destroy(); }
  return out.save();
}

tools[document.body.dataset.tool]?.();
addEventListener('beforeunload', e => { if (busy) e.preventDefault(); });
