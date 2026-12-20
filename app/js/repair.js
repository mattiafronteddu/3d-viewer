// Mesh check, repair and mass properties. Pure JS (no three.js): runs in mesh-worker.js and in Node tests.
//
// Everything works per instance ("group"): an exact-geometry STEP opened by OpenCascade splits one solid
// into pieces by face colour, and each piece alone is open. The pieces of a group are merged, checked or
// repaired as one solid, and split back into the original parts (colours) at the end.
import { weldVertices } from './writers.js';

const triCount = (p) => Math.floor((p.indices ? p.indices.length : p.positions.length / 3) / 3);

// ------------------------------------------------------------------ merge / weld

// The parts of one group as one mesh: positions, indices and, per triangle, the index of its part.
export function mergeParts(parts) {
  let nv = 0, nt = 0;
  for (const p of parts) { nv += p.positions.length / 3; nt += triCount(p); }
  const pos = new Float32Array(nv * 3), idx = new Uint32Array(nt * 3), triPart = new Int32Array(nt);
  let vo = 0, to = 0;
  parts.forEach((p, k) => {
    pos.set(p.positions, vo * 3);
    const n = triCount(p);
    for (let i = 0; i < n * 3; i++) idx[to * 3 + i] = (p.indices ? p.indices[i] : i) + vo;
    triPart.fill(k, to, to + n);
    vo += p.positions.length / 3;
    to += n;
  });
  return { pos, idx, triPart };
}

// Welded, valid triangles of a merged mesh. Degenerate = two equal corners or zero area.
function prepare(mesh) {
  const w = weldVertices(mesh.pos);
  const P = w.pos, nt = mesh.idx.length / 3;
  const tris = [], part = [];
  let degenerate = 0, duplicates = 0;
  const seen = new Set();
  for (let t = 0; t < nt; t++) {
    const a = w.remap[mesh.idx[t * 3]], b = w.remap[mesh.idx[t * 3 + 1]], c = w.remap[mesh.idx[t * 3 + 2]];
    if (a === b || b === c || a === c || triArea2(P, a, b, c) < 1e-24) { degenerate++; continue; }
    // the same three corners twice (either orientation) is a duplicate
    const s = [a, b, c].sort((x, y) => x - y);
    const key = s[0] + ',' + s[1] + ',' + s[2];
    if (seen.has(key)) { duplicates++; continue; }
    seen.add(key);
    tris.push(a, b, c);
    part.push(mesh.triPart ? mesh.triPart[t] : 0);
  }
  return { P, count: w.count, remap: w.remap, tris, part, degenerate, duplicates, weldedAway: mesh.pos.length / 3 - w.count };
}

function triArea2(P, a, b, c) {
  const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
  const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
  const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
  return x * x + y * y + z * z;
}

// Edge table: key -> { n: uses, f: uses as lo->hi, tris: [t...] }
function edgeTable(tris, count) {
  const edges = new Map();
  for (let t = 0; t < tris.length / 3; t++) {
    for (let k = 0; k < 3; k++) {
      const u = tris[t * 3 + k], v = tris[t * 3 + ((k + 1) % 3)];
      const lo = u < v ? u : v, hi = u < v ? v : u, key = lo * count + hi;
      let e = edges.get(key);
      if (!e) edges.set(key, (e = { lo, hi, n: 0, f: 0, tris: [] }));
      e.n++;
      if (u === lo) e.f++;
      e.tris.push(t);
    }
  }
  return edges;
}

