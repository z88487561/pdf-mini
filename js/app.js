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

// Diagnostic telemetry: records whether each expensive stage ran during/after touch activity.
const diagnostics = {
  version: 'android-touch-diagnostic-1', startedAt: new Date().toISOString(),
  events: [], jobs: [], touch: { down: 0, move: 0, up: 0, active: 0, lastAt: null, lastMoveAt: null },
  longTasks: [],
};
const diagNow = () => performance.now();
function touchSnapshot() {
  const now = Date.now();
  return {
    activePointers: diagnostics.touch.active,
    msSinceTouch: diagnostics.touch.lastAt == null ? null : now - diagnostics.touch.lastAt,
    msSinceMove: diagnostics.touch.lastMoveAt == null ? null : now - diagnostics.touch.lastMoveAt,
    moveEvents: diagnostics.touch.move,
  };
}
function recordStage(job, page, stage, started, extra = {}) {
  const entry = { job, page, stage, ms: Math.round((diagNow() - started) * 10) / 10,
    at: new Date().toISOString(), touch: touchSnapshot(), ...extra };
  diagnostics.events.push(entry);
  return entry;
}
function startStage(job, page, stage) { return { job, page, stage, start: diagNow(), touch: touchSnapshot() }; }
function endStage(token, extra = {}) {
  const entry = recordStage(token.job, token.page, token.stage, token.start, {
    touchAtStart: token.touch, ...extra,
  });
  return entry.ms;
}
const touchEventTypes = 'PointerEvent' in window
  ? ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']
  : ['touchstart', 'touchmove', 'touchend', 'touchcancel'];
