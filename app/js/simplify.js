// Mesh simplification by quadric error metrics (Garland & Heckbert), iterative-threshold variant:
// each pass collapses every edge whose error is below a growing threshold, which is much faster than
// a global priority queue and good enough for previews and STEP export. Pure JS, no three.js.
//
// Border vertices (open edges) are never moved, so open surfaces keep their outline and
// parts that touch each other don't open gaps. Vertex colours follow the surviving vertex.
import { weldVertices } from './writers.js';

// symmetric 4x4 quadric stored as 10 numbers: a2 ab ac ad b2 bc bd c2 cd d2
function det3(q, o, a11, a12, a13, a21, a22, a23, a31, a32, a33) {
  return q[o + a11] * q[o + a22] * q[o + a33] + q[o + a13] * q[o + a21] * q[o + a32] + q[o + a12] * q[o + a23] * q[o + a31] -
    q[o + a13] * q[o + a22] * q[o + a31] - q[o + a11] * q[o + a23] * q[o + a32] - q[o + a12] * q[o + a21] * q[o + a33];
}

function vertexError(q, o, x, y, z) {
  return q[o] * x * x + 2 * q[o + 1] * x * y + 2 * q[o + 2] * x * z + 2 * q[o + 3] * x + q[o + 4] * y * y +
    2 * q[o + 5] * y * z + 2 * q[o + 6] * y + q[o + 7] * z * z + 2 * q[o + 8] * z + q[o + 9];
}

/**
 * Simplifies one indexed mesh.
 * @param {Float32Array|Float64Array} positions  xyz
 * @param {Uint32Array|null} indices
 * @param {number} targetTriangles
 * @returns {{ positions: Float32Array, indices: Uint32Array, sourceVertex: Uint32Array }}
 *          sourceVertex maps every output vertex to an input vertex (for colours)
 */
