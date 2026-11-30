import { useState } from "react";
import { fetchOpsActOptions } from "../../operations-api";
import { canActOn } from "../../operations-decisions";
import { dataOf } from "../../operations-model";
import { useRemote } from "../../operations-hooks";
import type { OpsActBody, OpsDecision } from "../../operations-types";
import { DecisionActDialog, type ActMode } from "./DecisionActDialog";

export const ACT_SUPPORT_KEY = "act-support";

export function useActSupport(probeId: string | null): boolean {
  const support = useRemote(async () => probeId !== null && (await fetchOpsActOptions(probeId)) !== null, ACT_SUPPORT_KEY, probeId === null ? "none" : "any", "Could not check what a decision can start.");
  return dataOf(support.value) === true;
}

interface Props {
  decision: OpsDecision;
  busy: boolean;
  onAct: (body: OpsActBody) => Promise<void>;
}

export function ActOnThis({ decision, busy, onAct }: Props) {
  const [acting, setActing] = useState<ActMode | null>(null);
  if (!canActOn(decision)) return null;
  return (
    <>
      <div className="ops__actrow" role="group" aria-label="Run something first">
        <span className="ops__actlabel">Run something first</span>
        <button type="button" className="act act--focus" disabled={busy} onClick={() => setActing("investigate")}>
          Investigate...
        </button>
        <button type="button" className="act act--ghost" disabled={busy} onClick={() => setActing("delegate")}>
          Delegate...
        </button>
      </div>
      {acting !== null && (
        <DecisionActDialog
          mode={acting}
          decision={decision}
          onCancel={() => setActing(null)}
          onAct={async (body: OpsActBody) => {
            await onAct(body);
            setActing(null);
          }}
        />
      )}
    </>
  );
}
