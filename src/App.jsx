import { useState, useRef, useEffect, useMemo } from "react";
import {
  Plane,
  FileText,
  FileSpreadsheet,
  Upload,
  Sparkles,
  Eye,
  Printer,
  RotateCcw,
  CheckCircle2,
  ShieldCheck,
  Download,
} from "lucide-react";
import { getPython } from "./lib/python";
import { findLoadSheet } from "./lib/pdfRead";
import { ocrItems, refineItems } from "./lib/ocr";
import { detectRows, computePlacements } from "./lib/layout";
import { renderToCanvas } from "./lib/pdfRead";
import { exportPdf, toPortrait } from "./lib/pdfWrite";

const main = [
  ["A1", "AAY9192W8", "—", "2"],
  ["A2L", "AAD3021W8", "2", ""],
  ["A3L", "AAX1096W8", "1", ""],
  ["A7L", "AAX1076W8", "1", ""],
  ["A3R", "AAX1169W8", "", "2"],
  ["A4R", "AAX1039W8", "", "1"],
];

const lower = [
  ["11", "DQF8700W8", "1"],
  ["12", "DQF8913W8", "2"],
  ["21", "DQF8773W8", "1"],
  ["Bulk", "LOOSE", "2"],
];

function Picker({ title, sub, accept, file, onFile, icon: Icon, tone }) {
  const ref = useRef();
  return (
    <div
      className={"upload " + (file ? "selected" : "")}
      onClick={() => ref.current.click()}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer.files[0]) onFile(e.dataTransfer.files[0]);
      }}
    >
      <input
        ref={ref}
        hidden
        type="file"
        accept={accept}
        onChange={(e) => onFile(e.target.files[0] || null)}
      />
      <div className={"fileicon " + tone}>
        <Icon size={21} />
      </div>
      <div className="filecopy">
        <b>{title}</b>
        <span>{file ? file.name : sub}</span>
      </div>
      {file ? <CheckCircle2 className="check" /> : <Upload className="uploadicon" />}
    </div>
  );
}