export function simplifyMesh(positions, indices, targetTriangles) {
  // weld first: tessellated STEP faces and STL triangles don't share vertices
  const w = weldVertices(positions);
  const nv = w.count;
  const firstSource = new Uint32Array(nv).fill(0xffffffff);
  for (let i = 0; i < w.remap.length; i++) if (firstSource[w.remap[i]] === 0xffffffff) firstSource[w.remap[i]] = i;

  const srcIdx = indices || (() => { const a = new Uint32Array(positions.length / 3); for (let i = 0; i < a.length; i++) a[i] = i; return a; })();
  // triangles (drop degenerate ones)
  let nt = 0;
  const tv = new Int32Array(srcIdx.length);
  for (let t = 0; t + 2 < srcIdx.length; t += 3) {
    const a = w.remap[srcIdx[t]], b = w.remap[srcIdx[t + 1]], c = w.remap[srcIdx[t + 2]];
    if (a === b || b === c || a === c) continue;
    tv[nt * 3] = a; tv[nt * 3 + 1] = b; tv[nt * 3 + 2] = c;
    nt++;
  }
  const P = new Float64Array(w.pos); // vertex positions, modified in place
  const Q = new Float64Array(nv * 10);
  const terr = new Float64Array(nt * 4);
  const tn = new Float64Array(nt * 3);
  const tdel = new Uint8Array(nt);
  const tdirty = new Uint8Array(nt);
  const vtstart = new Int32Array(nv), vtcount = new Int32Array(nv);
  const vborder = new Uint8Array(nv);
  let refT = new Int32Array(nt * 3), refV = new Int32Array(nt * 3), nref = 0;
  const pushRef = (t, v) => {
    if (nref === refT.length) {
      const a = new Int32Array(refT.length * 2); a.set(refT); refT = a;
      const b = new Int32Array(refV.length * 2); b.set(refV); refV = b;
    }
    refT[nref] = t; refV[nref] = v; nref++;
  };

  const out = [0, 0, 0];
  const calcError = (i0, i1, res) => {
    const q = calcError.q;
    for (let k = 0; k < 10; k++) q[k] = Q[i0 * 10 + k] + Q[i1 * 10 + k];
    const det = det3(q, 0, 0, 1, 2, 1, 4, 5, 2, 5, 7);
    if (det !== 0 && !(vborder[i0] && vborder[i1])) {
      res[0] = (-1 / det) * det3(q, 0, 1, 2, 3, 4, 5, 6, 5, 7, 8);
      res[1] = (1 / det) * det3(q, 0, 0, 2, 3, 1, 5, 6, 2, 7, 8);
      res[2] = (-1 / det) * det3(q, 0, 0, 1, 3, 1, 4, 6, 2, 5, 8);
      return vertexError(q, 0, res[0], res[1], res[2]);
    }
    const ax = P[i0 * 3], ay = P[i0 * 3 + 1], az = P[i0 * 3 + 2];
    const bx = P[i1 * 3], by = P[i1 * 3 + 1], bz = P[i1 * 3 + 2];
    const mx = (ax + bx) / 2, my = (ay + by) / 2, mz = (az + bz) / 2;
    const e1 = vertexError(q, 0, ax, ay, az), e2 = vertexError(q, 0, bx, by, bz), e3 = vertexError(q, 0, mx, my, mz);
    const e = Math.min(e1, e2, e3);
    if (e === e1) { res[0] = ax; res[1] = ay; res[2] = az; } else if (e === e2) { res[0] = bx; res[1] = by; res[2] = bz; } else { res[0] = mx; res[1] = my; res[2] = mz; }
    return e;
  };
  calcError.q = new Float64Array(10);

  const setTriErrors = (t) => {
    for (let j = 0; j < 3; j++) terr[t * 4 + j] = calcError(tv[t * 3 + j], tv[t * 3 + ((j + 1) % 3)], out);
    terr[t * 4 + 3] = Math.min(terr[t * 4], terr[t * 4 + 1], terr[t * 4 + 2]);
  };

  const rebuildRefs = () => {
    vtcount.fill(0);
    for (let t = 0; t < nt; t++) for (let j = 0; j < 3; j++) vtcount[tv[t * 3 + j]]++;
    let s = 0;
    for (let v = 0; v < nv; v++) { vtstart[v] = s; s += vtcount[v]; vtcount[v] = 0; }
    if (refT.length < s) { refT = new Int32Array(s * 2); refV = new Int32Array(s * 2); }
    for (let t = 0; t < nt; t++) {
      for (let j = 0; j < 3; j++) {
        const v = tv[t * 3 + j];
        const r = vtstart[v] + vtcount[v]++;
        refT[r] = t; refV[r] = j;
      }
    }
    nref = s;
  };

  const updateMesh = (iteration) => {
    if (iteration > 0) { // compact triangles
      let dst = 0;
      for (let t = 0; t < nt; t++) {
        if (tdel[t]) continue;
        if (dst !== t) {
          tv[dst * 3] = tv[t * 3]; tv[dst * 3 + 1] = tv[t * 3 + 1]; tv[dst * 3 + 2] = tv[t * 3 + 2];
          for (let k = 0; k < 4; k++) terr[dst * 4 + k] = terr[t * 4 + k];
          tn[dst * 3] = tn[t * 3]; tn[dst * 3 + 1] = tn[t * 3 + 1]; tn[dst * 3 + 2] = tn[t * 3 + 2];
        }
        tdel[dst] = 0;
        dst++;
      }
      nt = dst;
    }
    rebuildRefs();
    if (iteration !== 0) return;
    // borders: an edge used by a single triangle
    const vcount = [], vids = [];
    for (let v = 0; v < nv; v++) {
      vcount.length = 0; vids.length = 0;
      for (let k = 0; k < vtcount[v]; k++) {
        const t = refT[vtstart[v] + k];
        for (let j = 0; j < 3; j++) {
          const id = tv[t * 3 + j];
          const at = vids.indexOf(id);
          if (at < 0) { vids.push(id); vcount.push(1); } else vcount[at]++;
        }
      }
      for (let j = 0; j < vids.length; j++) if (vcount[j] === 1) vborder[vids[j]] = 1;
    }
    // quadrics
    for (let t = 0; t < nt; t++) {
      const a = tv[t * 3] * 3, b = tv[t * 3 + 1] * 3, c = tv[t * 3 + 2] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
      const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      tn[t * 3] = nx; tn[t * 3 + 1] = ny; tn[t * 3 + 2] = nz;
      const d = -(nx * P[a] + ny * P[a + 1] + nz * P[a + 2]);
      const m = [nx * nx, nx * ny, nx * nz, nx * d, ny * ny, ny * nz, ny * d, nz * nz, nz * d, d * d];
      for (let j = 0; j < 3; j++) { const o = tv[t * 3 + j] * 10; for (let k = 0; k < 10; k++) Q[o + k] += m[k]; }
    }
    for (let t = 0; t < nt; t++) setTriErrors(t);
  };

  // would moving vertex i0 to p flip (or degenerate) one of its triangles?
  const flipped = (px, py, pz, i0, i1, del) => {
    for (let k = 0; k < vtcount[i0]; k++) {
      const t = refT[vtstart[i0] + k];
      if (tdel[t]) continue;
      const s = refV[vtstart[i0] + k];
      const id1 = tv[t * 3 + ((s + 1) % 3)], id2 = tv[t * 3 + ((s + 2) % 3)];
      if (id1 === i1 || id2 === i1) { del[k] = 1; continue; }
      let d1x = P[id1 * 3] - px, d1y = P[id1 * 3 + 1] - py, d1z = P[id1 * 3 + 2] - pz;
      let l = Math.hypot(d1x, d1y, d1z) || 1; d1x /= l; d1y /= l; d1z /= l;
      let d2x = P[id2 * 3] - px, d2y = P[id2 * 3 + 1] - py, d2z = P[id2 * 3 + 2] - pz;
      l = Math.hypot(d2x, d2y, d2z) || 1; d2x /= l; d2y /= l; d2z /= l;
      if (Math.abs(d1x * d2x + d1y * d2y + d1z * d2z) > 0.999) return true;
      let nx = d1y * d2z - d1z * d2y, ny = d1z * d2x - d1x * d2z, nz = d1x * d2y - d1y * d2x;
      l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
      del[k] = 0;
      if (nx * tn[t * 3] + ny * tn[t * 3 + 1] + nz * tn[t * 3 + 2] < 0.2) return true;
    }
    return false;
  };

  // Link condition: an interior edge (i0,i1) can collapse only if exactly two vertices are
  // neighbours of both ends. Otherwise the collapse pinches the surface (non-manifold edges).
  const mark = new Int32Array(nv);
  let stamp = 0;
  const linkOk = (i0, i1) => {
    stamp++;
    for (let k = 0; k < vtcount[i0]; k++) {
      const t = refT[vtstart[i0] + k];
      if (tdel[t]) continue;
      for (let j = 0; j < 3; j++) mark[tv[t * 3 + j]] = stamp;
    }
    stamp++;
    let common = 0;
    for (let k = 0; k < vtcount[i1]; k++) {
      const t = refT[vtstart[i1] + k];
      if (tdel[t]) continue;
      for (let j = 0; j < 3; j++) {
        const v = tv[t * 3 + j];
        if (v === i0 || v === i1) continue;
        if (mark[v] === stamp - 1) { mark[v] = stamp; common++; }
      }
    }
    return common === 2;
  };

  let deletedTris = 0;
  const updateTriangles = (i0, v, del) => {
    for (let k = 0; k < vtcount[v]; k++) {
      const r = vtstart[v] + k;
      const t = refT[r], s = refV[r];
      if (tdel[t]) continue;
      if (del[k]) { tdel[t] = 1; deletedTris++; continue; }
      tv[t * 3 + s] = i0;
      tdirty[t] = 1;
      setTriErrors(t);
      pushRef(t, s);
    }
  };

  let del0 = new Uint8Array(64), del1 = new Uint8Array(64);
  const p = [0, 0, 0];
  const startCount = nt;
  for (let iteration = 0; iteration < 100; iteration++) {
    if (startCount - deletedTris <= targetTriangles) break;
    if (iteration % 5 === 0) updateMesh(iteration);
    tdirty.fill(0, 0, nt);
    const threshold = 1e-9 * Math.pow(iteration + 3, 7);
    for (let t = 0; t < nt; t++) {
      if (terr[t * 4 + 3] > threshold || tdel[t] || tdirty[t]) continue;
      for (let j = 0; j < 3; j++) {
        if (terr[t * 4 + j] >= threshold) continue;
        const i0 = tv[t * 3 + j], i1 = tv[t * 3 + ((j + 1) % 3)];
        if (vborder[i0] || vborder[i1]) continue;
        if (!linkOk(i0, i1)) continue;
        calcError(i0, i1, p);
        if (del0.length < vtcount[i0]) del0 = new Uint8Array(vtcount[i0] * 2);
        if (del1.length < vtcount[i1]) del1 = new Uint8Array(vtcount[i1] * 2);
        if (flipped(p[0], p[1], p[2], i0, i1, del0)) continue;
        if (flipped(p[0], p[1], p[2], i1, i0, del1)) continue;
        P[i0 * 3] = p[0]; P[i0 * 3 + 1] = p[1]; P[i0 * 3 + 2] = p[2];
        for (let k = 0; k < 10; k++) Q[i0 * 10 + k] += Q[i1 * 10 + k];
        const tstart = nref;
        updateTriangles(i0, i0, del0);
        updateTriangles(i0, i1, del1);
        const tcount = nref - tstart;
        if (tcount <= vtcount[i0]) {
          refT.copyWithin(vtstart[i0], tstart, tstart + tcount);
          refV.copyWithin(vtstart[i0], tstart, tstart + tcount);
        } else {
          vtstart[i0] = tstart;
        }
        vtcount[i0] = tcount;
        break;
      }
      if (startCount - deletedTris <= targetTriangles) break;
    }
  }

  // compact output
  const used = new Int32Array(nv).fill(-1);
  const outIdx = [];
  for (let t = 0; t < nt; t++) {
    if (tdel[t]) continue;
    for (let j = 0; j < 3; j++) outIdx.push(tv[t * 3 + j]);
  }
  let n = 0;
  const posOut = [], src = [];
  for (let i = 0; i < outIdx.length; i++) {
    const v = outIdx[i];
    if (used[v] < 0) { used[v] = n++; posOut.push(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]); src.push(firstSource[v]); }
    outIdx[i] = used[v];
  }
  return { positions: new Float32Array(posOut), indices: new Uint32Array(outIdx), sourceVertex: new Uint32Array(src) };
}

/** Simplifies every part to about `ratio` of its triangles (0 < ratio < 1). */
export function simplifyParts(parts, ratio, onProgress = () => {}) {
  if (!(ratio > 0 && ratio < 1)) return parts;
  return parts.map((p, i) => {
    const tris = (p.indices ? p.indices.length : p.positions.length / 3) / 3;
    if (tris < 16) return p;
    onProgress(i, parts.length);
    const r = simplifyMesh(p.positions, p.indices, Math.max(4, Math.round(tris * ratio)));
    let vertexColors = null;
    if (p.vertexColors) {
      vertexColors = new Float32Array(r.sourceVertex.length * 3);
      r.sourceVertex.forEach((s, k) => vertexColors.set(p.vertexColors.subarray(s * 3, s * 3 + 3), k * 3));
    }
    return { ...p, positions: r.positions, indices: r.indices, vertexColors };
  });
}
