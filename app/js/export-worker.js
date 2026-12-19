// Module worker: runs the writers off the main thread.
import { writeFormat, countTriangles } from './writers.js';

self.onmessage = async (e) => {
  const { format, parts, name } = e.data;
  try {
    const t0 = Date.now();
    const out = await writeFormat(format, parts, name);
    const chunks = out instanceof Uint8Array ? [out] : out;
    const transfer = chunks.filter((c) => c instanceof Uint8Array).map((c) => c.buffer);
    self.postMessage({ type: 'done', chunks, triangles: countTriangles(parts), ms: Date.now() - t0 }, transfer);
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err && err.message || err) });
  }
};
