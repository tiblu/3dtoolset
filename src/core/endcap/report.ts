/** The numbers the end cap page shows, as one plain object: used by the UI cards and `--json`. */
import { MATERIALS } from './materials.ts';
import type { Resolved } from './settings.ts';
import { toCommand, toQuery, TOOL_SLUG } from './settings.ts';
import { APP_URL } from '../tools.ts';

const r3 = (v: number) => Math.round(v * 1000) / 1000;

export interface StrainLine { material: string; key: string; limitPercent: number; ok: boolean; selected: boolean }

export function strainLines(r: Resolved): StrainLine[] {
  return MATERIALS.map((m) => ({
    material: m.name, key: m.key, limitPercent: r3(m.strainLimit * 100),
    ok: r.strain <= m.strainLimit + 1e-9, selected: m.key === r.material.key,
  }));
}

export function advice(r: Resolved, volumeMm3: number | null): string[] {
  const out = [
    r.material.advice,
    `${r.perimeters} perimeters (${r.perimeters} × 0.45 mm covers the ${r.p.plug_wall} mm fingers), so the fingers are solid`,
    'Head down on the bed, fingers up. No supports: the bumps are 45° on the underside',
  ];
  if (volumeMm3 !== null) {
    const cm3 = volumeMm3 / 1000;
    out.push(`${cm3.toFixed(1)} cm³ · about ${Math.round(cm3 * r.material.density)} g of ${r.material.name}`);
  }
  return out;
}

export function appLink(r: Resolved | { settings: Resolved['settings'] }, base = APP_URL): string {
  return `${base}#/${TOOL_SLUG}?${toQuery(r.settings)}`;
}

export function endCapReport(r: Resolved, volumeMm3: number | null, formats: string[] = ['stl']) {
  const p = r.p;
  return {
    tool: TOOL_SLUG,
    ok: true,
    input: {
      size: r.settings.size, tube: { x: r.tube[0], y: r.tube[1], wall: r.tube[2] },
      tolerance: { outside: r.settings.odTol, inside: r.settings.idTol },
      material: r.material.key, fit: r.settings.fit, overrides: r.settings.overrides,
    },
    grip: r.grip,
    fitUsed: r.fit,
    stiffNotAllowed: r.stiffBlocked ? `Stiff bends the fingers ${(r.gripStrain.stiff! * 100).toFixed(2)} %, over the ${(r.material.strainLimit * 100).toFixed(1)} % limit for ${r.material.name}: using Standard` : undefined,
    cap: {
      overall: { x: r3(p.head_x), y: r3(p.head_y), z: r3(p.head_t + p.plug_len) },
      head: { x: r3(p.head_x), y: r3(p.head_y), thickness: p.head_t, cornerRadius: p.head_corner_r, chamfer: p.head_chamfer },
      plug: { x: r3(p.plug_x), y: r3(p.plug_y), length: p.plug_len, wall: p.plug_wall, cornerRadius: p.plug_corner_r },
      acrossBumps: { x: r3(p.bump_span_x), y: r3(p.bump_span_y) },
      bump: { height: r3(p.bump_prot), lead: p.bump_lead, land: p.bump_land },
      fingers: {
        wallsAlongX: { perSide: p.fingers_x.n, width: p.fingers_x.fw, centreGap: p.fingers_x.gap },
        wallsAlongY: { perSide: p.fingers_y.n, width: p.fingers_y.fw, centreGap: p.fingers_y.gap },
        slot: p.slot_w,
      },
    },
    fit: {
      bore: { x: [r3(p.tube_ID_min_x), r3(p.tube_ID_max_x)], y: [r3(p.tube_ID_min_y), r3(p.tube_ID_max_y)] },
      coversOutsideUpTo: { x: r3(p.tube_OD_max_x), y: r3(p.tube_OD_max_y) },
      deflection: { largestBore: r3(p.defl_at_ID_max), smallestBore: r3(p.defl_at_ID_min) },
    },
    strain: {
      percent: r3(r.strain * 100),
      limitPercent: r3(r.material.strainLimit * 100),
      ok: r.strainOk,
      materials: strainLines(r).map(({ key, limitPercent, ok }) => ({ key, limitPercent, ok })),
      note: 'Limits are for long-term bending across layer lines. Only PETG comes from the reference design; PLA, ABS and ASA are estimates.',
    },
    printing: {
      material: r.material.key, perimeters: r.perimeters,
      volumeMm3: volumeMm3 === null ? null : r3(volumeMm3),
      weightGrams: volumeMm3 === null ? null : r3((volumeMm3 / 1000) * r.material.density),
      advice: advice(r, volumeMm3),
    },
    warnings: r.notices.map((n) => ({ level: n.level, title: n.title, text: n.text, fixes: n.fixes.map((f) => f.label) })),
    fileName: r.fileName,
    url: appLink(r),
    command: toCommand(r.settings, formats),
  };
}
