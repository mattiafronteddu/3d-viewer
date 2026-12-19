// Pure mesh writers (no three.js). Used in the app (inside export-worker.js) and in Node by the tests.
//
// A "part" is: { name, positions: Float32Array (xyz), indices: Uint32Array | null,
//               color: [r,g,b] sRGB 0..1 | null, vertexColors: Float32Array (rgb sRGB 0..1) | null }
// Writers return either a Uint8Array or an array of string chunks (ready for `new Blob(chunks)`).

export const STEP_BYTES_PER_TRIANGLE = 820; // measured on real exports

export function partTriangleCount(p) {
  return Math.floor((p.indices ? p.indices.length : p.positions.length / 3) / 3);
}

export function countTriangles(parts) {
  let n = 0;
  for (const p of parts) n += partTriangleCount(p);
  return n;
}

export function estimateSTEPBytes(parts) {
  return countTriangles(parts) * STEP_BYTES_PER_TRIANGLE + 8192;
}

export function fmtBytes(n) {
  if (n < 1024) return n + ' B';
  const u = ['KB', 'MB', 'GB'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)) + ' ' + u[i];
}

function indicesOf(p) {
  if (p.indices) return p.indices;
  const n = partTriangleCount(p) * 3;
  const idx = new Uint32Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  return idx;
}

// Accumulates text lines and joins them into chunks so we never build one giant string.
class ChunkWriter {
  constructor() { this.chunks = []; this.lines = []; }
  push(s) {
    this.lines.push(s);
    if (this.lines.length >= 20000) this.flush();
  }
  flush() {
    if (this.lines.length) { this.chunks.push(this.lines.join('\n') + '\n'); this.lines = []; }
  }
  done() { this.flush(); return this.chunks; }
}

function hasAnyColor(parts) {
  return parts.some((p) => p.color || p.vertexColors);
}

function vertexColor(p, v, out) {
  if (p.vertexColors) {
    out[0] = p.vertexColors[v * 3]; out[1] = p.vertexColors[v * 3 + 1]; out[2] = p.vertexColors[v * 3 + 2];
  } else if (p.color) {
    out[0] = p.color[0]; out[1] = p.color[1]; out[2] = p.color[2];
  } else {
    out[0] = out[1] = out[2] = 0.75;
  }
  return out;
}

const clamp255 = (x) => Math.max(0, Math.min(255, Math.round(x * 255)));

// ---------------------------------------------------------------- STL

export function writeSTLBinary(parts, name = 'model') {
  const nTri = countTriangles(parts);
  const buf = new ArrayBuffer(84 + nTri * 50);
  const dv = new DataView(buf);
  const header = ('3D Viewer export ' + name).slice(0, 80);
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i) & 0x7f);
  dv.setUint32(80, nTri, true);
  let o = 84;
  const n = [0, 0, 0];
  for (const p of parts) {
    const P = p.positions, I = indicesOf(p);
    for (let t = 0; t + 2 < I.length; t += 3) {
      const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
      triNormal(P, a, b, c, n);
      dv.setFloat32(o, n[0], true); dv.setFloat32(o + 4, n[1], true); dv.setFloat32(o + 8, n[2], true);
      o += 12;
      for (const v of [a, b, c]) {
        dv.setFloat32(o, P[v], true); dv.setFloat32(o + 4, P[v + 1], true); dv.setFloat32(o + 8, P[v + 2], true);
        o += 12;
      }
      dv.setUint16(o, 0, true);
      o += 2;
    }
  }
  return new Uint8Array(buf);
}

export function writeSTLAscii(parts, name = 'model') {
  const w = new ChunkWriter();
  const solid = name.replace(/\s+/g, '_');
  w.push('solid ' + solid);
  const n = [0, 0, 0];
  const f = (x) => (Number.isFinite(x) ? x : 0).toExponential(6);
  for (const p of parts) {
    const P = p.positions, I = indicesOf(p);
    for (let t = 0; t + 2 < I.length; t += 3) {
      const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
      triNormal(P, a, b, c, n);
      w.push(` facet normal ${f(n[0])} ${f(n[1])} ${f(n[2])}\n  outer loop\n` +
        `   vertex ${f(P[a])} ${f(P[a + 1])} ${f(P[a + 2])}\n` +
        `   vertex ${f(P[b])} ${f(P[b + 1])} ${f(P[b + 2])}\n` +
        `   vertex ${f(P[c])} ${f(P[c + 1])} ${f(P[c + 2])}\n  endloop\n endfacet`);
    }
  }
  w.push('endsolid ' + solid);
  return w.done();
}

