// Writer tests: mesh -> STEP / STL / OBJ / PLY. STEP files are read back with OpenCascade (occt-import-js).
// Output files go to test-out/.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  writeSTEP, writeSTLBinary, writeSTLAscii, writeOBJ, writePLY, analyzeMesh, countTriangles, estimateSTEPBytes, fmtBytes,
} from '../app/js/writers.js';
import { makeBox, makeGridSurface, makeSphere } from './fixtures.mjs';
import { simplifyParts } from '../app/js/simplify.js';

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

console.log('semplificazione mesh');
{
  const R = 50;
  const sphere = makeSphere('Sfera', R, 200, [0.5, 0.5, 0.9]); // 39800 triangoli, non indicizzata
  const before = countTriangles([sphere]);
  check(analyzeMesh(sphere).closed, 'sfera di partenza chiusa');
  const t0 = Date.now();
  const [s] = simplifyParts([sphere], 0.1);
  const ms = Date.now() - t0;
  const after = countTriangles([s]);
  check(after <= before * 0.1 * 1.05 && after >= before * 0.1 * 0.8, `sfera ${before} -> ${after} triangoli (obiettivo 10%), ${ms} ms`);
  check(analyzeMesh(s).closed, 'sfera semplificata ancora chiusa (solido)');
  let maxErr = 0;
  for (let i = 0; i < s.positions.length; i += 3) maxErr = Math.max(maxErr, Math.abs(Math.hypot(s.positions[i], s.positions[i + 1], s.positions[i + 2]) - R));
  check(maxErr < R * 0.01, `scostamento massimo dalla sfera ${maxErr.toFixed(3)} mm (raggio ${R})`);
  check(s.color === sphere.color && s.name === 'Sfera', 'nome e colore mantenuti');

  const g = makeGridSurface('Superficie', 60, 40, 0);
  const [gs] = simplifyParts([g], 0.25);
  const bb = (p) => { const m = [Infinity, Infinity, -Infinity, -Infinity]; for (let i = 0; i < p.positions.length; i += 3) { m[0] = Math.min(m[0], p.positions[i]); m[1] = Math.min(m[1], p.positions[i + 1]); m[2] = Math.max(m[2], p.positions[i]); m[3] = Math.max(m[3], p.positions[i + 1]); } return m.join(','); };
  check(countTriangles([gs]) < countTriangles([g]) * 0.5 && bb(gs) === bb(g), `superficie aperta ${countTriangles([g])} -> ${countTriangles([gs])}, bordo conservato`);
  // vertex colours follow the vertices
  const colored = { ...sphere, vertexColors: new Float32Array(sphere.positions.length).map((_, i) => (i % 3 === 0 ? (sphere.positions[i + 2] > 0 ? 1 : 0) : 0)) };
  const [cs] = simplifyParts([colored], 0.2);
  let wrong = 0;
  for (let v = 0; v < cs.positions.length / 3; v++) {
    const z = cs.positions[v * 3 + 2];
    if (Math.abs(z) > R * 0.1 && (cs.vertexColors[v * 3] === 1) !== (z > 0)) wrong++;
  }
  check(cs.vertexColors && cs.vertexColors.length === cs.positions.length && wrong === 0, 'colori per vertice mantenuti');
  // simplified STEP still readable by OpenCascade, as a solid
  const st = toBuf(writeSTEP([s], { name: 'sfera' })).toString('latin1');
  const rs = occt.ReadStepFile(new Uint8Array(Buffer.from(st, 'latin1')), null);
  check(rs.success && /MANIFOLD_SOLID_BREP/.test(st) && rs.meshes.reduce((a, m) => a + m.index.array.length / 3, 0) === after,
    `STEP della sfera semplificata: ${fmtBytes(st.length)} invece di ~${fmtBytes(estimateSTEPBytes([sphere]))}, riletto da OpenCascade`);
}

console.log(failed ? `\n${failed} test FALLITI` : '\nTutti i test OK');
process.exit(failed ? 1 : 0);
