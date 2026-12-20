// Module worker: mesh check, repair and mass properties (repair.js) off the main thread.
//   { op: 'check' | 'repair' | 'mass', groups: [{ group, parts }], opts } -> { type: 'done', results: [...] }
import { checkGroup, repairGroup, massGroup } from './repair.js';

self.onmessage = (e) => {
  const { op, groups, opts } = e.data;
  try {
    const results = [];
    const transfer = [];
    groups.forEach((g, i) => {
      if (groups.length > 20 && i % 10 === 0) self.postMessage({ type: 'progress', done: i, total: groups.length });
      if (op === 'check') {
        const r = checkGroup(g.parts);
        transfer.push(r.openSegments.buffer);
        results.push({ group: g.group, ...r });
      } else if (op === 'repair') {
        const r = repairGroup(g.parts, opts);
        for (const p of r.parts) { transfer.push(p.positions.buffer, p.indices.buffer); if (p.vertexColors) transfer.push(p.vertexColors.buffer); }
        results.push({ group: g.group, parts: r.parts, report: r.report });
      } else {
        results.push({ group: g.group, ...massGroup(g.parts) });
      }
    });
    self.postMessage({ type: 'done', results }, [...new Set(transfer)]);
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err && err.message || err) });
  }
};
