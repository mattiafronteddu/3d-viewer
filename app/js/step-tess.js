// Reader for tessellated STEP (AP242): TRIANGULATED_FACE, COMPLEX_TRIANGULATED_FACE,
// TRIANGULATED_SURFACE_SET, COMPLEX_TRIANGULATED_SURFACE_SET (inside TESSELLATED_SHELL/SOLID or directly in reps).
// Handles colours (STYLED_ITEM -> COLOUR_RGB), product names, assembly transforms
// (NEXT_ASSEMBLY_USAGE_OCCURRENCE + CONTEXT_DEPENDENT_SHAPE_REPRESENTATION + ITEM_DEFINED_TRANSFORMATION)
// and MAPPED_ITEM. Pure JS, no three.js: runs in a worker and in Node.
//
// Output parts: { name, positions: Float32Array, indices: Uint32Array, color: [r,g,b] sRGB | null }

const TRI_TYPES = new Set([
  'TRIANGULATED_FACE', 'COMPLEX_TRIANGULATED_FACE',
  'TRIANGULATED_SURFACE_SET', 'COMPLEX_TRIANGULATED_SURFACE_SET',
]);

export function isTessellatedStep(text) {
  return /TRIANGULATED_FACE|TRIANGULATED_SURFACE_SET/.test(text);
}

class Ref { constructor(id) { this.id = id; } }
class Enum { constructor(v) { this.v = v; } }
class Typed { constructor(type, args) { this.type = type; this.args = args; } }

const isRef = (v) => v instanceof Ref;

const BREP_TYPES = new Set([
  'MANIFOLD_SOLID_BREP', 'BREP_WITH_VOIDS', 'FACETED_BREP', 'SHELL_BASED_SURFACE_MODEL', 'FACE_BASED_SURFACE_MODEL',
]);

// ------------------------------------------------------------------ low level parser

