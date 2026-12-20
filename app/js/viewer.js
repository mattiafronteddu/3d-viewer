// three.js viewer: orbit/pinch, standard views, perspective / orthographic camera, edges, wireframe,
// Z/Y up, looks (CAD / metal / plastic) with environment reflections and a soft ground shadow, X-ray and
// colour by part, tap-to-select (BVH-accelerated), exploded view, section plane (X/Y/Z or any direction,
// e.g. a hole axis) with coloured caps, measurements (distance / angle / diameter), notes pinned to the
// model, problem-edge overlay, screenshots with labels and USDZ export for AR Quick Look.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';

// Spatial index (BVH) for ray casts: picking and measuring stay instant on meshes with millions of triangles.
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const DEFAULT_COLOR = [0.72, 0.74, 0.78];
const ALUMINIUM = [0.80, 0.81, 0.83];
const EDGE_AUTO_LIMIT = 400000; // triangles: above this, edges are off by default (slow to compute)
const SELECT_EMISSIVE = new THREE.Color(0x1f6feb);
const MEASURE_COLOR = 0xffb020;
const SNAP_PX = 16; // a tap this close to a triangle corner snaps to the vertex

// View directions in world space (Y up), from the target towards the camera.
const VIEWS = {
  iso: [1, 0.8, 1],
  front: [0, 0, 1],
  back: [0, 0, -1],
  right: [1, 0, 0],
  left: [-1, 0, 0],
  top: [0, 1, 0.0001],
  bottom: [0, -1, 0.0001],
};

const LOOKS = {
  cad: { metalness: 0.05, roughness: 0.6, env: 0.35 },
  metal: { metalness: 0.9, roughness: 0.32, env: 1.0 },
  plastic: { metalness: 0.0, roughness: 0.38, env: 0.55 },
};

