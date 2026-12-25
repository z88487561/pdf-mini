import * as pdfjs from '../lib/pdfjs/pdf.min.mjs';

const dir = (p) => new URL('../lib/pdfjs/' + p, import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = dir('pdf.worker.min.mjs');
const $ = (id) => document.getElementById(id);
let statusTimer;
const say = (t) => {
  $('status').textContent = t;
  $('status').hidden = !t;
  clearTimeout(statusTimer);
  if (t) statusTimer = setTimeout(() => { $('status').hidden = true; }, 5000);
};
const native = window.Capacitor?.isNativePlatform?.() ? window.Capacitor.Plugins : null;
let doc, task, name, size, shared = [], currentPdfBytes, currentPdfName, busy = false;
let processingWakeLock = null;

async function keepScreenAwake() {
  try {
    if (navigator.wakeLock?.request) processingWakeLock = await navigator.wakeLock.request('screen');
  } catch (_) {}
}

async function releaseScreenWakeLock() {
  try { await processingWakeLock?.release(); } catch (_) {}
  processingWakeLock = null;
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && busy && !processingWakeLock) keepScreenAwake();
});

const processingYield = () => new Promise((resolve) => setTimeout(resolve, 0));

function lock(on) {
  busy = on;
  $('file').disabled = on;
  $('zip').disabled = $('shrink').disabled = on || !doc;
}

function openPicker() {
  if (!busy) $('file').click();
}
$('openBtn').onclick = openPicker;
$('openIcon').onclick = openPicker;

const closeMenu = () => {
  $('toolsMenu').classList.remove('open');
  $('menuBackdrop').classList.remove('open');
  $('toolsMenu').setAttribute('aria-hidden', 'true');
};
$('menuBtn').onclick = () => {
  $('toolsMenu').classList.toggle('open');
  $('menuBackdrop').classList.toggle('open');
  $('toolsMenu').setAttribute('aria-hidden', $('toolsMenu').classList.contains('open') ? 'false' : 'true');
};
$('menuBackdrop').onclick = closeMenu;

async function open(data, fileName) {
  if (busy) return say('處理中，完成後請再開一次檔案。');
  await task?.destroy();
  doc = null; shared = []; near.disconnect(); $('pages').replaceChildren(); $('pwform').hidden = true;
  setZoom(1);
  lock(false);
  currentPdfBytes = new Uint8Array(data);
  currentPdfName = fileName;
  name = fileName.replace(/\.pdf$/i, ''); size = data.length;
  $('title').textContent = fileName;
  $('title').title = fileName;
  $('meta').textContent = '開啟中…';
  $('empty').hidden = true;
  say('開啟中…');
  const t = task = pdfjs.getDocument({
    data, isEvalSupported: false, cMapUrl: dir('cmaps/'), cMapPacked: true,
    standardFontDataUrl: dir('standard_fonts/'), wasmUrl: dir('wasm/'), iccUrl: dir('iccs/'),
  });
  t.onPassword = (submit, reason) => {
    $('pwform').hidden = false;
    say(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD ? '密碼不對，請再試一次。' : '這個檔案有密碼。');
    $('pwform').onsubmit = (e) => {
      e.preventDefault();
      $('pwform').hidden = true;
      submit($('pw').value);
      $('pw').value = '';
    };
  };
  try {
    const d = await t.promise;
    if (t !== task) return;
    doc = d; lock(false); preview();
    $('meta').textContent = `${doc.numPages} 頁 · ${kb(size)}`;
    say(`${fileName}\n${doc.numPages} 頁，${kb(size)}`);
  } catch (e) {
    if (t === task) {
      $('empty').hidden = false;
      $('title').textContent = 'PDF 小工具';
      $('title').removeAttribute('title');
      $('meta').textContent = '尚未開啟檔案';
      say('無法開啟：' + e.message);
    }
  }
}

// Preview: only pages near the screen keep a canvas, so large files stay light.
const near = new IntersectionObserver((entries) => entries.forEach(async ({ target: box, isIntersecting }) => {
  box.dataset.on = isIntersecting ? '1' : '';
  if (!isIntersecting) return box.replaceChildren();
  if (box.firstChild) return;
  const canvas = document.createElement('canvas');
  box.append(canvas);
  try {
    const page = await doc.getPage(+box.dataset.n);
    const pt = page.getViewport({ scale: 1 });
    const width = box.clientWidth * Math.min(devicePixelRatio * 1.5, 4);
    const viewport = page.getViewport({ scale: Math.min(width / pt.width, 4000 / pt.height) });
    if (!box.dataset.on || canvas.parentNode !== box) return;
    box.style.aspectRatio = `${pt.width} / ${pt.height}`;
    canvas.width = viewport.width; canvas.height = viewport.height;
    await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport, background: '#fff' }).promise;
  } catch (e) {
    console.warn('preview failed', e);
  }
}), { rootMargin: '100% 0px' });