function decodeStepString(raw) {
  if (!raw.includes('\\')) return raw;
  return raw
    .replace(/\\X2\\([0-9A-Fa-f]+)\\X0\\/g, (_, h) => {
      let s = '';
      for (let i = 0; i + 3 < h.length; i += 4) s += String.fromCharCode(parseInt(h.slice(i, i + 4), 16));
      return s;
    })
    .replace(/\\X4\\([0-9A-Fa-f]+)\\X0\\/g, (_, h) => {
      let s = '';
      for (let i = 0; i + 7 < h.length; i += 8) s += String.fromCodePoint(parseInt(h.slice(i, i + 8), 16));
      return s;
    })
    .replace(/\\X\\([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\S\\(.)/g, (_, c) => String.fromCharCode(c.charCodeAt(0) + 128))
    .replace(/\\\\/g, '\\');
}

const isIdentChar = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95 || c === 45;
const isSpace = (c) => c === 32 || c === 10 || c === 13 || c === 9;

class StepFile {
  constructor(text) {
    this.s = text;
    this.start = new Map(); // id -> offset of the record body (after '=')
    this.end = new Map(); // id -> offset of ';'
    this.byType = new Map(); // type -> [ids] (simple entities; complex entities are under '(')
    this.cache = new Map();
    this.index();
  }

  index() {
    const s = this.s, n = s.length;
    let i = s.indexOf('DATA;');
    if (i < 0) throw new Error('Invalid STEP file (no DATA; section)');
    i += 5;
    while (i < n) {
      const c = s.charCodeAt(i);
      if (c === 35) { // '#'
        let j = i + 1, id = 0;
        while (j < n) { const d = s.charCodeAt(j); if (d < 48 || d > 57) break; id = id * 10 + d - 48; j++; }
        while (j < n && isSpace(s.charCodeAt(j))) j++;
        if (s.charCodeAt(j) !== 61) { i = j; continue; } // not an assignment
        j++;
        while (j < n && isSpace(s.charCodeAt(j))) j++;
        const body = j;
        // find the terminating ';' outside strings
        let k = j;
        for (;;) {
          const semi = s.indexOf(';', k);
          const q = s.indexOf("'", k);
          if (semi < 0) { k = n; break; }
          if (q < 0 || q > semi) { k = semi; break; }
          // skip string
          let e = q + 1;
          for (;;) {
            e = s.indexOf("'", e);
            if (e < 0) { e = n; break; }
            if (s.charCodeAt(e + 1) === 39) { e += 2; continue; }
            break;
          }
          k = e + 1;
        }
        this.start.set(id, body);
        this.end.set(id, k);
        let t = body;
        while (t < k && isIdentChar(s.charCodeAt(t))) t++;
        const type = t > body ? s.slice(body, t).toUpperCase() : '(';
        let arr = this.byType.get(type);
        if (!arr) this.byType.set(type, (arr = []));
        arr.push(id);
        i = k + 1;
      } else if (c === 47 && s.charCodeAt(i + 1) === 42) { // comment
        const e = s.indexOf('*/', i + 2);
        i = e < 0 ? n : e + 2;
      } else if (c === 69 && s.startsWith('ENDSEC', i)) {
        break;
      } else {
        i++;
      }
    }
  }

  ids(type) { return this.byType.get(type) || []; }

  typeOf(id) {
    const b = this.start.get(id);
    if (b === undefined) return null;
    const s = this.s;
    let t = b;
    while (isIdentChar(s.charCodeAt(t))) t++;
    return t > b ? s.slice(b, t).toUpperCase() : '(';
  }

  // Returns { type, args } for simple entities, { type: '(', parts: [{type,args}] } for complex ones.
  get(id) {
    let e = this.cache.get(id);
    if (e) return e;
    const b = this.start.get(id);
    if (b === undefined) return null;
    this.pos = b;
    this.lim = this.end.get(id);
    const s = this.s;
    if (s.charCodeAt(b) === 40) { // complex
      this.pos++;
      const parts = [];
      for (;;) {
        this.ws();
        if (this.pos >= this.lim || s.charCodeAt(this.pos) === 41) break;
        const v = this.value();
        if (v instanceof Typed) parts.push({ type: v.type, args: v.args });
        else break;
      }
      e = { type: '(', parts };
    } else {
      const v = this.value();
      e = v instanceof Typed ? { type: v.type, args: v.args } : { type: '?', args: [] };
    }
    this.cache.set(id, e);
    return e;
  }

  // Find a sub-entity of a complex entity (or the entity itself if simple and matching).
  part(id, type) {
    const e = this.get(id);
    if (!e) return null;
    if (e.type === type) return e;
    if (e.type === '(') return e.parts.find((p) => p.type === type) || null;
    return null;
  }

  ws() {
    const s = this.s;
    while (this.pos < this.lim) {
      const c = s.charCodeAt(this.pos);
      if (isSpace(c)) this.pos++;
      else if (c === 47 && s.charCodeAt(this.pos + 1) === 42) { const e = s.indexOf('*/', this.pos + 2); this.pos = e < 0 ? this.lim : e + 2; }
      else break;
    }
  }

  list() { // at '('
    const s = this.s, out = [];
    this.pos++;
    for (;;) {
      this.ws();
      if (this.pos >= this.lim) break;
      const c = s.charCodeAt(this.pos);
      if (c === 41) { this.pos++; break; }
      if (c === 44) { this.pos++; continue; }
      out.push(this.value());
    }
    return out;
  }

  value() {
    this.ws();
    const s = this.s;
    const c = s.charCodeAt(this.pos);
    if (c === 35) { // #ref
      let j = this.pos + 1, id = 0;
      while (j < this.lim) { const d = s.charCodeAt(j); if (d < 48 || d > 57) break; id = id * 10 + d - 48; j++; }
      this.pos = j;
      return new Ref(id);
    }
    if (c === 39) { // string
      let j = this.pos + 1, out = '';
      for (;;) {
        const q = s.indexOf("'", j);
        if (q < 0 || q >= this.lim) { out += s.slice(j, this.lim); j = this.lim; break; }
        out += s.slice(j, q);
        if (s.charCodeAt(q + 1) === 39) { out += "'"; j = q + 2; continue; }
        j = q + 1;
        break;
      }
      this.pos = j;
      return decodeStepString(out);
    }
    if (c === 40) return this.list();
    if (c === 36) { this.pos++; return null; } // $
    if (c === 42) { this.pos++; return null; } // *
    if (c === 46) { // .ENUM.
      const e = s.indexOf('.', this.pos + 1);
      const v = s.slice(this.pos + 1, e);
      this.pos = e + 1;
      return new Enum(v.toUpperCase());
    }
    if (c === 34) { // "binary"
      const e = s.indexOf('"', this.pos + 1);
      this.pos = e + 1;
      return null;
    }
    if ((c >= 48 && c <= 57) || c === 45 || c === 43 || c === 46) {
      let j = this.pos + 1;
      while (j < this.lim) {
        const d = s.charCodeAt(j);
        if ((d >= 48 && d <= 57) || d === 46 || d === 69 || d === 101 || d === 45 || d === 43) j++;
        else break;
      }
      const v = +s.slice(this.pos, j);
      this.pos = j;
      return v;
    }
    if (isIdentChar(c)) { // TYPE(args)
      let j = this.pos;
      while (j < this.lim && isIdentChar(s.charCodeAt(j))) j++;
      const type = s.slice(this.pos, j).toUpperCase();
      this.pos = j;
      this.ws();
      const args = s.charCodeAt(this.pos) === 40 ? this.list() : [];
      return new Typed(type, args);
    }
    this.pos++;
    return null;
  }

  // Offsets [start, end) of each top-level argument of a simple entity, without parsing them.
  argSpans(id) {
    const s = this.s;
    let i = this.start.get(id);
    const lim = this.end.get(id);
    i = s.indexOf('(', i) + 1;
    const spans = [];
    let depth = 0, a = i;
    for (; i < lim; i++) {
      const c = s.charCodeAt(i);
      if (c === 39) { // skip string
        let e = i + 1;
        for (;;) { e = s.indexOf("'", e); if (e < 0 || s.charCodeAt(e + 1) !== 39) break; e += 2; }
        i = e;
      } else if (c === 40) depth++;
      else if (c === 41) {
        if (depth === 0) { spans.push([a, i]); break; }
        depth--;
      } else if (c === 44 && depth === 0) { spans.push([a, i]); a = i + 1; }
    }
    return spans;
  }

  // All numbers inside a span, flattened (list structure ignored).
  numbers(span) {
    const s = this.s;
    const out = [];
    let i = span[0];
    const e = span[1];
    while (i < e) {
      const c = s.charCodeAt(i);
      if ((c >= 48 && c <= 57) || c === 45 || c === 43 || c === 46) {
        let j = i + 1;
        let simpleInt = c >= 48 && c <= 57;
        let v = simpleInt ? c - 48 : 0;
        while (j < e) {
          const d = s.charCodeAt(j);
          if (d >= 48 && d <= 57) { if (simpleInt) v = v * 10 + d - 48; j++; }
          else if (d === 46 || d === 69 || d === 101 || d === 45 || d === 43) { simpleInt = false; j++; }
          else break;
        }
        out.push(simpleInt ? v : +s.slice(i, j));
        i = j;
      } else i++;
    }
    return out;
  }

  // Parses a span as a generic value (used for small lists like strips/fans).
  valueAt(span) {
    this.pos = span[0];
    this.lim = span[1];
    return this.value();
  }
}

// ------------------------------------------------------------------ math (3x4 row-major affine)

const IDENT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

function mul(a, b) {
  const r = new Array(12);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 4; j++) {
      r[i * 4 + j] = a[i * 4] * b[j] + a[i * 4 + 1] * b[4 + j] + a[i * 4 + 2] * b[8 + j] + (j === 3 ? a[i * 4 + 3] : 0);
    }
  }
  return r;
}

