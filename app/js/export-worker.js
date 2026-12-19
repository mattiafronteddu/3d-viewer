// Module worker: optional mesh simplification, then the writers, off the main thread.
import { writeFormat, countTriangles } from './writers.js';
import { simplifyParts } from './simplify.js';

self.onmessage = (e) => {
  const { format, name, ratio } = e.data;
  let { parts } = e.data;
  try {
    const t0 = Date.now();
    if (ratio > 0 && ratio < 1) {
      parts = simplifyParts(parts, ratio, (i, n) => self.postMessage({ type: 'progress', msg: `Semplificazione mesh… ${i + 1}/${n}` }));
      self.postMessage({ type: 'progress', msg: 'Scrittura file…' });
    }
    const out = writeFormat(format, parts, name);
    const chunks = out instanceof Uint8Array ? [out] : out;
    const transfer = chunks.filter((c) => c instanceof Uint8Array).map((c) => c.buffer);
    self.postMessage({ type: 'done', chunks, triangles: countTriangles(parts), ms: Date.now() - t0 }, transfer);
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err && err.message || err) });
  }
};