export class Viewer {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x161b22);
    this.renderer.localClippingEnabled = true;
    // neutral tone mapping: no blown-out whites with the environment light, CAD colours stay recognisable
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    // two cameras: perspective (default) and orthographic (no perspective, like CAD drawings)
    this.perspCamera = new THREE.PerspectiveCamera(35, 1, 0.1, 1000);
    this.orthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 1000);
    this.camera = this.perspCamera;
    this.camera.position.set(100, 80, 100);
    this.orthoHalfH = 1; // half height of the orthographic view, in mm

    // image-based lighting for reflections + a head light that follows the camera
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x404650, 0.55);
    this.scene.add(this.hemi);
    for (const cam of [this.perspCamera, this.orthoCamera]) {
      const light = new THREE.DirectionalLight(0xffffff, 0.9);
      light.position.set(0.5, 1, 0.3);
      cam.add(light);
      this.scene.add(cam);
    }

    this.root = new THREE.Group(); // model coordinates (mm), rotated for Z-up models
    this.scene.add(this.root);
    this.upAxis = 'Z';
    this.root.rotation.x = -Math.PI / 2;
    this.overlay = new THREE.Group(); // measurements, in world coordinates
    this.scene.add(this.overlay);
    this.modelOverlay = new THREE.Group(); // problem edges, centre of mass: model coordinates (inside root)
    this.root.add(this.modelOverlay);
    this.xray = false;
    this.colorByPart = false;
    this.notes = []; // { id, text, group, local: Vector3 (model coords, before explode), dot, item }
    this.pickOnce = null; // callback(hit) for the next tap (e.g. choosing a hole for the section)

    this.showEdges = false;
    this.wireframe = false;
    this.look = 'cad';
    this.showShadow = true;
    this.shadow = null;
    this.meshes = [];
    this.view = 'iso';
    this.selected = null; // Set of group ids
    this.explodeT = 0;
    this.section = { axis: null, t: 0.5, flip: false };
    this.measureMode = null; // 'distance' | 'angle' | 'diameter' | null
    this.measures = [];
    this.pending = [];
    this.labels = [];
    this.insets = { top: 0, bottom: 0 }; // px of UI covering the model (see fitAlong)
    this.standardView = false; // true while the camera is on a standard view, until the user orbits
    this.onViewChange = null; // (viewName | null)
    this.onSelect = null; // (partIndex | null)
    this.onMeasure = null; // (text)

    this.labelLayer = document.createElement('div');
    this.labelLayer.className = 'vlabels';
    container.appendChild(this.labelLayer);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener('change', () => { this.dirty = true; });
    // the user is orbiting/panning by hand: no standard view is active any more
    this.controls.addEventListener('start', () => {
      this.standardView = false;
      if (this.onViewChange) this.onViewChange(null);
    });

    this.raycaster = new THREE.Raycaster();
    this.setupTap();

    this.dirty = true;
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    const loop = () => {
      requestAnimationFrame(loop);
      if (this.inXR) return; // the AR session renders on its own loop
      const moved = this.controls.update();
      if (moved || this.dirty) {
        this.dirty = false;
        this.renderer.render(this.scene, this.camera);
        this.updateLabels();
      }
    };
    loop();
  }

  resize() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = w + 'px';
    this.renderer.domElement.style.height = h + 'px';
    this.perspCamera.aspect = w / h;
    this.perspCamera.updateProjectionMatrix();
    this.updateOrthoFrustum();
    if (this.problemLines) this.problemLines.material.resolution.set(w, h);
    this.dirty = true;
  }

  updateOrthoFrustum() {
    const aspect = (this.container.clientWidth || 1) / (this.container.clientHeight || 1);
    const c = this.orthoCamera, hh = this.orthoHalfH;
    c.left = -hh * aspect; c.right = hh * aspect; c.top = hh; c.bottom = -hh;
    c.updateProjectionMatrix();
  }

  // 'persp' | 'ortho'. Keeps the view: same direction, same target, about the same framing.
  setProjection(kind) {
    const toOrtho = kind === 'ortho';
    if (toOrtho === (this.camera === this.orthoCamera)) return;
    const from = this.camera, to = toOrtho ? this.orthoCamera : this.perspCamera;
    const target = this.controls.target;
    const dir = from.position.clone().sub(target).normalize();
    const radius = this.box().getSize(new THREE.Vector3()).length() / 2 || 1;
    const tanV = Math.tan(THREE.MathUtils.degToRad(this.perspCamera.fov / 2));
    if (toOrtho) {
      // the visible height at the target stays the same
      this.orthoHalfH = (from.position.distanceTo(target) * tanV) / (from.zoom || 1);
      to.position.copy(target).addScaledVector(dir, radius * 4);
      to.near = 0.001; to.far = radius * 12; to.zoom = 1;
      this.updateOrthoFrustum();
    } else {
      const dist = (this.orthoHalfH / (from.zoom || 1)) / tanV;
      to.position.copy(target).addScaledVector(dir, dist);
      to.near = Math.max(radius / 1000, 1e-5); to.far = dist + radius * 60;
      to.updateProjectionMatrix();
    }
    to.quaternion.copy(from.quaternion);
    this.camera = to;
    this.controls.object = to;
    this.controls.update();
    this.dirty = true;
  }

  // ------------------------------------------------------------------ model

  clear() {
    this.clearMeasures();
    clearTimeout(this.bvhTimer);
    for (const m of this.meshes) {
      if (m.geometry.boundsTree) m.geometry.disposeBoundsTree();
      m.geometry.dispose();
      m.material.dispose();
      if (m.userData.edges) { m.userData.edges.geometry.dispose(); m.userData.edges.material.dispose(); }
      m.userData.cap.material.dispose();
    }
    for (const m of this.meshes) this.root.remove(m);
    this.setProblemSegments(null);
    this.setMarker(null);
    this.meshes = [];
    this.selected = null;
    this.explodeT = 0;
    this.dirty = true;
  }

  // opts.keepView: replace the meshes (e.g. after a repair) without moving the camera
  setParts(parts, opts = {}) {
    this.clear();
    let triangles = 0;
    parts.forEach((p, i) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(p.positions, 3));
      if (p.indices) g.setIndex(new THREE.BufferAttribute(p.indices, 1));
      let vertexColors = false;
      if (p.vertexColors) {
        const lin = new Float32Array(p.vertexColors.length);
        const c = new THREE.Color();
        for (let k = 0; k < lin.length; k += 3) {
          c.setRGB(p.vertexColors[k], p.vertexColors[k + 1], p.vertexColors[k + 2], THREE.SRGBColorSpace);
          lin[k] = c.r; lin[k + 1] = c.g; lin[k + 2] = c.b;
        }
        g.setAttribute('color', new THREE.BufferAttribute(lin, 3));
        vertexColors = true;
      }
      g.computeVertexNormals();
      g.computeBoundingBox();
      const mat = new THREE.MeshStandardMaterial({
        vertexColors,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
        wireframe: this.wireframe,
      });
      const mesh = new THREE.Mesh(g, mat);
      mesh.name = p.name || 'part ' + (i + 1);
      mesh.userData = { partIndex: i, group: p.group ?? i, color: p.color, vertexColors };
      // section cap: the inside (back faces) drawn flat, visible only where the plane cuts the solid
      const cap = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.BackSide }));
      cap.visible = false;
      cap.renderOrder = -1;
      mesh.add(cap);
      mesh.userData.cap = cap;
      this.root.add(mesh);
      this.meshes.push(mesh);
      triangles += (p.indices ? p.indices.length : p.positions.length / 3) / 3;
    });
    this.triangles = triangles;
    this.root.updateMatrixWorld(true);
    this.modelBox = new THREE.Box3();
    for (const m of this.meshes) this.modelBox.union(m.geometry.boundingBox);
    this.prepareExplode();
    if (!opts.keepView) this.showEdges = triangles <= EDGE_AUTO_LIMIT;
    this.applyLook();
    this.applyEdges();
    this.applySection();
    this.updateShadow();
    this.updateNotes();
    if (!opts.keepView) this.setView('iso');
    this.dirty = true;
    // build the ray-cast index in the background, one mesh at a time, so the first tap is already fast
    const queue = this.meshes.slice().sort((a, b) => b.geometry.attributes.position.count - a.geometry.attributes.position.count);
    const step = () => {
      const m = queue.shift();
      if (!m) return;
      if (!m.geometry.boundsTree) m.geometry.computeBoundsTree();
      this.bvhTimer = setTimeout(step, 0);
    };
    this.bvhTimer = setTimeout(step, 300);
  }

  // World-space bounding box of the visible meshes.
  box() {
    const b = new THREE.Box3();
    this.root.updateMatrixWorld(true);
    for (const m of this.meshes) {
      if (!m.visible) continue;
      b.union(m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld));
    }
    return b;
  }

  setPartVisible(i, v) {
    const m = this.meshes[i];
    if (!m) return;
    m.visible = v;
    this.updateShadow();
    this.dirty = true;
  }

  setUpAxis(axis) {
    this.upAxis = axis;
    this.root.rotation.x = axis === 'Z' ? -Math.PI / 2 : 0;
    this.root.updateMatrixWorld(true);
    this.clearMeasures();
    this.applySection();
    this.updateShadow();
    this.setView(this.view);
  }

  // ------------------------------------------------------------------ appearance

  setWireframe(on) {
    this.wireframe = on;
    for (const m of this.meshes) m.material.wireframe = on;
    this.dirty = true;
  }

  setEdges(on) { this.showEdges = on; this.applyEdges(); }

  applyEdges() {
    for (const m of this.meshes) {
      if (this.showEdges && !m.userData.edges) {
        const eg = new THREE.EdgesGeometry(m.geometry, 30);
        const line = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({
          color: 0x0d1117, transparent: true, opacity: 0.55, clippingPlanes: this.clipPlanes(),
        }));
        m.add(line);
        m.userData.edges = line;
      }
      if (m.userData.edges) m.userData.edges.visible = this.showEdges;
    }
    this.dirty = true;
  }

  setLook(look) { if (LOOKS[look]) { this.look = look; this.applyLook(); } }

  // X-ray: everything see-through, except the selected parts (they stay solid: a part inside an assembly)
  setXray(on) { this.xray = on; this.applyLook(); }
  // one distinct colour per instance instead of the file's colours
  setColorByPart(on) { this.colorByPart = on; this.applyLook(); }

  applyLook() {
    const L = LOOKS[this.look];
    const groups = [...new Set(this.meshes.map((m) => m.userData.group))];
    const gIndex = new Map(groups.map((g, i) => [g, i]));
    const tmp = new THREE.Color();
    for (const m of this.meshes) {
      const u = m.userData;
      let c = u.vertexColors ? [1, 1, 1] : u.color || DEFAULT_COLOR;
      if (this.look === 'metal' && !u.color && !u.vertexColors) c = ALUMINIUM;
      if (this.colorByPart) {
        tmp.setHSL(((gIndex.get(u.group) * 0.618034) % 1), 0.55, 0.58, THREE.SRGBColorSpace); // golden-angle hues
        const s = tmp.getRGB({}, THREE.SRGBColorSpace);
        c = [s.r, s.g, s.b];
      }
      m.material.vertexColors = u.vertexColors && !this.colorByPart;
      m.material.color.setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace);
      const solid = !this.xray || (this.selected && this.selected.has(u.group));
      m.material.transparent = !solid;
      m.material.opacity = solid ? 1 : 0.22;
      m.material.depthWrite = solid;
      m.material.metalness = L.metalness;
      m.material.roughness = L.roughness;
      m.material.envMapIntensity = L.env;
      m.material.emissive.copy(this.selected && this.selected.has(u.group) ? SELECT_EMISSIVE : new THREE.Color(0));
      m.material.emissiveIntensity = 0.5;
      m.material.needsUpdate = true;
      u.cap.material.color.copy(m.material.color).multiplyScalar(0.55);
    }
    this.dirty = true;
  }

  setShadow(on) { this.showShadow = on; this.updateShadow(); }

  // Soft "contact" shadow: a radial gradient on a plane just under the model.
  updateShadow() {
    if (this.shadow) { this.scene.remove(this.shadow); this.shadow.geometry.dispose(); this.shadow.material.map.dispose(); this.shadow.material.dispose(); this.shadow = null; }
    if (!this.showShadow || !this.meshes.length) { this.dirty = true; return; }
    const b = this.box();
    if (b.isEmpty()) return;
    const size = b.getSize(new THREE.Vector3());
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const ctx = cv.getContext('2d');
    const gr = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(0,0,0,0.38)');
    gr.addColorStop(0.5, 'rgba(0,0,0,0.16)');
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(size.x * 1.5 || 1, size.z * 1.5 || 1),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
    this.shadow.rotation.x = -Math.PI / 2;
    const c = b.getCenter(new THREE.Vector3());
    this.shadow.position.set(c.x, b.min.y - Math.max(size.y, 1e-3) * 0.01, c.z);
    this.shadow.renderOrder = -2;
    this.scene.add(this.shadow);
    this.dirty = true;
  }

  // ------------------------------------------------------------------ selection

  setupTap() {
    const el = this.renderer.domElement;
    let down = null, pointers = 0;
    el.addEventListener('pointerdown', (e) => {
      pointers++;
      down = pointers === 1 ? { x: e.clientX, y: e.clientY, t: performance.now() } : null;
    });
    const up = (e) => {
      pointers = Math.max(0, pointers - 1);
      if (down && e.type === 'pointerup' && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 8 && performance.now() - down.t < 600) {
        this.tap(e.clientX, e.clientY);
      }
      down = null;
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }

  tap(clientX, clientY) {
    if (this.pickOnce) { // a tool asked for the next tap (choose a hole, place a note…)
      const cb = this.pickOnce;
      const hit = this.pick(clientX, clientY);
      if (hit) { this.pickOnce = null; cb(hit); }
      return;
    }
    if (this.measureMode) { this.measureTap(clientX, clientY); return; }
    const hit = this.pick(clientX, clientY);
    this.select(hit ? [hit.object.userData.group] : null);
    if (this.onSelect) this.onSelect(hit ? hit.object.userData.partIndex : null);
  }

  // First visible hit under a screen point, ignoring the part cut away by the section.
  pick(clientX, clientY) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const vis = this.meshes.filter((m) => m.visible);
    for (const m of vis) if (!m.geometry.boundsTree) m.geometry.computeBoundsTree(); // not built yet: now
    const planes = this.clipPlanes();
    // without a section the first hit is enough (much faster); with a section the hidden half must be skipped
    this.raycaster.firstHitOnly = planes.length === 0;
    const hits = this.raycaster.intersectObjects(vis, false);
    hits.sort((a, b) => a.distance - b.distance);
    return hits.find((h) => planes.every((p) => p.distanceToPoint(h.point) >= -1e-6)) || null;
  }

  // groups: iterable of instance ids (a component or a whole sub-assembly), or null
  select(groups) {
    this.selected = groups ? new Set(groups) : null;
    if (this.selected && !this.selected.size) this.selected = null;
    this.applyLook();
  }

  // Part indices -> their instance groups
  selectParts(indices) {
    this.select(indices ? indices.map((i) => this.meshes[i]?.userData.group).filter((g) => g !== undefined) : null);
  }

  isolateSelected() {
    if (!this.selected) return;
    for (const m of this.meshes) m.visible = this.selected.has(m.userData.group);
    this.updateShadow();
    this.fit();
  }

  showAll() {
    for (const m of this.meshes) m.visible = true;
    this.updateShadow();
    this.dirty = true;
  }

  // ------------------------------------------------------------------ exploded view

  prepareExplode() {
    const centers = new Map();
    for (const m of this.meshes) {
      const g = m.userData.group;
      if (!centers.has(g)) centers.set(g, new THREE.Box3());
      centers.get(g).union(m.geometry.boundingBox);
    }
    const c = this.modelBox.getCenter(new THREE.Vector3());
    this.explodeDir = new Map();
    for (const [g, b] of centers) this.explodeDir.set(g, b.getCenter(new THREE.Vector3()).sub(c));
    this.explodeGroups = centers.size;
  }

  setExplode(t) {
    this.explodeT = t;
    for (const m of this.meshes) m.position.copy(this.explodeDir.get(m.userData.group)).multiplyScalar(t * 1.2);
    this.root.updateMatrixWorld(true);
    this.clearMeasures();
    this.updateShadow();
    if (this.standardView) this.setView(this.view); // keep the whole assembly in frame while it opens up
    this.dirty = true;
  }

  // ------------------------------------------------------------------ section

  // axis: 'x' | 'y' | 'z' (model axes), 'custom' (this.section.normal, model coords) or null;
  // t: 0..1 across the model along the plane's normal; flip: keep the other side
  setSection(axis, t = this.section.t, flip = this.section.flip) {
    this.section = { ...this.section, axis, t, flip };
    this.applySection();
  }

  // A plane of any direction (model coordinates) through `point`: returns the slider value (0..1) that puts
  // the plane exactly through that point, e.g. through the axis of a hole.
  setSectionPlane(normal, point) {
    const n = normal.clone().normalize();
    const { lo, hi } = this.extentAlong(n);
    const t = hi > lo ? THREE.MathUtils.clamp((n.dot(point) - lo) / (hi - lo), 0, 1) : 0.5;
    this.section = { axis: 'custom', normal: n, t, flip: this.section.flip };
    this.applySection();
    return t;
  }

  // range of n·p over the model box (model coordinates)
  extentAlong(n) {
    const b = this.modelBox;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < 8; i++) {
      const d = n.x * (i & 1 ? b.max.x : b.min.x) + n.y * (i & 2 ? b.max.y : b.min.y) + n.z * (i & 4 ? b.max.z : b.min.z);
      lo = Math.min(lo, d); hi = Math.max(hi, d);
    }
    return { lo, hi };
  }

  clipPlanes() {
    if (!this.section.axis || !this.modelBox) return [];
    const n = this.section.axis === 'custom'
      ? this.section.normal.clone()
      : new THREE.Vector3().setComponent({ x: 0, y: 1, z: 2 }[this.section.axis], 1);
    const { lo, hi } = this.extentAlong(n);
    const pos = lo + (hi - lo) * this.section.t;
    // keeps n·p <= pos (or >= pos when flipped): THREE.Plane keeps normal·p + constant >= 0
    const plane = this.section.flip ? new THREE.Plane(n, -pos) : new THREE.Plane(n.clone().negate(), pos);
    this.root.updateMatrixWorld(true);
    return [plane.applyMatrix4(this.root.matrixWorld)];
  }

  // Model-space direction the camera looks from (target -> camera), for planes that should face the viewer.
  viewDirModel() {
    const d = this.camera.position.clone().sub(this.controls.target).normalize();
    return this.toModelDir(d);
  }

  applySection() {
    const planes = this.clipPlanes();
    const on = planes.length > 0;
    for (const m of this.meshes) {
      m.material.clippingPlanes = planes;
      m.material.side = on ? THREE.FrontSide : THREE.DoubleSide; // the cap draws the inside
      m.material.needsUpdate = true;
      m.userData.cap.material.clippingPlanes = planes;
      m.userData.cap.visible = on;
      if (m.userData.edges) m.userData.edges.material.clippingPlanes = planes;
    }
    this.dirty = true;
  }

  // ------------------------------------------------------------------ measurements

  setMeasureMode(mode) {
    this.measureMode = mode;
    this.clearPending();
    if (this.onMeasure) this.onMeasure(this.measureHint());
  }

  measureHint() {
    const n = this.pending.length;
    switch (this.measureMode) {
      case 'distance': return n ? 'Tap the second point' : 'Tap two points';
      case 'angle': return n ? 'Tap the second face' : 'Tap two faces';
      case 'hole': return n ? `Tap ${3 - n} more point${3 - n > 1 ? 's' : ''} on the edge (${n}/3)` : 'Tap the inside wall of a hole (or a shaft)';
      case 'axes': return n ? 'Tap the second hole' : 'Tap the walls of two holes';
      default: return '';
    }
  }

  // Hit point, snapped to the nearest triangle corner when it is close on screen.
  // Corners and rims sit on the silhouette, where a ray easily misses by a hair: if nothing is hit,
  // look around the finger (rings of 4 and 9 px) and keep a hit only if it snaps to a vertex.
  measurePoint(clientX, clientY) {
    let q = this.measurePointAt(clientX, clientY, clientX, clientY);
    for (const rad of [4, 9]) {
      for (let k = 0; !q && k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        const s = this.measurePointAt(clientX + Math.cos(a) * rad, clientY + Math.sin(a) * rad, clientX, clientY);
        if (s && s.snapped) q = s;
      }
    }
    return q;
  }

  // (x, y): where the ray goes; (tx, ty): the actual tap, used for snapping
  measurePointAt(x, y, tx, ty) {
    const clientX = tx, clientY = ty;
    const hit = this.pick(x, y);
    if (!hit) return null;
    const m = hit.object, pos = m.geometry.getAttribute('position');
    const r = this.renderer.domElement.getBoundingClientRect();
    let best = null, bestD = SNAP_PX;
    for (const vi of [hit.face.a, hit.face.b, hit.face.c]) {
      const w = new THREE.Vector3().fromBufferAttribute(pos, vi).applyMatrix4(m.matrixWorld);
      const s = w.clone().project(this.camera);
      const d = Math.hypot((s.x + 1) / 2 * r.width + r.left - clientX, (1 - s.y) / 2 * r.height + r.top - clientY);
      if (d < bestD) { bestD = d; best = w; }
    }
    const normal = hit.face.normal.clone().transformDirection(m.matrixWorld);
    if (normal.dot(this.raycaster.ray.direction) > 0) normal.negate(); // towards the viewer
    return { p: best || hit.point.clone(), n: normal, snapped: !!best, hit };
  }

  measureTap(clientX, clientY) {
    const mode = this.measureMode;
    const q = this.measurePoint(clientX, clientY);
    if (!q) return;
    this.pending.objects = this.pending.objects || [];
    const say = (t) => { if (this.onMeasure) this.onMeasure(t); };

    if (mode === 'hole' || mode === 'axes') {
      // a tap on a cylindrical wall gives the whole hole: axis, centre, diameter
      const cyl = this.pending.length && mode === 'hole' ? null : this.cylinderAt(q.hit);
      if (cyl) {
        if (mode === 'hole') {
          this.clearPending();
          this.finishMeasure(this.holeMeasure(cyl));
        } else {
          this.pending.push({ cyl, p: cyl.center });
          this.pending.objects.push(...this.drawHole(cyl));
          if (this.pending.length === 2) this.finishMeasure(this.axesMeasure(this.pending));
          else say(this.measureHint());
        }
        this.dirty = true;
        return;
      }
      if (mode === 'axes') {
        say('That is not a hole or a shaft: tap the inside wall of a round hole');
        return;
      }
      // hole mode, not on a cylinder: fall back to three points on the edge
      this.pending.push(q);
      this.pending.objects.push(this.marker(q.p));
      if (this.pending.length === 3) {
        const c = circumcircle(...this.pending.map((x) => x.p));
        if (c) this.finishMeasure(this.holeMeasure({ center: c.center, dir: c.n, r: c.r }, true));
        else { this.clearPending(); say('The three points are in line: tap three points spread around the edge'); }
      } else {
        say(this.pending.length === 1 ? 'Not a round wall. Tap 2 more points on the edge of the hole (1/3), or tap its inside wall' : this.measureHint());
      }
      this.dirty = true;
      return;
    }

    this.pending.push(q);
    this.pending.objects.push(this.marker(q.p));
    if (this.pending.length >= 2) this.finishMeasure(this.completeMeasure(this.pending));
    else say(this.measureHint());
    this.dirty = true;
  }

  finishMeasure(res) {
    res.objects = [...(this.pending.objects || []), ...res.objects];
    this.measures.push(res);
    this.pending = [];
    if (this.onMeasure) this.onMeasure(res.text);
    this.dirty = true;
  }

  // Model coordinates for readouts (the view rotates the model when Z is up)
  toModelPoint(p) { return p.clone().applyMatrix4(new THREE.Matrix4().copy(this.root.matrixWorld).invert()); }
  toModelDir(d) { return d.clone().transformDirection(new THREE.Matrix4().copy(this.root.matrixWorld).invert()); }

  holeMeasure(cyl, fromEdge = false) {
    const fmt = fmtMM;
    const objects = fromEdge ? [this.circleLine(circleBasis(cyl))] : this.drawHole(cyl);
    const c = this.toModelPoint(cyl.center), d = this.toModelDir(cyl.dir);
    if (d.x + d.y + d.z < 0) d.negate();
    const axis = `axis ${fmtDir(d)}`;
    const el = this.label('Ø ' + fmt(cyl.r * 2) + ' mm', cyl.center);
    return {
      objects, el, hole: cyl,
      text: `Hole Ø ${fmt(cyl.r * 2)} mm · centre X ${fmt(c.x)} Y ${fmt(c.y)} Z ${fmt(c.z)} · ${axis}` +
        (fromEdge ? ' (from 3 edge points)' : ''),
    };
  }

  // Distance between two hole axes: the shortest segment between the two lines.
  axesMeasure([h1, h2]) {
    const A = h1.cyl, B = h2.cyl;
    const p1 = A.center, d1 = A.dir, p2 = B.center, d2 = B.dir;
    const angle = THREE.MathUtils.radToDeg(Math.acos(Math.min(1, Math.abs(d1.dot(d2)))));
    let c1, c2;
    if (angle < 0.5) { // parallel: perpendicular from the first centre to the second axis
      c1 = p1.clone();
      c2 = p2.clone().addScaledVector(d2, p1.clone().sub(p2).dot(d2));
    } else {
      const w = p1.clone().sub(p2), a = d1.dot(d1), b = d1.dot(d2), c = d2.dot(d2), d = d1.dot(w), e = d2.dot(w);
      const den = a * c - b * b;
      c1 = p1.clone().addScaledVector(d1, (b * e - c * d) / den);
      c2 = p2.clone().addScaledVector(d2, (a * e - b * d) / den);
    }
    const dist = c1.distanceTo(c2);
    const dm = this.toModelPoint(c2).sub(this.toModelPoint(c1));
    const objects = [this.line([c1, c2])];
    const el = this.label(fmtMM(dist) + ' mm', c1.clone().add(c2).multiplyScalar(0.5));
    const dia = `Ø ${fmtMM(A.r * 2)} / Ø ${fmtMM(B.r * 2)}`;
    const text = angle < 0.5
      ? `Axis distance ${fmtMM(dist)} mm · ΔX ${fmtMM(dm.x)} · ΔY ${fmtMM(dm.y)} · ΔZ ${fmtMM(dm.z)} · ${dia}`
      : `Axes not parallel (${angle.toFixed(1)}°): shortest distance ${fmtMM(dist)} mm · ${dia}`;
    return { objects, el, text };
  }

  // Axis (dashed, a bit longer than the hole), rim circle and centre point of a recognised cylinder.
  drawHole(cyl) {
    const ext = Math.max(cyl.length || 0, cyl.r * 2) * 0.25;
    const a = cyl.a ? cyl.a.clone().addScaledVector(cyl.dir, -ext) : cyl.center.clone().addScaledVector(cyl.dir, -cyl.r * 1.5);
    const b = cyl.b ? cyl.b.clone().addScaledVector(cyl.dir, ext) : cyl.center.clone().addScaledVector(cyl.dir, cyl.r * 1.5);
    return [this.line([a, b], true), this.circleLine(circleBasis(cyl)), this.marker(cyl.center)];
  }

  // Recognises the cylindrical surface (hole wall or shaft) around a hit triangle.
  // Grows a region of smoothly connected triangles (stops at sharp edges), takes as axis the direction
  // perpendicular to all their normals (smallest eigenvector of Σ n nᵀ), then fits a circle to the points
  // projected on the plane across the axis. Returns null when the surface is not a cylinder.
  cylinderAt(hit) {
    if (!hit || hit.faceIndex == null) return null;
    const m = hit.object, g = m.geometry;
    const pos = g.getAttribute('position'), index = g.index;
    const nt = index ? index.count / 3 : pos.count / 3;
    const vi = index ? (t, k) => index.getX(t * 3 + k) : (t, k) => t * 3 + k;

    // vertex -> position key (welds STL-like meshes), key -> triangles (CSR); cached per mesh
    let adj = m.userData.adj;
    if (!adj) {
      const bb = g.boundingBox, q = (bb.max.clone().sub(bb.min).length() || 1) * 1e-7;
      const keys = new Map(), vkey = new Int32Array(pos.count);
      for (let v = 0; v < pos.count; v++) {
        const k = Math.round(pos.getX(v) / q) + ',' + Math.round(pos.getY(v) / q) + ',' + Math.round(pos.getZ(v) / q);
        let id = keys.get(k);
        if (id === undefined) { id = keys.size; keys.set(k, id); }
        vkey[v] = id;
      }
      const count = new Int32Array(keys.size + 1);
      for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) count[vkey[vi(t, k)] + 1]++;
      for (let i = 1; i < count.length; i++) count[i] += count[i - 1];
      const list = new Int32Array(nt * 3), fill = count.slice(0, -1);
      for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) list[fill[vkey[vi(t, k)]]++] = t;
      adj = m.userData.adj = { vkey, start: count, list };
    }

    const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
    const triNormal = (t, out) => {
      A.fromBufferAttribute(pos, vi(t, 0)); B.fromBufferAttribute(pos, vi(t, 1)); C.fromBufferAttribute(pos, vi(t, 2));
      out.subVectors(C, B).cross(B.clone().sub(A));
      const area = out.length();
      if (area > 0) out.divideScalar(area);
      return area;
    };

    // region growing over a smooth surface (neighbour normals within 25°)
    const LIMIT = 30000, COS = Math.cos(THREE.MathUtils.degToRad(25));
    const seen = new Set([hit.faceIndex]), queue = [hit.faceIndex], region = [];
    const nA = new THREE.Vector3(), nB = new THREE.Vector3();
    while (queue.length && region.length < LIMIT) {
      const t = queue.shift();
      if (triNormal(t, nA) <= 0) continue;
      region.push(t);
      for (let k = 0; k < 3; k++) {
        const key = adj.vkey[vi(t, k)];
        for (let s = adj.start[key]; s < adj.start[key + 1]; s++) {
          const u = adj.list[s];
          if (seen.has(u)) continue;
          seen.add(u);
          if (triNormal(u, nB) > 0 && Math.abs(nA.dot(nB)) >= COS) queue.push(u);
        }
      }
    }
    if (region.length < 6) return null;

    const fit = (tris) => {
      const M = [0, 0, 0, 0, 0, 0]; // xx xy xz yy yz zz
      const n = new THREE.Vector3();
      for (const t of tris) {
        const w = triNormal(t, n);
        M[0] += w * n.x * n.x; M[1] += w * n.x * n.y; M[2] += w * n.x * n.z;
        M[3] += w * n.y * n.y; M[4] += w * n.y * n.z; M[5] += w * n.z * n.z;
      }
      return eigenSym3(M);
    };
    let eig = fit(region);
    let axis = eig.vectors[0];
    // keep only the faces that really run along the axis (drops tangent fillets, chamfers, planes)
    const n = new THREE.Vector3();
    const wall = region.filter((t) => { triNormal(t, n); return Math.abs(n.dot(axis)) < 0.2; });
    if (wall.length < 6) return null;
    eig = fit(wall);
    axis = eig.vectors[0];
    const sum = eig.values[0] + eig.values[1] + eig.values[2];
    if (!(sum > 0) || eig.values[0] / sum > 0.03 || eig.values[1] / sum < 0.08) return null; // not a cylinder / too flat an arc

    // circle fit (Kåsa) in the plane across the axis, on the wall vertices
    const u = new THREE.Vector3(), v = new THREE.Vector3();
    perpBasis(axis, u, v);
    const pts = [], used = new Set(), P = new THREE.Vector3();
    for (const t of wall) for (let k = 0; k < 3; k++) {
      const id = vi(t, k);
      if (used.has(adj.vkey[id])) continue;
      used.add(adj.vkey[id]);
      P.fromBufferAttribute(pos, id);
      pts.push([P.dot(u), P.dot(v), P.dot(axis)]);
    }
    if (pts.length < 5) return null;
    let mx = 0, my = 0;
    for (const p of pts) { mx += p[0]; my += p[1]; }
    mx /= pts.length; my /= pts.length;
    let Sxx = 0, Sxy = 0, Syy = 0, Sx = 0, Sy = 0, Sz = 0, Sxz = 0, Syz = 0;
    for (const p of pts) {
      const x = p[0] - mx, y = p[1] - my, z = x * x + y * y;
      Sxx += x * x; Sxy += x * y; Syy += y * y; Sx += x; Sy += y; Sz += z; Sxz += x * z; Syz += y * z;
    }
    const N = pts.length;
    // [Sxx Sxy Sx; Sxy Syy Sy; Sx Sy N] [D E F]ᵀ = -[Sxz Syz Sz]ᵀ
    const sol = solve3([Sxx, Sxy, Sx, Sxy, Syy, Sy, Sx, Sy, N], [-Sxz, -Syz, -Sz]);
    if (!sol) return null;
    const cx = -sol[0] / 2, cy = -sol[1] / 2, r = Math.sqrt(cx * cx + cy * cy - sol[2]);
    if (!(r > 0)) return null;
    let rms = 0;
    for (const p of pts) rms += (Math.hypot(p[0] - mx - cx, p[1] - my - cy) - r) ** 2;
    rms = Math.sqrt(rms / N);
    if (rms > r * 0.03) return null; // not round
    let tmin = Infinity, tmax = -Infinity;
    for (const p of pts) { tmin = Math.min(tmin, p[2]); tmax = Math.max(tmax, p[2]); }
    const onAxis = (t) => u.clone().multiplyScalar(cx + mx).addScaledVector(v, cy + my).addScaledVector(axis, t);
    const toW = m.matrixWorld;
    const a = onAxis(tmin).applyMatrix4(toW), b = onAxis(tmax).applyMatrix4(toW);
    const dir = axis.clone().transformDirection(toW);
    return { center: a.clone().add(b).multiplyScalar(0.5), dir, r, a, b, length: a.distanceTo(b), tris: wall.length };
  }

  // distance and angle (two picked points)
  completeMeasure(pts) {
    const objects = [];
    const fmt = fmtMM;
    let text, at, label;
    if (this.measureMode === 'distance') {
      const [a, b] = pts.map((x) => x.p);
      objects.push(this.line([a, b]));
      const d = a.distanceTo(b);
      const dm = this.toModelPoint(b).sub(this.toModelPoint(a));
      label = fmt(d) + ' mm';
      text = `Distance ${fmt(d)} mm · ΔX ${fmt(dm.x)} · ΔY ${fmt(dm.y)} · ΔZ ${fmt(dm.z)}`;
      at = a.clone().add(b).multiplyScalar(0.5);
    } else {
      const [a, b] = pts;
      const ang = THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(a.n.dot(b.n), -1, 1)));
      objects.push(this.line([a.p, b.p], true));
      label = ang.toFixed(1) + '°';
      text = `Angle between the faces ${ang.toFixed(1)}° (between their normals)`;
      at = a.p.clone().add(b.p).multiplyScalar(0.5);
    }
    const el = this.label(label, at);
    return { text, objects, el, value: label };
  }

  marker(p) {
    const g = new THREE.BufferGeometry().setFromPoints([p]);
    const dot = new THREE.Points(g, new THREE.PointsMaterial({ color: MEASURE_COLOR, size: 10, sizeAttenuation: false, depthTest: false }));
    dot.renderOrder = 20;
    this.overlay.add(dot);
    return dot;
  }

  line(points, dashed = false) {
    const g = new THREE.BufferGeometry().setFromPoints(points);
    const mat = dashed
      ? new THREE.LineDashedMaterial({ color: MEASURE_COLOR, depthTest: false, dashSize: 1, gapSize: 1, scale: 1 })
      : new THREE.LineBasicMaterial({ color: MEASURE_COLOR, depthTest: false });
    const l = new THREE.Line(g, mat);
    if (dashed) {
      const len = points[0].distanceTo(points[1]) || 1;
      mat.dashSize = len / 20; mat.gapSize = len / 30;
      l.computeLineDistances();
    }
    l.renderOrder = 19;
    this.overlay.add(l);
    return l;
  }

  circleLine({ center, r, u, v }) {
    const pts = [];
    for (let i = 0; i <= 64; i++) {
      const a = (i / 64) * Math.PI * 2;
      pts.push(center.clone().addScaledVector(u, Math.cos(a) * r).addScaledVector(v, Math.sin(a) * r));
    }
    return this.line(pts);
  }

  // Screen labels: kind 'measure' (orange value), 'note' (numbered pin with text), 'marker' (centre of mass).
  // `world` is fixed; `getWorld()` is used for labels that follow the model (notes, marker).
  label(text, world, kind = 'measure', getWorld = null, number = null) {
    const el = document.createElement('div');
    el.className = kind === 'measure' ? 'vlabel' : kind === 'note' ? 'vnote' : 'vmarker';
    if (number !== null) {
      const b = document.createElement('b');
      b.textContent = number;
      el.append(b, document.createTextNode(text ? ' ' + text : ''));
    } else el.textContent = text;
    this.labelLayer.appendChild(el);
    const item = { el, world, getWorld, kind, text, number };
    this.labels.push(item);
    this.dirty = true;
    return item;
  }

  removeLabel(item) {
    if (!item) return;
    item.el.remove();
    this.labels = this.labels.filter((x) => x !== item);
    this.dirty = true;
  }

  // screen position (CSS px in the viewport) of a label, or null when behind the camera
  labelScreen(item) {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    const p = (item.getWorld ? item.getWorld() : item.world).clone().project(this.camera);
    if (p.z > 1 || p.z < -1) return null;
    return [((p.x + 1) / 2) * w, ((1 - p.y) / 2) * h];
  }

  updateLabels() {
    for (const item of this.labels) {
      const s = this.labelScreen(item);
      item.el.style.display = s ? '' : 'none';
      if (!s) continue;
      const lift = item.kind === 'measure' ? '-140%' : item.kind === 'note' ? '-100%' : '-50%';
      item.el.style.transform = `translate(${s[0]}px, ${s[1]}px) translate(-50%, ${lift})`;
    }
  }

  clearPending() {
    for (const o of this.pending.objects || []) { this.overlay.remove(o); o.geometry.dispose(); o.material.dispose(); }
    this.pending = [];
    this.dirty = true;
  }

  clearMeasures() {
    this.clearPending();
    for (const m of this.measures) {
      for (const o of m.objects) { this.overlay.remove(o); o.geometry.dispose(); o.material.dispose(); }
      if (m.el) this.removeLabel(m.el);
    }
    this.measures = [];
    if (this.measureMode && this.onMeasure) this.onMeasure(this.measureHint());
    this.dirty = true;
  }

  // ------------------------------------------------------------------ notes (pins with a text)
  // A note is stuck to a part: stored in model coordinates (before the exploded view) with its instance,
  // so it follows the part when the assembly is exploded. { id, text, group, local: [x, y, z] }

  noteWorld(n) {
    const p = new THREE.Vector3().fromArray(n.local);
    const off = this.explodeDir && this.explodeDir.get(n.group);
    if (off) p.addScaledVector(off, this.explodeT * 1.2);
    this.root.updateMatrixWorld(true);
    return this.root.localToWorld(p);
  }

  // the note's anchor from a hit: model coordinates without the explode offset
  noteFromHit(hit, text) {
    const m = hit.object;
    const local = this.root.worldToLocal(hit.point.clone()).sub(m.position); // undo the explode offset
    return { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text, group: m.userData.group, local: local.toArray().map((x) => +x.toFixed(4)) };
  }

  setNotes(list) {
    // every note pin goes, also those of notes already taken out of this.notes by the caller
    for (const l of this.labels.filter((x) => x.kind === 'note')) this.removeLabel(l);
    this.notes = (list || []).map(({ id, text, group, local }) => ({ id, text, group, local }));
    this.updateNotes();
  }

  updateNotes() {
    this.notes.forEach((n, i) => {
      if (n.item) this.removeLabel(n.item);
      n.item = this.label(n.text, null, 'note', () => this.noteWorld(n), i + 1);
    });
    this.dirty = true;
  }

  // ------------------------------------------------------------------ overlays: problem edges, marker

  // open edges found by the mesh check (model coordinates, as line segments), drawn in red over the model
  setProblemSegments(seg) {
    if (this.problemLines) {
      this.modelOverlay.remove(this.problemLines);
      this.problemLines.geometry.dispose(); this.problemLines.material.dispose();
      this.problemLines = null;
    }
    if (seg && seg.length) {
      // thick lines (plain WebGL lines are always 1 px: too thin to spot on a phone)
      const g = new LineSegmentsGeometry().setPositions(seg);
      const mat = new LineMaterial({ color: 0xff3b30, linewidth: 4, depthTest: false });
      mat.resolution.set(this.container.clientWidth, this.container.clientHeight);
      this.problemLines = new LineSegments2(g, mat);
      this.problemLines.renderOrder = 30;
      this.modelOverlay.add(this.problemLines);
    }
    this.dirty = true;
  }

  // a marker at a point in model coordinates (centre of mass), with a short label
  setMarker(point, text = 'CoG') {
    if (this.markerLabel) { this.removeLabel(this.markerLabel); this.markerLabel = null; }
    if (point) {
      const p = new THREE.Vector3().fromArray(point);
      this.markerLabel = this.label('⊕ ' + text, null, 'marker', () => { this.root.updateMatrixWorld(true); return this.root.localToWorld(p.clone()); });
    }
    this.dirty = true;
  }

  // ------------------------------------------------------------------ camera

  // Fits the model in the viewport for the current (or given) view direction.
  setView(name) {
    if (name && VIEWS[name]) this.view = name;
    const d = new THREE.Vector3(...VIEWS[this.view]).normalize();
    this.fitAlong(d);
    this.standardView = true;
    if (this.onViewChange) this.onViewChange(this.view);
  }

  // UI covering the model changed: re-frame, but only if the user hasn't moved the camera by hand.
  setInsets(top, bottom) {
    if (this.insets.top === top && this.insets.bottom === bottom) return;
    this.insets = { top, bottom };
    if (this.standardView && this.meshes.length) this.setView(this.view);
  }

  fit() {
    const d = this.camera.position.clone().sub(this.controls.target).normalize();
    this.fitAlong(d);
  }

  fitAlong(dir) {
    const b = this.box();
    if (b.isEmpty()) { this.dirty = true; return; }
    const center = b.getCenter(new THREE.Vector3());
    const up = Math.abs(dir.y) > 0.999 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0);
    const right = new THREE.Vector3().crossVectors(up, dir).normalize();
    const camUp = new THREE.Vector3().crossVectors(dir, right).normalize();
    // fit on a sample of the real vertices (the box corners leave too much empty space)
    const corners = this.samplePoints(30000);
    if (!corners.length) {
      for (let i = 0; i < 8; i++) {
        corners.push(new THREE.Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z));
      }
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of corners) {
      const q = p.clone().sub(center);
      const x = q.dot(right), y = q.dot(camUp);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const target = center.clone()
      .addScaledVector(right, (minX + maxX) / 2)
      .addScaledVector(camUp, (minY + maxY) / 2);
    // UI floating over the model (tool cards on top, view bar at the bottom): fit in the free band
    const h = this.container.clientHeight || 1;
    const free = Math.max(0.3, (h - this.insets.top - this.insets.bottom) / h);
    const radius0 = b.getSize(new THREE.Vector3()).length() / 2 || 1;
    if (this.camera === this.orthoCamera) {
      // orthographic: the frustum height is what has to fit (no distance involved)
      const aspect = (this.container.clientWidth || 1) / h;
      let halfH = 0;
      for (const p of corners) {
        const q = p.clone().sub(target);
        halfH = Math.max(halfH, Math.abs(q.dot(camUp)) / free, Math.abs(q.dot(right)) / aspect);
      }
      halfH = (halfH || 1) * 1.06;
      target.addScaledVector(camUp, ((this.insets.top - this.insets.bottom) / h) * halfH);
      this.orthoHalfH = halfH;
      this.orthoCamera.zoom = 1;
      this.updateOrthoFrustum();
      this.orthoCamera.near = 0.001;
      this.orthoCamera.far = radius0 * 12;
      this.orthoCamera.position.copy(target).addScaledVector(dir, radius0 * 4);
      this.orthoCamera.updateProjectionMatrix();
      this.controls.target.copy(target);
      this.controls.update();
      this.dirty = true;
      return;
    }
    const tanV = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const tanH = tanV * this.camera.aspect;
    const tanVfree = tanV * free;
    let dist = 0;
    for (const p of corners) {
      const q = p.clone().sub(target);
      const x = Math.abs(q.dot(right)), y = Math.abs(q.dot(camUp)), z = q.dot(dir);
      dist = Math.max(dist, z + x / tanH, z + y / tanVfree);
    }
    dist *= 1.06;
    // move the model to the middle of the free band (target up = model down on screen)
    target.addScaledVector(camUp, ((this.insets.top - this.insets.bottom) / h) * tanV * dist);
    const radius = b.getSize(new THREE.Vector3()).length() / 2 || 1;
    this.camera.near = Math.max(radius / 1000, 1e-5);
    this.camera.far = dist + radius * 60;
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(target).addScaledVector(dir, dist);
    this.controls.target.copy(target);
    this.controls.maxDistance = radius * 50;
    this.controls.minDistance = radius / 500;
    this.controls.update();
    this.dirty = true;
  }

  // Up to ~max world-space vertices sampled from the visible meshes (every mesh gives at least one).
  samplePoints(max) {
    this.root.updateMatrixWorld(true);
    const vis = this.meshes.filter((m) => m.visible);
    let total = 0;
    for (const m of vis) total += m.geometry.getAttribute('position').count;
    const stride = Math.max(1, Math.ceil(total / max));
    const pts = [];
    for (const m of vis) {
      const pos = m.geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i += stride) pts.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld));
    }
    return pts;
  }

  // Camera state for view links (world coordinates; the up axis is part of it).
  getViewState() {
    const r = (v) => v.toArray().map((x) => +x.toPrecision(6));
    const s = { up: this.upAxis, pos: r(this.camera.position), target: r(this.controls.target) };
    if (this.camera === this.orthoCamera) { s.ortho = +(this.orthoHalfH / this.orthoCamera.zoom).toPrecision(6); }
    return s;
  }

  setViewState(s) {
    if (!s || !Array.isArray(s.pos) || !Array.isArray(s.target)) return;
    if (s.up && s.up !== this.upAxis) {
      this.upAxis = s.up;
      this.root.rotation.x = s.up === 'Z' ? -Math.PI / 2 : 0;
      this.root.updateMatrixWorld(true);
      this.applySection();
      this.updateShadow();
    }
    this.setProjection(s.ortho ? 'ortho' : 'persp');
    this.camera.position.fromArray(s.pos);
    this.controls.target.fromArray(s.target);
    this.standardView = false;
    const radius = this.box().getSize(new THREE.Vector3()).length() / 2 || 1;
    if (s.ortho) {
      this.orthoHalfH = s.ortho;
      this.orthoCamera.zoom = 1;
      this.updateOrthoFrustum();
      this.orthoCamera.near = 0.001;
      this.orthoCamera.far = this.camera.position.distanceTo(this.controls.target) + radius * 12;
    } else {
      this.camera.near = Math.max(radius / 1000, 1e-5);
      this.camera.far = this.camera.position.distanceTo(this.controls.target) + radius * 60;
    }
    this.camera.updateProjectionMatrix();
    this.controls.update();
    if (this.onViewChange) this.onViewChange(null);
    this.dirty = true;
  }

  // ------------------------------------------------------------------ output

  screenshot() {
    this.renderer.render(this.scene, this.camera);
    return new Promise((res) => this.renderer.domElement.toBlob(res, 'image/png'));
  }

  // Synchronous PNG of the current view: usable inside a tap, where iOS still allows the share sheet.
  // The on-screen labels (measurements, notes, centre of mass) are drawn into the image too.
  screenshotNow() {
    this.renderer.render(this.scene, this.camera);
    const gl = this.renderer.domElement;
    const cv = document.createElement('canvas');
    cv.width = gl.width; cv.height = gl.height;
    const ctx = cv.getContext('2d');
    ctx.drawImage(gl, 0, 0);
    const k = gl.width / (this.container.clientWidth || 1); // CSS px -> image px
    const STYLE = {
      measure: { bg: '#ffb020', fg: '#1a1300', lift: 1.4 },
      note: { bg: '#ffffff', fg: '#111827', lift: 1.0 },
      marker: { bg: '#a855f7', fg: '#ffffff', lift: 0.5 },
    };
    ctx.textBaseline = 'middle';
    for (const item of this.labels) {
      const s = this.labelScreen(item);
      if (!s) continue;
      const st = STYLE[item.kind] || STYLE.measure;
      ctx.font = `700 ${13 * k}px -apple-system, "Segoe UI", Roboto, sans-serif`;
      const num = item.number !== null && item.number !== undefined ? String(item.number) : '';
      const text = item.text || '';
      const numW = num ? ctx.measureText(num).width + 10 * k : 0;
      ctx.font = `${item.kind === 'measure' ? 700 : 500} ${13 * k}px -apple-system, "Segoe UI", Roboto, sans-serif`;
      const textW = text ? ctx.measureText(text).width : 0;
      const padX = 7 * k, hgt = 22 * k;
      const w = numW + textW + padX * 2 - (num && !text ? padX : 0);
      const x = s[0] * k - w / 2, y = s[1] * k - hgt * st.lift;
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      roundRect(ctx, x + 1 * k, y + 2 * k, w, hgt, 6 * k); ctx.fill();
      ctx.fillStyle = st.bg;
      roundRect(ctx, x, y, w, hgt, 6 * k); ctx.fill();
      let cx = x + padX;
      if (num) {
        ctx.fillStyle = '#1f6feb';
        ctx.beginPath(); ctx.arc(cx + (numW - 10 * k) / 2 + 1 * k, y + hgt / 2, 8 * k, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.font = `700 ${11 * k}px -apple-system, "Segoe UI", Roboto, sans-serif`;
        ctx.textAlign = 'center'; ctx.fillText(num, cx + (numW - 10 * k) / 2 + 1 * k, y + hgt / 2 + 0.5 * k);
        ctx.textAlign = 'left';
        cx += numW;
      }
      if (text) {
        ctx.fillStyle = st.fg;
        ctx.font = `${item.kind === 'measure' ? 700 : 500} ${13 * k}px -apple-system, "Segoe UI", Roboto, sans-serif`;
        ctx.fillText(text, cx, y + hgt / 2 + 0.5 * k);
      }
    }
    const url = cv.toDataURL('image/png');
    const bin = atob(url.slice(url.indexOf(',') + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: 'image/png' });
  }

  // AR on Android (Chrome + ARCore, WebXR 'immersive-ar'): a ring follows the detected floor/table,
  // a tap places the model there at real size. `overlay` is a DOM element shown over the camera
  // (dom-overlay); `onEnd` is called when the session finishes.
  async startWebXR(overlay, onEnd) {
    const session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['hit-test'], optionalFeatures: ['dom-overlay'], domOverlay: { root: overlay },
    });
    const r = this.renderer;
    // the model at real size (metres), standing on its lowest point, centred on the placement point
    const model = new THREE.Group();
    model.rotation.x = this.root.rotation.x;
    model.scale.setScalar(0.001);
    for (const m of this.meshes) {
      if (!m.visible) continue;
      const c = new THREE.Mesh(m.geometry, m.material);
      c.position.copy(m.position);
      model.add(c);
    }
    model.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(model), c = b.getCenter(new THREE.Vector3());
    model.position.set(-c.x, -b.min.y, -c.z);
    const holder = new THREE.Group();
    holder.add(model);
    holder.visible = false;
    const reticle = new THREE.Mesh(
      new THREE.RingGeometry(0.06, 0.08, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 }));
    reticle.matrixAutoUpdate = false;
    reticle.visible = false;
    const arScene = new THREE.Scene();
    arScene.environment = this.scene.environment;
    arScene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1.0));
    const sun = new THREE.DirectionalLight(0xffffff, 1.2);
    sun.position.set(0.5, 1, 0.4);
    arScene.add(sun, holder, reticle);
    const arCamera = new THREE.PerspectiveCamera();

    this.inXR = true;
    const clearAlpha = r.getClearAlpha();
    r.setClearAlpha(0); // the camera image shows through
    r.xr.enabled = true;
    r.xr.setReferenceSpaceType('local');
    await r.xr.setSession(session);
    const viewerSpace = await session.requestReferenceSpace('viewer');
    const hitSource = await session.requestHitTestSource({ space: viewerSpace });
    session.addEventListener('select', () => {
      if (!reticle.visible) return;
      holder.position.setFromMatrixPosition(reticle.matrix);
      holder.visible = true;
    });
    r.setAnimationLoop((time, frame) => {
      if (frame) {
        const hits = frame.getHitTestResults(hitSource);
        const pose = hits.length ? hits[0].getPose(r.xr.getReferenceSpace()) : null;
        reticle.visible = !!pose;
        if (pose) reticle.matrix.fromArray(pose.transform.matrix);
      }
      r.render(arScene, arCamera);
    });
    session.addEventListener('end', () => {
      if (hitSource.cancel) hitSource.cancel();
      r.setAnimationLoop(null);
      r.xr.enabled = false;
      r.setClearAlpha(clearAlpha);
      reticle.geometry.dispose();
      reticle.material.dispose();
      this.inXR = false;
      this.resize();
      this.dirty = true;
      if (onEnd) onEnd();
    });
    return session;
  }

  // USDZ for AR Quick Look: metres, Y up, standing on the floor, centred. Visible parts, current explode.
  async exportUSDZ() {
    const { USDZExporter } = await import('three/addons/exporters/USDZExporter.js');
    const scene = new THREE.Scene();
    const model = new THREE.Group();
    model.rotation.x = this.root.rotation.x;
    model.scale.setScalar(0.001);
    for (const m of this.meshes) {
      if (!m.visible) continue;
      const c = m.material.color;
      const mesh = new THREE.Mesh(m.geometry, new THREE.MeshStandardMaterial({
        color: m.userData.vertexColors ? new THREE.Color(0xd0d0d0) : c.clone(),
        metalness: m.material.metalness, roughness: m.material.roughness, side: THREE.DoubleSide,
      }));
      mesh.position.copy(m.position);
      model.add(mesh);
    }
    scene.add(model);
    scene.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(model);
    const c = b.getCenter(new THREE.Vector3());
    model.position.set(-c.x, -b.min.y, -c.z);
    scene.updateMatrixWorld(true);
    const data = await new USDZExporter().parseAsync(scene, {
      quickLookCompatible: true,
      ar: { anchoring: { type: 'plane' }, planeAnchoring: { alignment: 'horizontal' } },
    });
    for (const o of model.children) o.material.dispose();
    return new Blob([data], { type: 'model/vnd.usdz+zip' });
  }

  dimensions() {
    // size in model coordinates (before the Z-up rotation)
    const b = new THREE.Box3();
    for (const m of this.meshes) if (m.visible) b.union(m.geometry.boundingBox);
    return b.isEmpty() ? null : b.getSize(new THREE.Vector3());
  }
}