function triNormal(P, a, b, c, out) {
  const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
  const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz);
  if (l > 0) { nx /= l; ny /= l; nz /= l; }
  out[0] = nx; out[1] = ny; out[2] = nz;
  return l;
}

// ---------------------------------------------------------------- OBJ

export function writeOBJ(parts) {
  const w = new ChunkWriter();
  const colors = hasAnyColor(parts);
  const num = (x) => String(+x.toPrecision(7));
  w.push('# 3D Viewer export' + (colors ? ' (vertex colors: v x y z r g b)' : ''));
  let base = 1;
  const c = [0, 0, 0];
  parts.forEach((p, k) => {
    const P = p.positions, I = indicesOf(p);
    const nv = P.length / 3;
    w.push('o ' + (p.name || 'part_' + (k + 1)).replace(/\s+/g, '_'));
    for (let v = 0; v < nv; v++) {
      let line = 'v ' + num(P[v * 3]) + ' ' + num(P[v * 3 + 1]) + ' ' + num(P[v * 3 + 2]);
      if (colors) {
        vertexColor(p, v, c);
        line += ' ' + c[0].toFixed(4) + ' ' + c[1].toFixed(4) + ' ' + c[2].toFixed(4);
      }
      w.push(line);
    }
    for (let t = 0; t + 2 < I.length; t += 3) {
      w.push('f ' + (I[t] + base) + ' ' + (I[t + 1] + base) + ' ' + (I[t + 2] + base));
    }
    base += nv;
  });
  return w.done();
}

// ---------------------------------------------------------------- PLY (binary little endian)

export function writePLY(parts) {
  const colors = hasAnyColor(parts);
  let nv = 0;
  for (const p of parts) nv += p.positions.length / 3;
  const nf = countTriangles(parts);
  const header =
    'ply\nformat binary_little_endian 1.0\ncomment 3D Viewer export\n' +
    `element vertex ${nv}\nproperty float x\nproperty float y\nproperty float z\n` +
    (colors ? 'property uchar red\nproperty uchar green\nproperty uchar blue\n' : '') +
    `element face ${nf}\nproperty list uchar int vertex_indices\nend_header\n`;
  const vsize = 12 + (colors ? 3 : 0);
  const out = new Uint8Array(header.length + nv * vsize + nf * 13);
  for (let i = 0; i < header.length; i++) out[i] = header.charCodeAt(i);
  const dv = new DataView(out.buffer);
  let o = header.length;
  const c = [0, 0, 0];
  for (const p of parts) {
    const P = p.positions, n = P.length / 3;
    for (let v = 0; v < n; v++) {
      dv.setFloat32(o, P[v * 3], true); dv.setFloat32(o + 4, P[v * 3 + 1], true); dv.setFloat32(o + 8, P[v * 3 + 2], true);
      o += 12;
      if (colors) {
        vertexColor(p, v, c);
        out[o] = clamp255(c[0]); out[o + 1] = clamp255(c[1]); out[o + 2] = clamp255(c[2]);
        o += 3;
      }
    }
  }
  let base = 0;
  for (const p of parts) {
    const I = indicesOf(p);
    for (let t = 0; t + 2 < I.length; t += 3) {
      out[o] = 3;
      dv.setInt32(o + 1, I[t] + base, true); dv.setInt32(o + 5, I[t + 1] + base, true); dv.setInt32(o + 9, I[t + 2] + base, true);
      o += 13;
    }
    base += p.positions.length / 3;
  }
  return out;
}

// ---------------------------------------------------------------- STEP AP214 (faceted B-rep)
//
// Every triangle becomes an ADVANCED_FACE on a PLANE, bounded by three EDGE_CURVEs on LINEs.
// Vertices are welded and edges shared, so a closed mesh gives a CLOSED_SHELL / MANIFOLD_SOLID_BREP;
// an open mesh gives an OPEN_SHELL inside a SHELL_BASED_SURFACE_MODEL.

function stepReal(v, prec = 9) {
  if (!Number.isFinite(v) || Math.abs(v) < 1e-12) return '0.';
  let s = String(+v.toPrecision(prec));
  if (s.includes('e')) {
    let [m, e] = s.split('e');
    if (!m.includes('.')) m += '.';
    return m + 'E' + e;
  }
  return s.includes('.') ? s : s + '.';
}

