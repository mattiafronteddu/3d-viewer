// Service worker: caches the whole app (including the 7.6 MB OpenCascade WASM) so it works offline.
// Bump VERSION on every release so phones pick up the new files.
const VERSION = 'v1.5.0';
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
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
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
