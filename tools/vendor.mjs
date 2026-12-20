// Copies the runtime libraries from node_modules into app/vendor (the app has no bundler).
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = join(root, 'node_modules');
const out = join(root, 'app', 'vendor');

const files = [
  ['three/build/three.module.js', 'three/three.module.js'],
  ['three/build/three.core.js', 'three/three.core.js'],
  ['three/LICENSE', 'three/LICENSE'],
  ['three/examples/jsm/controls/OrbitControls.js', 'three/addons/controls/OrbitControls.js'],
  ['three/examples/jsm/loaders/STLLoader.js', 'three/addons/loaders/STLLoader.js'],
  ['three/examples/jsm/loaders/OBJLoader.js', 'three/addons/loaders/OBJLoader.js'],
  ['three/examples/jsm/loaders/PLYLoader.js', 'three/addons/loaders/PLYLoader.js'],
  ['three/examples/jsm/utils/BufferGeometryUtils.js', 'three/addons/utils/BufferGeometryUtils.js'],
  ['three/examples/jsm/utils/SkeletonUtils.js', 'three/addons/utils/SkeletonUtils.js'],
  ['three/examples/jsm/loaders/GLTFLoader.js', 'three/addons/loaders/GLTFLoader.js'],
  ['three/examples/jsm/loaders/3MFLoader.js', 'three/addons/loaders/3MFLoader.js'],
  ['three/examples/jsm/exporters/USDZExporter.js', 'three/addons/exporters/USDZExporter.js'],
  ['three/examples/jsm/environments/RoomEnvironment.js', 'three/addons/environments/RoomEnvironment.js'],
  ['three/examples/jsm/libs/fflate.module.js', 'three/addons/libs/fflate.module.js'],
  ['three/examples/jsm/lines/LineSegments2.js', 'three/addons/lines/LineSegments2.js'],
  ['three/examples/jsm/lines/LineSegmentsGeometry.js', 'three/addons/lines/LineSegmentsGeometry.js'],
  ['three/examples/jsm/lines/LineMaterial.js', 'three/addons/lines/LineMaterial.js'],
  ['three-mesh-bvh/build/index.module.js', 'three-mesh-bvh/index.module.js'],
  ['three-mesh-bvh/LICENSE', 'three-mesh-bvh/LICENSE'],
  ['occt-import-js/dist/occt-import-js.js', 'occt/occt-import-js.js'],
  ['occt-import-js/dist/occt-import-js.wasm', 'occt/occt-import-js.wasm'],
  ['occt-import-js/dist/license.occt-import-js.txt', 'occt/license.occt-import-js.txt'],
  ['occt-import-js/dist/license.occt.txt', 'occt/license.occt.txt'],
];

for (const [from, to] of files) {
  const src = join(nm, from);
  if (!existsSync(src)) { console.error('Manca ' + src + ' (hai lanciato npm install?)'); process.exit(1); }
  const dst = join(out, to);
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
  console.log('vendor:', to);
}