function preview() {
  for (let n = 1; n <= doc.numPages; n++) {
    const box = document.createElement('div');
    box.dataset.n = n;
    box.style.aspectRatio = '210 / 297';
    $('pages').append(box);
    near.observe(box);
  }
  requestAnimationFrame(updateStageHeight);
}

let zoom = 1;
function updateStageHeight() {
  const naturalHeight = $('pages').scrollHeight;
  const naturalWidth = $('viewer').clientWidth;
  $('stage').style.height = Math.ceil(naturalHeight * zoom) + 'px';
  $('stage').style.width = Math.ceil(naturalWidth * zoom) + 'px';
  $('pages').style.width = naturalWidth + 'px';
  $('pages').style.transform = `scale(${zoom})`;
}
function setZoom(next, anchorX, anchorY) {
  const oldZoom = zoom;
  const oldAnchorX = anchorX ?? $('viewer').clientWidth / 2;
  const oldAnchorY = anchorY ?? $('viewer').clientHeight / 2;
  const contentX = ($('viewer').scrollLeft + oldAnchorX) / oldZoom;
  const contentY = ($('viewer').scrollTop + oldAnchorY) / oldZoom;
  zoom = Math.max(.75, Math.min(4, next));
  $('pages').style.transform = `scale(${zoom})`;
  updateStageHeight();
  $('viewer').scrollLeft = contentX * zoom - oldAnchorX;
  $('viewer').scrollTop = contentY * zoom - oldAnchorY;
}

const pointers = new Map();
let pinchStartDistance = 0;
let pinchStartZoom = 1;
$('viewer').addEventListener('pointerdown', (e) => {
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinchStartDistance = Math.hypot(a.x - b.x, a.y - b.y);
    pinchStartZoom = zoom;
  }
});
$('viewer').addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) {
    e.preventDefault();
    const [a, b] = [...pointers.values()];
    const distance = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchStartDistance) {
      const rect = $('viewer').getBoundingClientRect();
      setZoom(pinchStartZoom * distance / pinchStartDistance, (a.x + b.x) / 2 - rect.left, (a.y + b.y) / 2 - rect.top);
    }
  }
}, { passive: false });
const endPointer = (e) => pointers.delete(e.pointerId);
$('viewer').addEventListener('pointerup', endPointer);
$('viewer').addEventListener('pointercancel', endPointer);
new ResizeObserver(() => requestAnimationFrame(updateStageHeight)).observe($('viewer'));

const kb = (n) => n < 1048576 ? Math.round(n / 1024) + ' KB' : (n / 1048576).toFixed(2) + ' MB';

async function render(n, dpi, quality) {
  const page = await doc.getPage(n);
  const pt = page.getViewport({ scale: 1 });
  const scale = dpi;
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width); canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext('2d');
  // 'print' keeps pdf.js off requestAnimationFrame, which Android slows down when the screen isn't touched.
  await page.render({ canvas, canvasContext: ctx, viewport, background: '#fff', intent: 'print' }).promise;
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', quality));
  canvas.width = canvas.height = 0;
  page.cleanup();
  if (!blob) throw new Error('頁面太大，轉換失敗');
  return { blob, width: viewport.width, height: viewport.height };
}

const base64 = async (blob) => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let result = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    result += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(result);
};

// App: write to Documents/PDFmini and share the document URI directly. Browser: download.
async function save(blob, path) {
  if (!native) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = path.replaceAll('/', '_'); a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    return;
  }
  const data = await base64(blob);
  await native.Filesystem.writeFile({ path: 'PDFmini/' + path, data, directory: 'DOCUMENTS', recursive: true });
  if (native.Filesystem.getUri) {
    const { uri } = await native.Filesystem.getUri({ path: 'PDFmini/' + path, directory: 'DOCUMENTS' });
    shared.push(uri);
  } else {
    const { uri } = await native.Filesystem.writeFile({ path, data, directory: 'CACHE', recursive: true });
    shared.push(uri);
  }
}

async function run(job) {
  lock(true); shared = [];
  try {
    await keepScreenAwake();
    if (native) await native.Filesystem.requestPermissions().catch(() => {});
    await job(new Date().toISOString().replace(/\D/g, '').slice(4, 14));
  } catch (e) {
    say('失敗：' + e.message);
  } finally {
    await releaseScreenWakeLock();
    lock(false);
  }
}

$('zipScope').onchange = () => {
  $('zipPages').hidden = $('zipScope').value !== 'pages';
};

function currentPageNumber() {
  const viewerRect = $('viewer').getBoundingClientRect();
  const centerY = viewerRect.top + viewerRect.height / 2;
  let nearest = 1;
  let distance = Infinity;
  $('pages').querySelectorAll(':scope > div').forEach((box) => {
    const rect = box.getBoundingClientRect();
    const d = Math.abs((rect.top + rect.height / 2) - centerY);
    if (d < distance) {
      distance = d;
      nearest = Number(box.dataset.n);
    }
  });
  return nearest;
}

