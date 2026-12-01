import { useState } from "react";
import { applyPinForm, pinFormOf, type PinForm } from "../../operations-pins";
import type { OpsGoalDirection, OpsKeyMetricRef, OpsPinWatch } from "../../operations-types";
import { ErrorLine } from "./parts";

interface Props {
  id: string;
  name: string;
  pinRef: OpsKeyMetricRef;
  others: readonly OpsKeyMetricRef[];
  busy: boolean;
  picks?: PinPicks;
  onSave: (next: OpsKeyMetricRef) => void;
  onCancel: () => void;
}

export interface PinPicks {
  sources: readonly { id: string; name: string }[];
  metrics: Readonly<Record<string, readonly string[]>>;
}

const NO_PICKS: PinPicks = { sources: [], metrics: {} };

const LIMIT_INPUTS: readonly { key: "min" | "max" | "criticalMin" | "criticalMax"; label: string }[] = [
  { key: "min", label: "Warn below" },
  { key: "max", label: "Warn above" },
  { key: "criticalMin", label: "Critical below" },
  { key: "criticalMax", label: "Critical above" },
];

export function PinEditor({ id, name, pinRef, others, busy, picks = NO_PICKS, onSave, onCancel }: Props) {
  const [form, setForm] = useState<PinForm>(() => pinFormOf(pinRef));
  const [problem, setProblem] = useState<string | null>(null);
  const patch = (change: Partial<PinForm>) => {
    setProblem(null);
    setForm((current) => ({ ...current, ...change }));
  };

  const save = () => {
    const built = applyPinForm(pinRef, form, others);
    if (typeof built === "string") {
      setProblem(built);
      return;
    }
    onSave(built);
  };

  return (
    <div className="ops__pinedit" id={id} role="group" aria-label={`Edit ${name}`}>
      <fieldset className="ops__pinfield">
        <legend>Goal</legend>
        <div className="ops__pingrid">
          <label className="field">
            <span>Value</span>
            <input className="in" inputMode="decimal" value={form.goalValue} placeholder="No goal" onChange={(event) => patch({ goalValue: event.target.value })} />
          </label>
          <label className="field">
            <span>Direction</span>
            <select className="select" value={form.goalDirection} onChange={(event) => patch({ goalDirection: event.target.value as OpsGoalDirection })}>
              <option value="at-least">At least</option>
              <option value="at-most">At most</option>
            </select>
          </label>
          <label className="field ops__pinwide">
            <span>By (optional)</span>
            <input className="in" type="date" value={form.goalBy} onChange={(event) => patch({ goalBy: event.target.value })} />
          </label>
        </div>
      </fieldset>
      <fieldset className="ops__pinfield">
        <legend>Limits</legend>
        <div className="ops__pingrid">
          {LIMIT_INPUTS.map((input) => (
            <label key={input.key} className="field">
              <span>{input.label}</span>
              <input className="in" inputMode="decimal" value={form[input.key]} placeholder="No limit" onChange={(event) => patch({ [input.key]: event.target.value })} />
            </label>
          ))}
        </div>
        <small className="hint">A warning shows when the number is outside warn below and warn above. Critical is the same with the critical values.</small>
      </fieldset>
      <details className="ops__pinmore" open={form.watchPct !== "" || form.compareSource !== ""}>
        <summary>More rules</summary>
        <fieldset className="ops__pinfield">
          <legend>Watch the change</legend>
          <div className="ops__pingrid">
            <label className="field">
              <span>Change of at least (%)</span>
              <input className="in" inputMode="decimal" value={form.watchPct} placeholder="No watch" onChange={(event) => patch({ watchPct: event.target.value })} />
            </label>
            <label className="field">
              <span>Watch direction</span>
              <select className="select" value={form.watchDirection} onChange={(event) => patch({ watchDirection: event.target.value as OpsPinWatch["direction"] })}>
                <option value="down">Drop</option>
                <option value="up">Rise</option>
                <option value="any">Either way</option>
              </select>
            </label>
            <label className="field ops__pinwide">
              <span>Only when the previous value is at least (optional)</span>
              <input className="in" inputMode="decimal" value={form.watchMinBase} onChange={(event) => patch({ watchMinBase: event.target.value })} />
            </label>
          </div>
          <small className="hint">Warns when the latest complete period differs from the one before by that percent.</small>
        </fieldset>
        <fieldset className="ops__pinfield">
          <legend>Compare with another number</legend>
          <div className="ops__pingrid">
            <label className="field">
              <span>Compare source</span>
              <select className="select" value={form.compareSource} onChange={(event) => patch({ compareSource: event.target.value, compareMetric: event.target.value === form.compareSource ? form.compareMetric : "" })}>
                <option value="">None</option>
                {picks.sources.map((source) => (
                  <option key={source.id} value={source.id}>
                    {source.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Compare number</span>
              <input className="in" list={`${id}-numbers`} value={form.compareMetric} disabled={form.compareSource === ""} onChange={(event) => patch({ compareMetric: event.target.value })} />
              <datalist id={`${id}-numbers`}>
                {(picks.metrics[form.compareSource] ?? []).map((metric) => (
                  <option key={metric} value={metric} />
                ))}
              </datalist>
            </label>
          </div>
          <small className="hint">Warns while this number is above the other one. Use it instead of Warn above.</small>
        </fieldset>
      </details>
      <label className="ops__pincheck">
        <input type="checkbox" checked={form.showOnHome} onChange={(event) => patch({ showOnHome: event.target.checked })} />
        <span>Show on Home</span>
      </label>
      <ErrorLine text={problem} />
      <div className="actions">
        <button type="button" className="act act--ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="act act--focus" disabled={busy} onClick={save}>
          Save
        </button>
      </div>
    </div>
  );
}
