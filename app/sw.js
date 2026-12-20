// Service worker: caches the whole app (including the 7.6 MB OpenCascade WASM) so it works offline.
// VERSION is replaced with the commit id by the GitHub workflow on every deploy, so every release is a
// new service worker and phones update by themselves (no need to bump it by hand).
const VERSION = 'dev';
const CACHE = '3dviewer-' + VERSION;
const FILES = [
  './', 'index.html', 'style.css', 'manifest.webmanifest',
  'js/main.js', 'js/viewer.js', 'js/readers.js', 'js/writers.js', 'js/recent.js',
  'js/occt-worker.js', 'js/export-worker.js', 'js/step-worker.js', 'js/step-tess.js',
  'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png',
  'vendor/three/three.module.js', 'vendor/three/three.core.js',
  'vendor/three/addons/controls/OrbitControls.js', 'vendor/three/addons/loaders/STLLoader.js',
  'vendor/three/addons/loaders/OBJLoader.js', 'vendor/three/addons/loaders/PLYLoader.js',
  'vendor/three/addons/loaders/GLTFLoader.js', 'vendor/three/addons/loaders/3MFLoader.js',
  'vendor/three/addons/exporters/USDZExporter.js', 'vendor/three/addons/environments/RoomEnvironment.js',
  'vendor/three/addons/libs/fflate.module.js',
  'vendor/three/addons/utils/BufferGeometryUtils.js', 'vendor/three/addons/utils/SkeletonUtils.js',
  'vendor/occt/occt-import-js.js', 'vendor/occt/occt-import-js.wasm',
];

self.addEventListener('install', (e) => {
  // cache: 'reload' = straight from the server. GitHub Pages lets browsers keep files for 10 minutes:
  // without this a new version could be installed with the previous version's files.
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('3dviewer-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request)));
});
