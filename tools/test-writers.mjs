// Writer tests: mesh -> STEP / STL / OBJ / PLY. STEP files are read back with OpenCascade (occt-import-js).
// Output files go to test-out/.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  writeSTEP, writeSTLBinary, writeSTLAscii, writeOBJ, writePLY, writeGLB, write3MF,
  analyzeMesh, countTriangles, estimateSTEPBytes, fmtBytes,
} from '../app/js/writers.js';
import { makeBox, makeGridSurface } from './fixtures.mjs';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'test-out');
mkdirSync(out, { recursive: true });

let failed = 0;
const check = (ok, msg) => { console.log((ok ? '  ok   ' : '  FAIL ') + msg); if (!ok) failed++; };
const toBuf = (r) => (r instanceof Uint8Array ? Buffer.from(r) : Buffer.from(r.join(''), 'latin1'));

const cube = makeBox('Cubo rosso', [0, 0, 0], [10, 20, 30], [0.8, 0.1, 0.1]);
const box2 = makeBox('Box', [50, 0, 0], [5, 5, 5], null);
const surf = makeGridSurface('Superficie', 8, 40, -20, [0.2, 0.6, 0.3]);
// unindexed copy of the cube (like an STL): must weld back into a closed solid
const P = cube.positions, I = cube.indices;
const unindexed = { name: 'Cubo STL', positions: new Float32Array(I.length * 3), indices: null, color: null };
for (let k = 0; k < I.length; k++) unindexed.positions.set(P.subarray(I[k] * 3, I[k] * 3 + 3), k * 3);
for (let k = 0; k < unindexed.positions.length; k += 3) unindexed.positions[k] += 100;

console.log('analisi mesh');
check(analyzeMesh(cube).closed, 'cubo indicizzato chiuso');
check(analyzeMesh(unindexed).closed, 'cubo non indicizzato (saldato) chiuso');
check(!analyzeMesh(surf).closed, 'superficie aperta');

const parts = [cube, box2, surf, unindexed];
const nTri = countTriangles(parts);

console.log('STL / OBJ / PLY');
const stl = writeSTLBinary(parts, 'test');
writeFileSync(join(out, 'test.stl'), stl);
check(stl.length === 84 + nTri * 50 && new DataView(stl.buffer).getUint32(80, true) === nTri, `STL binario: ${nTri} triangoli, ${stl.length} byte`);
const stla = toBuf(writeSTLAscii(parts, 'test')).toString();
writeFileSync(join(out, 'test-ascii.stl'), stla);
check((stla.match(/facet normal/g) || []).length === nTri && stla.startsWith('solid test'), 'STL ASCII');
const obj = toBuf(writeOBJ(parts)).toString();
writeFileSync(join(out, 'test.obj'), obj);
const nv = parts.reduce((s, p) => s + p.positions.length / 3, 0);
check((obj.match(/^v /gm) || []).length === nv && (obj.match(/^f /gm) || []).length === nTri && (obj.match(/^o /gm) || []).length === 4, 'OBJ: vertici, facce, oggetti');
const ply = writePLY(parts);
writeFileSync(join(out, 'test.ply'), ply);
const head = Buffer.from(ply.subarray(0, 400)).toString('latin1');
const hlen = head.indexOf('end_header\n') + 11;
check(head.includes(`element vertex ${nv}`) && head.includes(`element face ${nTri}`) && ply.length === hlen + nv * 15 + nTri * 13, 'PLY binario con colori');

console.log('STEP (riletto con OpenCascade)');
const stepText = toBuf(writeSTEP(parts, { name: 'test' })).toString('latin1');
writeFileSync(join(out, 'test.step'), stepText, 'latin1');
const est = estimateSTEPBytes(parts);
console.log(`  dimensione ${fmtBytes(stepText.length)}, stima ${fmtBytes(est)} (${(stepText.length / nTri).toFixed(0)} byte/triangolo)`);
check((stepText.match(/MANIFOLD_SOLID_BREP/g) || []).length === 3, '3 solidi (mesh chiuse)');
check((stepText.match(/SHELL_BASED_SURFACE_MODEL/g) || []).length === 1, '1 superficie (mesh aperta)');