function Preview() {
  return (
    <section className="preview" id="preview">
      <div className="previewhead">
        <div>
          <h2>Sample output</h2>
          <p>Illustrative example — not matched to uploaded files.</p>
        </div>
        <span className="pill">PDF PREVIEW</span>
      </div>
      <div className="paper">
        <div className="papertop">
          <b>Load Plan: B767-300</b>
          <span>Flight: 2458</span>
        </div>
        <h3>Main Deck</h3>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Left #</th>
                <th>Position</th>
                <th>ULD</th>
                <th>Destination</th>
                <th>Right #</th>
              </tr>
            </thead>
            <tbody>
              {main.map((r) => (
                <tr key={r[1]}>
                  <td className="num">{r[2]}</td>
                  <td>{r[0]}</td>
                  <td>{r[1]}</td>
                  <td>YHM</td>
                  <td className="num">{r[3]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <h3>Lower Deck</h3>
        <table>
          <thead>
            <tr>
              <th>Position</th>
              <th>ULD</th>
              <th>Group</th>
            </tr>
          </thead>
          <tbody>
            {lower.map((r) => (
              <tr key={r[0]}>
                <td>{r[0]}</td>
                <td>{r[1]}</td>
                <td className="num">{r[2]}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <small>
          Illustrative sample only. Actual numbering will come from the uploaded
          breakdown.
        </small>
      </div>
      <div className="printrow">
        <button className="primary" onClick={() => window.print()}>
          <Printer size={16} /> Print sample
        </button>
      </div>
    </section>
  );
}

export default function App() {
  const [pdf, setPdf] = useState(null);
  const [excel, setExcel] = useState(null);
  const [sample, setSample] = useState(false);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  // STEP 1 (Pyodide): { "AAD3232W8": "1", "AAY7044W8": "C", ... } read from the breakdown by openpyxl
  const [breakdown, setBreakdown] = useState(null);
  // STEP 2 (PDF.js): the load-sheet page and the container rows read from it
  const [sheet, setSheet] = useState(null);
  const loaded = useRef(null); // {page, viewport, items, bytes} kept for numbering
  // STEP 3/4: numbering. rows get a label from the breakdown (editable), then marks are drawn on the PDF.
  const [rows, setRows] = useState([]);
  const [top1, setTop1] = useState("");
  const [top2, setTop2] = useState("");
  const [portrait, setPortrait] = useState(true);
  const [gapL, setGapL] = useState(14);
  const [gapR, setGapR] = useState(10);
  const [size, setSize] = useState(10);
  const [topDx, setTopDx] = useState(0); // time + gate block offset (points), moved together
  const [topDy, setTopDy] = useState(0);
  const canvasRef = useRef(null);
  const PREVIEW = 0.95;

  // Start downloading/booting Pyodide in the background so "Process" feels instant.
  useEffect(() => {
    getPython(() => {}).catch(() => {});
  }, []);

  function clear() {
    setPdf(null);
    setExcel(null);
    setMsg("");
    setSample(false);
    setBreakdown(null);
    setSheet(null);
    setRows([]);
    loaded.current = null;
    document.querySelectorAll("input[type=file]").forEach((i) => (i.value = ""));
  }

  async function process() {
    if (!pdf || !excel) {
      setMsg("Please upload both files first.");
      return;
    }
    setBusy(true);
    setBreakdown(null);
    setSheet(null);
    try {
      const py = await getPython(setMsg); // Pyodide + openpyxl, all in the browser
      setMsg("Reading breakdown with openpyxl…");
      const bytes = new Uint8Array(await excel.arrayBuffer());
      const { mapping, conflicts, skipped, warnings, error } = py.parseBreakdown(bytes);
      if (error) {
        setMsg(error);
        return;
      }
      setBreakdown(mapping);

      const counts = {};
      Object.values(mapping).forEach((v) => (counts[v] = (counts[v] || 0) + 1));
      const summary = Object.keys(counts)
        .sort()
        .map((k) => `${k}: ${counts[k]}`)
        .join(" · ");
      const notes ="";

      // STEP 2: find the load-sheet page, then read its containers
      setMsg(notes + " Looking for the load sheet page…");
      const found = await findLoadSheet(new Uint8Array(await pdf.arrayBuffer()), {
        ocr: ocrItems,
        refine: refineItems,
        validate: (items) => detectRows(items, Object.keys(mapping)).length,
        onStatus: (t) => setMsg(notes + " " + t),
      });
      if (!found) {
        setMsg(notes + ' No page containing "Load Plan", "Main Deck" and "Lower Deck" was found in the PDF.');
        return;
      }
      // Text-layer PDFs are exact, so they are used as read. Only OCR output is repaired against the breakdown.
      const rows = detectRows(found.items, found.source === "OCR" ? Object.keys(mapping) : []);
      if (found.weak) {
        setMsg(
          notes +
            ` Page ${found.pageNumber} mentions Load Plan / Main Deck / Lower Deck, but no container rows could be read from it.`
        );
        return;
      }
      // Step 3: match each ULD to its breakdown number in Python. No match -> label stays empty and nothing is drawn.
      const labels = py.assign(rows.map((r) => r.uld), mapping);
      loaded.current = { ...found, bytes: new Uint8Array(await pdf.arrayBuffer()) };
      setRows(rows.map((r) => ({ ...r, label: labels[r.uld] ?? "" })));
      setSheet({ pageNumber: found.pageNumber, numPages: found.numPages, source: found.source, rows });
      setMsg(
        notes   );
    } catch (e) {
      console.error(e);
      setMsg("Could not read the breakdown: " + (e.message || e));
    } finally {
      setBusy(false);
    }
  }

  // ---- numbering: marks to draw (displayed points) -------------------------------------------------
  const view = loaded.current;
  const marks = useMemo(
    () =>
      view
        ? computePlacements(rows.map((r) => ({ ...r, text: r.label })), { gapLeft: gapL, gapRight: gapR, pageWidth: view.viewport.width })
        : [],
    [rows, gapL, gapR, sheet] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const topMarks = useMemo(() => {
    const x = (rows.length ? Math.min(...rows.map((r) => r.labelX)) : 20) + topDx;
    return [top1, top2]
      .map((t, i) => ({ text: t.trim(), x, cy: 20 + topDy + i * 20, align: "left", size: 18 }))
      .filter((m) => m.text);
  }, [top1, top2, rows, topDx, topDy]);

  // drag the time/gate block in the preview: both lines move together
  const drag = useRef(null);
  const onDown = (e) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, dx: topDx, dy: topDy };
  };
  const onMove = (e) => {
    if (!drag.current) return;
    setTopDx(Math.round(drag.current.dx + (e.clientX - drag.current.x) / PREVIEW));
    setTopDy(Math.round(drag.current.dy + (e.clientY - drag.current.y) / PREVIEW));
  };
  const onUp = () => (drag.current = null);

  useEffect(() => {
    if (view && canvasRef.current) renderToCanvas(view.page, canvasRef.current, PREVIEW);
  }, [sheet]); // eslint-disable-line react-hooks/exhaustive-deps

  const setLabel = (id, label) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, label } : r)));
  const editUld = async (id, uld) => {
    const py = await getPython(() => {});
    const label = py.assign([uld], breakdown)[uld] ?? "";
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, uld, label, fix: undefined } : r)));
  };

  async function buildPdf() {
    const all = [...marks, ...topMarks].map((m) => ({ ...m, color: "#d90000", size: m.size ?? size }));
    let out = await exportPdf(view.bytes, view.viewport, all, { size, color: "#d90000" });
    if (portrait) {
      const w = (m) => (m.text.length * (m.size ?? size) * 0.62);
      const med = [...rows.map((r) => r.bandRight)].sort((a, b) => a - b)[Math.floor(rows.length / 2)] ?? 0;
      const x0 = Math.min(...all.map((m) => (m.align === "right" ? m.x - w(m) : m.x))) - 12;
      const x1 = Math.max(med, ...all.map((m) => (m.align === "right" ? m.x : m.x + w(m)))) + 14;
      out = await toPortrait(out, { x0, x1 });
    }
    return out;
  }

  async function download() {
    const out = await buildPdf();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([out], { type: "application/pdf" }));
    a.download = pdf.name.replace(/\.pdf$/i, "") + "_numbered.pdf";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function printPdf() {
    const out = await buildPdf();
    const url = URL.createObjectURL(new Blob([out], { type: "application/pdf" }));
    const f = document.createElement("iframe");
    f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
    f.src = url;
    f.onload = () => {
      try { f.contentWindow.focus(); f.contentWindow.print(); }
      catch { window.open(url, "_blank"); } // fallback: open in a tab, print from there
    };
    document.body.appendChild(f);
    setTimeout(() => { f.remove(); URL.revokeObjectURL(url); }, 120000);
  }

  return (
    <main className="shell">
      <div className="glow g1" />
      <div className="glow g2" />
      <div className="content">
        <header>
          <div className="brand">
            <div className="logo">
              <Plane />
            </div>
            <div>
              <b>
                Load<span>Sheet</span>
              </b>
              <small>ULD NUMBERING TOOL</small>
            </div>
          </div>
          <div className="privacy">
            <ShieldCheck size={15} /> Browser-based processing
          </div>
        </header>
        <section className="intro">
          <h1>
            Number your load sheet<span>.</span>
          </h1>
          <p>Upload your files. Match your ULDs. Get your numbered PDF.</p>
        </section>
        <section className="panel">
          <div className="panelhead">
            <div>
              <h2>Upload your files</h2>
              <p>Two files are required to get started.</p>
            </div>
            <span className="pill">2 FILES</span>
          </div>
          <div className="uploads">
            <Picker
              title="Load Sheet PDF"
              sub="Choose or drop a PDF file"
              accept=".pdf,application/pdf"
              file={pdf}
              onFile={setPdf}
              icon={FileText}
              tone="rose"
            />
            <Picker
              title="Breakdown Excel"
              sub="Choose or drop an Excel file"
              accept=".xlsx,.xlsm"
              file={excel}
              onFile={setExcel}
              icon={FileSpreadsheet}
              tone="green"
            />
          </div>
          <div className="actions">
            <button className="primary process" onClick={process} disabled={busy}>
              <Sparkles size={17} /> {busy ? "Working…" : "Process Load Sheet"}
            </button>
           
          </div>
          {msg && (
            <div className="message" role="status">
              {msg}
            </div>
          )}
          
         
          {view && rows.length > 0 && (
            <div style={{ marginTop: 16 }}>
              
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
                <input placeholder="ETA (e.g. 11:45am)" value={top1} onChange={(e) => setTop1(e.target.value)} />
                <input placeholder="Gate (e.g. Gate 17)" value={top2} onChange={(e) => setTop2(e.target.value)} />
               
              </div>
              <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 13, marginBottom: 10 }}>
                <label>Size {size}pt <input type="range" min="7" max="18" value={size} onChange={(e) => setSize(+e.target.value)} /></label>
                <label>Left gap {gapL} <input type="range" min="6" max="18" value={gapL} onChange={(e) => setGapL(+e.target.value)} /></label>
                <label>Time/Gate ← → {topDx} <input type="range" min="-100" max="600" value={topDx} onChange={(e) => setTopDx(+e.target.value)} /></label>
                <label>Time/Gate ↑ ↓ {topDy} <input type="range" min="-10" max="120" value={topDy} onChange={(e) => setTopDy(+e.target.value)} /></label>
                <label>Right gap {gapR} <input type="range" min="4" max="13" value={gapR} onChange={(e) => setGapR(+e.target.value)} /></label>
              </div>
              <div style={{ display: "flex", gap: 20, flexWrap: "wrap", alignItems: "flex-start" }}>
                <div style={{ position: "relative", width: view.viewport.width * PREVIEW, height: view.viewport.height * PREVIEW, maxWidth: "100%", overflow: "auto" }}>
                  <canvas ref={canvasRef} style={{ display: "block" }} />
                  {marks.map((m, i) => (
                    <span
                      key={m.id ?? "top" + i}
                      style={{
                        position: "absolute", left: m.x * PREVIEW, top: m.cy * PREVIEW, color: "#d90000", fontWeight: 700,
                        fontSize: (m.size ?? size) * PREVIEW, lineHeight: 1, pointerEvents: "none",
                        transform: `translate(${m.align === "right" ? "-100%" : "0"}, -50%)`,
                      }}
                    >{m.text}</span>
                  ))}
                  {topMarks.length > 0 && (
                    <div
                      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}
                      title="Drag to move time + gate together"
                      style={{
                        position: "absolute", left: topMarks[0].x * PREVIEW, top: (topMarks[0].cy - 10) * PREVIEW,
                        color: "#d90000", fontWeight: 700, fontSize: 18 * PREVIEW, lineHeight: `${20 * PREVIEW}px`,
                        cursor: "move", touchAction: "none", outline: "1px dashed #d90000", padding: "0 2px", whiteSpace: "nowrap",
                      }}
                    >
                      {topMarks.map((m, i) => <div key={i}>{m.text}</div>)}
                    </div>
                  )}
                </div>
                <div style={{ display: "flex", gap: 10, marginTop: 14, flexWrap: "wrap" }}>
                  <button className="primary" onClick={download}><Download size={16} /> Download </button>
                  <button className="primary" onClick={printPdf}><Printer size={16} /> Print</button> 
                </div>

                <table style={{ fontSize: 12, borderCollapse: "collapse" }}>
                  <thead><tr><th>Pos</th><th>ULD</th><th>No.</th></tr></thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id} style={{ background: r.fix ? "#fff6c2" : !r.label ? "#fde8e8" : "transparent", color: r.fix || !r.label ? "#222" : "inherit" }}>
                        <td style={{ padding: "1px 6px" }}>{r.pos}</td>
                        <td><input style={{ width: 110, fontSize: 12 }} value={r.uld} onChange={(e) => editUld(r.id, e.target.value.toUpperCase())} /></td>
                        <td>
                          <select value={r.label} onChange={(e) => setLabel(r.id, e.target.value)}>
                            {["", "1", "2", "3", "4", "C","MT"].map((l) => <option key={l} value={l}>{l || "—"}</option>)}
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              
            </div>
          )}
          <div className="foot">
          
            <button onClick={clear}>
              <RotateCcw size={13} /> Clear
            </button>
          </div>
        </section>
        {sample && <Preview />}
        <footer style={{textAlign: "center"}} >
          <p style={{opacity: 0.1, textAlign: "center"}}>Developed by Seo James</p>
         
        </footer>
      </div>
    </main>
  );
}