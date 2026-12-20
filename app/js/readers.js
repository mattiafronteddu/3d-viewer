// Picks the right reader for a file and returns { parts, format, info }.
// STEP: step-worker.js checks whether the file is tessellated (read in JS) or B-rep (-> occt-worker.js).
import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';

export const SUPPORTED = ['step', 'stp', 'iges', 'igs', 'brep', 'brp', 'stl', 'obj', 'ply', 'glb', 'gltf', '3mf'];

const NATIVE_CAD = {
  prt: 'Siemens NX / Creo', asm: 'Creo / Solid Edge', sldprt: 'SolidWorks', sldasm: 'SolidWorks',
  catpart: 'CATIA', catproduct: 'CATIA', ipt: 'Inventor', iam: 'Inventor', par: 'Solid Edge',
  f3d: 'Fusion 360', x_t: 'Parasolid', x_b: 'Parasolid', jt: 'JT', '3dm': 'Rhino',
};

export function extOf(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}

export async function readFile(file, onProgress = () => {}) {
  const r = await readAny(file, onProgress);
  // every part gets an assembly path (for the tree) and an instance group (explode / selection)
  r.parts.forEach((p, i) => {
    if (!p.path || !p.path.length) p.path = [p.name || 'part ' + (i + 1)];
    if (p.group === undefined) p.group = i;
  });
  return r;
}

async function readAny(file, onProgress) {
  const ext = extOf(file.name);
  onProgress('Reading file…');
  const buffer = await file.arrayBuffer();
  switch (ext) {
    case 'glb': case 'gltf': return readGLTF(buffer);
    case '3mf': return read3MF(buffer);
    case 'step': case 'stp': return readSTEP(buffer, onProgress);
    case 'iges': case 'igs': return withFormat('IGES', await runOcct(buffer, 'iges', onProgress));
    case 'brep': case 'brp': return withFormat('BREP', await runOcct(buffer, 'brep', onProgress));
    case 'stl': return readSTL(buffer);
    case 'obj': return readOBJ(buffer);
    case 'ply': return readPLY(buffer);
    default: {
      // unknown extension: sniff the content
      const head = new TextDecoder().decode(new Uint8Array(buffer, 0, Math.min(256, buffer.byteLength)));
      if (head.startsWith('ISO-10303-21')) return readSTEP(buffer, onProgress);
      if (head.startsWith('ply')) return readPLY(buffer);
      if (/^\s*solid\b[\s\S]*facet/.test(head)) return readSTL(buffer);
      if (buffer.byteLength >= 84 && 84 + new DataView(buffer).getUint32(80, true) * 50 === buffer.byteLength) return readSTL(buffer);
      const native = NATIVE_CAD[ext] || (head.startsWith('SPLMSSTR') ? 'Siemens NX' : null);
      if (native) {
        throw new Error(`.${ext} is the native format of ${native}: it is proprietary and cannot be read here. ` +
          'Export it as STEP (AP242 or AP214) from the CAD system and open that file.');
      }
      throw new Error('Unrecognised format: .' + ext);
    }
  }
}

const withFormat = (format, r) => ({ ...r, format });

function worker(url, type) {
  return new Worker(new URL(url, import.meta.url), type ? { type } : undefined);
}

function runWorker(w, msg, transfer, onProgress, signal) {
  return new Promise((resolve, reject) => {
    w.onmessage = (e) => {
      const d = e.data;
      if (d.type === 'progress') onProgress(d.msg);
      else { w.terminate(); if (d.type === 'error') reject(new Error(d.message)); else resolve(d); }
    };
    w.onerror = (e) => { w.terminate(); reject(new Error(e.message || 'Worker error')); };
    if (signal) signal.addEventListener('abort', () => { w.terminate(); reject(new DOMException('Cancelled', 'AbortError')); });
    w.postMessage(msg, transfer);
  });
}

// Exact-geometry (B-rep) files can be meshed again at a chosen quality, for export.
export const occtFormatOf = (name) => ({ step: 'step', stp: 'step', iges: 'iges', igs: 'iges', brep: 'brep', brp: 'brep' }[extOf(name)] || null);

