/**
 * Mouse navigation for the 3D viewport, as in Autodesk Fusion's default "Fusion" preset:
 * middle-drag pans, Shift+middle-drag orbits, Ctrl+Shift+middle-drag zooms. Left-drag orbit
 * and right-drag pan stay for people without a middle button. No DOM here, so it can be tested.
 */
import * as THREE from 'three';

export type NavAction = 'orbit' | 'pan' | 'zoom';
export interface Mods { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }

/** What a drag with this mouse button does; null leaves the camera alone. */
export function navAction(button: number, m: Mods): NavAction | null {
  const ctrl = m.ctrlKey || m.metaKey;
  if (button === 1) return m.shiftKey ? (ctrl ? 'zoom' : 'orbit') : 'pan';
  if (button === 0) return m.shiftKey || ctrl ? 'pan' : 'orbit';
  if (button === 2) return 'pan';
  return null;
}

const UP = new THREE.Vector3(0, 0, 1);
const POLE = 1e-5; // radians short of straight up or down, where "upright" is undefined

/**
 * Constrained orbit (Z stays up) around any pivot, not only the point in the middle of the
 * screen: the pivot keeps its place on screen. Changes `position` and `target` in place.
 * `yaw` turns the camera about Z; `tilt` is added to its angle from Z, stopping at the poles.
 */
export function orbitAbout(position: THREE.Vector3, target: THREE.Vector3, pivot: THREE.Vector3, yaw: number, tilt: number) {
  const back = position.clone().sub(target).applyAxisAngle(UP, yaw);
  const polar = back.angleTo(UP);
  const right = new THREE.Vector3().crossVectors(UP, back).normalize();
  const turn = new THREE.Quaternion().setFromAxisAngle(right, THREE.MathUtils.clamp(polar + tilt, POLE, Math.PI - POLE) - polar);
  turn.multiply(new THREE.Quaternion().setFromAxisAngle(UP, yaw));
  position.sub(pivot).applyQuaternion(turn).add(pivot);
  target.sub(pivot).applyQuaternion(turn).add(pivot);
}
