import { useState } from "react";
import { applyPinForm, pinFormOf, type PinForm } from "../../operations-pins";
import type { OpsGoalDirection, OpsKeyMetricRef } from "../../operations-types";
import { ErrorLine } from "./parts";

interface Props {
  id: string;
  name: string;
  pinRef: OpsKeyMetricRef;
  others: readonly OpsKeyMetricRef[];
  busy: boolean;
  onSave: (next: OpsKeyMetricRef) => void;
  onCancel: () => void;
}

const LIMIT_INPUTS: readonly { key: "min" | "max" | "criticalMin" | "criticalMax"; label: string }[] = [
  { key: "min", label: "Warn below" },
  { key: "max", label: "Warn above" },
  { key: "criticalMin", label: "Critical below" },
  { key: "criticalMax", label: "Critical above" },
];

export function PinEditor({ id, name, pinRef, others, busy, onSave, onCancel }: Props) {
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