for (const type of touchEventTypes) {
  window.addEventListener(type, () => {
    const t = diagnostics.touch;
    if (type === 'pointerdown' || type === 'touchstart') { t.down++; t.active = Math.max(1, t.active + 1); }
    if (type === 'pointermove' || type === 'touchmove') { t.move++; t.lastMoveAt = Date.now(); }
    if (type === 'pointerup' || type === 'pointercancel' || type === 'touchend' || type === 'touchcancel') { t.up++; t.active = Math.max(0, t.active - 1); }
    t.lastAt = Date.now();
  }, { passive: true, capture: true });
}
try {
  new PerformanceObserver((list) => {
    for (const item of list.getEntries()) diagnostics.longTasks.push({
      startTime: Math.round(item.startTime), duration: Math.round(item.duration * 10) / 10,
    });
  }).observe({ type: 'longtask', buffered: true });
} catch (_) {}
function diagnosticEnvironment() {
  return {
    userAgent: navigator.userAgent, platform: navigator.platform,
    language: navigator.language, hardwareConcurrency: navigator.hardwareConcurrency ?? null,
    deviceMemoryGB: navigator.deviceMemory ?? null, devicePixelRatio,
    screen: { width: screen.width, height: screen.height, pixelRatio: devicePixelRatio },
    visibilityState: document.visibilityState, nativeCapacitor: !!native,
    wakeLockSupported: !!navigator.wakeLock?.request,
    offscreenCanvasSupported: typeof OffscreenCanvas !== 'undefined',
    canvasToBlobSupported: !!HTMLCanvasElement.prototype.toBlob,
  };
}
async function downloadDiagnostics() {
  const report = { ...diagnostics, exportedAt: new Date().toISOString(), environment: diagnosticEnvironment(),
    touchSummary: { ...diagnostics.touch }, eventCount: diagnostics.events.length };
  const json = JSON.stringify(report, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const fileName = `pdf-mini-diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  if (native) {
    try {
      await native.Filesystem.requestPermissions().catch(() => {});
      const data = btoa(unescape(encodeURIComponent(json)));
      await native.Filesystem.writeFile({
        path: `PDFmini/Diagnostics/${fileName}`,
        data,
        directory: 'DOCUMENTS',
        recursive: true,
      });
      say(`診斷報告已匯出到 文件/PDFmini/Diagnostics（${diagnostics.events.length} 筆階段紀錄）`);
      return;
    } catch (e) {
      say(`診斷報告原生匯出失敗：${e.message}`);
      return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url;
  a.download = fileName;
  a.click(); setTimeout(() => URL.revokeObjectURL(url), 15000);
  say(`診斷報告已匯出（${diagnostics.events.length} 筆階段紀錄）`);
}
$('diagExport').onclick = downloadDiagnostics;
$('diagClear').onclick = () => {
  diagnostics.events.length = 0; diagnostics.jobs.length = 0; diagnostics.longTasks.length = 0;
  diagnostics.touch = { down: 0, move: 0, up: 0, active: 0, lastAt: null, lastMoveAt: null };
  say('診斷紀錄已清除');
};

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

async function render(n, dpi, quality, job = 'unknown') {
  let token = startStage(job, n, 'pdf_getPage');
  const page = await doc.getPage(n);
  endStage(token);
  const pt = page.getViewport({ scale: 1 });
  const scale = dpi;
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width); canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext('2d');
  token = startStage(job, n, 'pdfjs_render');
  // Print intent avoids PDF.js requestAnimationFrame scheduling for this render path.
  await page.render({ canvas, canvasContext: ctx, viewport, background: '#fff', intent: 'print' }).promise;
  endStage(token, { canvasWidth: canvas.width, canvasHeight: canvas.height, pixels: canvas.width * canvas.height });
  token = startStage(job, n, 'canvas_toBlob_jpeg');
  const blob = await new Promise((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error('Canvas JPEG 編碼失敗')), 'image/jpeg', quality));
  endStage(token, { outputBytes: blob.size, quality });
  canvas.width = canvas.height = 0;
  token = startStage(job, n, 'pdf_page_cleanup');
  page.cleanup();
  endStage(token);
  if (!blob) throw new Error('頁面太大，轉換失敗');
  return { blob, width: viewport.width, height: viewport.height };
}

const base64 = async (blob, job = 'save', page = null) => {
  let token = startStage(job, page, 'blob_arrayBuffer');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  endStage(token, { inputBytes: blob.size });
  token = startStage(job, page, 'base64_encode');
  let result = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    result += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  const encoded = btoa(result);
  endStage(token, { inputBytes: blob.size, outputChars: encoded.length });
  return encoded;
};

// App: write to Documents/PDFmini and share the document URI directly. Browser: download.
async function save(blob, path, jobType = 'save') {
  if (!native) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = path.replaceAll('/', '_'); a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    return;
  }
  const diagnosticTarget = jobType === 'jpg' ? path.split('/').pop() : null;
  const data = await base64(blob, jobType, diagnosticTarget);
  let token = startStage(jobType, diagnosticTarget, 'filesystem_writeFile_DOCUMENTS');
  await native.Filesystem.writeFile({ path: 'PDFmini/' + path, data, directory: 'DOCUMENTS', recursive: true });
  endStage(token, { inputBytes: blob.size, base64Chars: data.length });
  if (native.Filesystem.getUri) {
    token = startStage(jobType, diagnosticTarget, 'filesystem_getUri');
    const { uri } = await native.Filesystem.getUri({ path: 'PDFmini/' + path, directory: 'DOCUMENTS' });
    endStage(token);
    shared.push(uri);
  } else {
    token = startStage(jobType, diagnosticTarget, 'filesystem_writeFile_CACHE');
    const { uri } = await native.Filesystem.writeFile({ path, data, directory: 'CACHE', recursive: true });
    endStage(token, { inputBytes: blob.size, base64Chars: data.length });
    shared.push(uri);
  }
}

async function run(job, jobType = 'operation') {
  lock(true); shared = [];
  const jobRecord = { type: jobType, startedAt: new Date().toISOString(), document: { bytes: size, pages: doc?.numPages ?? null }, environment: diagnosticEnvironment(), touchAtStart: touchSnapshot() };
  diagnostics.jobs.push(jobRecord);
  try {
    await keepScreenAwake();
    if (native) await native.Filesystem.requestPermissions().catch(() => {});
    await job(new Date().toISOString().replace(/\D/g, '').slice(4, 14));
    jobRecord.result = 'success';
  } catch (e) {
    jobRecord.result = 'error'; jobRecord.error = e.message;
    say('失敗：' + e.message);
  } finally {
    jobRecord.endedAt = new Date().toISOString(); jobRecord.durationMs = Math.round((Date.now() - Date.parse(jobRecord.startedAt)) * 10) / 10;
    jobRecord.touchAtEnd = touchSnapshot(); jobRecord.touchTotals = { ...diagnostics.touch };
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
    const { blob } = await render(i, 1.5, .5, 'jpg');
    await save(blob, `${folder}/${String(i).padStart(3, '0')}.jpg`, 'jpg');
    await processingYield();
  }
  say(native ? `已存到 文件/PDFmini/${folder}` : '已下載');
}, 'jpg');

$('shrink').onclick = () => run(async (stamp) => {
  const scale = Number($('shrinkScale').value);
  const out = await window.PDFLib.PDFDocument.create();
  for (let i = 1; i <= doc.numPages; i++) {
    say(`壓縮中 ${i} / ${doc.numPages}`);
    const { blob, width, height } = await render(i, scale, .5, 'shrink');
    let token = startStage('shrink', i, 'blob_arrayBuffer_for_embedJpg');
    const jpgBytes = await blob.arrayBuffer();
    endStage(token, { inputBytes: blob.size });
    token = startStage('shrink', i, 'pdflib_embedJpg');
    const img = await out.embedJpg(jpgBytes);
    endStage(token, { inputBytes: blob.size });
    token = startStage('shrink', i, 'pdflib_addPage_drawImage');
    out.addPage([width, height]).drawImage(img, { x: 0, y: 0, width, height });
    endStage(token);
    await processingYield();
  }
  let token = startStage('shrink', 'all', 'pdflib_save');
  const bytes = await out.save();
  endStage(token, { outputBytes: bytes.length, pages: doc.numPages });
  const result = `${kb(size)} → ${kb(bytes.length)}`;
  if (bytes.length >= size) return say(`${result}\n沒有變小，未儲存。請保留原檔或選更低的程度。`);
  const file = `${name}_small_${stamp}.pdf`;
  await save(new Blob([bytes], { type: 'application/pdf' }), file, 'shrink');
  say(`${result}\n${native ? '已存到 文件/PDFmini/' + file : '已下載'}\n新檔沒有密碼。`);
}, 'shrink');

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
