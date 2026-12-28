/**
 * The CAD Viewer's 3D scene on top of the shared Viewport: the model, its sharp edges, the
 * size box, measurements, and snapping the cursor to vertices, round-edge centres, edges and
 * faces. Labels are HTML elements in an overlay, placed on every render.
 */
import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MeshBVH } from 'three-mesh-bvh';
import { Viewport } from '../viewport.ts';
import { closestOnSegment, cylinderOf, flatRegion, type Circle, type FaceRegion, type V3 } from '../../core/cad/measure.ts';
import { faceCentre, faceCorners, faceDims, measureFace, type FaceDim, type FaceShape } from '../../core/cad/face.ts';
import { triNormal } from '../../core/cad/mesh.ts';
import { pickPoint } from '../../core/cad/pick.ts';

export type SnapKind = 'vertex' | 'centre' | 'midpoint' | 'edge' | 'face' | 'point' | 'free';
export interface Snap { kind: SnapKind; point: V3; tri: number; normal: V3 | null; circle?: Circle }

export interface MeshData {
  positions: Float32Array; indices: Uint32Array;
  edges: Uint32Array; circles: Circle[]; neighbours: Int32Array;
  /** CAD files: B-rep face per triangle */
  faces: Int32Array | null;
}

/** One measurement's drawing: lines, dots, maybe a ring or a face highlight, and a label. */
export interface Drawing {
  id: string;
  lines: V3[];              // pairs
  dots: V3[];
  ring?: Circle;
  tris?: number[];
  label: string;
  at: V3;
  selected?: boolean;
}

const ACCENT = 0x96db02, MODEL = 0xff8a1f;
/** side of a point cloud's points, in px */
const POINT_SIZE = 2;

export class CadScene {
  readonly vp: Viewport;
  private overlay: HTMLElement;
  private data: MeshData | null = null;
  private model = new THREE.Group();
  private bvh: MeshBVH | null = null;
  private pickMesh: THREE.Mesh | null = null;
  private edgeLines: THREE.LineSegments | null = null;
  private featureSet = new Set<number>();
  private boxGroup = new THREE.Group();
  private boxLabels: HTMLElement[] = [];
  private boxEnds: [THREE.Vector3, THREE.Vector3][] = [];
  private measGroup = new THREE.Group();
  private hoverGroup = new THREE.Group();
  private faceGroup = new THREE.Group();
  private labels = new Map<string, HTMLElement>();
  private drawings: Drawing[] = [];
  private hoverLabel: HTMLElement;
  private hoverAt: THREE.Vector3 | null = null;
  private axes: SVGSVGElement | null = null;
  onLabelClick?: (id: string) => void;
  /** after the camera moved: whoever draws over the view puts it back in place */
  onPlace?: () => void;

  constructor(host: HTMLElement, overlay: HTMLElement) {
    this.vp = new Viewport(host);
    this.overlay = overlay;
    this.vp.content.add(this.model);
    // measurements and hover marks aren't part of the model: fit() and double-click ignore them
    this.vp.scene.add(this.boxGroup, this.measGroup, this.hoverGroup, this.faceGroup);
    this.hoverLabel = document.createElement('div');
    this.hoverLabel.className = 'snap-tip';
    this.hoverLabel.hidden = true;
    overlay.appendChild(this.hoverLabel);
    this.vp.onBeforeRender = () => { this.placeLabels(); this.onPlace?.(); };
  }

  setAxes(svg: SVGSVGElement | null) { this.axes = svg; this.vp.render(); }