function stepString(s) {
  // ASCII only; encode the rest with \X2\ (UCS-2 hex), quotes doubled.
  let out = '';
  for (const ch of String(s ?? '')) {
    const c = ch.codePointAt(0);
    if (c === 39) out += "''";
    else if (c === 92) out += '\\\\';
    else if (c >= 32 && c < 127) out += ch;
    else if (c < 0x10000) out += '\\X2\\' + c.toString(16).toUpperCase().padStart(4, '0') + '\\X0\\';
  }
  return "'" + out + "'";
}

// Welds identical positions (exact float match). Returns { pos: Float64Array xyz of unique vertices, remap }.
export function weldVertices(P) {
  const n = P.length / 3;
  let size = 1;
  while (size < n * 2) size <<= 1;
  const table = new Int32Array(size).fill(-1);
  const remap = new Uint32Array(n);
  const uniq = new Float64Array(n * 3);
  const f32 = new Float32Array(3), u32 = new Uint32Array(f32.buffer);
  let count = 0;
  for (let v = 0; v < n; v++) {
    f32[0] = P[v * 3] + 0; f32[1] = P[v * 3 + 1] + 0; f32[2] = P[v * 3 + 2] + 0; // +0 turns -0 into 0
    let h = Math.imul(u32[0], 73856093) ^ Math.imul(u32[1], 19349663) ^ Math.imul(u32[2], 83492791);
    h &= size - 1;
    for (;;) {
      const e = table[h];
      if (e === -1) {
        table[h] = count;
        uniq[count * 3] = f32[0]; uniq[count * 3 + 1] = f32[1]; uniq[count * 3 + 2] = f32[2];
        remap[v] = count++;
        break;
      }
      if (uniq[e * 3] === f32[0] && uniq[e * 3 + 1] === f32[1] && uniq[e * 3 + 2] === f32[2]) { remap[v] = e; break; }
      h = (h + 1) & (size - 1);
    }
  }
  return { pos: uniq.subarray(0, count * 3), remap, count };
}

// Builds the welded triangle list + edge table for one part.
export function analyzeMesh(p) {
  const I = indicesOf(p);
  const { pos, remap, count } = weldVertices(p.positions);
  const tris = [];
  const n = [0, 0, 0];
  for (let t = 0; t + 2 < I.length; t += 3) {
    const a = remap[I[t]], b = remap[I[t + 1]], c = remap[I[t + 2]];
    if (a === b || b === c || a === c) continue;
    if (triNormal(pos, a * 3, b * 3, c * 3, n) < 1e-14) continue; // zero area
    tris.push(a, b, c);
  }
  const edgeMap = new Map(); // key -> edge index
  const ea = [], eb = [], fwd = [], bwd = [];
  const triEdges = new Int32Array(tris.length); // edge index, sign in separate array
  const triSense = new Uint8Array(tris.length); // 1 = edge used a->b as stored
  for (let t = 0; t < tris.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const u = tris[t + k], v = tris[t + ((k + 1) % 3)];
      const lo = u < v ? u : v, hi = u < v ? v : u;
      const key = lo * count + hi;
      let e = edgeMap.get(key);
      if (e === undefined) { e = ea.length; edgeMap.set(key, e); ea.push(lo); eb.push(hi); fwd.push(0); bwd.push(0); }
      triEdges[t + k] = e;
      if (u === lo) { triSense[t + k] = 1; fwd[e]++; } else { triSense[t + k] = 0; bwd[e]++; }
    }
  }
  let closed = tris.length > 0;
  for (let e = 0; e < ea.length && closed; e++) if (fwd[e] !== 1 || bwd[e] !== 1) closed = false;
  return { pos, count, tris, ea, eb, triEdges, triSense, closed };
}

