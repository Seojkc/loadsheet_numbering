import { PDFDocument, StandardFonts, rgb, degrees } from 'pdf-lib';

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

/** Each placement may override `size` / `color`; align is 'center' | 'right' | 'left'. */

/**
 * Draws the marks onto page 1, leaving the original content untouched.
 * viewport.convertToPdfPoint maps displayed coords -> PDF user space, so any /Rotate is handled for us;
 * the text itself is rotated by the page rotation so it reads upright when displayed.
 */
export async function exportPdf(bytes, viewport, placements, { size, color }) {
  const doc = await PDFDocument.load(bytes);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.getPage(0);
  const rot = page.getRotation().angle;
  for (const p of placements) {
    const sz = p.size ?? size;
    const [r, g, b] = hex(p.color ?? color);
    const w = font.widthOfTextAtSize(p.text, sz);
    const sx = p.align === 'center' ? p.x - w / 2 : p.align === 'left' ? p.x : p.x - w;
    const sy = p.cy + sz * 0.36; // baseline so the glyph's visual centre sits on the row centre
    const [x, y] = viewport.convertToPdfPoint(sx, sy);
    page.drawText(p.text, { x, y, size: sz, font, color: rgb(r, g, b), rotate: degrees(rot) });
  }
  return doc.save();
}

/**
 * Re-lays page 1 onto an upright portrait page of the same paper size: crops to the displayed x-range [x0, x1]
 * (points, as shown on screen) and scales it up to fill the width. Only pages that are *displayed* landscape via
 * /Rotate 90 or 270 (typical of scanners) are changed; anything else is returned as it came in.
 */
export async function toPortrait(bytes, { x0, x1 }) {
  const src = await PDFDocument.load(bytes);
  const page = src.getPage(0);
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  const { width: W, height: H } = page.getSize(); // un-rotated size
  const dispW = rot === 90 || rot === 270 ? H : W;
  const dispH = rot === 90 || rot === 270 ? W : H;
  if ((rot !== 90 && rot !== 270) || dispW <= dispH) return bytes;
  const tw = Math.min(W, H), th = Math.max(W, H), m = 14, w = x1 - x0;
  const s = Math.min((tw - 2 * m) / w, (th - 24) / dispH);
  const dx = (tw - w * s) / 2, f = th - 12 - dispH * s;
  const out = await PDFDocument.create();
  const [emb] = await out.embedPdf(src, [0]);
  const pg = out.addPage([tw, th]);
  if (rot === 270) pg.drawPage(emb, { x: s * (H - x0) + dx, y: f, xScale: s, yScale: s, rotate: degrees(90) });
  else pg.drawPage(emb, { x: dx - s * x0, y: s * W + f, xScale: s, yScale: s, rotate: degrees(-90) });
  return out.save();
}
