/**
 * The shared 3D viewport: Z up, millimetres, 10 mm bed grid, orbit / pan / zoom, view keys
 * 0 1 2 3 (iso, top, front, right) and F (fit). Renders on demand, not every frame.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export type ViewName = 'iso' | 'top' | 'front' | 'right';

export class Viewport {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly content = new THREE.Group();
  private grid: THREE.Group = new THREE.Group();
  private ro: ResizeObserver;
  private frame = 0;
  private host: HTMLElement;
  private keyHandler: (e: KeyboardEvent) => void;
  onBeforeRender?: () => void;
  /** called when fit() turns the camera to a named view (buttons or keys 0–3, F) */
  onView?: (view: ViewName) => void;

  constructor(host: HTMLElement) {
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.domElement.tabIndex = 0;
    this.renderer.domElement.setAttribute('aria-label', '3D view. Drag to orbit, right-drag to pan, wheel to zoom. Keys 0 1 2 3 change the view, F fits.');
    host.appendChild(this.renderer.domElement);

    THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.1, 10000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(120, -160, 120);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.zoomToCursor = true;
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener('change', () => this.render());
    // Shift+drag pans
    this.renderer.domElement.addEventListener('pointerdown', (e) => {
      this.controls.mouseButtons.LEFT = e.shiftKey ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    }, { capture: true });
    this.renderer.domElement.addEventListener('dblclick', (e) => this.centreOn(e));

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x30343a, 1.6));
    const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(80, -120, 200); this.scene.add(key);
    const rim = new THREE.DirectionalLight(0xbfd4ff, 0.9); rim.position.set(-150, 120, 60); this.scene.add(rim);
    this.scene.add(this.grid, this.content);

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.keyHandler = (e) => this.onKey(e);
    this.renderer.domElement.addEventListener('keydown', this.keyHandler);
    this.resize();
    // scripts/make_previews.py drives the camera through this; never in a production build
    if (import.meta.env.DEV) (globalThis as { __viewport?: Viewport }).__viewport = this;
  }

  /** Bed grid: `step` mm cells (default 10) around the content, every 5th line stronger. */
  setGrid(halfSize: number, cx = 0, cy = 0, step = 10, z = 0) {
    this.grid.clear();
    const n = Math.ceil(halfSize / step) * step;
    const minor: number[] = [], major: number[] = [];
    for (let i = -n / step; i <= n / step; i++) {
      const v = i * step;
      const arr = i % 5 === 0 ? major : minor;
      arr.push(cx + v, cy - n, 0, cx + v, cy + n, 0, cx - n, cy + v, 0, cx + n, cy + v, 0);
    }
    const mk = (pts: number[], color: number, opacity: number) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false }));
    };
    this.grid.add(mk(minor, 0x3a424d, 0.45), mk(major, 0x56606c, 0.6));
    this.grid.position.z = z - 0.01 * step / 10;
    this.render();
  }

  bounds(): THREE.Box3 {
    return new THREE.Box3().setFromObject(this.content);
  }

  fit(view: ViewName = 'iso', box = this.bounds()) {
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3());
    const r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1);
    const dirs: Record<ViewName, THREE.Vector3> = {
      iso: new THREE.Vector3(0.62, -0.9, 0.62), top: new THREE.Vector3(0, -0.0001, 1),
      front: new THREE.Vector3(0, -1, 0.0001), right: new THREE.Vector3(1, 0, 0.0001),
    };
    // fit the tighter of the vertical and horizontal fields of view (portrait phones)
    const half = THREE.MathUtils.degToRad(this.camera.fov / 2);
    const halfW = Math.atan(Math.tan(half) * this.camera.aspect);
    const dist = r / Math.sin(Math.min(half, halfW)) * 1.05;
    this.camera.position.copy(c).addScaledVector(dirs[view].normalize(), dist);
    this.camera.near = dist / 100; this.camera.far = dist * 100;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(c);
    this.controls.update();
    this.render();
    this.onView?.(view);
  }

  private centreOn(e: MouseEvent) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), this.camera);
    const hit = ray.intersectObject(this.content, true).find((h) => (h.object as THREE.Mesh).isMesh);
    if (hit) { this.controls.target.copy(hit.point); this.controls.update(); this.render(); }
  }

  private onKey(e: KeyboardEvent) {
    const map: Record<string, ViewName> = { '0': 'iso', '1': 'top', '2': 'front', '3': 'right' };
    if (map[e.key]) { this.fit(map[e.key]); e.preventDefault(); }
    else if (e.key.toLowerCase() === 'f') { this.fit(); e.preventDefault(); }
  }

  resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  render() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (this.controls.update()) this.render(); // damping still moving
      this.onBeforeRender?.();
      this.renderer.render(this.scene, this.camera);
    });
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.ro.disconnect();
    this.controls.dispose();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose()); else mat?.dispose();
    });
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
