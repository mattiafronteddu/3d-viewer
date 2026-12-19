// Tests the tessellated STEP reader (app/js/step-tess.js).
//   node tools/test-tess.mjs              -> synthetic AP242 assembly (fixtures.mjs)
//   node tools/test-tess.mjs file.step... -> also reads real files and prints stats
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { createRequire } from 'node:module';
import { parseTessellatedStep, isTessellatedStep } from '../app/js/step-tess.js';
import { makeTessellatedStep, TESS_EXPECTED } from './fixtures.mjs';

let failed = 0;
const check = (ok, msg) => { console.log((ok ? '  ok   ' : '  FAIL ') + msg); if (!ok) failed++; };

function bbox(parts) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) {
    for (let i = 0; i < p.positions.length; i += 3) {
      for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p.positions[i + k]); max[k] = Math.max(max[k], p.positions[i + k]); }
    }
  }
  return { min, max };
}
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-4);

console.log('STEP tessellato sintetico');
const text = makeTessellatedStep();
check(isTessellatedStep(text), 'riconosciuto come tessellato');
const res = parseTessellatedStep(text);
const { min, max } = bbox(res.parts);
check(res.info.triangles === TESS_EXPECTED.triangles, `triangoli ${res.info.triangles} (attesi ${TESS_EXPECTED.triangles})`);
check(near(min, TESS_EXPECTED.min) && near(max, TESS_EXPECTED.max), `ingombro ${min} .. ${max}`);
const names = [...new Set(res.parts.map((p) => p.name))].sort().join(',');
check(names === 'BLOCK,STRIP', 'nomi parti: ' + names);
const blocks = res.parts.filter((p) => p.name === 'BLOCK');
const red = blocks.filter((p) => p.color && Math.abs(p.color[0] - 0.8) < 1e-6);
const blue = blocks.filter((p) => p.color && Math.abs(p.color[2] - 0.9) < 1e-6);
check(red.length === 2 && blue.length === 2, `colori: ${red.length} rossi, ${blue.length} blu (attesi 2 e 2)`);
check(red.every((p) => p.indices.length / 3 === 10) && blue.every((p) => p.indices.length / 3 === 2), 'triangoli per colore 10 + 2');
check(res.info.instances === 3, 'istanze ' + res.info.instances);

// B-rep file whose only tessellation is PMI text: nothing must be read (-> OpenCascade)
const pmiOnly = makeTessellatedStep().replace(/^#\d+=(TRIANGULATED_FACE|COMPLEX_TRIANGULATED_FACE|TRIANGULATED_SURFACE_SET)\(.*$/gm, (l) => l.replace(/=\w+\(/, '=UNUSED_ITEM('));
const r2 = parseTessellatedStep(pmiOnly);
check(r2.parts.length === 0, `annotazioni PMI ignorate (${r2.parts.length} parti, attese 0)`);
check(!res.info.mixed, 'assieme solo tessellato: non misto');

console.log('\nAssieme misto (tessellato + una parte solo B-rep)');
const mixedText = makeTessellatedStep({ withBrep: true });
const rm = parseTessellatedStep(mixedText);
check(rm.info.mixed && rm.info.brepProducts.join() === 'BREPBOX', `riconosciuto come misto (parti B-rep: ${rm.info.brepProducts})`);
check(rm.info.triangles === TESS_EXPECTED.triangles && !rm.parts.some((p) => p.name === 'BREPBOX'), `JS legge solo le parti tessellate (${rm.info.triangles} triangoli)`);
const occt = await createRequire(import.meta.url)('occt-import-js')();
const ro = occt.ReadStepFile(new Uint8Array(Buffer.from(mixedText, 'latin1')), null);
const occTri = ro.success ? ro.meshes.reduce((s, m) => s + m.index.array.length / 3, 0) : -1;
const occBox = bbox(ro.success ? ro.meshes.map((m) => ({ positions: m.attributes.position.array })) : []);
check(occTri === 12 && near(occBox.min, [200, 0, 0]) && near(occBox.max, [210, 10, 10]),
  `OpenCascade legge solo la parte B-rep: ${occTri} triangoli, ${occBox.min} .. ${occBox.max} (attesi 12, 200,0,0 .. 210,10,10)`);

for (const f of process.argv.slice(2)) {
  console.log('\n' + basename(f));
  const t0 = Date.now();
  const txt = readFileSync(f, 'utf8');
  if (!isTessellatedStep(txt)) { console.log('  non tessellato (B-rep): lo legge OpenCascade'); continue; }
  const r = parseTessellatedStep(txt);
  const bb = bbox(r.parts);
  const colors = new Set(r.parts.map((p) => (p.color ? p.color.join(',') : '-')));
  console.log(`  ${r.parts.length} parti, ${r.info.triangles} triangoli, ${r.info.products} prodotti, ${r.info.instances} istanze, ${colors.size} colori`);
  console.log(`  ingombro ${bb.min.map((v) => v.toFixed(1))} .. ${bb.max.map((v) => v.toFixed(1))}`);
  console.log(`  ${Date.now() - t0} ms (parse ${r.info.ms} ms)`);
}

console.log(failed ? `\n${failed} test FALLITI` : '\nTutti i test OK');
process.exit(failed ? 1 : 0);
