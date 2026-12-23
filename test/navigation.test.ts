import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { navAction, orbitAbout } from '../src/web/navigation.ts';

const mods = (s = '') => ({ shiftKey: s.includes('S'), ctrlKey: s.includes('C'), metaKey: s.includes('M') });

describe('mouse buttons', () => {
  it('follows the Fusion preset on the middle button', () => {
    expect(navAction(1, mods())).toBe('pan');
    expect(navAction(1, mods('S'))).toBe('orbit');
    expect(navAction(1, mods('CS'))).toBe('zoom');
    expect(navAction(1, mods('MS'))).toBe('zoom');
  });
  it('keeps left-drag orbit, Shift+left and right-drag pan', () => {
    expect(navAction(0, mods())).toBe('orbit');
    expect(navAction(0, mods('S'))).toBe('pan');
    expect(navAction(2, mods())).toBe('pan');
    expect(navAction(3, mods())).toBeNull();
  });
});

describe('orbit around a pivot', () => {
  const camera = (p: THREE.Vector3, t: THREE.Vector3) => {
    const c = new THREE.PerspectiveCamera(35, 1.5, 0.1, 10000);
    c.up.set(0, 0, 1); c.position.copy(p); c.lookAt(t); c.updateMatrixWorld();
    return c;
  };
  it('keeps an off-centre pivot where it is on screen', () => {
    const p = new THREE.Vector3(120, -160, 120), t = new THREE.Vector3(5, 5, 5), pivot = new THREE.Vector3(30, -10, 12);
    const before = pivot.clone().project(camera(p, t)), dist = p.distanceTo(t);
    orbitAbout(p, t, pivot, 0.7, -0.3);
    const after = pivot.clone().project(camera(p, t));
    expect(after.distanceTo(before)).toBeLessThan(1e-9);
    expect(p.distanceTo(t)).toBeCloseTo(dist, 9);
  });
  it('stops at straight down and straight up, upright', () => {
    for (const [tilt, z] of [[-9, 1], [9, -1]]) {
      const p = new THREE.Vector3(0, -100, 0), t = new THREE.Vector3();
      orbitAbout(p, t, new THREE.Vector3(), 0, tilt);
      expect(p.z).toBeCloseTo(100 * z, 5);
      expect(p.y).toBeLessThan(0); // did not go over the top
    }
  });
});