function parsePageSelection(input, total) {
  const pages = new Set();
  for (const part of input.split(',')) {
    const text = part.trim();
    if (!text) continue;
    const range = text.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!range) throw new Error('頁碼格式無效');
    const start = Number(range[1]);
    const end = range[2] ? Number(range[2]) : start;
    if (start < 1 || end > total || end < start) throw new Error(`頁碼需介於 1-${total}`);
    for (let n = start; n <= end; n++) pages.add(n);
  }
  if (!pages.size) throw new Error('請輸入頁碼');
  return [...pages].sort((a, b) => a - b);
}

function selectedZipPages() {
  if ($('zipScope').value === 'all') return Array.from({ length: doc.numPages }, (_, i) => i + 1);
  if ($('zipScope').value === 'current') return [currentPageNumber()];
  return parsePageSelection($('zipPages').value, doc.numPages);
}

$('zip').onclick = () => run(async (stamp) => {
  const folder = `${name}_${stamp}`;
  const pages = selectedZipPages();
  for (let index = 0; index < pages.length; index++) {
    const i = pages[index];
    say(`轉換中 ${index + 1} / ${pages.length}`);
    const { blob } = await render(i, 1.5, .5);
    await save(blob, `${folder}/${String(i).padStart(3, '0')}.jpg`);
    await processingYield();
  }
  say(native ? `已存到 文件/PDFmini/${folder}` : '已下載');
});

$('shrink').onclick = () => run(async (stamp) => {
  const scale = Number($('shrinkScale').value);
  const out = await window.PDFLib.PDFDocument.create();
  for (let i = 1; i <= doc.numPages; i++) {
    say(`壓縮中 ${i} / ${doc.numPages}`);
    const { blob, width, height } = await render(i, scale, .5);
    const img = await out.embedJpg(await blob.arrayBuffer());
    out.addPage([width, height]).drawImage(img, { x: 0, y: 0, width, height });
    await processingYield();
  }
  const bytes = await out.save();
  const result = `${kb(size)} → ${kb(bytes.length)}`;
  if (bytes.length >= size) return say(`${result}\n沒有變小，未儲存。請保留原檔或選更低的程度。`);
  const file = `${name}_small_${stamp}.pdf`;
  await save(new Blob([bytes], { type: 'application/pdf' }), file);
  say(`${result}\n${native ? '已存到 文件/PDFmini/' + file : '已下載'}\n新檔沒有密碼。`);
});

$('save').onclick = async () => {
  if (!currentPdfBytes) return say('尚未開啟 PDF');
  const blob = new Blob([currentPdfBytes], { type: 'application/pdf' });
  if (!native) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = currentPdfName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    say('已下載目前的 PDF');
    return;
  }
  try {
    await native.Filesystem.requestPermissions().catch(() => {});
    await native.Filesystem.writeFile({
      path: 'PDFmini/' + currentPdfName,
      data: await base64(blob),
      directory: 'DOCUMENTS',
      recursive: true,
    });
    say('已另存到 文件/PDFmini');
  } catch (e) {
    say('另存失敗：' + e.message);
  }
};

$('share').onclick = async () => {
  if (!currentPdfBytes) return say('尚未開啟 PDF');
  const blob = new Blob([currentPdfBytes], { type: 'application/pdf' });
  if (!native) {
    const file = new File([blob], currentPdfName, { type: 'application/pdf' });
    if (navigator.share && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
      try { await navigator.share({ files: [file] }); return; } catch (_) {}
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = currentPdfName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    return;
  }
  try {
    await native.Filesystem.requestPermissions().catch(() => {});
    const { uri } = await native.Filesystem.writeFile({
      path: currentPdfName,
      data: await base64(blob),
      directory: 'CACHE',
      recursive: true,
    });
    await native.Share.share({ files: [uri] });
  } catch (e) {
    say('分享失敗：' + e.message);
  }
};

$('file').onchange = async (e) => {
  const f = e.target.files[0];
  if (f) open(new Uint8Array(await f.arrayBuffer()), f.name);
  e.target.value = '';
};

// PDFs sent by "Open with" or "Share" (OpenedFilePlugin.java).
async function openUrl({ url } = {}) {
  if (!url) return;
  try {
    const { data } = await native.Filesystem.readFile({ path: url });
    const last = decodeURIComponent(url).split('/').pop();
    await open(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)), /\.pdf$/i.test(last) ? last : 'shared.pdf');
  } catch (e) {
    say('讀不到這個檔案，請先存到手機再開。');
  }
}
if (native) {
  native.OpenedFile.addListener('openedFile', openUrl);
  native.OpenedFile.getOpenedFile().then(openUrl);
}
