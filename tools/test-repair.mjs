// Tests of the mesh check, repair and mass properties (app/js/repair.js) on meshes with known defects.
import { checkGroup, repairGroup, massGroup } from '../app/js/repair.js';
import { makeBox, makeTube } from './fixtures.mjs';

let failed = 0;
const check = (ok, msg) => { console.log((ok ? '  ok   ' : '  FAIL ') + msg); if (!ok) failed++; };
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e * Math.max(1, Math.abs(b));

// unindexed copy (like an STL: every triangle with its own vertices)
const unindex = (p) => {
  const pos = new Float32Array(p.indices.length * 3);
  p.indices.forEach((v, k) => pos.set(p.positions.subarray(v * 3, v * 3 + 3), k * 3));
  return { ...p, positions: pos, indices: null };
};
const flipTri = (p, t) => { const i = p.indices.slice(); [i[t * 3 + 1], i[t * 3 + 2]] = [i[t * 3 + 2], i[t * 3 + 1]]; return { ...p, indices: i }; };

console.log('Solido corretto (cubo 10 x 20 x 30, come STL non indicizzato)');
const cube = makeBox('Cube', [0, 0, 0], [10, 20, 30], [0.8, 0.2, 0.1]);
let c = checkGroup([unindex(cube)]);
check(c.ok && c.closed && c.shells === 1 && c.duplicateVertices === 28, `chiuso, nessun difetto (vertici doppi da saldare: ${c.duplicateVertices})`);
const mp = massGroup([unindex(cube)]);
check(mp.closed && near(mp.volume, 6000) && near(mp.area, 2200) && mp.center.every((v, i) => near(v, [5, 10, 15][i])),
  `volume ${mp.volume} mm³, superficie ${mp.area} mm², baricentro ${mp.center.map((v) => +v.toFixed(3))}`);

console.log('Cubo con una faccia mancante, un triangolo girato, un triangolo doppio e uno degenere');
let bad = flipTri(cube, 0); // first triangle turned over
const idx = Array.from(bad.indices.slice(6)); // the second face (triangles 2-3, +Z) removed -> wait: keep face 0
const holed = { ...bad, indices: new Uint32Array([...Array.from(bad.indices.slice(0, 6)), ...Array.from(bad.indices.slice(12))]) }; // drop face +Z
const withJunk = { ...holed, indices: new Uint32Array([...holed.indices, ...holed.indices.slice(0, 3), 0, 0, 1]) }; // duplicate + degenerate
void idx;
c = checkGroup([withJunk]);
check(!c.ok && !c.closed && c.holes === 1 && c.openEdges === 4 && c.duplicates === 1 && c.degenerate === 1 && c.flipped > 0,
  `difetti trovati: ${c.holes} buco (${c.openEdges} spigoli aperti), ${c.duplicates} doppio, ${c.degenerate} degenere, ${c.flipped} spigoli con orientamento incoerente; segmenti da evidenziare ${c.openSegments.length / 6}`);
const r = repairGroup([withJunk]);
const c2 = checkGroup(r.parts);
check(c2.ok && c2.closed, `dopo la riparazione: chiuso e senza difetti (${JSON.stringify(r.report)})`);
const mp2 = massGroup(r.parts);
check(near(mp2.volume, 6000, 1e-6), `volume dopo la chiusura del buco: ${mp2.volume} mm³ (atteso 6000)`);
check(r.parts[0].color === cube.color && r.parts[0].name === 'Cube', 'nome e colore mantenuti');

console.log('Solido rivoltato (tutte le normali verso l\'interno)');
const inside = { ...cube, indices: cube.indices.map((v, k, a) => (k % 3 === 1 ? a[k + 1] : k % 3 === 2 ? a[k - 1] : v)) };
c = checkGroup([inside]);
check(c.closed && c.inverted && !c.ok, 'rilevato: chiuso ma rivoltato');
const ri = repairGroup([inside]);
check(checkGroup(ri.parts).ok && ri.report.flipped === 12, `riparato: ${ri.report.flipped} triangoli girati verso l'esterno`);

console.log('Pezzo diviso per colore (due parti della stessa istanza: ognuna da sola è aperta)');
const top = { ...cube, indices: cube.indices.slice(0, 6), color: [0.1, 0.3, 0.9] };
const rest = { ...cube, indices: cube.indices.slice(6) };
c = checkGroup([top, rest]);
check(c.ok && c.closed, 'le due parti insieme formano un solido chiuso');
const mp3 = massGroup([top, rest]);
check(near(mp3.volume, 6000), `volume dell'istanza: ${mp3.volume} mm³`);
const r3 = repairGroup([top, rest]);
check(r3.parts.length === 2 && r3.parts[0].indices.length === 6 && r3.parts[0].color[2] === 0.9, 'dopo la riparazione restano due parti con i loro colori');

console.log('Tubo (foro passante) e frammento isolato');
const tube = makeTube('Tube', [0, 0], 15, 6.6, 10, 48);
c = checkGroup([tube]);
const mt = massGroup([tube]);
const exact = Math.PI * (15 * 15 - 6.6 * 6.6) * 10;
check(c.ok && near(mt.volume, exact, 0.01), `tubo chiuso, volume ${mt.volume.toFixed(1)} mm³ (cilindro esatto ${exact.toFixed(1)}, differenza dovuta ai 48 lati)`);
const debris = makeBox('Debris', [100, 0, 0], [0.1, 0.1, 0.1]);
const both = { name: 'Tube', positions: new Float32Array([...tube.positions, ...debris.positions]), indices: new Uint32Array([...tube.indices, ...debris.indices.map((v) => v + tube.positions.length / 3)]), color: null };
c = checkGroup([both]);
check(c.shells === 2, `due gusci trovati (tubo + frammento)`);
const r4 = repairGroup([both], { removeSmall: true });
check(r4.report.removedShells === 1 && checkGroup(r4.parts).shells === 1, 'frammento minuscolo rimosso su richiesta');
const r5 = repairGroup([both]);
check(r5.report.removedShells === 0 && checkGroup(r5.parts).shells === 2, 'senza la richiesta il frammento resta');

console.log('Buchi grandi: piani chiusi, curvi segnalati');
const open = { ...cube, indices: cube.indices.slice(12) }; // the -Z and +Z faces are missing: two flat holes
const r6 = repairGroup([open]);
check(r6.report.filledHoles === 2 && checkGroup(r6.parts).ok && near(massGroup(r6.parts).volume, 6000),
  'due facce mancanti (buchi piani): chiuse esattamente, volume di nuovo 6000 mm³');
// a quarter of the outer wall of a tube removed: a large curved hole
const tw = makeTube('Tube', [0, 0], 15, 6.6, 10, 48);
const kept = [];
for (let i = 0; i < 48; i++) for (let j = 0; j < 24; j++) if (!(i < 12 && j < 6)) kept.push(tw.indices[i * 24 + j]);
const r7 = repairGroup([{ ...tw, indices: new Uint32Array(kept) }]);
check(r7.report.unfilledHoles === 1 && r7.report.filledHoles === 0, `un quarto di parete curva mancante: non inventato, segnalato (${r7.report.unfilledHoles} buco lasciato aperto)`);

console.log(failed ? `\n${failed} test FALLITI` : '\nTutti i test OK');
process.exit(failed ? 1 : 0);
