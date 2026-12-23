/**
 * The shared 3D viewport: Z up, millimetres, 10 mm bed grid, view keys 0 1 2 3 (iso, top,
 * front, right) and F (fit). The mouse works as in Autodesk Fusion (navigation.ts), with
 * left-drag orbit and right-drag pan kept; OrbitControls does the wheel and touch.
 * Renders on demand, not every frame.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { navAction, orbitAbout, type NavAction } from './navigation.ts';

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
  /** what orbiting turns around: the middle of the model until someone picks a point */
  private pivot = new THREE.Vector3();
  private keyHandler: (e: KeyboardEvent) => void;
  onBeforeRender?: () => void;
  /** called when fit() turns the camera to a named view (buttons or keys 0–3, F) */
  onView?: (view: ViewName) => void;
  /** lets a tool drawn as lines offer them as pivot points (meshes always are) */
  canPickLine?: (hit: THREE.Intersection) => boolean;

  constructor(host: HTMLElement) {
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.domElement.tabIndex = 0;
    this.renderer.domElement.setAttribute('aria-label', '3D view. Middle-drag to pan, Shift and middle-drag to orbit, wheel to zoom; or drag to orbit and right-drag to pan. Keys 0 1 2 3 change the view, F fits, F6 fits without turning.');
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
    this.controls.mouseButtons = { LEFT: null, MIDDLE: null, RIGHT: null }; // mouse drags are ours
    this.listenToMouse(this.renderer.domElement);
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

  /** Turns to a named view, fits, and puts the orbit pivot back in the middle. */
  fit(view: ViewName = 'iso', box = this.bounds()) {
    if (box.isEmpty()) return;
    const dirs: Record<ViewName, THREE.Vector3> = {
      iso: new THREE.Vector3(0.62, -0.9, 0.62), top: new THREE.Vector3(0, -0.0001, 1),
      front: new THREE.Vector3(0, -1, 0.0001), right: new THREE.Vector3(1, 0, 0.0001),
    };
    box.getCenter(this.pivot);
    this.frameBox(box, dirs[view]);
    this.onView?.(view);
  }

  /** Fits without turning the camera or moving the pivot, like Fusion's Fit. */
  zoomToFit() {
    const box = this.bounds();
    if (!box.isEmpty()) this.frameBox(box, this.camera.position.clone().sub(this.controls.target));
  }

  private frameBox(box: THREE.Box3, dir: THREE.Vector3) {
    const c = box.getCenter(new THREE.Vector3());
    const r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1);
    // fit the tighter of the vertical and horizontal fields of view (portrait phones)
    const half = THREE.MathUtils.degToRad(this.camera.fov / 2);
    const halfW = Math.atan(Math.tan(half) * this.camera.aspect);
    const dist = r / Math.sin(Math.min(half, halfW)) * 1.05;
    this.camera.position.copy(c).addScaledVector(dir.normalize(), dist);
    this.camera.near = dist / 100; this.camera.far = dist * 100;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(c);
    this.controls.update();
    this.render();
  }

  /** the point of the model under the mouse */
  private pick(e: MouseEvent): THREE.Vector3 | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.params.Line.threshold = 4 * this.mmPerPixel();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), this.camera);
    return ray.intersectObject(this.content, true).find((h) => (h.object as THREE.Mesh).isMesh || this.canPickLine?.(h))?.point ?? null;
  }

  private centreOn(e: MouseEvent) {
    const p = this.pick(e);
    if (p) { this.pivot.copy(p); this.controls.target.copy(p); this.controls.update(); this.render(); }
  }

  /** at the depth of the orbit target */
  private mmPerPixel() {
    return 2 * this.controls.getDistance() * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) / this.renderer.domElement.clientHeight;
  }

  private listenToMouse(el: HTMLElement) {
    const SLOP = 3; // px a click may wander
    let drag: { id: number; button: number; action: NavAction; x: number; y: number; moved: boolean } | null = null;
    let lastClick = { time: -Infinity, x: 0, y: 0 }; // of the middle button: browsers send no dblclick for it
    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') return;
      const action = navAction(e.button, e);
      drag = action && { id: e.pointerId, button: e.button, action, x: e.clientX, y: e.clientY, moved: false };
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) <= SLOP) return;
        drag.moved = true;
        this.controls.dispatchEvent({ type: 'start' });
      }
      drag.x = e.clientX; drag.y = e.clientY;
      this.navigate(drag.action, dx, dy);
    });
    el.addEventListener('pointerup', (e) => {
      const d = drag;
      if (!d || e.pointerId !== d.id) return;
      drag = null;
      if (d.moved || d.button !== 1) return;
      if (d.action === 'orbit') { const p = this.pick(e); if (p) this.pivot.copy(p); }
      if (d.action !== 'pan') return;
      const again = e.timeStamp - lastClick.time < 500 && Math.hypot(e.clientX - lastClick.x, e.clientY - lastClick.y) <= SLOP;
      lastClick = { time: again ? -Infinity : e.timeStamp, x: e.clientX, y: e.clientY };
      if (again) this.zoomToFit();
    });
    el.addEventListener('pointercancel', () => { drag = null; });
    // the browser's own middle button: autoscroll (Windows) and paste (Linux)
    el.addEventListener('mousedown', (e) => { if (e.button === 1) { e.preventDefault(); el.focus({ preventScroll: true }); } });
    el.addEventListener('mouseup', (e) => { if (e.button === 1) e.preventDefault(); });
    el.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
  }

  /** Moves the camera for a drag of dx, dy pixels, at once: Fusion has no glide. */
  private navigate(action: NavAction, dx: number, dy: number) {
    const { position } = this.camera, { target } = this.controls;
    if (action === 'zoom') { this.controls.dollyIn(Math.exp(dy * 0.005)); return; }
    if (action === 'orbit') {
      const turn = 2 * Math.PI / this.renderer.domElement.clientHeight;
      orbitAbout(position, target, this.pivot, -dx * turn, -dy * turn);
    } else {
      const k = this.mmPerPixel();
      const by = new THREE.Vector3(-dx * k, dy * k, 0).applyQuaternion(this.camera.quaternion);
      position.add(by); target.add(by);
    }
    this.controls.update();
  }

  private onKey(e: KeyboardEvent) {
    const map: Record<string, ViewName> = { '0': 'iso', '1': 'top', '2': 'front', '3': 'right' };
    if (map[e.key]) { this.fit(map[e.key]); e.preventDefault(); }
    else if (e.key === 'F6') { this.zoomToFit(); e.preventDefault(); }
    else if (e.key.toLowerCase() === 'f') { this.fit(); e.preventDefault(); }
  }

  resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    // what fitted in the narrower direction still does: turning a phone or going full screen
    // gives the model more room and never cuts it off
    const { position } = this.camera, { target } = this.controls;
    const was = Math.min(1, this.camera.aspect);
    this.camera.aspect = w / h;
    position.sub(target).multiplyScalar(was / Math.min(1, this.camera.aspect)).add(target);
    this.camera.updateProjectionMatrix();
    this.controls.update();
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
