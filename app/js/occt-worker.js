// Classic worker: OpenCascade (occt-import-js, WASM) for STEP B-rep, IGES and BREP.
/* global occtimportjs */
importScripts('../vendor/occt/occt-import-js.js');

let occtPromise = null;
function getOcct() {
  if (!occtPromise) {
    occtPromise = occtimportjs({
      locateFile: (p) => new URL('../vendor/occt/' + p, self.location.href).href,
    });
  }
  return occtPromise;
}

// OpenCascade returns linear RGB; parts carry sRGB.
const toSRGB = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
const colorOf = (c) => (Array.isArray(c) && c.length >= 3 ? [toSRGB(c[0]), toSRGB(c[1]), toSRGB(c[2])] : null);
const keyOf = (c) => (c ? c.map((x) => x.toFixed(4)).join(',') : '');

self.onmessage = async (e) => {
  // quality: optional { linear: mm, angular: degrees } for export meshes; default = light mesh for the view
  const { buffer, format, quality } = e.data;
  try {
    const t0 = Date.now();
    self.postMessage({ type: 'progress', msg: 'Starting OpenCascade…' });
    const occt = await getOcct();
    self.postMessage({
      type: 'progress',
      msg: quality ? `Meshing at ${quality.linear} mm / ${quality.angular}° (OpenCascade)…` : 'Meshing B-rep (OpenCascade)…',
    });
    const params = quality
      ? { linearUnit: 'millimeter', linearDeflectionType: 'absolute_value', linearDeflection: quality.linear, angularDeflection: (quality.angular * Math.PI) / 180 }
      : { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.001, angularDeflection: 0.5 };
    const data = new Uint8Array(buffer);
    const res = format === 'iges' ? occt.ReadIgesFile(data, params)
      : format === 'brep' ? occt.ReadBrepFile(data, params)
        : occt.ReadStepFile(data, params);
    if (!res || !res.success) throw new Error('OpenCascade could not read the file');

    // mesh index -> node name and assembly path (root first; unnamed nodes skipped)
    const names = [], paths = [];
    const walk = (node, path) => {
      if (!node) return;
      const here = node.name ? [...path, node.name] : path;
      for (const m of node.meshes || []) { names[m] = node.name; paths[m] = here; }
      for (const c of node.children || []) walk(c, here);
    };
    walk(res.root, []);

    const parts = [];
    res.meshes.forEach((m, i) => {
      const pos = new Float32Array(m.attributes.position.array);
      const idx = new Uint32Array(m.index.array);
      const name = names[i] || m.name || 'part ' + (i + 1);
      const path = paths[i] && paths[i].length ? paths[i] : [name];
      const base = colorOf(m.color);
      const faces = m.brep_faces || [];
      const faceColors = new Set(faces.map((f) => keyOf(colorOf(f.color) || base)));
      if (faces.length && faceColors.size > 1) {
        // split by face colour
        const groups = new Map();
        for (const f of faces) {
          const col = colorOf(f.color) || base;
          const k = keyOf(col);
          if (!groups.has(k)) groups.set(k, { col, tris: [] });
          const g = groups.get(k);
          for (let t = f.first; t <= f.last; t++) g.tris.push(t);
        }
        for (const g of groups.values()) parts.push({ ...subMesh(name, pos, idx, g.tris, g.col), path, group: i });
      } else {
        const col = faces.length ? colorOf(faces[0].color) || base : base;
        parts.push({ name, positions: pos, indices: idx, color: col, path, group: i });
      }
    });
    let triangles = 0;
    for (const p of parts) triangles += p.indices.length / 3;
    const transfer = [];
    for (const p of parts) transfer.push(p.positions.buffer, p.indices.buffer);
    self.postMessage({
      type: 'done', parts,
      info: { reader: 'OpenCascade WASM', triangles, ms: Date.now() - t0 },
    }, [...new Set(transfer)]);
  } catch (err) {
    const wasm = typeof WebAssembly !== 'undefined' && WebAssembly.Exception && err instanceof WebAssembly.Exception;
    const message = wasm || !(err && err.message)
      ? 'OpenCascade stopped with an internal error on this file. Try exporting it again from the CAD system (e.g. as AP214).'
      : err.message;
    occtPromise = null; // the WASM instance may be in a broken state
    self.postMessage({ type: 'error', message });
  }
};

function subMesh(name, pos, idx, tris, color) {
  const remap = new Int32Array(pos.length / 3).fill(-1);
  const P = [], I = new Uint32Array(tris.length * 3);
  let n = 0;
  tris.forEach((t, k) => {
    for (let j = 0; j < 3; j++) {
      const v = idx[t * 3 + j];
      if (remap[v] < 0) { remap[v] = n++; P.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]); }
      I[k * 3 + j] = remap[v];
    }
  });
  return { name, positions: new Float32Array(P), indices: I, color };
}