// Shells: connected sets of triangles (through shared vertices).
function shells(tris, count) {
  const parent = new Int32Array(count).map((_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (let t = 0; t < tris.length; t += 3) {
    const a = find(tris[t]), b = find(tris[t + 1]), c = find(tris[t + 2]);
    parent[b] = a; parent[find(c)] = a;
  }
  const id = new Map(), triShell = new Int32Array(tris.length / 3);
  for (let t = 0; t < tris.length / 3; t++) {
    const r = find(tris[t * 3]);
    if (!id.has(r)) id.set(r, id.size);
    triShell[t] = id.get(r);
  }
  return { n: id.size, triShell };
}

// Closed loops of boundary edges, each as a list of vertices in the direction of their triangle.
function boundaryLoops(tris, edges) {
  const next = new Map(); // directed boundary edge a->b, keyed by a (first occurrence)
  for (const e of edges.values()) {
    if (e.n !== 1) continue;
    const t = e.tris[0];
    for (let k = 0; k < 3; k++) {
      const u = tris[t * 3 + k], v = tris[t * 3 + ((k + 1) % 3)];
      if ((u === e.lo && v === e.hi) || (u === e.hi && v === e.lo)) {
        if (!next.has(u)) next.set(u, []);
        next.get(u).push({ v, t });
      }
    }
  }
  const loops = [];
  for (const start of next.keys()) {
    while (next.get(start) && next.get(start).length) {
      const loop = [start], ts = [];
      let cur = start, guard = 0;
      while (guard++ < 1e6) {
        const list = next.get(cur);
        if (!list || !list.length) break;
        const { v, t } = list.pop();
        ts.push(t);
        if (v === start) break;
        loop.push(v);
        cur = v;
      }
      loops.push({ verts: loop, tris: ts });
    }
  }
  return loops;
}

// ------------------------------------------------------------------ check

/**
 * Checks one group (its parts merged). Returns counts and the open edges as line segments (for highlighting).
 */
export function checkGroup(parts) {
  const mesh = mergeParts(parts);
  const m = prepare(mesh);
  const edges = edgeTable(m.tris, m.count);
  let open = 0, nonManifold = 0, flipped = 0;
  const seg = [];
  for (const e of edges.values()) {
    if (e.n === 1) {
      open++;
      seg.push(m.P[e.lo * 3], m.P[e.lo * 3 + 1], m.P[e.lo * 3 + 2], m.P[e.hi * 3], m.P[e.hi * 3 + 1], m.P[e.hi * 3 + 2]);
    } else if (e.n > 2) nonManifold++;
    else if (e.f !== 1) flipped++; // two triangles running the edge the same way: one is turned over
  }
  const holes = open ? boundaryLoops(m.tris, edges).length : 0;
  const sh = shells(m.tris, m.count);
  const tri = m.tris.length / 3;
  const closed = tri > 0 && open === 0 && nonManifold === 0 && flipped === 0;
  let inverted = false;
  if (closed) inverted = signedVolume(m.P, m.tris) < 0; // a closed solid with all normals pointing inside
  return {
    triangles: mesh.idx.length / 3,
    duplicateVertices: m.weldedAway, degenerate: m.degenerate, duplicates: m.duplicates,
    openEdges: open, holes, nonManifold, flipped, inverted, shells: sh.n, closed,
    ok: closed && !inverted && m.degenerate === 0 && m.duplicates === 0,
    openSegments: new Float32Array(seg),
  };
}

function signedVolume(P, tris) {
  let v = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t] * 3, b = tris[t + 1] * 3, c = tris[t + 2] * 3;
    v += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) +
      P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
  }
  return v;
}

// ------------------------------------------------------------------ repair

/**
 * Repairs one group. Steps: weld duplicate vertices, drop degenerate and duplicate triangles, make the
 * orientation consistent (and outward on closed shells), fill small holes, optionally drop tiny shells.
 * opts: { fillHoles: true, maxHoleEdges: 200, maxHoleSize: 0.3 (fraction of the part size), removeSmall: false }
 * Returns { parts (same order/colours as the input), report }.
 */
