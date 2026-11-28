import { IconPin } from "../../icons";
import { movePin, PIN_LABEL_MAX, renamePin } from "../../operations-pins";
import { dimensionTitle, humanMetricLabel, readMetric } from "../../operations-readable";
import type { OpsKeyMetricRef, OpsPinnedMetric } from "../../operations-types";
import { MetricFigures } from "./metrics";
import { Section } from "./parts";

interface Props {
  pinned: readonly OpsPinnedMetric[];
  refs: readonly OpsKeyMetricRef[];
  busy: boolean;
  onChange: (next: OpsKeyMetricRef[]) => void;
}

const defaultName = (pin: OpsPinnedMetric): string => {
  const tail = dimensionTitle(pin.ref.dimensions ?? {});
  return `${humanMetricLabel(pin.ref.metric)}${tail === "" ? "" : ` · ${tail}`}`;
};

export function PinnedNumbers({ pinned, refs, busy, onChange }: Props) {
  if (pinned.length === 0) return null;
  return (
    <Section title="Pinned">
      <p className="hint">These numbers show first on Home, in this order.</p>
      <ul className="ops__rows ops__pins" aria-label="Pinned numbers">
        {pinned.map((pin, index) => {
          const name = pin.label ?? defaultName(pin);
          const reason = pin.metric.missing;
          const unknown = readMetric(pin.metric).value === null && reason !== null;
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
                  if (next !== (pin.label ?? "")) onChange(renamePin(refs, index, next));
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
              />
              <span className="ops__pinfigures">
                <MetricFigures metric={pin.metric} />
                {unknown && (
                  <span className="muted small ops__why" title={reason.detail}>
                    {reason.detail}
                  </span>
                )}
                {pin.note !== null && (
                  <span className="muted small ops__why" title={pin.note}>
                    {pin.note}
                  </span>
                )}
              </span>
              <span className="ops__pinactions">
                <button type="button" className="act act--ghost ops__pintoggle" aria-label={`Move ${name} up`} disabled={busy || index === 0} onClick={() => onChange(movePin(refs, index, -1))}>
                  Up
                </button>
                <button type="button" className="act act--ghost ops__pintoggle" aria-label={`Move ${name} down`} disabled={busy || index === pinned.length - 1} onClick={() => onChange(movePin(refs, index, 1))}>
                  Down
                </button>
                <button type="button" className="act act--ghost ops__pintoggle" aria-label={`Unpin ${name}`} disabled={busy} onClick={() => onChange(refs.filter((_, at) => at !== index))}>
                  Unpin
                </button>
              </span>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