export function writeSTEP(parts, opts = {}) {
  const name = opts.name || 'model';
  const w = new ChunkWriter();
  let id = 0;
  const E = (s) => { id++; w.push('#' + id + '=' + s + ';'); return id; };
  const now = new Date().toISOString().slice(0, 19);

  w.push('ISO-10303-21;');
  w.push('HEADER;');
  w.push("FILE_DESCRIPTION(('3D Viewer mesh export'),'2;1');");
  w.push(`FILE_NAME(${stepString(name + '.step')},'${now}',(''),(''),'3D Viewer','3D Viewer','');`);
  w.push("FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));");
  w.push('ENDSEC;');
  w.push('DATA;');

  const appCtx = E("APPLICATION_CONTEXT('core data for automotive mechanical design processes')");
  E(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#${appCtx})`);
  const prodCtx = E(`PRODUCT_CONTEXT('',#${appCtx},'mechanical')`);
  const product = E(`PRODUCT(${stepString(name)},${stepString(name)},'',(#${prodCtx}))`);
  E(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(#${product}))`);
  const pdf = E(`PRODUCT_DEFINITION_FORMATION('','',#${product})`);
  const pdCtx = E(`PRODUCT_DEFINITION_CONTEXT('part definition',#${appCtx},'design')`);
  const pd = E(`PRODUCT_DEFINITION('design','',#${pdf},#${pdCtx})`);
  const pds = E(`PRODUCT_DEFINITION_SHAPE('','',#${pd})`);
  const lenU = E('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
  const angU = E('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))');
  const solU = E('(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())');
  const unc = E(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),#${lenU},'distance_accuracy_value','confusion accuracy')`);
  const ctx = E(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${unc}))` +
    `GLOBAL_UNIT_ASSIGNED_CONTEXT((#${lenU},#${angU},#${solU}))REPRESENTATION_CONTEXT('Context #1','3D Context with UNIT and UNCERTAINTY'))`);
  const o0 = E("CARTESIAN_POINT('',(0.,0.,0.))");
  const z0 = E("DIRECTION('',(0.,0.,1.))");
  const x0 = E("DIRECTION('',(1.,0.,0.))");
  const ax0 = E(`AXIS2_PLACEMENT_3D('',#${o0},#${z0},#${x0})`);
  const mainRep = E(`SHAPE_REPRESENTATION(${stepString(name)},(#${ax0}),#${ctx})`);
  E(`SHAPE_DEFINITION_REPRESENTATION(#${pds},#${mainRep})`);

  const solids = [], surfaces = [], styled = [];
  const colorCache = new Map();
  const n = [0, 0, 0];

  parts.forEach((p, k) => {
    const m = analyzeMesh(p);
    if (!m.tris.length) return;
    const P = m.pos;
    // vertices
    const cp = new Int32Array(m.count), vp = new Int32Array(m.count);
    const used = new Uint8Array(m.count);
    for (const v of m.tris) used[v] = 1;
    for (let v = 0; v < m.count; v++) {
      if (!used[v]) continue;
      cp[v] = E(`CARTESIAN_POINT('',(${stepReal(P[v * 3])},${stepReal(P[v * 3 + 1])},${stepReal(P[v * 3 + 2])}))`);
      vp[v] = E(`VERTEX_POINT('',#${cp[v]})`);
    }
    // edges
    const ec = new Int32Array(m.ea.length);
    for (let e = 0; e < m.ea.length; e++) {
      const a = m.ea[e], b = m.eb[e];
      let dx = P[b * 3] - P[a * 3], dy = P[b * 3 + 1] - P[a * 3 + 1], dz = P[b * 3 + 2] - P[a * 3 + 2];
      const len = Math.hypot(dx, dy, dz);
      dx /= len; dy /= len; dz /= len;
      const dir = E(`DIRECTION('',(${stepReal(dx, 10)},${stepReal(dy, 10)},${stepReal(dz, 10)}))`);
      const vec = E(`VECTOR('',#${dir},${stepReal(len)})`);
      const line = E(`LINE('',#${cp[a]},#${vec})`);
      ec[e] = E(`EDGE_CURVE('',#${vp[a]},#${vp[b]},#${line},.T.)`);
    }
    // faces
    const faces = [];
    for (let t = 0; t < m.tris.length; t += 3) {
      const a = m.tris[t], b = m.tris[t + 1];
      const oe = [];
      for (let q = 0; q < 3; q++) oe.push(E(`ORIENTED_EDGE('',*,*,#${ec[m.triEdges[t + q]]},${m.triSense[t + q] ? '.T.' : '.F.'})`));
      const loop = E(`EDGE_LOOP('',(#${oe[0]},#${oe[1]},#${oe[2]}))`);
      const bound = E(`FACE_OUTER_BOUND('',#${loop},.T.)`);
      triNormal(P, a * 3, b * 3, m.tris[t + 2] * 3, n);
      let xx = P[b * 3] - P[a * 3], xy = P[b * 3 + 1] - P[a * 3 + 1], xz = P[b * 3 + 2] - P[a * 3 + 2];
      const xl = Math.hypot(xx, xy, xz);
      xx /= xl; xy /= xl; xz /= xl;
      const zd = E(`DIRECTION('',(${stepReal(n[0], 10)},${stepReal(n[1], 10)},${stepReal(n[2], 10)}))`);
      const xd = E(`DIRECTION('',(${stepReal(xx, 10)},${stepReal(xy, 10)},${stepReal(xz, 10)}))`);
      const ax = E(`AXIS2_PLACEMENT_3D('',#${cp[a]},#${zd},#${xd})`);
      const plane = E(`PLANE('',#${ax})`);
      faces.push(E(`ADVANCED_FACE('',(#${bound}),#${plane},.T.)`));
    }
    const pname = stepString(p.name || 'part_' + (k + 1));
    let body;
    const faceList = faces.map((f) => '#' + f).join(',');
    if (m.closed) {
      const shell = E(`CLOSED_SHELL('',(${faceList}))`);
      body = E(`MANIFOLD_SOLID_BREP(${pname},#${shell})`);
      solids.push(body);
    } else {
      const shell = E(`OPEN_SHELL('',(${faceList}))`);
      body = E(`SHELL_BASED_SURFACE_MODEL(${pname},(#${shell}))`);
      surfaces.push(body);
    }
    if (p.color) {
      const key = p.color.map((x) => x.toFixed(4)).join(',');
      let psa = colorCache.get(key);
      if (!psa) {
        const col = E(`COLOUR_RGB('',${stepReal(p.color[0], 6)},${stepReal(p.color[1], 6)},${stepReal(p.color[2], 6)})`);
        const fasc = E(`FILL_AREA_STYLE_COLOUR('',#${col})`);
        const fas = E(`FILL_AREA_STYLE('',(#${fasc}))`);
        const ssfa = E(`SURFACE_STYLE_FILL_AREA(#${fas})`);
        const sss = E(`SURFACE_SIDE_STYLE('',(#${ssfa}))`);
        const ssu = E(`SURFACE_STYLE_USAGE(.BOTH.,#${sss})`);
        psa = E(`PRESENTATION_STYLE_ASSIGNMENT((#${ssu}))`);
        colorCache.set(key, psa);
      }
      styled.push(E(`STYLED_ITEM('color',(#${psa}),#${body})`));
    }
  });

  if (solids.length) {
    const r = E(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${solids.map((s) => '#' + s).join(',')}),#${ctx})`);
    E(`SHAPE_REPRESENTATION_RELATIONSHIP('','',#${r},#${mainRep})`);
  }
  if (surfaces.length) {
    const r = E(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(${surfaces.map((s) => '#' + s).join(',')}),#${ctx})`);
    E(`SHAPE_REPRESENTATION_RELATIONSHIP('','',#${r},#${mainRep})`);
  }
  if (styled.length) {
    E(`MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(${styled.map((s) => '#' + s).join(',')}),#${ctx})`);
  }
  w.push('ENDSEC;');
  w.push('END-ISO-10303-21;');
  return w.done();
}

// ---------------------------------------------------------------- GLB (binary glTF 2.0)
//
// glTF is in metres with Y up: our parts are in mm with Z up, so (x, y, z) mm -> (x, z, -y) / 1000.
// No normals: the spec requires viewers to compute flat normals, which suits CAD meshes.

const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));

export function writeGLB(parts, name = 'model') {
  const chunks = [];
  let binLength = 0;
  const bufferViews = [], accessors = [], meshes = [], nodes = [], materials = [];
  const matIndex = new Map();
  const addView = (typed, target) => {
    const pad = (4 - (binLength % 4)) % 4;
    if (pad) { chunks.push(new Uint8Array(pad)); binLength += pad; }
    const bytes = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
    chunks.push(bytes);
    bufferViews.push({ buffer: 0, byteOffset: binLength, byteLength: bytes.byteLength, ...(target ? { target } : {}) });
    binLength += bytes.byteLength;
    return bufferViews.length - 1;
  };
  const material = (p) => {
    const c = p.vertexColors ? [1, 1, 1] : p.color || [0.75, 0.75, 0.75];
    const key = c.map((x) => x.toFixed(4)).join(',');
    if (!matIndex.has(key)) {
      matIndex.set(key, materials.length);
      materials.push({
        name: p.vertexColors ? 'vertex colours' : '#' + c.map((x) => clamp255(x).toString(16).padStart(2, '0')).join(''),
        pbrMetallicRoughness: { baseColorFactor: [...c.map(srgbToLinear), 1], metallicFactor: 0.1, roughnessFactor: 0.6 },
        doubleSided: true,
      });
    }
    return matIndex.get(key);
  };
  parts.forEach((p, k) => {
    const P = p.positions, I = indicesOf(p), n = P.length / 3;
    if (!n || !I.length) return;
    const pos = new Float32Array(n * 3);
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < n; v++) {
      const x = P[v * 3] / 1000, y = P[v * 3 + 2] / 1000, z = -P[v * 3 + 1] / 1000;
      pos[v * 3] = x; pos[v * 3 + 1] = y; pos[v * 3 + 2] = z;
      const q = [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]]; // min/max must match the stored float32 values
      for (let a = 0; a < 3; a++) { if (q[a] < min[a]) min[a] = q[a]; if (q[a] > max[a]) max[a] = q[a]; }
    }
    const attributes = {};
    accessors.push({ bufferView: addView(pos, 34962), componentType: 5126, count: n, type: 'VEC3', min, max });
    attributes.POSITION = accessors.length - 1;
    if (p.vertexColors) {
      const col = new Float32Array(n * 3);
      for (let i = 0; i < col.length; i++) col[i] = srgbToLinear(p.vertexColors[i]);
      accessors.push({ bufferView: addView(col, 34962), componentType: 5126, count: n, type: 'VEC3' });
      attributes.COLOR_0 = accessors.length - 1;
    }
    const idx = I instanceof Uint32Array ? I : new Uint32Array(I);
    accessors.push({ bufferView: addView(idx, 34963), componentType: 5125, count: idx.length, type: 'SCALAR' });
    const pname = p.name || 'part_' + (k + 1);
    meshes.push({ name: pname, primitives: [{ attributes, indices: accessors.length - 1, material: material(p) }] });
    nodes.push({ name: pname, mesh: meshes.length - 1 });
  });
  const pad4 = (binLength + 3) & ~3;
  const json = {
    asset: { version: '2.0', generator: '3D Viewer' },
    scene: 0,
    scenes: [{ name, nodes: nodes.map((_, i) => i) }],
    nodes, meshes, materials, accessors, bufferViews,
    buffers: [{ byteLength: pad4 }],
  };
  let jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonLen = (jsonBytes.length + 3) & ~3;
  const out = new Uint8Array(12 + 8 + jsonLen + 8 + pad4);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); // 'glTF'
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.length, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true); // 'JSON'
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonLen); // JSON padding = spaces
  let o = 20 + jsonLen;
  dv.setUint32(o, pad4, true);
  dv.setUint32(o + 4, 0x004e4942, true); // 'BIN\0'
  o += 8;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  jsonBytes = null;
  return out;
}

