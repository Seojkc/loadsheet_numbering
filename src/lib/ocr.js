import { renderToCanvas } from './pdfRead';

const base = import.meta.env.BASE_URL;
const abs = (p) => new URL(`${base}${p}`, location.href).href;
const SCALE = 3;
const ROW_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789[]%.,-: ';

/**
 * Whites out long horizontal/vertical dark runs (table borders) and binarises: borders wreck Tesseract's layout analysis.
 * Also returns the table's row bands (y ranges between consecutive horizontal borders).
 */
function removeGridLines(canvas, minRun = 70, grow = 3) {
  const { width: W, height: H } = canvas;
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, W, H);
  const px = img.data;
  const dark = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) dark[i] = px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11 < 140 ? 1 : 0;
  const line = new Uint8Array(W * H);
  const hCount = new Float32Array(H); // pixels of long horizontal runs per scanline
  const mark = (start, step, len, onRun) => {
    let run = 0;
    for (let k = 0; k <= len; k++) {
      if (k < len && dark[start + k * step]) run++;
      else {
        if (run >= minRun) { for (let j = k - run; j < k; j++) line[start + j * step] = 1; onRun?.(run); }
        run = 0;
      }
    }
  };
  for (let y = 0; y < H; y++) mark(y * W, 1, W, (r) => (hCount[y] += r));
  for (let x = 0; x < W; x++) mark(x, W, H);

  // row bands: consecutive horizontal borders that are one text row apart (7-45pt)
  const isLine = (y) => hCount[y] >= W * 0.12;
  const lines = [];
  for (let y = 0; y < H; y++) if (isLine(y)) { const l = lines[lines.length - 1]; l && y - l.end <= 2 ? (l.end = y) : lines.push({ start: y, end: y }); }
  const bands = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    const y0 = lines[i].end + 2, y1 = lines[i + 1].start - 2, h = y1 - y0;
    if (h >= 7 * SCALE && h <= 45 * SCALE) bands.push({ y0, y1 });
  }

  // grow the line mask a few pixels (separable box dilation) to catch anti-aliased edges
  const tmp = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (line[y * W + x]) for (let d = -grow; d <= grow; d++) { const xx = x + d; if (xx >= 0 && xx < W) tmp[y * W + xx] = 1; }
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (tmp[y * W + x]) for (let d = -grow; d <= grow; d++) { const yy = y + d; if (yy >= 0 && yy < H) out[yy * W + x] = 1; }
  for (let i = 0; i < W * H; i++) {
    const v = !out[i] && dark[i] ? 0 : 255;
    px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = v; px[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return bands;
}

async function prepare(page) {
  const canvas = document.createElement('canvas');
  await renderToCanvas(page, canvas, SCALE);
  const bands = removeGridLines(canvas);
  return { canvas, bands };
}

async function newWorker(logger = () => {}) {
  const { createWorker } = await import('tesseract.js');
  return createWorker('eng', 1, {
    workerPath: abs('tesseract/worker.min.js'),
    corePath: abs('tesseract/'),
    langPath: abs('tesseract/'),
    gzip: true,
    logger,
  });
}

const toItem = (w, yOff = 0) => ({
  str: w.text.trim(),
  x: w.bbox.x0 / SCALE,
  cy: (w.bbox.y0 + w.bbox.y1) / 2 / SCALE + yOff / SCALE,
  w: (w.bbox.x1 - w.bbox.x0) / SCALE,
  h: (w.bbox.y1 - w.bbox.y0) / SCALE,
});

/** Pass 1: whole page, sparse-text mode. Good for headings ("Load Plan", "Main Deck"…) and locating things. */
export async function ocrItems(page, onProgress = () => {}) {
  const { canvas } = await prepare(page);
  const worker = await newWorker((m) => m.status === 'recognizing text' && onProgress(m.progress));
  try {
    await worker.setParameters({ tessedit_pageseg_mode: '11' });
    const { data } = await worker.recognize(canvas);
    return (data.words || []).filter((w) => w.text.trim() && w.confidence > 30).map((w) => toItem(w));
  } finally {
    await worker.terminate();
  }
}

/**
 * Pass 2 (accuracy): re-read every table row on its own as a block of text with a restricted alphabet.
 * Pass-1 words that fall inside a table row are replaced by the row's words; everything else is kept.
 */
export async function refineItems(page, items, onProgress = () => {}) {
  const { canvas, bands } = await prepare(page);
  if (!bands.length) return items;
  const worker = await newWorker();
  try {
    await worker.setParameters({ tessedit_pageseg_mode: '6', tessedit_char_whitelist: ROW_CHARS });
    const rowItems = [];
    const strip = document.createElement('canvas');
    for (let i = 0; i < bands.length; i++) {
      const { y0, y1 } = bands[i];
      const pad = 4, top = Math.max(0, y0 - pad), h = Math.min(canvas.height, y1 + pad) - top;
      strip.width = canvas.width; strip.height = h;
      const sctx = strip.getContext('2d');
      sctx.fillStyle = '#fff'; sctx.fillRect(0, 0, strip.width, h);
      sctx.drawImage(canvas, 0, top, canvas.width, h, 0, 0, canvas.width, h);
      const { data } = await worker.recognize(strip);
      for (const w of data.words || []) {
        if (!w.text.trim()) continue;
        const it = toItem(w, top);
        // keep only words that sit inside the band proper (ignore slivers of neighbouring rows)
        if (it.cy * SCALE >= y0 && it.cy * SCALE <= y1) rowItems.push(it);
      }
      onProgress((i + 1) / bands.length);
    }
    const inBand = (it) => bands.some((b) => it.cy * SCALE >= b.y0 && it.cy * SCALE <= b.y1);
    return [...items.filter((it) => !inBand(it)), ...rowItems];
  } finally {
    await worker.terminate();
  }
}