export function repairGroup(parts, opts = {}) {
  const o = { fillHoles: true, maxHoleEdges: 200, maxHoleSize: 0.3, removeSmall: false, ...opts };
  const mesh = mergeParts(parts);
  const m = prepare(mesh);
  const P = Array.from(m.P);
  let tris = m.tris.slice(), part = m.part.slice();
  const report = { weldedVertices: m.weldedAway, removedDegenerate: m.degenerate, removedDuplicates: m.duplicates, flipped: 0, filledHoles: 0, unfilledHoles: 0, removedShells: 0, nonManifold: 0 };

  // 1. consistent orientation: walk across manifold edges, turning neighbours that run an edge the same way
  let edges = edgeTable(tris, m.count);
  const nt = tris.length / 3;
  const flip = new Int8Array(nt); // 1 = turned over
  const done = new Uint8Array(nt);
  const triEdges = (t) => [0, 1, 2].map((k) => [tris[t * 3 + k], tris[t * 3 + ((k + 1) % 3)]]);
  for (let s = 0; s < nt; s++) {
    if (done[s]) continue;
    done[s] = 1;
    const queue = [s];
    while (queue.length) {
      const t = queue.pop();
      for (let [u, v] of triEdges(t)) {
        if (flip[t]) [u, v] = [v, u]; // final direction of this edge in t
        const lo = u < v ? u : v, hi = u < v ? v : u;
        const e = edges.get(lo * m.count + hi);
        if (!e || e.n !== 2) { if (e && e.n > 2) report.nonManifold++; continue; }
        const nb = e.tris[0] === t ? e.tris[1] : e.tris[0];
        if (done[nb]) continue;
        // the neighbour must run the edge v->u; if it runs u->v it has to be turned over
        const runsSame = triEdges(nb).some(([a, b]) => a === u && b === v);
        flip[nb] = runsSame ? 1 : 0;
        done[nb] = 1;
        queue.push(nb);
      }
    }
  }
  report.nonManifold = Math.round(report.nonManifold / 2);
  for (let t = 0; t < nt; t++) if (flip[t]) { const b = tris[t * 3 + 1]; tris[t * 3 + 1] = tris[t * 3 + 2]; tris[t * 3 + 2] = b; }

  // 2. outward normals: a shell whose signed volume is negative is inside out
  let sh = shells(tris, m.count);
  const vol = new Float64Array(sh.n);
  for (let t = 0; t < nt; t++) vol[sh.triShell[t]] += signedVolume(P, [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]]);
  for (let t = 0; t < nt; t++) {
    if (vol[sh.triShell[t]] < 0) { const b = tris[t * 3 + 1]; tris[t * 3 + 1] = tris[t * 3 + 2]; tris[t * 3 + 2] = b; flip[t] ^= 1; }
  }
  for (let t = 0; t < nt; t++) if (flip[t]) report.flipped++;

  // 3. fill holes. A flat hole (e.g. a missing face) is triangulated exactly (ear clipping, also concave
  // outlines), whatever its size. A hole that is not flat is filled only if small (a fan from its centre):
  // filling a large curved hole would invent geometry, so it is reported instead.
  let size = 1;
  {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], P[i + k]); hi[k] = Math.max(hi[k], P[i + k]); }
    size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
  }
  if (o.fillHoles) {
    edges = edgeTable(tris, m.count);
    for (const loop of boundaryLoops(tris, edges)) {
      // the new triangles must run each boundary edge the other way: work on the reversed outline
      const L = loop.verts.slice().reverse();
      const owner = part[loop.tris[0]] ?? 0;
      if (L.length < 3) { report.unfilledHoles++; continue; }
      const flat = flatness(P, L);
      let added = null;
      if (flat.planar && L.length <= o.maxHoleEdges * 5) added = earClip(P, L, flat);
      if (!added && flat.diameter <= o.maxHoleSize * size && L.length <= o.maxHoleEdges) {
        let cx = 0, cy = 0, cz = 0;
        for (const v of L) { cx += P[v * 3]; cy += P[v * 3 + 1]; cz += P[v * 3 + 2]; }
        const c = P.length / 3;
        P.push(cx / L.length, cy / L.length, cz / L.length);
        added = [];
        for (let i = 0; i < L.length; i++) added.push(L[i], L[(i + 1) % L.length], c);
      }
      if (!added) { report.unfilledHoles++; continue; }
      for (let i = 0; i < added.length; i += 3) { tris.push(added[i], added[i + 1], added[i + 2]); part.push(owner); }
      report.filledHoles++;
    }
  }

  // 4. debris: shells smaller than 2% of the part's size (only on request)
  if (o.removeSmall) {
    sh = shells(tris, P.length / 3);
    const box = Array.from({ length: sh.n }, () => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    for (let t = 0; t < tris.length; t++) {
      const b = box[sh.triShell[Math.floor(t / 3)]], v = tris[t] * 3;
      for (let k = 0; k < 3; k++) { b[k] = Math.min(b[k], P[v + k]); b[k + 3] = Math.max(b[k + 3], P[v + k]); }
    }
    const drop = new Set();
    for (let s = 0; s < sh.n; s++) {
      const b = box[s];
      if (sh.n > 1 && Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) <= 0.02 * size) drop.add(s);
    }
    if (drop.size) {
      const nt2 = [], np2 = [];
      for (let t = 0; t < tris.length / 3; t++) {
        if (drop.has(sh.triShell[t])) continue;
        nt2.push(tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]); np2.push(part[t]);
      }
      tris = nt2; part = np2;
      report.removedShells = drop.size;
    }
  }

  // 5. back to the original parts (colours), each with only the vertices it uses
  const firstSource = new Int32Array(m.count).fill(-1);
  for (let i = 0; i < m.remap.length; i++) if (firstSource[m.remap[i]] < 0) firstSource[m.remap[i]] = i;
  const srcColor = mergedVertexColors(parts);
  const out = parts.map((p, k) => {
    const map = new Map(), pos = [], idx = [], col = srcColor ? [] : null;
    for (let t = 0; t < tris.length / 3; t++) {
      if (part[t] !== k) continue;
      for (let j = 0; j < 3; j++) {
        const v = tris[t * 3 + j];
        let n = map.get(v);
        if (n === undefined) {
          n = map.size; map.set(v, n);
          pos.push(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]);
          if (col) {
            const s = v < m.count ? firstSource[v] : -1;
            if (s >= 0) col.push(srcColor[s * 3], srcColor[s * 3 + 1], srcColor[s * 3 + 2]); else col.push(0.75, 0.75, 0.75);
          }
        }
        idx.push(n);
      }
    }
    return { ...p, positions: new Float32Array(pos), indices: new Uint32Array(idx), vertexColors: col ? new Float32Array(col) : null };
  });
  return { parts: out, report };
}

