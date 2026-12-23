/**
 * G-code toolpath on the GPU: one LineSegments object, visibility and colour decided in the
 * shader from per-segment attributes (layer, feature, value), so moving the layer slider or
 * the move scrubber only changes uniforms.
 */
import * as THREE from 'three';
import { FEATURES } from '../../core/gcode/features.ts';
import type { GcodeModel } from '../../core/gcode/parser.ts';

export type ColorMode = 'feature' | 'speed' | 'width' | 'layerTime' | 'tool';

export const GRADIENT = ['#2B4EFF', '#18B8E0', '#7BDB3A', '#F5D020', '#FF5A1F'];
const TOOL_COLORS = ['#FF8A1F', '#58B8E8', '#96DB02', '#E85AB8', '#F5D020', '#B455E0', '#22C1B5', '#D0D4DA'];

const vert = /* glsl */ `
attribute float aLayer;
attribute float aFeature;
attribute float aValue;
attribute float aSeg;
uniform float uLayerMin;
uniform float uLayerMax;
uniform float uMaxSeg;
uniform float uOnlyTop;
uniform float uVis[${FEATURES.length}];
uniform vec3 uPalette[${FEATURES.length}];
uniform vec3 uGrad[5];
uniform float uMode;
varying vec3 vColor;
varying float vShow;
varying float vTop;
vec3 grad(float t) {
  t = clamp(t, 0.0, 1.0) * 4.0;
  int i = int(min(floor(t), 3.0));
  float f = t - float(i);
  vec3 a = uGrad[0]; vec3 b = uGrad[1];
  if (i == 1) { a = uGrad[1]; b = uGrad[2]; }
  if (i == 2) { a = uGrad[2]; b = uGrad[3]; }
  if (i == 3) { a = uGrad[3]; b = uGrad[4]; }
  return mix(a, b, f);
}
void main() {
  int fi = int(aFeature + 0.5);
  float vis = 0.0;
  vec3 pal = vec3(1.0);
  for (int k = 0; k < ${FEATURES.length}; k++) { if (k == fi) { vis = uVis[k]; pal = uPalette[k]; } }
  float inRange = step(uLayerMin - 0.5, aLayer) * step(aLayer, uLayerMax + 0.5);
  if (uOnlyTop > 0.5) inRange *= step(uLayerMax - 0.5, aLayer);
  vShow = vis * inRange * step(aSeg, uMaxSeg + 0.5);
  vTop = step(uLayerMax - 0.5, aLayer);
  vColor = (uMode < 0.5 || fi == 0) ? pal : grad(aValue);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const frag = /* glsl */ `
varying vec3 vColor;
varying float vShow;
varying float vTop;
void main() {
  if (vShow < 0.5) discard;
  gl_FragColor = vec4(vColor * (0.62 + 0.38 * vTop), 1.0);
}`;

export class ToolpathObject {
  readonly lines: THREE.LineSegments;
  readonly material: THREE.ShaderMaterial;
  private geom: THREE.BufferGeometry;
  readonly model: GcodeModel;
  range: { min: number; max: number } = { min: 0, max: 0 };

  constructor(m: GcodeModel) {
    this.model = m;
    const n = m.feature.length;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
    const layer = new Float32Array(n * 2), feat = new Float32Array(n * 2), seg = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      layer[2 * i] = layer[2 * i + 1] = m.layer[i];
      feat[2 * i] = feat[2 * i + 1] = m.feature[i];
      seg[2 * i] = seg[2 * i + 1] = i;
    }
    g.setAttribute('aLayer', new THREE.BufferAttribute(layer, 1));
    g.setAttribute('aFeature', new THREE.BufferAttribute(feat, 1));
    g.setAttribute('aSeg', new THREE.BufferAttribute(seg, 1));
    g.setAttribute('aValue', new THREE.BufferAttribute(new Float32Array(n * 2), 1));
    this.geom = g;
    this.material = new THREE.ShaderMaterial({
      vertexShader: vert, fragmentShader: frag,
      uniforms: {
        uLayerMin: { value: 0 }, uLayerMax: { value: m.layers.length - 1 }, uMaxSeg: { value: n }, uOnlyTop: { value: 0 },
        uVis: { value: FEATURES.map((f) => (f.key === 'travel' ? 0 : 1)) },
        uPalette: { value: FEATURES.map((f) => new THREE.Color(f.color)) },
        uGrad: { value: GRADIENT.map((c) => new THREE.Color(c)) },
        uMode: { value: 0 },
      },
    });
    this.lines = new THREE.LineSegments(g, this.material);
    this.lines.frustumCulled = false;
  }

  setColorMode(mode: ColorMode): { min: number; max: number; unit: string } | null {
    const m = this.model, n = m.feature.length;
    const attr = this.geom.getAttribute('aValue') as THREE.BufferAttribute;
    const a = attr.array as Float32Array;
    this.material.uniforms.uMode.value = mode === 'feature' ? 0 : 1;
    if (mode === 'feature') return null;
    let get: (i: number) => number; let unit = '';
    if (mode === 'speed') { get = (i) => m.speed[i]; unit = 'mm/s'; }
    else if (mode === 'width') { get = (i) => m.width[i]; unit = 'mm'; }
    else if (mode === 'layerTime') { get = (i) => m.layers[m.layer[i]].time; unit = 's'; }
    else { get = (i) => m.tool[i]; unit = ''; }
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < n; i++) {
      if (m.feature[i] === 0) continue;
      const v = get(i);
      if (mode === 'width' && v <= 0) continue;
      if (v < lo) lo = v; if (v > hi) hi = v;
    }
    if (!(hi > lo)) { hi = lo + 1; }
    if (mode === 'tool') {
      // tools get distinct colours from a fixed list, via the gradient stops
      const toolCols = TOOL_COLORS.map((c) => new THREE.Color(c));
      this.material.uniforms.uGrad.value = [0, 1, 2, 3, 4].map((k) => toolCols[k]);
      lo = 0; hi = 4;
    } else {
      this.material.uniforms.uGrad.value = GRADIENT.map((c) => new THREE.Color(c));
    }
    for (let i = 0; i < n; i++) a[2 * i] = a[2 * i + 1] = (get(i) - lo) / (hi - lo);
    attr.needsUpdate = true;
    return { min: lo, max: hi, unit };
  }

  setVisible(featureId: number, on: boolean) { this.material.uniforms.uVis.value[featureId] = on ? 1 : 0; }
  setLayers(min: number, max: number) { this.material.uniforms.uLayerMin.value = min; this.material.uniforms.uLayerMax.value = max; this.range = { min, max }; }
  setMaxSeg(i: number) { this.material.uniforms.uMaxSeg.value = i; }
  setOnlyTop(on: boolean) { this.material.uniforms.uOnlyTop.value = on ? 1 : 0; }

  /** whether segment i is drawn now: the same tests as the vertex shader */
  isShown(i: number): boolean {
    const u = this.material.uniforms, layer = this.model.layer[i];
    return layer >= (u.uOnlyTop.value ? u.uLayerMax.value : u.uLayerMin.value) && layer <= u.uLayerMax.value
      && i <= u.uMaxSeg.value && !!u.uVis.value[this.model.feature[i]];
  }

  dispose() { this.geom.dispose(); this.material.dispose(); }
}
