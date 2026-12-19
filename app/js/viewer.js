// three.js viewer: orbit/pinch, standard views, edges, wireframe, grid, Z/Y up, PNG screenshot.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const DEFAULT_COLOR = [0.72, 0.74, 0.78];
const EDGE_AUTO_LIMIT = 400000; // triangles: above this, edges are off by default (slow to compute)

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

export class Viewer {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x161b22);
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.1, 1000);
    this.camera.position.set(100, 80, 100);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x404650, 1.6));
    this.headLight = new THREE.DirectionalLight(0xffffff, 1.6);
    this.camera.add(this.headLight);
    this.headLight.position.set(0.5, 1, 0.3);
    this.scene.add(this.camera);

    this.root = new THREE.Group(); // rotated for Z-up models
    this.scene.add(this.root);
    this.upAxis = 'Z';
    this.root.rotation.x = -Math.PI / 2;

    this.grid = null;
    this.showGrid = true;
    this.showEdges = false;
    this.wireframe = false;
    this.meshes = [];
    this.view = 'iso';

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener('change', () => { this.dirty = true; });

    this.dirty = true;
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    const loop = () => {
      requestAnimationFrame(loop);
      const moved = this.controls.update();
      if (moved || this.dirty) {
        this.dirty = false;
        this.renderer.render(this.scene, this.camera);
      }
    };
    loop();
  }

  resize() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = w + 'px';
    this.renderer.domElement.style.height = h + 'px';
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  clear() {
    for (const m of this.meshes) {
      m.geometry.dispose();
      m.material.dispose();
      if (m.userData.edges) { m.userData.edges.geometry.dispose(); m.userData.edges.material.dispose(); }
    }
    this.root.clear();
    this.meshes = [];
    this.dirty = true;
  }

  setParts(parts) {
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
      const col = p.color || (vertexColors ? [1, 1, 1] : DEFAULT_COLOR);
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color().setRGB(col[0], col[1], col[2], THREE.SRGBColorSpace),
        vertexColors,
        metalness: 0.05,
        roughness: 0.65,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
        wireframe: this.wireframe,
      });
      const mesh = new THREE.Mesh(g, mat);
      mesh.name = p.name || 'parte ' + (i + 1);
      mesh.userData.partIndex = i;
      this.root.add(mesh);
      this.meshes.push(mesh);
      triangles += (p.indices ? p.indices.length : p.positions.length / 3) / 3;
    });
    this.triangles = triangles;
    this.showEdges = triangles <= EDGE_AUTO_LIMIT;
    this.applyEdges();
    this.updateGrid();
    this.setView('iso');
  }

  // World-space bounding box of the visible meshes.
  box() {
    const b = new THREE.Box3();
    this.root.updateMatrixWorld(true);
    for (const m of this.meshes) {
      if (!m.visible) continue;
      const mb = m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld);
      b.union(mb);
    }
    return b;
  }

  setPartVisible(i, v) {
    const m = this.meshes[i];
    if (!m) return;
    m.visible = v;
    if (m.userData.edges) m.userData.edges.visible = v && this.showEdges;
    this.dirty = true;
  }

  setUpAxis(axis) {
    this.upAxis = axis;
    this.root.rotation.x = axis === 'Z' ? -Math.PI / 2 : 0;
    this.updateGrid();
    this.setView(this.view);
  }

  setGrid(on) { this.showGrid = on; this.updateGrid(); }

  updateGrid() {
    if (this.grid) { this.scene.remove(this.grid); this.grid.geometry.dispose(); this.grid.material.dispose(); this.grid = null; }
    if (!this.showGrid || !this.meshes.length) { this.dirty = true; return; }
    const b = this.box();
    if (b.isEmpty()) return;
    const size = b.getSize(new THREE.Vector3());
    const span = Math.max(size.x, size.z) * 1.6 || 1;
    const step = Math.pow(10, Math.floor(Math.log10(span / 4)));
    const n = Math.max(2, Math.ceil(span / step));
    this.grid = new THREE.GridHelper(n * step, n, 0x3a4250, 0x262c36);
    const c = b.getCenter(new THREE.Vector3());
    this.grid.position.set(c.x, b.min.y - size.y * 0.002, c.z);
    this.scene.add(this.grid);
    this.dirty = true;
  }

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
        const line = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: 0x0d1117, transparent: true, opacity: 0.55 }));
        m.add(line);
        m.userData.edges = line;
      }
      if (m.userData.edges) m.userData.edges.visible = this.showEdges && m.visible;
    }
    this.dirty = true;
  }

  // Fits the box in the viewport for the current (or given) view direction.
  // Works on the projected box so the model fills the screen both vertically and horizontally.
  setView(name) {
    if (name && VIEWS[name]) this.view = name;
    const d = new THREE.Vector3(...VIEWS[this.view]).normalize();
    this.fitAlong(d);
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
    // centre on the projected box
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of corners) {
      const q = p.clone().sub(center);
      const x = q.dot(right), y = q.dot(camUp);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const target = center.clone()
      .addScaledVector(right, (minX + maxX) / 2)
      .addScaledVector(camUp, (minY + maxY) / 2);
    const tanV = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const tanH = tanV * this.camera.aspect;
    let dist = 0;
    for (const p of corners) {
      const q = p.clone().sub(target);
      const x = Math.abs(q.dot(right)), y = Math.abs(q.dot(camUp)), z = q.dot(dir);
      dist = Math.max(dist, z + x / tanH, z + y / tanV);
    }
    dist *= 1.06;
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

  screenshot() {
    this.renderer.render(this.scene, this.camera);
    return new Promise((res) => this.renderer.domElement.toBlob(res, 'image/png'));
  }

  dimensions() {
    // size in model coordinates (before the Z-up rotation)
    const b = new THREE.Box3();
    for (const m of this.meshes) if (m.visible) b.union(m.geometry.boundingBox);
    return b.isEmpty() ? null : b.getSize(new THREE.Vector3());
  }
}
