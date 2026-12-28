import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { pickPoint } from '../src/core/cad/pick.ts';

const W = 1000, H = 800;
const camera = (pos: [number, number, number], at: [number, number, number] = [0, 0, 0]) => {
  const c = new THREE.PerspectiveCamera(35, W / H, 1, 100000);
  c.up.set(0, 0, 1); c.position.set(...pos); c.lookAt(...at); c.updateMatrixWorld();
  const m = new THREE.Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse);
  const screen = (p: ArrayLike<number>, i = 0) => {
    const v = new THREE.Vector3(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]).project(c);
    return [(v.x + 1) / 2 * W, (1 - v.y) / 2 * H] as const;
  };
  return { m: m.elements, screen };
};

describe('picking in a point cloud', () => {
  // a 1 mm grid of points on the floor, seen at a slant: points nearer the camera are lower on screen
  const n = 201, floor = new Float32Array(n * n * 3);
  for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) floor.set([a - 100, b - 100, 0], (a * n + b) * 3);

  it('picks the point under the cursor, not one nearer the camera', () => {
    const c = camera([60, -90, 60]);
    for (const i of [100 * n + 100, 90 * n + 110, 115 * n + 95, 100 * n + 80]) {
      const [x, y] = c.screen(floor, i);
      expect(pickPoint(floor, c.m, W, H, x, y)).toBe(i);
    }
  });

  it('takes the nearest point on screen when the cursor is between points', () => {
    const c = camera([0, -100, 0]);
    const P = new Float32Array([0, 0, 0, 3, -20, 0]); // the second is nearer the camera
    const [x, y] = c.screen(P, 0);
    expect(pickPoint(P, c.m, W, H, x + 4, y)).toBe(0);
  });

  it('takes the front one of points on top of each other', () => {
    const c = camera([0, -100, 0]);
    const P = new Float32Array([0, 50, 0, 0, 0, 0, 0, 80, 0]);
    expect(pickPoint(P, c.m, W, H, W / 2, H / 2)).toBe(1);
    expect(pickPoint(P, c.m, W, H, W / 2 + 5, H / 2)).toBe(1); // also when snapping from beside them
  });

  it('finds nothing away from points or behind the camera', () => {
    const c = camera([0, -100, 0]);
    expect(pickPoint(new Float32Array([0, 0, 0]), c.m, W, H, W / 2 + 13, H / 2)).toBe(-1);
    expect(pickPoint(new Float32Array([0, -200, 0]), c.m, W, H, W / 2, H / 2)).toBe(-1);
    expect(pickPoint(new Float32Array(0), c.m, W, H, W / 2, H / 2)).toBe(-1);
  });
});