/** Re-mesh a STEP / IGES / BREP file with OpenCascade: quality = { linear: mm, angular: degrees }. */
export async function remesh(file, quality, onProgress = () => {}, signal) {
  const format = occtFormatOf(file.name);
  if (!format) throw new Error('Only STEP, IGES and BREP files can be meshed again');
  const buffer = await file.arrayBuffer();
  const r = await runWorker(worker('./occt-worker.js'), { buffer, format, quality }, [buffer], onProgress, signal);
  r.parts.forEach((p, i) => {
    if (!p.path || !p.path.length) p.path = [p.name || 'part ' + (i + 1)];
    if (p.group === undefined) p.group = i;
  });
  return r.parts;
}

async function readSTEP(buffer, onProgress) {
  onProgress('Analysing STEP…');
  const r = await runWorker(worker('./step-worker.js', 'module'), { buffer }, [buffer], onProgress);
  if (r.type === 'done' && r.info.mixed) {
    // mixed assembly: tessellated parts from JS + B-rep parts from OpenCascade
    onProgress(`B-rep parts (${r.info.brepProducts.length}) with OpenCascade…`);
    try {
      const occ = await runOcct(r.buffer, 'step', onProgress);
      for (const p of occ.parts) p.group += 1e6; // keep instance ids distinct from the JS ones
      return {
        parts: [...r.parts, ...occ.parts],
        format: 'STEP (mixed assembly: tessellated + B-rep)',
        info: { ...r.info, reader: 'JS + OpenCascade', triangles: r.info.triangles + occ.info.triangles },
      };
    } catch (err) {
      return {
        parts: r.parts,
        format: 'STEP (tessellated AP242, partial)',
        info: r.info,
        warning: `B-rep parts are missing (${r.info.brepProducts.slice(0, 3).join(', ')}${r.info.brepProducts.length > 3 ? '…' : ''}): ${err.message}`,
      };
    }
  }
  if (r.type === 'done') return { parts: r.parts, info: r.info, format: 'STEP (tessellated AP242)' };
  // B-rep: the buffer came back
  return withFormat('STEP (B-rep)', await runOcct(r.buffer, 'step', onProgress));
}

async function runOcct(buffer, format, onProgress) {
  const r = await runWorker(worker('./occt-worker.js'), { buffer, format }, [buffer], onProgress);
  return { parts: r.parts, info: r.info };
}

// ---- three.js loaders -> parts (colours converted back to sRGB)

const tmp = new THREE.Color();

function srgbColors(attr) {
  if (!attr) return null;
  const out = new Float32Array(attr.count * 3);
  for (let i = 0; i < attr.count; i++) {
    tmp.setRGB(attr.getX(i), attr.getY(i), attr.getZ(i)); // working (linear) space
    const c = tmp.getRGB({}, THREE.SRGBColorSpace);
    out[i * 3] = c.r; out[i * 3 + 1] = c.g; out[i * 3 + 2] = c.b;
  }
  return out;
}

function geometryToPart(geom, name, color = null) {
  const pos = geom.getAttribute('position');
  return {
    name,
    positions: pos.array instanceof Float32Array ? pos.array : new Float32Array(pos.array),
    indices: geom.index ? new Uint32Array(geom.index.array) : null,
    color,
    vertexColors: srgbColors(geom.getAttribute('color')),
  };
}

function readSTL(buffer) {
  const t0 = Date.now();
  const geom = new STLLoader().parse(buffer);
  const part = geometryToPart(geom, 'mesh');
  const binary = !/^\s*solid[\s\S]{0,200}facet/.test(new TextDecoder().decode(new Uint8Array(buffer, 0, Math.min(300, buffer.byteLength))));
  return { parts: [part], format: binary ? 'Binary STL' : 'STL ASCII', info: info(part, t0, 'three.js STLLoader') };
}

function readPLY(buffer) {
  const t0 = Date.now();
  const geom = new PLYLoader().parse(buffer);
  const part = geometryToPart(geom, 'mesh');
  return { parts: [part], format: 'PLY', info: info(part, t0, 'three.js PLYLoader') };
}

