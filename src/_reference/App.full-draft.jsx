import { useEffect, useMemo, useRef, useState } from 'react';
import { getPython } from './lib/python';
import { openPdf, textItems, renderToCanvas } from './lib/pdfRead';
import { ocrItems } from './lib/ocr';
import { detectRows, computePlacements } from './lib/layout';
import { exportPdf } from './lib/pdfWrite';

const PREVIEW_SCALE = 1.5;
const LABELS = ['', '1', '2', '3', 'C'];
const read = async (f) => new Uint8Array(await f.arrayBuffer());

function Drop({ title, accept, file, onFile }) {
  const [over, setOver] = useState(false);
  return (
    <label
      className={`drop ${over ? 'over' : ''} ${file ? 'has' : ''}`}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); e.dataTransfer.files[0] && onFile(e.dataTransfer.files[0]); }}
    >
      <input type="file" accept={accept} hidden onChange={(e) => e.target.files[0] && onFile(e.target.files[0])} />
      <strong>{title}</strong>
      <span>{file ? file.name : 'Drop here or click to browse'}</span>
    </label>
  );
}

export default function App() {
  const [pdfFile, setPdfFile] = useState(null);
  const [xlsxFile, setXlsxFile] = useState(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState([]);
  const [mapping, setMapping] = useState(null);
  const [unused, setUnused] = useState([]);
  const [source, setSource] = useState('');
  const [view, setView] = useState(null); // {viewport, page}
  const [s, setS] = useState({ size: 14, color: '#d90000', sideOffset: 20, innerOffset: 10, forceOcr: false });
  const canvasRef = useRef(null);
  const pdfBytes = useRef(null);
  const pyRef = useRef(null);

  const withText = useMemo(() => rows.map((r) => ({ ...r, text: r.label })), [rows]);
  const placements = useMemo(() => computePlacements(withText, s), [withText, s]);

  useEffect(() => {
    if (view && canvasRef.current) renderToCanvas(view.page, canvasRef.current, PREVIEW_SCALE);
  }, [view]);

  async function analyze() {
    setBusy(true); setError(''); setRows([]);
    try {
      const py = (pyRef.current ||= await getPython(setStatus));
      setStatus('Reading breakdown with openpyxl…');
      const { mapping: map, conflicts } = py.parseBreakdown(await read(xlsxFile));
      if (conflicts.length) setError(`Breakdown lists conflicting labels for: ${conflicts.join(', ')} (last one wins)`);
      setMapping(map);

      setStatus('Reading load sheet with PDF.js…');
      pdfBytes.current = await read(pdfFile);
      const { page, viewport } = await openPdf(pdfBytes.current);
      setView({ page, viewport });
      let items = await textItems(page, viewport);
      let src = 'PDF text layer';
      if (items.length < 20 || s.forceOcr) {
        setStatus('No text layer found — running OCR…');
        items = await ocrItems(page, (p) => setStatus(`Running OCR… ${Math.round(p * 100)}%`));
        src = 'OCR (scanned PDF)';
      }
      setSource(src);
      window.__items = items; // handy when debugging detection in the console

      const found = detectRows(items, Object.keys(map));
      const labels = py.assign(found.map((r) => r.uld), map);
      setRows(found.map((r) => ({ ...r, label: labels[r.uld] ?? '' })));
      setUnused(py.reconcile(found.map((r) => r.uld), map));
      setStatus(`Found ${found.length} container positions via ${src}.`);
    } catch (e) {
      console.error(e);
      setError(String(e.message || e)); setStatus('');
    } finally { setBusy(false); }
  }

  async function editUld(id, uld) {
    const labels = pyRef.current.assign([uld], mapping);
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, uld, label: labels[uld] ?? '' } : r)));
  }

  async function download() {
    const out = await exportPdf(pdfBytes.current, view.viewport, placements, s);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([out], { type: 'application/pdf' }));
    a.download = pdfFile.name.replace(/\.pdf$/i, '') + '_numbered.pdf';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const ready = pdfFile && xlsxFile && !busy;
  const missing = rows.filter((r) => !r.label && r.uld !== 'EMPTY');

  return (
    <div className="app">
      <header>
        <h1>ULD Load Sheet Numberer</h1>
        <p>Everything runs in your browser. Files are never uploaded or stored.</p>
      </header>

      <section className="drops">
        <Drop title="1 · Load sheet (PDF)" accept="application/pdf" file={pdfFile} onFile={setPdfFile} />
        <Drop title="2 · Breakdown (Excel)" accept=".xlsx,.xlsm" file={xlsxFile} onFile={setXlsxFile} />
        <button className="primary" disabled={!ready} onClick={analyze}>{busy ? 'Working…' : 'Analyze'}</button>
      </section>

      {(status || error) && (
        <div className={`msg ${error ? 'err' : ''}`}>{error || status}</div>
      )}

      {rows.length > 0 && (
        <main>
          <div className="preview">
            <div className="stage" style={{ width: view.viewport.width * PREVIEW_SCALE, height: view.viewport.height * PREVIEW_SCALE }}>
              <canvas ref={canvasRef} />
              {placements.map((p) => (
                <span
                  key={p.id}
                  className="mark"
                  style={{
                    left: p.x * PREVIEW_SCALE, top: p.cy * PREVIEW_SCALE,
                    fontSize: s.size * PREVIEW_SCALE, color: s.color,
                    transform: p.align === 'center' ? 'translate(-50%,-50%)' : 'translate(-100%,-50%)',
                  }}
                >{p.text}</span>
              ))}
            </div>
          </div>

          <aside>
            <div className="panel">
              <h3>Style &amp; position</h3>
              <label>Size <input type="range" min="8" max="24" value={s.size} onChange={(e) => setS({ ...s, size: +e.target.value })} /> {s.size}pt</label>
              <label>Left/right margin offset <input type="range" min="5" max="45" value={s.sideOffset} onChange={(e) => setS({ ...s, sideOffset: +e.target.value })} /> {s.sideOffset}pt</label>
              <label>A1 / A13 / lower-deck offset <input type="range" min="2" max="40" value={s.innerOffset} onChange={(e) => setS({ ...s, innerOffset: +e.target.value })} /> {s.innerOffset}pt</label>
              <label>Colour <input type="color" value={s.color} onChange={(e) => setS({ ...s, color: e.target.value })} /></label>
              <label className="check"><input type="checkbox" checked={s.forceOcr} onChange={(e) => setS({ ...s, forceOcr: e.target.checked })} /> Force OCR on next analyze</label>
              <button className="primary" onClick={download}>Download numbered PDF</button>
            </div>

            <div className="panel">
              <h3>Containers <small>({source})</small></h3>
              {missing.length > 0 && <p className="warn">{missing.length} ULD(s) not in the breakdown — left unmarked unless you set one.</p>}
              <table>
                <thead><tr><th>Pos</th><th>ULD</th><th>No.</th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className={r.label ? '' : 'miss'}>
                      <td>{r.pos}</td>
                      <td><input value={r.uld} onChange={(e) => editUld(r.id, e.target.value.toUpperCase())} /></td>
                      <td>
                        <select value={r.label} onChange={(e) => setRows((rs) => rs.map((x) => (x.id === r.id ? { ...x, label: e.target.value } : x)))}>
                          {LABELS.map((l) => <option key={l} value={l}>{l || '—'}</option>)}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {unused.length > 0 && <p className="warn">In breakdown but not on the sheet: {unused.join(', ')}</p>}
            </div>
          </aside>
        </main>
      )}
    </div>
  );
}