  // ---------- model ----------
  setModel(d: MeshData) {
    this.clearModel();
    this.data = d;
    this.visMask = null; this.visibleVerts = null;
    const P = d.positions, I = d.indices;
    if (I.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(P, 3));
      g.setIndex(new THREE.BufferAttribute(I, 1));
      this.bvh = new MeshBVH(g, { indirect: true });
      this.pickMesh = new THREE.Mesh(g);
      const shown = toCreasedNormals(g, (25 * Math.PI) / 180);
      const mat = new THREE.MeshStandardMaterial({ color: MODEL, roughness: 0.55, metalness: 0.05, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
      this.model.add(new THREE.Mesh(shown, mat));
      const eg = new THREE.BufferGeometry();
      eg.setAttribute('position', new THREE.BufferAttribute(P, 3));
      eg.setIndex(new THREE.BufferAttribute(d.edges, 1));
      this.edgeLines = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: 0x3b1a03 }));
      this.model.add(this.edgeLines);
      for (let i = 0; i < d.edges.length; i += 2) this.featureSet.add(key(d.edges[i], d.edges[i + 1]));
    } else {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(P, 3));
      this.model.add(new THREE.Points(g, new THREE.PointsMaterial({ color: MODEL, size: POINT_SIZE, sizeAttenuation: false })));
    }
    const box = this.vp.bounds();
    const size = box.getSize(new THREE.Vector3());
    const max = Math.max(size.x, size.y, size.z, 1e-3);
    const step = 10 ** Math.round(Math.log10(max / 12));
    const c = box.getCenter(new THREE.Vector3());
    this.vp.setGrid(Math.max(size.x, size.y) * 0.75 + step * 2, Math.round(c.x / step) * step, Math.round(c.y / step) * step, step, box.min.z);
    this.vp.fit('iso');
  }

  private clearModel() {
    for (const o of [...this.model.children]) {
      this.model.remove(o);
      (o as THREE.Mesh).geometry?.dispose();
      ((o as THREE.Mesh).material as THREE.Material)?.dispose();
    }
    this.pickMesh?.geometry.dispose();
    this.pickMesh = null; this.bvh = null; this.edgeLines = null; this.featureSet.clear();
  }

  setEdges(on: boolean) { if (this.edgeLines) { this.edgeLines.visible = on; this.vp.render(); } }

  // ---------- size box ----------
  setSizeBox(on: boolean, texts: [string, string, string]) {
    disposeGroup(this.boxGroup);
    for (const l of this.boxLabels) l.remove();
    this.boxLabels = []; this.boxEnds = [];
    if (!on) { this.vp.render(); return; }
    const b = this.vp.bounds();
    if (b.isEmpty()) return;
    const { min: a, max: z } = b;
    const c = [
      [a.x, a.y, a.z], [z.x, a.y, a.z], [z.x, z.y, a.z], [a.x, z.y, a.z],
      [a.x, a.y, z.z], [z.x, a.y, z.z], [z.x, z.y, z.z], [a.x, z.y, z.z],
    ];
    const pairs = [0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4, 0, 4, 1, 5, 2, 6, 3, 7];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pairs.flatMap((i) => c[i]), 3));
    const ls = new THREE.LineSegments(g, new THREE.LineDashedMaterial({ color: 0x8f99a5, dashSize: 1, gapSize: 1, transparent: true, opacity: 0.85 }));
    const d = b.getSize(new THREE.Vector3()).length() / 120;
    (ls.material as THREE.LineDashedMaterial).dashSize = d; (ls.material as THREE.LineDashedMaterial).gapSize = d;
    ls.computeLineDistances();
    this.boxGroup.add(ls);
    // X along the front bottom edge, Y along the right bottom edge, Z up the front right edge
    this.boxEnds = [
      [new THREE.Vector3(a.x, a.y, a.z), new THREE.Vector3(z.x, a.y, a.z)],
      [new THREE.Vector3(z.x, a.y, a.z), new THREE.Vector3(z.x, z.y, a.z)],
      [new THREE.Vector3(z.x, a.y, a.z), new THREE.Vector3(z.x, a.y, z.z)],
    ];
    ['x', 'y', 'z'].forEach((ax, i) => {
      const el = document.createElement('div');
      el.className = `box-label ${ax}`;
      el.innerHTML = `<b>${ax.toUpperCase()}</b> `;
      el.append(texts[i]);
      this.overlay.appendChild(el);
      this.boxLabels.push(el);
    });
    this.vp.render();
  }

  // ---------- measurements ----------
  setDrawings(list: Drawing[]) {
    this.drawings = list;
    disposeGroup(this.measGroup);
    const seen = new Set<string>();
    for (const d of list) {
      seen.add(d.id);
      this.measGroup.add(drawingObject(d, this.data, this.dotSize()));
      let el = this.labels.get(d.id);
      if (!el) {
        el = document.createElement('button');
        el.className = 'meas-label';
        (el as HTMLButtonElement).type = 'button';
        const id = d.id;
        el.addEventListener('click', () => this.onLabelClick?.(id));
        this.overlay.appendChild(el);
        this.labels.set(d.id, el);
      }
      el.textContent = d.label;
      el.classList.toggle('sel', !!d.selected);
    }
    for (const [id, el] of this.labels) if (!seen.has(id)) { el.remove(); this.labels.delete(id); }
    this.vp.render();
  }

  /** In-progress picks and the snap marker under the cursor. */
  setHover(snap: Snap | null, pending: V3[], ringHint: Circle | null, tip: string) {
    disposeGroup(this.hoverGroup);
    const s = this.dotSize();
    if (snap) {
      this.hoverGroup.add(dots([snap.point], snap.kind === 'face' || snap.kind === 'free' ? 0xc9f27a : ACCENT, s * 1.3));
      if (pending.length) { this.hoverGroup.add(lineObj([pending[pending.length - 1], snap.point], true)); this.hoverGroup.add(dots(pending, ACCENT, s)); }
    } else if (pending.length) this.hoverGroup.add(dots(pending, ACCENT, s));
    if (ringHint) this.hoverGroup.add(ringObj(ringHint, 0xffffff));
    this.hoverAt = snap ? new THREE.Vector3(...snap.point) : null;
    this.hoverLabel.hidden = !snap || !tip;
    this.hoverLabel.textContent = tip;
    this.vp.render();
  }

  highlightFace(tris: number[] | null) {
    const old = this.hoverGroup.getObjectByName('face');
    if (old) { this.hoverGroup.remove(old); (old as THREE.Mesh).geometry.dispose(); }
    if (tris && this.data) { const m = facesObj(this.data, tris, 0.28); m.name = 'face'; this.hoverGroup.add(m); }
    this.vp.render();
  }

  /** The face being looked at with the Face or Ground tool. The size box's labels make way for its own. */
  tintFace(tris: number[] | null, quiet = false) {
    disposeGroup(this.faceGroup);
    if (tris && this.data) this.faceGroup.add(facesObj(this.data, tris, 0.62));
    this.overlay.classList.toggle('quiet', !!tris && !quiet);
    this.vp.render();
  }

  private dotSize() { return 9; }

  // ---------- picking ----------
  /** What the cursor is on, snapped. `free` skips snapping (Alt held). */
  pick(clientX: number, clientY: number, free = false): Snap | null {
    const el = this.vp.renderer.domElement;
    const r = el.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.vp.camera);
    const d = this.data;
    if (!d) return null;
    const toScreen = (p: V3) => {
      const v = new THREE.Vector3(...p).project(this.vp.camera);
      return [(v.x + 1) / 2 * r.width, (1 - v.y) / 2 * r.height, v.z] as const;
    };
    const mx = clientX - r.left, my = clientY - r.top;
    const px = (p: V3) => { const [x, y] = toScreen(p); return Math.hypot(x - mx, y - my); };
    const R = 12;

    if (!d.indices.length) {
      // point cloud: chosen on screen. A raycast returns the hit nearest the camera, not the cursor.
      const cam = this.vp.camera;
      const m = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      const i = pickPoint(d.positions, m.elements, r.width, r.height, mx, my, R, POINT_SIZE / 2);
      if (i < 0) return null;
      return { kind: 'point', point: [d.positions[i * 3], d.positions[i * 3 + 1], d.positions[i * 3 + 2]], tri: -1, normal: null };
    }
    const vis = this.visMask;
    const hit = vis
      ? this.bvh!.raycast(ray.ray, THREE.DoubleSide).filter((h) => h.faceIndex != null && vis[h.faceIndex]).sort((a, b) => a.distance - b.distance)[0] ?? null
      : this.bvh!.raycastFirst(ray.ray, THREE.DoubleSide);
    const P = d.positions, I = d.indices;
    const vtx = (i: number): V3 => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
    const camDist = (p: V3) => this.vp.camera.position.distanceTo(new THREE.Vector3(...p));
    const visible = (p: V3) => !hit || camDist(p) <= hit.distance * 1.002 + 1e-6 || px(p) < 3;

    if (!free) {
      // circle centres (holes have no surface at their centre, so this comes before the hit test)
      let best: Snap | null = null, bestD = R;
      for (const c of d.circles) {
        if (this.visibleVerts && c.v !== undefined && !this.visibleVerts[c.v]) continue;
        const dd = px(c.center);
        if (dd < bestD && toScreen(c.center)[2] < 1 && (!hit || camDist(c.center) <= hit.distance + c.radius * 2.2)) { bestD = dd; best = { kind: 'centre', point: c.center, tri: -1, normal: c.normal, circle: c }; }
      }
      if (hit && hit.faceIndex != null) {
        const t = hit.faceIndex;
        const tris = [t, d.neighbours[t * 3], d.neighbours[t * 3 + 1], d.neighbours[t * 3 + 2]].filter((x) => x >= 0);
        // corners: whichever of a corner and a centre is nearer the cursor
        for (const tt of tris) for (let k = 0; k < 3; k++) {
          const p = vtx(I[tt * 3 + k]);
          const dd = px(p);
          if (dd < bestD && visible(p)) {
            bestD = dd;
            // a facet corner on a round edge isn't a real corner: it's a point on that edge
            const circle = d.circles.find((c) => onRing(c, p));
            best = circle ? { kind: 'edge', point: p, tri: tt, normal: null, circle } : { kind: 'vertex', point: p, tri: tt, normal: null };
          }
        }
        if (!best) {
          // sharp edges of the triangle under the cursor and its neighbours; the middle of an edge first
          const hp: V3 = [hit.point.x, hit.point.y, hit.point.z];
          let eD = R;
          for (const tt of tris) for (let k = 0; k < 3; k++) {
            const u = I[tt * 3 + k], v = I[tt * 3 + ((k + 1) % 3)];
            if (!this.featureSet.has(key(u, v))) continue;
            const a = vtx(u), b = vtx(v);
            const circle = d.circles.find((c) => onRing(c, a) && onRing(c, b));
            const mid: V3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
            const dm = px(mid);
            if (!circle && dm < 8) { if (best?.kind !== 'midpoint' || dm < eD) { eD = dm; best = { kind: 'midpoint', point: mid, tri: tt, normal: null }; } continue; }
            const on = closestOnSegment(hp, a, b).point;
            const de = px(on);
            if (de < eD && best?.kind !== 'midpoint') { eD = de; best = { kind: 'edge', point: on, tri: tt, normal: null, circle }; }
          }
        }
      }
      if (best) return best;
    }
    if (!hit || hit.faceIndex == null) return null;
    const n = triNormal(P, I, hit.faceIndex) as V3;
    return { kind: free ? 'free' : 'face', point: [hit.point.x, hit.point.y, hit.point.z], tri: hit.faceIndex, normal: n };
  }

  /** The face under a triangle: a flat region of a mesh, or the whole B-rep face of a CAD file. */
  flatFace(tri: number): FaceRegion {
    const d = this.data!;
    return flatRegion(d.positions, d.indices, d.neighbours, tri, 1, d.faces);
  }

  /** What the face under a triangle is and its sizes, as seen from the camera. */
  measureFace(tri: number): { shape: FaceShape; tris: number[] } {
    return measureFace(this.data!, tri, this.vp.camera.position.toArray() as V3);
  }

  screen() { const el = this.vp.renderer.domElement; return { w: el.clientWidth, h: el.clientHeight }; }

  toScreen(p: V3): [number, number] {
    const { w, h } = this.screen();
    const v = new THREE.Vector3(...p).project(this.vp.camera);
    return [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h];
  }

  faceCorners(s: FaceShape) { return faceCorners(s); }

  /** A face's dimensions placed for the camera now: on the near side, clear of the part, in view. */
  faceDims(s: FaceShape): FaceDim[] {
    const cam = this.vp.camera, { w, h } = this.screen();
    cam.updateMatrixWorld();
    const eye = cam.position.toArray() as V3;
    const depth = Math.max(-new THREE.Vector3(...faceCentre(s)).applyMatrix4(cam.matrixWorldInverse).z, cam.near);
    const mmPerPx = (2 * depth * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2))) / Math.max(h, 1);
    const [cx, cy] = this.toScreen(this.vp.bounds().getCenter(new THREE.Vector3()).toArray() as V3);
    return faceDims(s, eye, 26 * mmPerPx, (p) => {
      const [x, y] = this.toScreen(p);
      const out = x < 30 || x > w - 30 || y < 80 || y > h - 30;
      return Math.hypot(x - cx, y - cy) - cam.position.distanceTo(new THREE.Vector3(...p)) / mmPerPx - (out ? 1e4 : 0);
    });
  }

  /** The cylinder a curved B-rep face lies on, as one of its round edges. */
  cylinder(r: FaceRegion, near?: V3): Circle | null {
    const d = this.data!;
    return r.planar ? null : cylinderOf(d.positions, d.indices, r.tris, d.circles, near);
  }

  /** Shows only the given triangles (parts hidden in the parts list are left out of view and picking). */
  setVisibleTris(mask: Uint8Array | null) {
    const d = this.data;
    if (!d || !d.indices.length) return;
    let I = d.indices;
    if (mask) {
      const keep: number[] = [];
      for (let t = 0; t < I.length / 3; t++) if (mask[t]) keep.push(I[t * 3], I[t * 3 + 1], I[t * 3 + 2]);
      I = new Uint32Array(keep);
    }
    const shown = this.model.children[0] as THREE.Mesh;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(d.positions, 3));
    g.setIndex(new THREE.BufferAttribute(I, 1));
    shown.geometry.dispose();
    shown.geometry = I.length ? toCreasedNormals(g, (25 * Math.PI) / 180) : g;
    // picking keeps the original triangle numbers: hidden ones are skipped by the test below
    this.visMask = mask;
    const vis = new Uint8Array(d.positions.length / 3);
    for (let i = 0; i < I.length; i++) vis[I[i]] = 1;
    this.visibleVerts = mask ? vis : null;
    if (this.edgeLines) {
      const e: number[] = [];
      for (let i = 0; i < d.edges.length; i += 2) if (vis[d.edges[i]] && vis[d.edges[i + 1]]) e.push(d.edges[i], d.edges[i + 1]);
      this.edgeLines.geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(e), 1));
    }
    this.vp.render();
  }
  /** 1 per triangle that is shown; null = all */
  private visMask: Uint8Array | null = null;
  private visibleVerts: Uint8Array | null = null;

  // ---------- labels ----------
  private placeLabels() {
    const cam = this.vp.camera;
    const el = this.vp.renderer.domElement;
    const w = el.clientWidth, h = el.clientHeight;
    const place = (node: HTMLElement, p: THREE.Vector3, dx = 0, dy = 0) => {
      const v = p.clone().project(cam);
      const off = v.z > 1 || v.z < -1;
      node.style.display = off ? 'none' : '';
      node.style.transform = `translate(${((v.x + 1) / 2) * w + dx}px, ${((1 - v.y) / 2) * h + dy}px) translate(-50%, -50%)`;
    };
    this.boxEnds.forEach(([a, b], i) => {
      const lab = this.boxLabels[i];
      if (!lab) return;
      const mid = a.clone().add(b).multiplyScalar(0.5);
      // push the X and Y labels out from the box, Z to the right of its edge
      const c = this.vp.bounds().getCenter(new THREE.Vector3());
      const sm = mid.clone().project(cam), sc = c.clone().project(cam);
      const dir = new THREE.Vector2(sm.x - sc.x, -(sm.y - sc.y)).normalize();
      if (i < 2) { place(lab, mid, dir.x * 30, dir.y * 22); return; }
      // Z: beside the vertical edge furthest left on screen, clear of the X and Y labels
      const bb = this.vp.bounds();
      let best: THREE.Vector3 | null = null, bx = Infinity;
      for (const x of [bb.min.x, bb.max.x]) for (const y of [bb.min.y, bb.max.y]) {
        const m = new THREE.Vector3(x, y, (bb.min.z + bb.max.z) / 2);
        const sx = m.clone().project(cam).x;
        if (sx < bx) { bx = sx; best = m; }
      }
      place(lab, best!, -(lab.offsetWidth / 2 + 14), 0);
    });
    for (const d of this.drawings) {
      const lab = this.labels.get(d.id);
      if (lab) place(lab, new THREE.Vector3(...d.at), 0, -18);
    }
    if (this.hoverAt && !this.hoverLabel.hidden) place(this.hoverLabel, this.hoverAt, 0, -28);
    if (this.axes) {
      // little XYZ gizmo: world axes as the camera sees them
      const m = cam.matrixWorldInverse;
      const lines = this.axes.querySelectorAll('line');
      const texts = this.axes.querySelectorAll('text');
      [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)].forEach((ax, i) => {
        const v = ax.transformDirection(m);
        const x = v.x * 22, y = -v.y * 22;
        lines[i]?.setAttribute('x2', x.toFixed(1)); lines[i]?.setAttribute('y2', y.toFixed(1));
        texts[i]?.setAttribute('x', (x * 1.3 - 4).toFixed(1)); texts[i]?.setAttribute('y', (y * 1.3 + 4).toFixed(1));
      });
    }
  }

  dispose() {
    for (const l of this.labels.values()) l.remove();
    for (const l of this.boxLabels) l.remove();
    this.hoverLabel.remove();
    this.pickMesh?.geometry.dispose();
    this.vp.dispose();
  }
}

