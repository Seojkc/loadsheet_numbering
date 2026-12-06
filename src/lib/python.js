import pySrc from '../py/uld_logic.py?raw';

const base = import.meta.env.BASE_URL;
const WHEELS = ['et_xmlfile-2.0.0-py3-none-any.whl', 'openpyxl-3.1.5-py2.py3-none-any.whl'];
let pending;

/** Boots Pyodide once and installs openpyxl from local wheels (pure Python, no network needed). */
export function getPython(onStatus = () => {}) {
  if (pending) return pending;
  pending = (async () => {
    onStatus('Loading Python (Pyodide)…');
    const { loadPyodide } = await import(/* @vite-ignore */ new URL(`${base}pyodide/pyodide.mjs`, location.href).href);
    const py = await loadPyodide({ indexURL: new URL(`${base}pyodide/`, location.href).href });
    onStatus('Installing openpyxl…');
    for (const w of WHEELS) {
      const buf = await (await fetch(`${base}wheels/${w}`)).arrayBuffer();
      py.unpackArchive(buf, 'wheel');
    }
    py.runPython(pySrc);
    const g = py.globals;
    return {
      parseBreakdown(u8) {
        py.FS.writeFile('/tmp/breakdown.xlsx', u8);
        return JSON.parse(g.get('parse_breakdown')('/tmp/breakdown.xlsx'));
      },
      assign: (ulds, mapping) => JSON.parse(g.get('assign')(JSON.stringify(ulds), JSON.stringify(mapping))),
      reconcile: (ulds, mapping) => JSON.parse(g.get('reconcile')(JSON.stringify(ulds), JSON.stringify(mapping))),
    };
  })();
  pending.catch(() => (pending = undefined));
  return pending;
}
