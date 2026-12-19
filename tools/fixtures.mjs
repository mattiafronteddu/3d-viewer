// Small synthetic models used by the tests (and by e2e.mjs when no file is given).
import { writeSTEP } from '../app/js/writers.js';

export function makeBox(name, [x0, y0, z0], [sx, sy, sz], color = null) {
  const P = [];
  for (let i = 0; i < 8; i++) P.push(x0 + (i & 1 ? sx : 0), y0 + (i & 2 ? sy : 0), z0 + (i & 4 ? sz : 0));
  // outward-facing (CCW seen from outside)
  const quads = [
    [0, 2, 3, 1], [4, 5, 7, 6], // -z, +z
    [0, 1, 5, 4], [2, 6, 7, 3], // -y, +y
    [0, 4, 6, 2], [1, 3, 7, 5], // -x, +x
  ];
  const I = [];
  for (const [a, b, c, d] of quads) I.push(a, b, c, a, c, d);
  return { name, positions: new Float32Array(P), indices: new Uint32Array(I), color };
}

export function makeGridSurface(name, n, size, z = 0, color = null) {
  // open n x n grid on the XY plane, with a bump so it's not planar
  const P = [], I = [];
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      const x = (i / n) * size, y = (j / n) * size;
      P.push(x, y, z + Math.sin((i / n) * Math.PI) * Math.sin((j / n) * Math.PI) * size * 0.2);
    }
  }
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i, b = a + 1, c = a + n + 2, d = a + n + 1;
      I.push(a, b, c, a, c, d);
    }
  }
  return { name, positions: new Float32Array(P), indices: new Uint32Array(I), color };
}

// Closed UV sphere as unindexed triangles (like an STL): seg x seg/2 quads.
export function makeSphere(name, r, seg, color = null) {
  const pt = (i, j) => {
    // exact poles and seam, otherwise sin(π) / cos(2π) rounding leaves the mesh open
    if (j === 0) return [0, 0, r];
    if (j === seg / 2) return [0, 0, -r];
    const th = ((i % seg) / seg) * 2 * Math.PI, ph = (j / (seg / 2)) * Math.PI;
    return [r * Math.sin(ph) * Math.cos(th), r * Math.sin(ph) * Math.sin(th), r * Math.cos(ph)];
  };
  const P = [];
  for (let j = 0; j < seg / 2; j++) {
    for (let i = 0; i < seg; i++) {
      const a = pt(i, j), b = pt(i + 1, j), c = pt(i + 1, j + 1), d = pt(i, j + 1);
      if (j > 0) P.push(...a, ...d, ...b); // skip degenerate triangles at the poles
      if (j < seg / 2 - 1) P.push(...b, ...d, ...c);
    }
  }
  return { name, positions: new Float32Array(P), indices: null, color };
}