const key = (u: number, v: number) => (u < v ? u * 4294967296 + v : v * 4294967296 + u);

function onRing(c: Circle, p: V3) {
  const d: V3 = [p[0] - c.center[0], p[1] - c.center[1], p[2] - c.center[2]];
  const ax = d[0] * c.normal[0] + d[1] * c.normal[1] + d[2] * c.normal[2];
  const tol = Math.max(c.radius * 0.006, 1e-4);
  return Math.abs(ax) < tol && Math.abs(Math.hypot(d[0], d[1], d[2]) - c.radius) < tol;
}

function disposeGroup(g: THREE.Group) {
  for (const o of [...g.children]) {
    g.remove(o);
    o.traverse((x) => {
      (x as THREE.Mesh).geometry?.dispose();
      const m = (x as THREE.Mesh).material as THREE.Material | undefined;
      m?.dispose();
    });
  }
}

function lineObj(pts: V3[], dashed = false): THREE.LineSegments {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts.flat(), 3));
  const mat = dashed
    ? new THREE.LineDashedMaterial({ color: ACCENT, dashSize: 2, gapSize: 1.5, depthTest: false, transparent: true })
    : new THREE.LineBasicMaterial({ color: ACCENT, depthTest: false, transparent: true });
  const l = new THREE.LineSegments(g, mat);
  if (dashed) {
    const a = new THREE.Vector3(...pts[0]), b = new THREE.Vector3(...pts[1]);
    const s = Math.max(a.distanceTo(b) / 40, 1e-6);
    (mat as THREE.LineDashedMaterial).dashSize = s; (mat as THREE.LineDashedMaterial).gapSize = s * 0.7;
    l.computeLineDistances();
  }
  l.renderOrder = 10;
  return l;
}