// ---------------------------------------------------------------- 3MF (3D printing)
//
// ZIP container with the model XML in millimetres, one <object> per part, colours as base materials.
// Vertices are welded (slicers expect shared vertices). Async: compression uses CompressionStream.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function deflateRaw(bytes) {
  if (typeof CompressionStream === 'undefined') return null;
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Minimal ZIP writer (deflate when available, otherwise stored).
export async function makeZip(files) {
  const enc = new TextEncoder();
  const locals = [], central = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBytes = enc.encode(name);
    const crc = crc32(data);
    const comp = await deflateRaw(data);
    const useDeflate = comp && comp.length < data.length;
    const body = useDeflate ? comp : data;
    const lh = new Uint8Array(30 + nameBytes.length);
    const l = new DataView(lh.buffer);
    l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x0800, true); // UTF-8 names
    l.setUint16(8, useDeflate ? 8 : 0, true); l.setUint16(10, 0, true); l.setUint16(12, 0x21, true);
    l.setUint32(14, crc, true); l.setUint32(18, body.length, true); l.setUint32(22, data.length, true);
    l.setUint16(26, nameBytes.length, true); l.setUint16(28, 0, true);
    lh.set(nameBytes, 30);
    const ch = new Uint8Array(46 + nameBytes.length);
    const c = new DataView(ch.buffer);
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint16(10, useDeflate ? 8 : 0, true); c.setUint16(12, 0, true); c.setUint16(14, 0x21, true);
    c.setUint32(16, crc, true); c.setUint32(20, body.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, nameBytes.length, true); c.setUint32(42, offset, true);
    ch.set(nameBytes, 46);
    locals.push(lh, body);
    central.push(ch);
    offset += lh.length + body.length;
  }
  const cdSize = central.reduce((s, x) => s + x.length, 0);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, cdSize, true); e.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + 22);
  let o = 0;
  for (const x of [...locals, ...central, end]) { out.set(x, o); o += x.length; }
  return out;
}