// AP242 tessellated assembly:
//  ASSY
//   ├─ BLOCK (identity)            TESSELLATED_SOLID, 12 triangles, red; one face blue (2 tris)
//   ├─ BLOCK (rot 90° Z, +100 X)
//   └─ STRIP (identity)            COMPLEX_TRIANGULATED_FACE: strip (4 tris) + fan (3 tris)
//                                  + 2 MAPPED_ITEMs of a TRIANGULATED_SURFACE_SET (2 tris each)
// Expected: 35 triangles, bbox x 0..100, y 0..20, z 0..70.
// withBrep: adds a 4th component BREPBOX, exact B-rep only (10 mm cube placed at x = 200),
// i.e. a mixed assembly: the JS reader must leave it to OpenCascade.
export function makeTessellatedStep({ withBrep = false } = {}) {
  const L = [];
  let id = 0;
  const E = (s) => { id++; L.push(`#${id}=${s};`); return id; };
  const ctxApp = E("APPLICATION_CONTEXT('managed model based 3d engineering')");
  E(`APPLICATION_PROTOCOL_DEFINITION('international standard','ap242_managed_model_based_3d_engineering',2014,#${ctxApp})`);
  const pc = E(`PRODUCT_CONTEXT('',#${ctxApp},'mechanical')`);
  const pdc = E(`PRODUCT_DEFINITION_CONTEXT('part definition',#${ctxApp},'design')`);
  const lu = E('(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))');
  const au = E('(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))');
  const gc = E(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#${lu},#${au}))REPRESENTATION_CONTEXT('',''))`);
  const axis = (o, z = [0, 0, 1], x = [1, 0, 0]) => {
    const p = E(`CARTESIAN_POINT('',(${o.map((v) => v.toFixed(1)).join(',')}))`);
    const dz = E(`DIRECTION('',(${z.map((v) => v.toFixed(1)).join(',')}))`);
    const dx = E(`DIRECTION('',(${x.map((v) => v.toFixed(1)).join(',')}))`);
    return E(`AXIS2_PLACEMENT_3D('',#${p},#${dz},#${dx})`);
  };
  const product = (name) => {
    const pr = E(`PRODUCT('${name}','${name}','',(#${pc}))`);
    const pdf = E(`PRODUCT_DEFINITION_FORMATION('','',#${pr})`);
    const pd = E(`PRODUCT_DEFINITION('design','',#${pdf},#${pdc})`);
    const pds = E(`PRODUCT_DEFINITION_SHAPE('','',#${pd})`);
    return { pd, pds };
  };
  const colour = (r, g, b) => {
    const c = E(`COLOUR_RGB('',${r},${g},${b})`);
    const fasc = E(`FILL_AREA_STYLE_COLOUR('',#${c})`);
    const fas = E(`FILL_AREA_STYLE('',(#${fasc}))`);
    const ssfa = E(`SURFACE_STYLE_FILL_AREA(#${fas})`);
    const sss = E(`SURFACE_SIDE_STYLE('',(#${ssfa}))`);
    const ssu = E(`SURFACE_STYLE_USAGE(.BOTH.,#${sss})`);
    const cs = E(`CURVE_STYLE('',$,$,#${c})`); // must be ignored for surfaces
    void cs;
    return E(`PRESENTATION_STYLE_ASSIGNMENT((#${ssu}))`);
  };

  // --- BLOCK: 10 x 20 x 10 box, one TRIANGULATED_FACE per side
  const block = product('BLOCK');
  const pts = [];
  for (let i = 0; i < 8; i++) pts.push(`(${i & 1 ? 10 : 0}.,${i & 2 ? 20 : 0}.,${i & 4 ? 10 : 0}.)`);
  const coords = E(`COORDINATES_LIST('',8,(${pts.join(',')}))`);
  const quads = [[1, 3, 4, 2], [5, 6, 8, 7], [1, 2, 6, 5], [3, 7, 8, 4], [1, 5, 7, 3], [2, 4, 8, 6]];
  const faces = quads.map((q) => E(`TRIANGULATED_FACE('',#${coords},4,(),$,(${q.join(',')}),((1,2,3),(1,3,4)))`));
  const solid = E(`TESSELLATED_SOLID('',(${faces.map((f) => '#' + f).join(',')}),$)`);
  const blockAx = axis([0, 0, 0]);
  const blockRep = E(`TESSELLATED_SHAPE_REPRESENTATION('block',(#${solid},#${blockAx}),#${gc})`);
  E(`SHAPE_DEFINITION_REPRESENTATION(#${block.pds},#${blockRep})`);
  const red = colour(0.8, 0.2, 0.1), blue = colour(0.1, 0.3, 0.9);
  const si1 = E(`STYLED_ITEM('',(#${red}),#${solid})`);
  const si2 = E(`STYLED_ITEM('',(#${blue}),#${faces[1]})`);
  E(`MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(#${si1},#${si2}),#${gc})`);

  // --- SQUARE rep (no product), mapped twice into STRIP
  const sqC = E("COORDINATES_LIST('',4,((0.,0.,0.),(20.,0.,0.),(20.,20.,0.),(0.,20.,0.)))");
  const sqSet = E(`TRIANGULATED_SURFACE_SET('',#${sqC},4,(),(),((1,2,3),(1,3,4)))`);
  const sqAx = axis([0, 0, 0]);
  const sqRep = E(`TESSELLATED_SHAPE_REPRESENTATION('square',(#${sqSet},#${sqAx}),#${gc})`);
  const sqMap = E(`REPRESENTATION_MAP(#${sqAx},#${sqRep})`);
  const m1 = E(`MAPPED_ITEM('',#${sqMap},#${axis([0, 0, 60])})`);
  const m2 = E(`MAPPED_ITEM('',#${sqMap},#${axis([0, 0, 70])})`);

  // --- STRIP: strip of 6 points (4 tris) + fan of 5 points (3 tris), z = 50
  const strip = product('STRIP');
  const sp = [];
  for (let i = 0; i < 6; i++) sp.push(`(${(Math.floor(i / 2) * 5).toFixed(1)},${(i % 2 ? 5 : 0).toFixed(1)},50.)`);
  sp.push('(15.,15.,50.)', '(20.,15.,50.)', '(20.,20.,50.)', '(15.,20.,50.)', '(10.,20.,50.)');
  const sC = E(`COORDINATES_LIST('',11,(${sp.join(',')}))`);
  const ctf = E(`COMPLEX_TRIANGULATED_FACE('',#${sC},11,(),$,(),((1,2,3,4,5,6)),((7,8,9,10,11)))`);
  const shell = E(`TESSELLATED_SHELL('',(#${ctf}),$)`);
  const stripRep = E(`TESSELLATED_SHAPE_REPRESENTATION('strip',(#${shell},#${m1},#${m2},#${axis([0, 0, 0])}),#${gc})`);
  E(`SHAPE_DEFINITION_REPRESENTATION(#${strip.pds},#${stripRep})`);

  // --- ASSY
  const assy = product('ASSY');
  const assyAx = axis([0, 0, 0]);
  const assyRep = E(`SHAPE_REPRESENTATION('assy',(#${assyAx}),#${gc})`);
  E(`SHAPE_DEFINITION_REPRESENTATION(#${assy.pds},#${assyRep})`);
  const instance = (n, child, childRep, place) => {
    const nauo = E(`NEXT_ASSEMBLY_USAGE_OCCURRENCE('${n}','${n}','',#${assy.pd},#${child.pd},$)`);
    const pds = E(`PRODUCT_DEFINITION_SHAPE('','',#${nauo})`);
    const idt = E(`ITEM_DEFINED_TRANSFORMATION('','',#${axis([0, 0, 0])},#${place})`);
    const rr = E(`(REPRESENTATION_RELATIONSHIP('','',#${childRep},#${assyRep})REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#${idt})SHAPE_REPRESENTATION_RELATIONSHIP())`);
    E(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#${rr},#${pds})`);
  };
  instance('B1', block, blockRep, axis([0, 0, 0]));
  instance('B2', block, blockRep, axis([100, 0, 0], [0, 0, 1], [0, 1, 0])); // rotated 90° about Z
  instance('S1', strip, stripRep, axis([0, 0, 0]));

  if (withBrep) {
    // reuse the STEP writer for a real B-rep part, renumbered after our entities
    const text = writeSTEP([makeBox('BREPBOX', [0, 0, 0], [10, 10, 10], [0.2, 0.8, 0.2])], { name: 'BREPBOX' }).join('');
    const data = text.slice(text.indexOf('DATA;') + 5, text.lastIndexOf('ENDSEC;'));
    const off = id;
    const lines = data.split('\n').filter((l) => l.startsWith('#'))
      .map((l) => l.replace(/#(\d+)/g, (_, n) => { const v = +n + off; id = Math.max(id, v); return '#' + v; }));
    L.push(...lines);
    const all = lines.join('\n');
    const pd = +/^#(\d+)=PRODUCT_DEFINITION\(/m.exec(all)[1];
    const rep = +/^#(\d+)=SHAPE_REPRESENTATION\(/m.exec(all)[1];
    instance('BX', { pd }, rep, axis([200, 0, 0]));
  }

  // --- PMI annotation (tessellated text), far away: must NOT be read as geometry
  const aC = E("COORDINATES_LIST('',3,((500.,500.,500.),(510.,500.,500.),(500.,510.,500.)))");
  const aSet = E(`COMPLEX_TRIANGULATED_SURFACE_SET('',#${aC},3,(),(),(),((1,2,3)))`);
  const gSet = E(`TESSELLATED_GEOMETRIC_SET('',(#${aSet}))`);
  const tao = E(`TESSELLATED_ANNOTATION_OCCURRENCE('',(#${red}),#${gSet})`);
  E(`DRAUGHTING_MODEL('pmi',(#${tao}),#${gc})`);

  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('test.stp','2026-01-01T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }'));",
    'ENDSEC;',
    'DATA;',
    ...L,
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n');
}

export const TESS_EXPECTED = { triangles: 35, min: [0, 0, 0], max: [100, 20, 70] };
