/** The Units section of the CAD Viewer's side panel, for 3D models and 2D drawings alike. */
import {
  IMPERIAL_PRECISIONS, IMPERIAL_UNITS, METRIC_PRECISIONS, METRIC_UNITS, normalizeUnits, UNIT_LABELS, UNIT_NAMES, unitsFor, type Units,
} from '../../core/units.ts';
import { Fold, useFold } from './Fold.tsx';

export type UnitsSource = 'file' | 'choice' | 'last';
export const sameUnits = (a: Units, b: Units) => a.unit === b.unit && a.precision === b.precision;

export function UnitsPanel({ units, source, fileUnits, format, standardNote, fileNote, onChoose }: {
  units: Units;
  source: UnitsSource;
  /** the file's own units, when it states them (and they're meant, not a convention) */
  fileUnits: Units | null;
  format: string;
  /** units set by the format's standard, not the author (glTF metres, SVG pixels): why the last choice is shown */
  standardNote: string | null;
  /** in place of "This X file is in …" (PDF: millimetres on paper) */
  fileNote?: string;
  onChoose: (u: Units) => void;
}) {
  const sysList = units.system === 'metric' ? METRIC_UNITS : IMPERIAL_UNITS;
  const precList = units.system === 'metric' ? METRIC_PRECISIONS : IMPERIAL_PRECISIONS;
  const pickSystem = (sys: 'metric' | 'imperial') => {
    if (sys !== units.system) onChoose(sys === 'metric' ? (fileUnits?.system === 'metric' ? fileUnits : unitsFor('mm')) : (fileUnits?.system === 'imperial' ? fileUnits : unitsFor('in')));
  };
  const { open, toggle } = useFold('units');
  return (
    <Fold title="Units" open={open} onToggle={toggle} aside={<>
      {!open && <span class="v mono">{UNIT_LABELS[units.unit]} · {units.precision}</span>}
      <span class={`cv-src ${source}`}>{source === 'file' ? 'from file' : source === 'choice' ? 'your choice' : 'last choice'}</span>
    </>}>
      <div class="seg" role="radiogroup" aria-label="Units" style="grid-template-columns: 1fr 1fr">
        {(['metric', 'imperial'] as const).map((s) => <button key={s} type="button" role="radio" aria-checked={units.system === s} onClick={() => pickSystem(s)}>{s === 'metric' ? 'Metric' : 'Imperial'}</button>)}
      </div>
      <div class="cv-chips"><span>Length</span><div class="chips">
        {sysList.map((u) => <button key={u} type="button" class="chip-btn" aria-pressed={units.unit === u}
          onClick={() => onChoose(normalizeUnits({ unit: u, precision: u === 'ft' && !units.precision.includes('/') ? '1/16' : units.precision }))}>{UNIT_LABELS[u]}</button>)}
      </div></div>
      <div class="cv-chips"><span>Precision</span><div class="chips">
        {precList.map((p) => <button key={p} type="button" class="chip-btn" aria-pressed={units.precision === p} onClick={() => onChoose({ ...units, precision: p })}>{p}</button>)}
      </div></div>
      {fileUnits && !sameUnits(units, fileUnits) ? (
        <div class="row cv-note" style="flex-wrap: nowrap; justify-content: space-between">
          <span>For this file only. Also your new default for files that don't state units, in every tool.</span>
          <button type="button" class="btn small" onClick={() => onChoose(fileUnits)}>Use file's {fileUnits.unit}</button>
        </div>
      ) : fileUnits ? (
        <div class="cv-note">{fileNote ?? `This ${format} file is in ${UNIT_NAMES[fileUnits.unit].toLowerCase()}, so it opened in ${fileUnits.unit}.`} A change here applies to this file and becomes your default for files that don't state units.</div>
      ) : (
        <div class="cv-note">{standardNote ? `${standardNote} Shown in your last choice.` : 'Shown in your last choice. A change here is kept with this file in Recent and becomes your default in every tool.'}</div>
      )}
    </Fold>
  );
}
