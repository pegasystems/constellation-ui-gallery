import { copyFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const projectRoot = resolve(import.meta.dirname, '..');
const source = resolve(projectRoot, 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs');
const target = resolve(projectRoot, 'node_modules/pdfjs-dist/build/pdf.worker.min.js');

if (!existsSync(source)) {
  throw new Error('PDF.js is missing. Run npm install before building.');
}

// Pega's library publisher archives JavaScript assets ending in .js, not .mjs.
// Keep the worker source in node_modules and regenerate this copy after npm install.
copyFileSync(source, target);
console.log('Prepared PDF worker for Pega library packaging.');
