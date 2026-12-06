// Copies the Pyodide runtime out of node_modules into public/ so the app is fully self-hosted.
import { cpSync, mkdirSync, existsSync } from 'node:fs';
const src = 'node_modules/pyodide';
const dst = 'public/pyodide';
if (!existsSync(src)) process.exit(0);
mkdirSync(dst, { recursive: true });
for (const f of ['pyodide.mjs', 'pyodide.asm.js', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json']) {
  cpSync(`${src}/${f}`, `${dst}/${f}`);
}
console.log('pyodide runtime copied to public/pyodide');

// Self-host the OCR fallback (tesseract.js worker + wasm core + English data) for scanned load sheets.
const t = 'public/tesseract';
mkdirSync(t, { recursive: true });
cpSync('node_modules/tesseract.js/dist/worker.min.js', `${t}/worker.min.js`);
for (const f of ['tesseract-core.wasm.js', 'tesseract-core-simd.wasm.js', 'tesseract-core-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js']) {
  cpSync(`node_modules/tesseract.js-core/${f}`, `${t}/${f}`);
}
cpSync('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', `${t}/eng.traineddata.gz`);
console.log('tesseract assets copied to public/tesseract');