function readOBJ(buffer) {
  const t0 = Date.now();
  const text = new TextDecoder().decode(buffer);
  const group = new OBJLoader().parse(text);
  const parts = [];
  group.updateMatrixWorld(true);
  group.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry;
    if (!g.getAttribute('position')) return;
    // without the .mtl file the material colours are just defaults: only vertex colours are kept
    parts.push(geometryToPart(g, o.name || 'mesh'));
  });
  if (!parts.length) throw new Error('No mesh found in the OBJ file');
  let triangles = 0;
  for (const p of parts) triangles += (p.indices ? p.indices.length : p.positions.length / 3) / 3;
  return { parts, format: 'OBJ', info: { reader: 'three.js OBJLoader', triangles, ms: Date.now() - t0 } };
}

// glTF / GLB: metres, Y up -> mm, Z up. A .gltf only works with embedded buffers (single file).
async function readGLTF(buffer) {
  const t0 = Date.now();
  const gltf = await new Promise((res, rej) => new GLTFLoader().parse(buffer, '', res, (e) => rej(new Error(
    'Could not read the glTF file' + (e && e.message ? ': ' + e.message : '') +
    '. A .gltf with separate .bin or texture files cannot be opened: use a .glb.'))));
  const toMM = new THREE.Matrix4().makeRotationX(Math.PI / 2).multiply(new THREE.Matrix4().makeScale(1000, 1000, 1000));
  const parts = sceneToParts(gltf.scene, toMM);
  if (!parts.length) throw new Error('No mesh found in the glTF file');
  return { parts, format: 'glTF / GLB', info: { reader: 'three.js GLTFLoader', triangles: countTris(parts), ms: Date.now() - t0 } };
}

// 3MF: millimetres (the loader applies the file unit), Z up.
function read3MF(buffer) {
  const t0 = Date.now();
  const group = new ThreeMFLoader().parse(buffer);
  const parts = sceneToParts(group, new THREE.Matrix4());
  if (!parts.length) throw new Error('No mesh found in the 3MF file');
  return { parts, format: '3MF', info: { reader: 'three.js 3MFLoader', triangles: countTris(parts), ms: Date.now() - t0 } };
}

// Walks a three.js scene: world transform baked into the positions, one part per mesh
// (or per material group), material colour in sRGB, assembly path from the node names.
function sceneToParts(root, extra) {
  root.updateMatrixWorld(true);
  const parts = [];
  let group = 0;
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry.getAttribute('position')) return;
    const g = o.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(extra, o.matrixWorld));
    const path = [];
    for (let n = o; n && n !== root; n = n.parent) if (n.name) path.unshift(n.name);
    const name = o.name || path[path.length - 1] || 'mesh';
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const colorOf = (m) => {
      if (!m || !m.color || (m.vertexColors && g.getAttribute('color'))) return null;
      const c = m.color.getRGB({}, THREE.SRGBColorSpace);
      return [c.r, c.g, c.b];
    };
    const id = group++;
    if (Array.isArray(o.material) && g.groups.length > 1) {
      for (const gr of g.groups) {
        const sub = subGeometry(g, gr.start, gr.count);
        parts.push({ ...geometryToPart(sub, name, colorOf(mats[gr.materialIndex])), path: path.length ? path : [name], group: id });
      }
    } else {
      parts.push({ ...geometryToPart(g, name, colorOf(mats[0])), path: path.length ? path : [name], group: id });
    }
  });
  return parts;
}

// Vertices [start, start+count) of the index (or of the positions when not indexed), as a new geometry.
function subGeometry(g, start, count) {
  const out = new THREE.BufferGeometry();
  const src = g.index ? g.index.array : null;
  const n = Math.min(count, (src ? src.length : g.getAttribute('position').count) - start);
  for (const key of ['position', 'color']) {
    const a = g.getAttribute(key);
    if (!a) continue;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const v = src ? src[start + i] : start + i;
      arr[i * 3] = a.getX(v); arr[i * 3 + 1] = a.getY(v); arr[i * 3 + 2] = a.getZ(v);
    }
    out.setAttribute(key, new THREE.BufferAttribute(arr, 3));
  }
  return out;
}

const countTris = (parts) => parts.reduce((s, p) => s + (p.indices ? p.indices.length : p.positions.length / 3) / 3, 0);

function info(part, t0, reader) {
  const triangles = (part.indices ? part.indices.length : part.positions.length / 3) / 3;
  return { reader, triangles, ms: Date.now() - t0 };
}