function dots(pts: V3[], color: number, size: number): THREE.Points {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts.flat(), 3));
  const p = new THREE.Points(g, new THREE.PointsMaterial({ color, size, sizeAttenuation: false, depthTest: false, transparent: true }));
  p.renderOrder = 11;
  return p;
}

function ringObj(c: Circle, color = ACCENT): THREE.LineLoop {
  const n = new THREE.Vector3(...c.normal).normalize();
  const u = new THREE.Vector3().crossVectors(n, Math.abs(n.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0)).normalize();
  const v = new THREE.Vector3().crossVectors(n, u);
  const pts: number[] = [];
  for (let i = 0; i < 96; i++) {
    const a = (i / 96) * Math.PI * 2;
    pts.push(c.center[0] + c.radius * (Math.cos(a) * u.x + Math.sin(a) * v.x), c.center[1] + c.radius * (Math.cos(a) * u.y + Math.sin(a) * v.y), c.center[2] + c.radius * (Math.cos(a) * u.z + Math.sin(a) * v.z));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const l = new THREE.LineLoop(g, new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true }));
  l.renderOrder = 10;
  return l;
}

function facesObj(d: MeshData, tris: number[], opacity: number): THREE.Mesh {
  const pos = new Float32Array(tris.length * 9);
  tris.forEach((t, i) => { for (let k = 0; k < 3; k++) { const v = d.indices[t * 3 + k]; pos.set(d.positions.subarray(v * 3, v * 3 + 3), i * 9 + k * 3); } });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  m.renderOrder = 5;
  return m;
}

function drawingObject(d: Drawing, data: MeshData | null, dot: number): THREE.Group {
  const g = new THREE.Group();
  if (d.tris && data) g.add(facesObj(data, d.tris, d.selected ? 0.5 : 0.35));
  if (d.lines.length) g.add(lineObj(d.lines));
  if (d.ring) g.add(ringObj(d.ring));
  if (d.dots.length) g.add(dots(d.dots, ACCENT, dot));
  return g;
}
