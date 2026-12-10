/** The units last chosen in any tool, kept on this device. New devices start at mm · 0.01. */
import { normalizeUnits, type Units } from '../core/units.ts';
import { pref, setPref } from './store.ts';

export const lastUnits = (): Units => normalizeUnits(pref<Partial<Units> | null>('units', null));
export const setLastUnits = (u: Units) => setPref('units', u);