function invert(m) {
  // general 3x3 inverse + translation
  const [a, b, c, tx, d, e, f, ty, g, h, i, tz] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-30) return IDENT.slice();
  const inv = [
    A / det, -(b * i - c * h) / det, (b * f - c * e) / det, 0,
    B / det, (a * i - c * g) / det, -(a * f - c * d) / det, 0,
    C / det, -(a * h - b * g) / det, (a * e - b * d) / det, 0,
  ];
  inv[3] = -(inv[0] * tx + inv[1] * ty + inv[2] * tz);
  inv[7] = -(inv[4] * tx + inv[5] * ty + inv[6] * tz);
  inv[11] = -(inv[8] * tx + inv[9] * ty + inv[10] * tz);
  return inv;
}

const isIdentity = (m) => m.every((v, i) => Math.abs(v - IDENT[i]) < 1e-12);

function norm(v) {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 0 ? [v[0] / l, v[1] / l, v[2] / l] : null;
}
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// ------------------------------------------------------------------ reader

export function parseTessellatedStep(text, onProgress = () => {}) {
  const t0 = Date.now();
  onProgress('Indexing STEP…');
  const f = new StepFile(text);
  const scale = lengthScale(f);

  const coordsCache = new Map();
  const getCoords = (id) => {
    let c = coordsCache.get(id);
    if (!c) {
      const spans = f.argSpans(id); // COORDINATES_LIST('name', n, ((x,y,z),...))
      const nums = f.numbers(spans[2]);
      const pts = new Float64Array(nums.length);
      for (let i = 0; i < nums.length; i++) pts[i] = nums[i] * scale;
      const np = Math.floor(nums.length / 3);
      c = { pts, mark: new Int32Array(np), markStamp: new Int32Array(np), stamp: 0 };
      coordsCache.set(id, c);
    }
    return c;
  };

  const point = (id) => {
    const e = f.get(id);
    if (!e || e.type !== 'CARTESIAN_POINT') return [0, 0, 0];
    const c = e.args[1] || [];
    return [(c[0] || 0) * scale, (c[1] || 0) * scale, (c[2] || 0) * scale];
  };
  const direction = (id) => {
    const e = id != null ? f.get(id) : null;
    if (!e || e.type !== 'DIRECTION') return null;
    return norm(e.args[1] || []);
  };

  const placement = (ref) => {
    if (!isRef(ref)) return IDENT.slice();
    const e = f.get(ref.id);
    if (!e) return IDENT.slice();
    if (e.type === 'AXIS2_PLACEMENT_3D') {
      const o = isRef(e.args[1]) ? point(e.args[1].id) : [0, 0, 0];
      const z = (isRef(e.args[2]) && direction(e.args[2].id)) || [0, 0, 1];
      let x = (isRef(e.args[3]) && direction(e.args[3].id)) || (Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
      const d = dot(x, z);
      x = norm([x[0] - d * z[0], x[1] - d * z[1], x[2] - d * z[2]]) || norm(cross([0, 1, 0], z)) || [1, 0, 0];
      const y = cross(z, x);
      return [x[0], y[0], z[0], o[0], x[1], y[1], z[1], o[1], x[2], y[2], z[2], o[2]];
    }
    if (e.type === 'CARTESIAN_TRANSFORMATION_OPERATOR_3D') {
      // (name, description, axis1, axis2, local_origin, scale, axis3)
      const a = e.args;
      const x = (isRef(a[2]) && direction(a[2].id)) || [1, 0, 0];
      const y0 = (isRef(a[3]) && direction(a[3].id)) || [0, 1, 0];
      const z = (isRef(a[6]) && direction(a[6].id)) || norm(cross(x, y0)) || [0, 0, 1];
      const y = cross(z, x);
      const o = isRef(a[4]) ? point(a[4].id) : [0, 0, 0];
      const k = typeof a[5] === 'number' ? a[5] : 1;
      return [x[0] * k, y[0] * k, z[0] * k, o[0], x[1] * k, y[1] * k, z[1] * k, o[1], x[2] * k, y[2] * k, z[2] * k, o[2]];
    }
    return IDENT.slice();
  };

  // ---- colours
  onProgress('Reading colours…');
  const itemColor = new Map(); // item id -> [r,g,b]
  for (const [type, ids] of f.byType) {
    if (!type.endsWith('STYLED_ITEM')) continue;
    for (const id of ids) {
      const e = f.get(id);
      const item = e.args[2];
      if (!isRef(item)) continue;
      const col = findColour(f, e.args[1], 0);
      if (col && (type === 'OVER_RIDING_STYLED_ITEM' || !itemColor.has(item.id))) itemColor.set(item.id, col);
    }
  }

  // ---- PMI annotations: their tessellated text/symbols must never be taken as part geometry
  const draughting = new Set(f.ids('DRAUGHTING_MODEL'));
  for (const id of f.ids('(')) if (f.part(id, 'DRAUGHTING_MODEL')) draughting.add(id);
  const annotation = new Set();
  const markRefs = (v, depth) => {
    if (depth > 6 || v == null) return;
    if (Array.isArray(v)) { for (const x of v) markRefs(x, depth + 1); return; }
    if (!isRef(v) || annotation.has(v.id)) return;
    const t = f.typeOf(v.id);
    // saved views can show the part itself: never follow into part geometry or representations
    if (!t || t === 'MAPPED_ITEM' || t.includes('REPRESENTATION') || t === 'TESSELLATED_SOLID' ||
        t === 'TESSELLATED_SHELL' || t.startsWith('PRODUCT')) return;
    annotation.add(v.id);
    const e = f.get(v.id);
    if (!e || e.type === 'COORDINATES_LIST' || TRI_TYPES.has(e.type)) return;
    if (e.type === '(') { for (const p of e.parts) markRefs(p.args, depth + 1); return; }
    markRefs(e.args, depth + 1);
  };
  for (const [type, ids] of f.byType) {
    if (!type.includes('ANNOTATION')) continue;
    for (const id of ids) markRefs(f.get(id).args, 0);
  }
  for (const id of draughting) {
    const e = f.get(id);
    const items = e.type === '(' ? e.parts.find((p) => Array.isArray(p.args[1]))?.args[1] : e.args[1];
    markRefs(items, 0);
  }

  // ---- triangulated items -> local mesh pieces
  // emitItem(id, matrix, colour, out): out is an array of {color, pts: number[], idx: number[]}
  const groups = (out, color) => {
    const key = color ? color.join(',') : '';
    let g = out.get(key);
    if (!g) out.set(key, (g = { color, pts: [], idx: [] }));
    return g;
  };

  const emitTriangulated = (id, type, M, color, out) => {
    const spans = f.argSpans(id);
    const coordsRef = f.valueAt(spans[1]);
    if (!isRef(coordsRef)) return 0;
    const C = getCoords(coordsRef.id);
    const isFace = type === 'TRIANGULATED_FACE' || type === 'COMPLEX_TRIANGULATED_FACE';
    const pnSpan = spans[isFace ? 5 : 4];
    const pn = pnSpan ? f.numbers(pnSpan) : [];
    const tris = [];
    if (type === 'TRIANGULATED_FACE' || type === 'TRIANGULATED_SURFACE_SET') {
      const t = f.numbers(spans[isFace ? 6 : 5]);
      for (let i = 0; i + 2 < t.length; i += 3) tris.push(t[i], t[i + 1], t[i + 2]);
    } else {
      const strips = f.valueAt(spans[isFace ? 6 : 5]) || [];
      const fans = f.valueAt(spans[isFace ? 7 : 6]) || [];
      for (const st of strips) {
        if (!Array.isArray(st)) continue;
        for (let k = 0; k + 2 < st.length; k++) {
          const a = st[k], b = st[k + 1], c = st[k + 2];
          if (a === b || b === c || a === c) continue;
          if (k % 2 === 0) tris.push(a, b, c); else tris.push(b, a, c);
        }
      }
      for (const fa of fans) {
        if (!Array.isArray(fa)) continue;
        for (let k = 1; k + 1 < fa.length; k++) {
          const a = fa[0], b = fa[k], c = fa[k + 1];
          if (a === b || b === c || a === c) continue;
          tris.push(a, b, c);
        }
      }
    }
    if (!tris.length) return 0;
    let col = itemColor.get(id) || color;
    if (isFace && !itemColor.has(id)) {
      const link = f.valueAt(spans[4]);
      if (isRef(link) && itemColor.has(link.id)) col = itemColor.get(link.id);
    }
    const g = groups(out, col);
    const stamp = ++C.stamp;
    const base = g.pts.length / 3;
    let nv = 0;
    const P = C.pts, mark = C.mark;
    const npts = mark.length;
    const ident = isIdentity(M);
    for (let i = 0; i < tris.length; i++) {
      let ci = pn.length ? pn[tris[i] - 1] - 1 : tris[i] - 1;
      if (!(ci >= 0 && ci < npts)) ci = 0;
      if (C.markStamp[ci] !== stamp) {
        // first use of this coordinate in this face: new local vertex
        C.markStamp[ci] = stamp;
        mark[ci] = nv++;
        const x = P[ci * 3], y = P[ci * 3 + 1], z = P[ci * 3 + 2];
        if (ident) g.pts.push(x, y, z);
        else g.pts.push(
          M[0] * x + M[1] * y + M[2] * z + M[3],
          M[4] * x + M[5] * y + M[6] * z + M[7],
          M[8] * x + M[9] * y + M[10] * z + M[11]);
      }
      g.idx.push(base + mark[ci]);
    }
    return tris.length / 3;
  };

  // Walks a representation item. `skipRep(repId)` lets the caller ignore mapped reps already covered by NAUO.
  const emitItem = (ref, M, color, out, ctx) => {
    if (!isRef(ref)) return;
    const id = ref.id;
    if (annotation.has(id) || ctx.seen.has(id + ':' + ctx.mkey)) return;
    ctx.seen.add(id + ':' + ctx.mkey);
    const type = f.typeOf(id);
    const col = itemColor.get(id) || color;
    if (TRI_TYPES.has(type)) {
      ctx.tris += emitTriangulated(id, type, M, col, out);
      return;
    }
    if (type === 'MAPPED_ITEM') {
      const e = f.get(id);
      const map = isRef(e.args[1]) ? f.get(e.args[1].id) : null; // REPRESENTATION_MAP(origin, rep)
      if (!map || !isRef(map.args[1])) return;
      if (ctx.skipRep && ctx.skipRep(map.args[1].id)) return;
      const T = mul(placement(e.args[2]), invert(placement(map.args[0])));
      const M2 = mul(M, T);
      const saved = ctx.mkey;
      ctx.mkey = M2.map((v) => v.toFixed(6)).join(',');
      emitRep(map.args[1].id, M2, col, out, ctx);
      ctx.mkey = saved;
      return;
    }
    if (type === 'TESSELLATED_SHELL' || type === 'TESSELLATED_SOLID' || type === 'TESSELLATED_GEOMETRIC_SET' ||
        type === 'TESSELLATED_SURFACE_SET' || type === 'REPOSITIONED_TESSELLATED_ITEM') {
      const e = f.get(id);
      const items = Array.isArray(e.args[1]) ? e.args[1] : [];
      for (const it of items) emitItem(it, M, col, out, ctx);
      return;
    }
    // exact geometry: not read here, but remembered (mixed assemblies go to OpenCascade too)
    if (BREP_TYPES.has(type)) ctx.brep = true;
    // other items (placements, curves…) are ignored
  };

  // Representation id -> simple SHAPE_REPRESENTATION_RELATIONSHIP neighbours (no transform)
  const repLinks = new Map();
  const link = (a, b) => {
    if (!repLinks.has(a)) repLinks.set(a, []);
    repLinks.get(a).push(b);
  };
  for (const type of ['SHAPE_REPRESENTATION_RELATIONSHIP', 'REPRESENTATION_RELATIONSHIP']) {
    for (const id of f.ids(type)) {
      const e = f.get(id);
      if (isRef(e.args[2]) && isRef(e.args[3])) { link(e.args[2].id, e.args[3].id); link(e.args[3].id, e.args[2].id); }
    }
  }

  const emitRep = (repId, M, color, out, ctx) => {
    const key = repId + ':' + ctx.mkey;
    if (ctx.reps.has(key)) return;
    ctx.reps.add(key);
    if (draughting.has(repId)) return; // PMI views, not part geometry
    const e = f.get(repId);
    if (!e) return;
    const items = e.type === '(' ? (e.parts.find((p) => Array.isArray(p.args[1]))?.args[1] || []) : (Array.isArray(e.args[1]) ? e.args[1] : []);
    for (const it of items) emitItem(it, M, color, out, ctx);
    for (const other of repLinks.get(repId) || []) {
      if (ctx.skipRep && ctx.skipRep(other)) continue;
      emitRep(other, M, color, out, ctx);
    }
  };

  // ---- product structure
  onProgress('Reading product structure…');
  const pdName = new Map(); // product_definition id -> name
  for (const id of f.ids('PRODUCT_DEFINITION')) {
    const e = f.get(id);
    let name = '';
    const pdf = isRef(e.args[2]) ? f.get(e.args[2].id) : null;
    const prodRef = pdf ? pdf.args[2] : null;
    if (isRef(prodRef)) {
      const p = f.get(prodRef.id);
      if (p) name = p.args[1] || p.args[0] || '';
    }
    pdName.set(id, name || e.args[0] || 'part');
  }
  // product_definition_shape -> definition
  const pdsDef = new Map();
  for (const id of f.ids('PRODUCT_DEFINITION_SHAPE')) {
    const e = f.get(id);
    if (isRef(e.args[2])) pdsDef.set(id, e.args[2].id);
  }
  // product_definition -> shape reps
  const pdReps = new Map();
  const repOwner = new Map();
  for (const id of f.ids('SHAPE_DEFINITION_REPRESENTATION')) {
    const e = f.get(id);
    if (!isRef(e.args[0]) || !isRef(e.args[1])) continue;
    const def = pdsDef.get(e.args[0].id);
    if (def === undefined || !pdName.has(def)) continue;
    if (!pdReps.has(def)) pdReps.set(def, []);
    pdReps.get(def).push(e.args[1].id);
    repOwner.set(e.args[1].id, def);
  }
  // NAUO: parent -> [{nauo, child}]
  const children = new Map();
  const isChild = new Set();
  const nauoInfo = new Map();
  for (const type of ['NEXT_ASSEMBLY_USAGE_OCCURRENCE', 'ASSEMBLY_COMPONENT_USAGE']) {
    for (const id of f.ids(type)) {
      const e = f.get(id);
      if (!isRef(e.args[3]) || !isRef(e.args[4])) continue;
      const parent = e.args[3].id, child = e.args[4].id;
      nauoInfo.set(id, { parent, child, name: e.args[1] || '' });
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(id);
      isChild.add(child);
    }
  }
  // NAUO -> transform (child coordinates -> parent coordinates)
  const nauoT = new Map();
  for (const id of f.ids('CONTEXT_DEPENDENT_SHAPE_REPRESENTATION')) {
    const e = f.get(id);
    if (!isRef(e.args[0]) || !isRef(e.args[1])) continue;
    const nauo = pdsDef.get(e.args[1].id);
    if (!nauoInfo.has(nauo)) continue;
    const rr = f.part(e.args[0].id, 'REPRESENTATION_RELATIONSHIP') || f.part(e.args[0].id, 'SHAPE_REPRESENTATION_RELATIONSHIP');
    const rrwt = f.part(e.args[0].id, 'REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION');
    if (!rrwt || !isRef(rrwt.args[0])) continue;
    const op = f.get(rrwt.args[0].id);
    let T;
    if (op && op.type === 'ITEM_DEFINED_TRANSFORMATION') {
      const P1 = placement(op.args[2]), P2 = placement(op.args[3]);
      T = mul(P2, invert(P1)); // rep_1 (child) -> rep_2 (parent)
      // if rep_1 is the parent's rep, the relationship is written the other way round
      if (rr && isRef(rr.args[2]) && repOwner.get(rr.args[2].id) === nauoInfo.get(nauo).parent) T = invert(T);
    } else if (op) {
      T = placement(rrwt.args[0]);
    }
    if (T) nauoT.set(nauo, T);
  }

  // ---- local geometry per product definition (cached, instanced afterwards)
  const childReps = (pd) => {
    const s = new Set();
    for (const n of children.get(pd) || []) {
      for (const r of pdReps.get(nauoInfo.get(n).child) || []) s.add(r);
    }
    return s;
  };
  const localCache = new Map();
  const local = (pd) => {
    let g = localCache.get(pd);
    if (g) return g;
    const out = new Map();
    const kids = childReps(pd);
    const ctx = {
      seen: new Set(), reps: new Set(), mkey: 'I', tris: 0, brep: false,
      // reps that belong to another product definition are instanced through NAUO, not here
      skipRep: (r) => kids.has(r) || (repOwner.has(r) && !(pdReps.get(pd) || []).includes(r)),
    };
    for (const r of pdReps.get(pd) || []) emitRep(r, IDENT, null, out, ctx);
    const geo = [...out.values()].filter((x) => x.idx.length).map((x) => ({
      color: x.color, pts: new Float32Array(x.pts), idx: new Uint32Array(x.idx),
    }));
    g = { geo, brep: ctx.brep };
    localCache.set(pd, g);
    return g;
  };

  // Mixed assembly: some products have only exact (B-rep) geometry. Those are left to OpenCascade,
  // together with hybrid products (B-rep + tessellation), so nothing is read twice.
  onProgress('Reading triangles…');
  let anyTess = false;
  const brepOnly = [];
  for (const pd of pdName.keys()) {
    const l = local(pd);
    if (l.geo.length) anyTess = true;
    else if (l.brep) brepOnly.push(pdName.get(pd));
  }
  const mixed = anyTess && brepOnly.length > 0;

  const parts = [];
  let instances = 0;
  // path: product names from the root down to this instance (assembly tree); group: instance id
  let groupId = 0;
  const pushInstance = (pd, M, depth, path = []) => {
    if (depth > 64) return;
    const l = local(pd);
    const geo = mixed && l.brep ? [] : l.geo;
    const here = [...path, pdName.get(pd)];
    const group = groupId++;
    if (geo.length) instances++;
    for (const g of geo) {
      let pos = g.pts;
      if (!isIdentity(M)) {
        pos = new Float32Array(g.pts.length);
        const p = g.pts;
        for (let i = 0; i < p.length; i += 3) {
          const x = p[i], y = p[i + 1], z = p[i + 2];
          pos[i] = M[0] * x + M[1] * y + M[2] * z + M[3];
          pos[i + 1] = M[4] * x + M[5] * y + M[6] * z + M[7];
          pos[i + 2] = M[8] * x + M[9] * y + M[10] * z + M[11];
        }
      }
      parts.push({ name: pdName.get(pd), positions: pos, indices: g.idx, color: g.color, path: here, group });
    }
    for (const n of children.get(pd) || []) {
      const T = nauoT.get(n) || IDENT;
      pushInstance(nauoInfo.get(n).child, mul(M, T), depth + 1, here);
    }
  };

  const roots = [...pdName.keys()].filter((pd) => !isChild.has(pd));
  for (const r of roots) pushInstance(r, IDENT, 0);

  // ---- fallback: no usable product structure -> every triangulated entity, as is.
  // Not when products carry B-rep: then the file is for OpenCascade (parts stay empty).
  if (!parts.length && !anyTess && !brepOnly.length) {
    const out = new Map();
    const ctx = { seen: new Set(), reps: new Set(), mkey: 'I', tris: 0 };
    for (const type of TRI_TYPES) for (const id of f.ids(type)) emitItem(new Ref(id), IDENT, null, out, ctx);
    for (const g of out.values()) {
      if (g.idx.length) parts.push({ name: 'mesh', positions: new Float32Array(g.pts), indices: new Uint32Array(g.idx), color: g.color, path: ['mesh'], group: 0 });
    }
  }

  let triangles = 0;
  for (const p of parts) triangles += p.indices.length / 3;
  return {
    parts,
    info: {
      reader: 'Tessellated STEP (JS)',
      products: pdName.size,
      instances,
      triangles,
      unitScale: scale,
      mixed, // true: the B-rep products must be read by OpenCascade and added
      brepProducts: mixed ? brepOnly : [],
      ms: Date.now() - t0,
    },
  };
}

// Length unit of the file -> factor to millimetres (first LENGTH_UNIT found).
function lengthScale(f) {
  for (const id of f.ids('(')) {
    const e = f.get(id);
    if (!e.parts.some((p) => p.type === 'LENGTH_UNIT')) continue;
    const si = e.parts.find((p) => p.type === 'SI_UNIT');
    if (si) {
      const prefix = si.args[0] instanceof Enum ? si.args[0].v : null;
      const k = { MILLI: 1, CENTI: 10, DECI: 100, KILO: 1e6, MICRO: 1e-3 }[prefix];
      return prefix ? k ?? 1 : 1000;
    }
    const cbu = e.parts.find((p) => p.type === 'CONVERSION_BASED_UNIT');
    if (cbu) {
      const n = String(cbu.args[0] || '').toUpperCase();
      if (n.startsWith('INCH')) return 25.4;
      if (n.startsWith('FOOT')) return 304.8;
    }
    return 1;
  }
  return 1;
}

const PREDEFINED = {
  red: [1, 0, 0], green: [0, 1, 0], blue: [0, 0, 1], yellow: [1, 1, 0],
  magenta: [1, 0, 1], cyan: [0, 1, 1], black: [0, 0, 0], white: [1, 1, 1],
};

// Depth-first search for a surface colour inside a list of presentation styles.
function findColour(f, v, depth) {
  if (depth > 40 || v == null) return null;
  if (Array.isArray(v)) {
    for (const x of v) { const c = findColour(f, x, depth + 1); if (c) return c; }
    return null;
  }
  if (!isRef(v)) return null;
  const e = f.get(v.id);
  if (!e) return null;
  if (e.type === 'COLOUR_RGB') return [e.args[1], e.args[2], e.args[3]].map((x) => Math.min(1, Math.max(0, +x || 0)));
  if (e.type === 'DRAUGHTING_PRE_DEFINED_COLOUR') return PREDEFINED[String(e.args[0]).toLowerCase()] || null;
  if (e.type === 'CURVE_STYLE' || e.type === 'POINT_STYLE' || e.type === 'TEXT_STYLE') return null;
  if (e.type === '(') {
    for (const p of e.parts) { const c = findColour(f, p.args, depth + 1); if (c) return c; }
    return null;
  }
  return findColour(f, e.args, depth + 1);
}
