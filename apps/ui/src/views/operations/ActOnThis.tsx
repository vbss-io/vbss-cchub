import { useState } from "react";
import { fetchOpsActOptions } from "../../operations-api";
import { canActOn } from "../../operations-decisions";
import { dataOf } from "../../operations-model";
import { useRemote } from "../../operations-hooks";
import type { Loadable, OpsActBody, OpsActOptions, OpsDecision } from "../../operations-types";
import { DecisionActDialog, type ActMode } from "./DecisionActDialog";

export const ACT_SUPPORT_KEY = "act-support";

export function useActSupport(probeId: string | null): boolean {
  const support = useRemote(async () => probeId !== null && (await fetchOpsActOptions(probeId)) !== null, ACT_SUPPORT_KEY, probeId === null ? "none" : "any", "Could not check what a decision can start.");
  return dataOf(support.value) === true;
}

export function useActOptions(decision: Pick<OpsDecision, "id" | "updatedAt">, enabled: boolean): Loadable<OpsActOptions | null> {
  const remote = useRemote(async () => (enabled ? fetchOpsActOptions(decision.id) : null), `act-options|${decision.id}`, `${enabled ? "on" : "off"}:${decision.updatedAt}`, "Could not load the options.");
  return remote.value;
}

export type ActAvailability = { status: "off" } | { status: "loading" } | { status: "unavailable" } | { status: "ready"; options: OpsActOptions };

export function actAvailability(enabled: boolean, load: Loadable<OpsActOptions | null>): ActAvailability {
  if (!enabled) return { status: "off" };
  const options = dataOf(load);
  if (options !== null) return { status: "ready", options };
  return load.status === "loading" ? { status: "loading" } : { status: "unavailable" };
}

interface Props {
  decision: OpsDecision;
  busy: boolean;
  onAct: (body: OpsActBody) => Promise<void>;
}

export function ActOnThis({ decision, busy, onAct }: Props) {
  const [acting, setActing] = useState<ActMode | null>(null);
  const loaded = dataOf(useActOptions(decision, true));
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
          prefetched={loaded ?? undefined}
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
