import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** Opens page 1. Viewport is at scale 1 so one unit == one PDF point in *displayed* (rotated) orientation. */
export async function openPdf(bytes) {
  const pdf = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await pdf.getPage(1);
  return { pdf, page, viewport: page.getViewport({ scale: 1 }) };
}

/** Text-layer items as {str, x (left), cy (vertical centre), w, h} in displayed top-left-origin points. */
export async function textItems(page, viewport) {
  const tc = await page.getTextContent();
  const out = [];
  for (const i of tc.items) {
    if (!i.str || !i.str.trim()) continue;
    const t = pdfjs.Util.transform(viewport.transform, i.transform);
    const h = Math.hypot(t[2], t[3]);
    out.push({ str: i.str.trim(), x: t[4], cy: t[5] - h * 0.35, w: i.width * viewport.scale, h });
  }
  return out;
}

export async function renderToCanvas(page, canvas, scale) {
  const vp = page.getViewport({ scale });
  canvas.width = Math.floor(vp.width);
  canvas.height = Math.floor(vp.height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
}

// ---- Step 2: find the load-sheet page in a (possibly multi-page) PDF ----------------------------
const REQUIRED = ['loadplan', 'maindeck', 'lowerdeck'];
const squash = (items) => items.map((i) => i.str).join(' ').toLowerCase().replace(/[^a-z0-9]/g, '');

/** True when the page text contains "Load Plan", "Main Deck" and "Lower Deck". */
export const isLoadSheet = (items) => {
  const t = squash(items);
  return REQUIRED.every((k) => t.includes(k));
};

/**
 * Walks the pages in order and returns the first one that is the load sheet; every other page is ignored.
 * Pages with a text layer are read with PDF.js; pages without one (scans) go through `ocr(page)`.
 * `validate(items)` (optional) must also be true, e.g. "container rows can be read", so a page that merely mentions
 * the three phrases is skipped. If only such a page exists it is returned as a weak match (`weak: true`).
 * Returns { pdf, page, viewport, pageNumber, numPages, items, source, weak } or null.
 */
export async function findLoadSheet(bytes, { ocr, refine, onStatus = () => {}, validate } = {}) {
  const pdf = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const count = (items) => (validate ? validate(items) : 1); // number of container rows readable from the page
  let weak = null;
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const viewport = page.getViewport({ scale: 1 });
    let items = await textItems(page, viewport);
    let source = 'text layer';
    if (items.length < 20) {
      if (!ocr) continue;
      onStatus(`Page ${n} of ${pdf.numPages} has no text layer, running OCR…`);
      try {
        items = await ocr(page, (p) => onStatus(`Page ${n}: running OCR… ${Math.round(p * 100)}%`));
      } catch (e) {
        console.warn(`OCR failed on page ${n}`, e);
        continue;
      }
      source = 'OCR';
    }
    // Poor scans can lose the shaded "Main Deck"/"Lower Deck" banners, so an OCR page that clearly says
    // "Load Plan" is read as well; it is accepted only if it also yields a full set of container rows.
    const maybe = isLoadSheet(items) || (source === 'OCR' && squash(items).includes('oadplan'));
    if (!maybe) continue;
    if (source === 'OCR' && refine) {
      onStatus(`Page ${n}: reading table rows…`);
      items = await refine(page, items, (p) => onStatus(`Page ${n}: reading table rows… ${Math.round(p * 100)}%`));
    }
    const res = { pdf, page, viewport, pageNumber: n, numPages: pdf.numPages, items, source };
    const rowsFound = count(items);
    if (isLoadSheet(items) && rowsFound > 0) return { ...res, weak: false };
    if (source === 'OCR' && rowsFound >= 10) return { ...res, weak: false, banners: false };
    weak ||= { ...res, weak: true };
  }
  return weak;
}
