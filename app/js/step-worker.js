// Module worker. Decides whether a STEP file is tessellated (read here in JS, fast)
// or B-rep (sent back so readers.js can pass it to occt-worker.js).
import { isTessellatedStep, parseTessellatedStep } from './step-tess.js';

self.onmessage = (e) => {
  const { buffer } = e.data;
  try {
    const text = new TextDecoder('utf-8').decode(new Uint8Array(buffer));
    if (!isTessellatedStep(text)) {
      self.postMessage({ type: 'brep', buffer }, [buffer]);
      return;
    }
    const res = parseTessellatedStep(text, (msg) => self.postMessage({ type: 'progress', msg }));
    if (!res.parts.length) {
      // tessellation keywords but nothing usable: let OpenCascade try
      self.postMessage({ type: 'brep', buffer }, [buffer]);
      return;
    }
    const transfer = [];
    for (const p of res.parts) transfer.push(p.positions.buffer, p.indices.buffer);
    if (res.info.mixed) {
      // mixed assembly: send the file back too, the B-rep products go to OpenCascade
      self.postMessage({ type: 'done', parts: res.parts, info: res.info, buffer }, dedupe([...transfer, buffer]));
      return;
    }
    self.postMessage({ type: 'done', parts: res.parts, info: res.info }, dedupe(transfer));
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err && err.message || err) });
  }
};

function dedupe(list) {
  return [...new Set(list)];
}