// Circle through three points in 3D: centre, radius and an orthonormal basis (u, v) of its plane.
function circumcircle(a, b, c) {
  const ab = b.clone().sub(a), ac = c.clone().sub(a);
  const n = new THREE.Vector3().crossVectors(ab, ac);
  const n2 = n.lengthSq();
  if (n2 < 1e-12 * ab.lengthSq() * ac.lengthSq()) return null;
  const t1 = new THREE.Vector3().crossVectors(n, ab).multiplyScalar(ac.lengthSq());
  const t2 = new THREE.Vector3().crossVectors(ac, n).multiplyScalar(ab.lengthSq());
  const off = t1.add(t2).divideScalar(2 * n2);
  const center = a.clone().add(off);
  const r = off.length();
  const u = a.clone().sub(center).normalize();
  n.normalize();
  const v = new THREE.Vector3().crossVectors(n, u).normalize();
  return { center, r, u, v, n };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// { center, dir, r } -> { center, r, u, v } for circleLine
function circleBasis(c) {
  const u = new THREE.Vector3(), v = new THREE.Vector3();
  perpBasis(c.dir, u, v);
  return { center: c.center, r: c.r, u, v };
}

// Two unit vectors perpendicular to n and to each other.
function perpBasis(n, u, v) {
  const t = Math.abs(n.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  u.crossVectors(n, t).normalize();
  v.crossVectors(n, u).normalize();
}

const fmtMM = (v) => {
  if (Math.abs(v) < 0.0005) v = 0; // no "-0.000"
  return Math.abs(v) >= 100 ? v.toFixed(1) : Math.abs(v) >= 10 ? v.toFixed(2) : v.toFixed(3);
};
// unit direction, with the main axis named when it is one (e.g. "Z", "−X")
function fmtDir(d) {
  const names = ['X', 'Y', 'Z'];
  for (let i = 0; i < 3; i++) {
    const c = d.getComponent(i);
    if (Math.abs(Math.abs(c) - 1) < 1e-4) return (c < 0 ? '−' : '') + names[i];
  }
  return `(${d.x.toFixed(3)}, ${d.y.toFixed(3)}, ${d.z.toFixed(3)})`;
}

// Eigen-decomposition of a symmetric 3x3 matrix [xx xy xz yy yz zz] (Jacobi).
// Returns eigenvalues ascending with their unit eigenvectors.
function eigenSym3(m) {
  const a = [[m[0], m[1], m[2]], [m[1], m[3], m[4]], [m[2], m[4], m[5]]];
  const V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    if (off < 1e-14 * (Math.abs(a[0][0]) + Math.abs(a[1][1]) + Math.abs(a[2][2]) + 1e-300)) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[p][q]) < 1e-300) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) { // A = Jᵀ A J
        const akp = a[k][p], akq = a[k][q];
        a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = V[k][p], vkq = V[k][q];
        V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq;
      }
    }
  }
  const order = [0, 1, 2].sort((i, j) => a[i][i] - a[j][j]);
  return {
    values: order.map((i) => a[i][i]),
    vectors: order.map((i) => new THREE.Vector3(V[0][i], V[1][i], V[2][i]).normalize()),
  };
}

// Solves a 3x3 linear system (row-major m) with Cramer's rule; null when singular.
function solve3(m, b) {
  const det = (x) => x[0] * (x[4] * x[8] - x[5] * x[7]) - x[1] * (x[3] * x[8] - x[5] * x[6]) + x[2] * (x[3] * x[7] - x[4] * x[6]);
  const D = det(m);
  if (!D || !Number.isFinite(D)) return null;
  const out = [];
  for (let c = 0; c < 3; c++) {
    const x = m.slice();
    for (let r = 0; r < 3; r++) x[r * 3 + c] = b[r];
    out.push(det(x) / D);
  }
  return out;
}