// Plane of a hole outline (Newell's normal) and how far its points stray from it.
function flatness(P, L) {
  let nx = 0, ny = 0, nz = 0, cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < L.length; i++) {
    const a = L[i] * 3, b = L[(i + 1) % L.length] * 3;
    nx += (P[a + 1] - P[b + 1]) * (P[a + 2] + P[b + 2]);
    ny += (P[a + 2] - P[b + 2]) * (P[a] + P[b]);
    nz += (P[a] - P[b]) * (P[a + 1] + P[b + 1]);
    cx += P[a]; cy += P[a + 1]; cz += P[a + 2];
  }
  cx /= L.length; cy /= L.length; cz /= L.length;
  const nl = Math.hypot(nx, ny, nz) || 1;
  nx /= nl; ny /= nl; nz /= nl;
  let dev = 0, diameter = 0;
  for (const v of L) {
    const x = P[v * 3] - cx, y = P[v * 3 + 1] - cy, z = P[v * 3 + 2] - cz;
    dev = Math.max(dev, Math.abs(x * nx + y * ny + z * nz));
    diameter = Math.max(diameter, 2 * Math.hypot(x, y, z));
  }
  return { planar: dev <= 0.01 * diameter + 1e-9, n: [nx, ny, nz], diameter };
}

// Ear clipping of a flat outline (vertex ids, in the order the new triangles must follow).
// Returns the triangles as vertex ids, or null if the outline cannot be triangulated (self-crossing).
function earClip(P, L, flat) {
  const [nx, ny, nz] = flat.n;
  // 2D frame in the plane
  const t = Math.abs(nx) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  let ux = ny * t[2] - nz * t[1], uy = nz * t[0] - nx * t[2], uz = nx * t[1] - ny * t[0];
  const ul = Math.hypot(ux, uy, uz); ux /= ul; uy /= ul; uz /= ul;
  const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux;
  const pts = L.map((v) => [P[v * 3] * ux + P[v * 3 + 1] * uy + P[v * 3 + 2] * uz, P[v * 3] * vx + P[v * 3 + 1] * vy + P[v * 3 + 2] * vz]);
  let area = 0;
  for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; area += a[0] * b[1] - b[0] * a[1]; }
  const sign = area >= 0 ? 1 : -1; // winding of the outline in this frame
  const cross = (a, b, c) => ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) * sign;
  const inside = (p, a, b, c) => cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0;
  const idx = pts.map((_, i) => i), out = [];
  let guard = 0;
  while (idx.length > 3 && guard++ < 10 * L.length * L.length) {
    let cut = false;
    for (let k = 0; k < idx.length; k++) {
      const i0 = idx[(k + idx.length - 1) % idx.length], i1 = idx[k], i2 = idx[(k + 1) % idx.length];
      const a = pts[i0], b = pts[i1], c = pts[i2];
      if (cross(a, b, c) <= 1e-12) continue; // reflex or flat corner: not an ear
      let blocked = false;
      for (const j of idx) {
        if (j === i0 || j === i1 || j === i2) continue;
        if (inside(pts[j], a, b, c)) { blocked = true; break; }
      }
      if (blocked) continue;
      out.push(L[i0], L[i1], L[i2]);
      idx.splice(k, 1);
      cut = true;
      break;
    }
    if (!cut) return null;
  }
  if (idx.length === 3) out.push(L[idx[0]], L[idx[1]], L[idx[2]]);
  return out;
}