const occt = await require('occt-import-js')();
const res = occt.ReadStepFile(new Uint8Array(Buffer.from(stepText, 'latin1')), null);
check(res.success, 'OpenCascade legge il file');
if (res.success) {
  const tri = res.meshes.reduce((s, m) => s + m.index.array.length / 3, 0);
  check(tri === nTri, `triangoli riletti ${tri} (attesi ${nTri})`);
  check(res.meshes.length === 4, 'mesh rilette ' + res.meshes.length);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const m of res.meshes) {
    const a = m.attributes.position.array;
    for (let i = 0; i < a.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], a[i + k]); max[k] = Math.max(max[k], a[i + k]); }
  }
  check(Math.abs(min[0]) < 1e-4 && Math.abs(max[0] - 110) < 1e-4 && Math.abs(max[2] - 30) < 1e-4, `ingombro ${min.map((v) => +v.toFixed(3))} .. ${max.map((v) => +v.toFixed(3))}`);
  // OpenCascade returns linear colours: 0.8 sRGB ~ 0.604 linear
  const colored = res.meshes.filter((m) => m.color);
  const lin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const redOk = colored.some((m) => Math.abs(m.color[0] - lin(0.8)) < 0.01 || Math.abs(m.color[0] - 0.8) < 0.01);
  check(colored.length >= 2 && redOk, `colori riletti (${colored.length} mesh colorate)`);
}

console.log('GLB (riletto con GLTFLoader di three.js)');
{
  const glb = writeGLB(parts, 'test');
  writeFileSync(join(out, 'test.glb'), glb);
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  const gltf = await new Promise((res, rej) => new GLTFLoader().parse(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength), '', res, rej));
  const meshes = [];
  gltf.scene.traverse((o) => { if (o.isMesh) meshes.push(o); });
  const tri = meshes.reduce((s, m) => s + m.geometry.index.count / 3, 0);
  check(meshes.length === 4 && tri === nTri, `${meshes.length} mesh, ${tri} triangoli (attesi 4 e ${nTri})`);
  check(meshes.map((m) => m.name).join() === 'Cubo_rosso,Box,Superficie,Cubo_STL' || meshes.map((m) => m.name).join() === 'Cubo rosso,Box,Superficie,Cubo STL',
    'nomi: ' + meshes.map((m) => m.name).join());
  // cube corner (10, 20, 30) mm Z-up -> (0.01, 0.03, -0.02) m Y-up
  const b = new (await import('three')).Box3().setFromObject(meshes[0]);
  const near3 = (v, e) => Math.abs(v.x - e[0]) < 1e-6 && Math.abs(v.y - e[1]) < 1e-6 && Math.abs(v.z - e[2]) < 1e-6;
  check(near3(b.min, [0, 0, -0.02]) && near3(b.max, [0.01, 0.03, 0]), 'unità (m) e asse Y verso l\'alto');
  const red = meshes[0].material.color; // linear
  check(Math.abs(red.r - 0.6038) < 0.01 && red.g < 0.02, `colore cubo rosso (lineare ${red.r.toFixed(3)}, ${red.g.toFixed(3)}, ${red.b.toFixed(3)})`);
}

console.log('3MF (zip + XML)');
{
  const z = await write3MF(parts);
  writeFileSync(join(out, 'test.3mf'), z);
  const { unzipSync, strFromU8 } = await import('three/addons/libs/fflate.module.js');
  const files = unzipSync(z);
  check(['[Content_Types].xml', '_rels/.rels', '3D/3dmodel.model'].every((f) => files[f]), 'file del pacchetto: ' + Object.keys(files).join(', '));
  const xml = strFromU8(files['3D/3dmodel.model']);
  const nT = (xml.match(/<triangle /g) || []).length, nO = (xml.match(/<object /g) || []).length;
  check(nT === nTri && nO === 4, `${nO} oggetti, ${nT} triangoli (attesi 4 e ${nTri})`);
  // welded: the closed cube has 8 vertices
  const firstObj = xml.slice(xml.indexOf('<object '), xml.indexOf('</object>'));
  check((firstObj.match(/<vertex /g) || []).length === 8 && /unit="millimeter"/.test(xml), 'vertici saldati (cubo: 8), unità mm');
  check(/displaycolor="#CC1A1A"/.test(xml), 'colore del cubo rosso (#CC1A1A)');
  check(z.length < xml.length / 2, `compresso: ${fmtBytes(z.length)} invece di ${fmtBytes(xml.length)}`);
}

console.log(failed ? `\n${failed} test FALLITI` : '\nTutti i test OK');
process.exit(failed ? 1 : 0);
