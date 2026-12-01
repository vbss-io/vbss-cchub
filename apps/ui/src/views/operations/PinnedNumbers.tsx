import { useState } from "react";
import { IconPin } from "../../icons";
import { goalSummary, limitsSummaryText, pinStateSentence } from "../../operations-limits";
import { counterText, onHome, PIN_LABEL_MAX, pinStateShown, renamePin, replacePin, swapPins } from "../../operations-pins";
import { dimensionTitle, humanMetricLabel, readMetric } from "../../operations-readable";
import type { OpsKeyMetricRef, OpsPinnedMetric } from "../../operations-types";
import { MetricFigures } from "./metrics";
import { Section } from "./parts";
import { PinEditor, type PinPicks } from "./PinEditor";
import { PinStateMark } from "./pin-parts";

interface Props {
  pinned: readonly OpsPinnedMetric[];
  refs: readonly OpsKeyMetricRef[];
  busy: boolean;
  picks?: PinPicks;
  onChange: (next: OpsKeyMetricRef[]) => Promise<boolean>;
}

const defaultName = (pin: OpsPinnedMetric): string => {
  const tail = dimensionTitle(pin.ref.dimensions ?? {});
  return `${humanMetricLabel(pin.ref.metric)}${tail === "" ? "" : ` · ${tail}`}`;
};

interface ListProps extends Props {
  label: string;
  indexes: readonly number[];
  editing: number | null;
  onEdit: (index: number | null) => void;
}

function PinList({ label, indexes, pinned, refs, busy, picks, onChange, editing, onEdit }: ListProps) {
  return (
    <ul className="ops__rows ops__pins" aria-label={label}>
      {indexes.map((index, position) => {
        const pin = pinned[index] as OpsPinnedMetric;
        const name = pin.label ?? defaultName(pin);
        const reason = pin.metric.missing;
        const unknown = readMetric(pin.metric).value === null && reason !== null;
        const state = pinStateShown(pin);
        const stored = refs[index] ?? pin.ref;
        const goal = goalSummary(stored.goal, pin.metric.unit);
        const limits = limitsSummaryText(stored.limits, pin.metric.unit);
        const summary = [goal, limits].filter((part) => part !== null).join(" · ");
        const open = editing === index;
        const before = indexes[position - 1];
        const after = indexes[position + 1];
        const editorId = `pin-editor-${index}`;
        const save = async (next: OpsKeyMetricRef) => {
          if (await onChange(replacePin(refs, index, next))) onEdit(null);
        };
        return (
          <li key={`${pin.ref.sourceId}-${pin.ref.metric}-${index}`} className="ops__row ops__row--wrap ops__pin">
            <span className="ops__pinmark" role="img" aria-label="Pinned">
              <IconPin />
            </span>
            <input
              key={`${index}-${pin.label ?? ""}`}
              className="ops__pinlabel"
              aria-label={`Label for ${defaultName(pin)}`}
              placeholder={defaultName(pin)}
              title={name}
              maxLength={PIN_LABEL_MAX}
              defaultValue={pin.label ?? ""}
              disabled={busy}
              onBlur={(event) => {
                const next = event.currentTarget.value.trim();
                if (next !== (pin.label ?? "")) void onChange(renamePin(refs, index, next));
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
            <span className="ops__pinfigures">
              <MetricFigures metric={pin.metric} />
              {state !== null && <PinStateMark state={state} sentence={pinStateSentence(pin)} word />}
              {unknown && (
                <span className="muted small ops__why" title={reason.detail}>
                  {reason.detail}
                </span>
              )}
              {pin.cannotEvaluate !== undefined && pin.cannotEvaluate !== null && (
                <span className="muted small ops__why" title={pin.cannotEvaluate}>
                  {pin.cannotEvaluate}
                </span>
              )}
              {pin.note !== null && (
                <span className="muted small ops__why" title={pin.note}>
                  {pin.note}
                </span>
              )}
            </span>
            <span className="ops__pinactions">
              <button type="button" className="act act--ghost ops__pintoggle" aria-label={`Edit ${name}`} aria-expanded={open} aria-controls={editorId} disabled={busy} onClick={() => onEdit(open ? null : index)}>
                Edit
              </button>
              <button type="button" className="act act--ghost ops__pintoggle" aria-label={`Move ${name} up`} disabled={busy || before === undefined} onClick={() => before !== undefined && void onChange(swapPins(refs, index, before))}>
                Up
              </button>
              <button type="button" className="act act--ghost ops__pintoggle" aria-label={`Move ${name} down`} disabled={busy || after === undefined} onClick={() => after !== undefined && void onChange(swapPins(refs, index, after))}>
                Down
              </button>
              <button
                type="button"
                className="act act--ghost ops__pintoggle"
                aria-label={`Unpin ${name}`}
                disabled={busy}
                onClick={() => {
                  onEdit(null);
                  void onChange(refs.filter((_, at) => at !== index));
                }}
              >
                Unpin
              </button>
            </span>
            {summary.length > 0 && (
              <span className="muted small ops__pinsummary" title={summary}>
                {summary}
              </span>
            )}
            {open && <PinEditor id={editorId} name={name} pinRef={stored} others={refs.filter((_, at) => at !== index)} busy={busy} picks={picks} onSave={(next) => void save(next)} onCancel={() => onEdit(null)} />}
          </li>
        );
      })}
    </ul>
  );
}

export function PinnedNumbers({ pinned, refs, busy, picks, onChange }: Props) {
  const [editing, setEditing] = useState<number | null>(null);
  if (pinned.length === 0) return null;
  const all = pinned.map((_, index) => index);
  const shownOnHome = (index: number): boolean => onHome(refs[index] ?? (pinned[index] as OpsPinnedMetric).ref);
  const home = all.filter(shownOnHome);
  const watches = all.filter((index) => !shownOnHome(index));
  return (
    <Section title="Pinned">
      <p className="hint">These numbers show first on Home, in this order.</p>
      <p className="muted small ops__pincount" role="status">
        {counterText(refs)}
      </p>
      {home.length > 0 && <PinList label="Pinned numbers" indexes={home} pinned={pinned} refs={refs} busy={busy} picks={picks} onChange={onChange} editing={editing} onEdit={setEditing} />}
      {watches.length > 0 && (
        <>
          <h3 className="ops__subhead">Watches</h3>
          <p className="hint">Checked against their limits but not shown on Home.</p>
          <PinList label="Watches" indexes={watches} pinned={pinned} refs={refs} busy={busy} picks={picks} onChange={onChange} editing={editing} onEdit={setEditing} />
        </>
      )}
    </Section>
  );
}