function mergedVertexColors(parts) {
  if (!parts.some((p) => p.vertexColors)) return null;
  const all = [];
  for (const p of parts) {
    const n = p.positions.length / 3;
    for (let v = 0; v < n; v++) {
      if (p.vertexColors) all.push(p.vertexColors[v * 3], p.vertexColors[v * 3 + 1], p.vertexColors[v * 3 + 2]);
      else { const c = p.color || [0.75, 0.75, 0.75]; all.push(c[0], c[1], c[2]); }
    }
  }
  return all;
}

// ------------------------------------------------------------------ mass properties

/**
 * Volume (mm³), surface (mm²) and centre of mass (mm) of one group. The volume is only meaningful for a
 * closed solid: `closed` says whether it is (from a quick edge check).
 */
export function massGroup(parts) {
  const mesh = mergeParts(parts);
  const m = prepare(mesh);
  const P = m.P, T = m.tris;
  let vol = 0, area = 0, cx = 0, cy = 0, cz = 0;
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t] * 3, b = T[t + 1] * 3, c = T[t + 2] * 3;
    const v = (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) +
      P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
    vol += v;
    cx += v * (P[a] + P[b] + P[c]) / 4; cy += v * (P[a + 1] + P[b + 1] + P[c + 1]) / 4; cz += v * (P[a + 2] + P[b + 2] + P[c + 2]) / 4;
    area += Math.sqrt(triArea2(P, T[t], T[t + 1], T[t + 2])) / 2;
  }
  const edges = edgeTable(T, m.count);
  let closed = T.length > 0;
  for (const e of edges.values()) if (e.n !== 2 || e.f !== 1) { closed = false; break; }
  const v = Math.abs(vol);
  return { volume: v, area, center: v > 0 ? [cx / vol, cy / vol, cz / vol] : null, closed };
}

export const MATERIALS = [
  ['steel', 'Steel', 7.85], ['stainless', 'Stainless steel', 8.0], ['aluminium', 'Aluminium', 2.70],
  ['brass', 'Brass', 8.5], ['copper', 'Copper', 8.96], ['titanium', 'Titanium', 4.43],
  ['pla', 'PLA', 1.24], ['abs', 'ABS', 1.04], ['petg', 'PETG', 1.27], ['pa12', 'PA12 (nylon)', 1.01],
]; // density g/cm³
