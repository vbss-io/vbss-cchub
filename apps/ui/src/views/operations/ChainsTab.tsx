import { useState } from "react";
import { errorText } from "../../hub-request";
import { createOpsChain, fetchOpsChainsIfAvailable, updateOpsChain } from "../../operations-api";
import { chainAgentCount, CHAIN_EXPLANATION, CHAIN_STATE_LABEL, CHAIN_STATE_TONE, emptyChainForm, formFromChain, sortChains } from "../../operations-chains";
import { useRemote, type OperationsState } from "../../operations-hooks";
import { dataOf } from "../../operations-model";
import type { OpsChain, OpsChainInput } from "../../operations-types";
import { describeSchedule, formatLocalTime } from "../../routine-model";
import { ChainDetail } from "./ChainDetail";
import { ChainForm } from "./ChainForm";
import { ErrorLine, LoadableBlock, StateChip } from "./parts";

interface Props {
  state: OperationsState;
  now: number;
  selectedId: string | null;
  inlineBack?: boolean;
  onSelect: (id: string | null) => void;
  onOpenFlow: () => void;
}

type Mode = { kind: "list" } | { kind: "new" } | { kind: "edit"; chain: OpsChain };

export function ChainsTab({ state, now, selectedId, inlineBack = true, onSelect, onOpenFlow }: Props) {
  const [reloads, setReloads] = useState(0);
  const [mode, setMode] = useState<Mode>({ kind: "list" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const chains = useRemote(fetchOpsChainsIfAvailable, "chains", `${state.version}:${reloads}`, "Could not load the chains.");
  const agents = dataOf(state.agents) ?? [];
  const overview = dataOf(state.overview);
  const found = dataOf(chains.value);

  const refresh = async () => {
    setReloads((current) => current + 1);
    await state.reload();
  };

  const close = () => {
    setMode({ kind: "list" });
    setError(null);
  };

  const submit = async (payload: OpsChainInput) => {
    setBusy(true);
    setError(null);
    try {
      const saved = mode.kind === "edit" ? await updateOpsChain(mode.chain.id, payload) : await createOpsChain(payload);
      await refresh();
      setMode({ kind: "list" });
      onSelect(saved.id);
    } catch (err) {
      setError(errorText(err, "Could not save the chain."));
    } finally {
      setBusy(false);
    }
  };

  if (chains.value.status === "loaded" && chains.value.data === null) {
    return <p className="hint">Chains are not available in this version of CC Hub. Update CC Hub to run agents in order.</p>;
  }

  if (mode.kind === "new" || mode.kind === "edit") {
    return (
      <ChainForm
        key={mode.kind === "edit" ? mode.chain.id : "new"}
        initial={mode.kind === "edit" ? formFromChain(mode.chain) : emptyChainForm()}
        editing={mode.kind === "edit"}
        agents={agents}
        busy={busy}
        error={error}
        onSubmit={(payload) => void submit(payload)}
        onCancel={close}
      />
    );
  }

  const selected = selectedId === null ? null : ((found ?? []).find((chain) => chain.id === selectedId) ?? null);
  if (selected !== null) {
    const nextRun = overview?.nextRuns.find((item) => item.kind === "chain" && item.chainId === selected.id) ?? null;
    return (
      <ChainDetail
        chain={selected}
        agents={agents}
        now={now}
        nextRun={nextRun}
        version={state.version}
        onBack={inlineBack ? () => onSelect(null) : null}
        onEdit={() => setMode({ kind: "edit", chain: selected })}
        onOpenFlow={onOpenFlow}
        onChanged={refresh}
      />
    );
  }

  const archivedCount = (found ?? []).filter((chain) => chain.state === "archived").length;

  return (
    <div className="ops__stack">
      <div className="ops__cardhead">
        <h2 className="ops__title">Chains</h2>
        <span className="spacer" />
        <label className="ops__chipcheck">
          <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} /> Show archived ({archivedCount})
        </label>
        <button type="button" className="act act--focus" onClick={() => setMode({ kind: "new" })}>
          New chain
        </button>
      </div>
      <p className="hint">{CHAIN_EXPLANATION}</p>
      <ErrorLine text={error} />
      <LoadableBlock value={chains.value} since={chains.since} loading="Loading the chains...">
        {(data) => {
          const visible = sortChains(showArchived ? (data ?? []) : (data ?? []).filter((chain) => chain.state !== "archived"));
          return visible.length === 0 ? (
            <p className="empty">{(data ?? []).length === 0 ? "No chains yet. Create one to run several agents in a fixed order." : "No active chains. Turn on Show archived to see the archived ones."}</p>
          ) : (
            <ul className="ops__cards">
              {visible.map((chain) => {
                const next = overview?.nextRuns.find((item) => item.kind === "chain" && item.chainId === chain.id);
                return (
                  <li key={chain.id} className="ops__card">
                    <div className="ops__cardhead">
                      <strong className="ops__name">{chain.name}</strong>
                      <StateChip label={CHAIN_STATE_LABEL[chain.state]} tone={CHAIN_STATE_TONE[chain.state]} />
                      <span className="spacer" />
                      <button type="button" className="act" onClick={() => onSelect(chain.id)}>
                        Open
                      </button>
                    </div>
                    {chain.config.description !== null && <p className="ops__meta">{chain.config.description}</p>}
                    <p className="ops__meta">
                      {chain.config.stages.length} {chain.config.stages.length === 1 ? "stage" : "stages"} · {chainAgentCount(chain)} {chainAgentCount(chain) === 1 ? "agent" : "agents"} ·{" "}
                      {chain.config.schedule === null ? "No schedule" : describeSchedule(chain.config.schedule)}
                      {next !== undefined && chain.state === "active" && ` · Next ${formatLocalTime(next.nextFireAt, now)}`}
                    </p>
                  </li>
                );
              })}
            </ul>
          );
        }}
      </LoadableBlock>
    </div>
  );
}