const xmlEsc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

export async function write3MF(parts) {
  const w = new ChunkWriter();
  w.push('<?xml version="1.0" encoding="UTF-8"?>');
  w.push('<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">');
  w.push('<metadata name="Application">3D Viewer</metadata>');
  w.push('<resources>');
  const cols = [], colIndex = new Map();
  const colorOf = (p) => {
    const c = p.color || [0.75, 0.75, 0.75];
    const hex = '#' + c.map((x) => clamp255(x).toString(16).padStart(2, '0')).join('').toUpperCase();
    if (!colIndex.has(hex)) { colIndex.set(hex, cols.length); cols.push(hex); }
    return colIndex.get(hex);
  };
  parts.forEach(colorOf);
  w.push('<basematerials id="1">' + cols.map((h) => `<base name="${h}" displaycolor="${h}"/>`).join('') + '</basematerials>');
  const items = [];
  const num = (x) => String(+x.toPrecision(7));
  parts.forEach((p, k) => {
    const I = indicesOf(p);
    const { pos, remap, count } = weldVertices(p.positions);
    const tris = [];
    for (let t = 0; t + 2 < I.length; t += 3) {
      const a = remap[I[t]], b = remap[I[t + 1]], c = remap[I[t + 2]];
      if (a !== b && b !== c && a !== c) tris.push(a, b, c);
    }
    if (!tris.length) return;
    const id = k + 2;
    w.push(`<object id="${id}" type="model" name="${xmlEsc(p.name || 'part_' + (k + 1))}" pid="1" pindex="${colorOf(p)}"><mesh><vertices>`);
    for (let v = 0; v < count; v++) w.push(`<vertex x="${num(pos[v * 3])}" y="${num(pos[v * 3 + 1])}" z="${num(pos[v * 3 + 2])}"/>`);
    w.push('</vertices><triangles>');
    for (let t = 0; t < tris.length; t += 3) w.push(`<triangle v1="${tris[t]}" v2="${tris[t + 1]}" v3="${tris[t + 2]}"/>`);
    w.push('</triangles></mesh></object>');
    items.push(id);
  });
  w.push('</resources>');
  w.push('<build>' + items.map((id) => `<item objectid="${id}"/>`).join('') + '</build>');
  w.push('</model>');
  const enc = new TextEncoder();
  const model = await new Blob(w.done()).arrayBuffer();
  return makeZip([
    { name: '[Content_Types].xml', data: enc.encode('<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>') },
    { name: '_rels/.rels', data: enc.encode('<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>') },
    { name: '3D/3dmodel.model', data: new Uint8Array(model) },
  ]);
}

// ---------------------------------------------------------------- dispatcher

export const FORMATS = {
  step: { label: 'STEP (AP214)', ext: 'step', mime: 'application/octet-stream' },
  stl: { label: 'STL (binary)', ext: 'stl', mime: 'application/octet-stream' },
  stla: { label: 'STL (ASCII)', ext: 'stl', mime: 'application/octet-stream' },
  obj: { label: 'OBJ', ext: 'obj', mime: 'application/octet-stream' },
  ply: { label: 'PLY (binary)', ext: 'ply', mime: 'application/octet-stream' },
  glb: { label: 'GLB (glTF)', ext: 'glb', mime: 'model/gltf-binary' },
  '3mf': { label: '3MF (3D printing)', ext: '3mf', mime: 'application/octet-stream' },
};

export function writeFormat(format, parts, name) {
  switch (format) {
    case 'step': return writeSTEP(parts, { name });
    case 'stl': return writeSTLBinary(parts, name);
    case 'stla': return writeSTLAscii(parts, name);
    case 'obj': return writeOBJ(parts);
    case 'ply': return writePLY(parts);
    case 'glb': return writeGLB(parts, name);
    case '3mf': return write3MF(parts); // Promise
    default: throw new Error('Unsupported format: ' + format);
  }
}
