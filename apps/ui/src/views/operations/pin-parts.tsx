import { PIN_STATE_WORD } from "../../operations-pins";
import type { GoalLine } from "../../operations-limits";
import type { OpsPinState } from "../../operations-types";

interface StateMarkProps {
  state: OpsPinState;
  sentence: string;
  word?: boolean;
}

export function PinStateMark({ state, sentence, word = false }: StateMarkProps) {
  const label = sentence.length > 0 ? sentence : PIN_STATE_WORD[state];
  const visible = word || state === "warning" || state === "critical";
  return (
    <span className={`ops__pinstate ops__pinstate--${state}`} role="img" aria-label={label} title={label}>
      <span className="ops__pindot" aria-hidden="true" />
      {visible && (
        <span className="ops__pinstateword" aria-hidden="true">
          {PIN_STATE_WORD[state]}
        </span>
      )}
    </span>
  );
}

export function GoalSlot({ line, reserve }: { line: GoalLine | null; reserve: boolean }) {
  if (line === null) return reserve ? <div className="ops__goal ops__goal--none" aria-hidden="true" /> : null;
  return (
    <div className="ops__goal" title={line.title}>
      {line.bar && (
        <div className="ops__goalbar" role="progressbar" aria-label={line.title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={line.pct ?? 0} aria-valuetext={line.text}>
          <span className={`ops__goalfill${line.met ? " ops__goalfill--met" : ""}`} style={{ width: `${line.pct ?? 0}%` }} />
        </div>
      )}
      <span className="muted small ops__goaltext">{line.text}</span>
    </div>
  );
}
