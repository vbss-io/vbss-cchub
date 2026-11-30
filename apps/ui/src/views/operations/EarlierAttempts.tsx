import { attemptsOf } from "../../operations-decisions";
import type { OpsDecision } from "../../operations-types";

const day = (at: number): string => new Date(at).toISOString().slice(0, 10);

export function EarlierAttempts({ decision }: { decision: Pick<OpsDecision, "attempts"> }) {
  const attempts = attemptsOf(decision);
  if (attempts.length === 0) return null;
  return (
    <details className="ops__earlier">
      <summary>Earlier attempts ({attempts.length})</summary>
      <ul className="ops__plain" aria-label="Earlier attempts">
        {attempts.map((attempt, index) => (
          <li key={`${attempt.at}-${index}`} className="ops__earlierrun">
            <span className="ops__meta">
              {day(attempt.at)} · Chose <strong>{attempt.chosenOption ?? "no option"}</strong> · {attempt.outcome ?? "No note"}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
