import { useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { errorText } from "../../hub-request";
import { clearOpsAgentMemory, deleteOpsAgentNote, fetchOpsAgentMemory } from "../../operations-api";
import { useRemote } from "../../operations-hooks";
import { NOTE_KIND_LABEL } from "../../operations-memory";
import { dataOf } from "../../operations-model";
import type { OpsAgent } from "../../operations-types";
import { formatLocalTime } from "../../routine-model";
import { relativeTime } from "../../time";
import { ErrorLine, LoadableBlock, Section, StateChip } from "./parts";

interface Props {
  agent: OpsAgent;
  version: number;
}

export function AgentMemory({ agent, version }: Props) {
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const memory = useRemote(() => fetchOpsAgentMemory(agent.id), `agent-memory|${agent.id}`, `${version}|${refresh}`, "Could not load the memory.");
  const loaded = dataOf(memory.value);
  if (memory.value.status === "loading" || (memory.value.status === "loaded" && loaded === null)) return null;

  const act = async (action: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      setRefresh((value) => value + 1);
    } catch (err) {
      setError(errorText(err, fallback));
    } finally {
      setBusy(false);
    }
  };

  const on = (agent.config.memory?.mode ?? "off") === "notes";
  const now = Date.now();

  return (
    <Section
      title="Memory"
      actions={
        loaded !== null && loaded.notes.length > 0 ? (
          <button type="button" className="act act--ghost" disabled={busy} onClick={() => setClearing(true)}>
            Clear memory
          </button>
        ) : undefined
      }
    >
      <ErrorLine text={error} />
      <LoadableBlock value={memory.value} since={memory.since} loading="Loading the memory...">
        {(data) =>
          data === null || data.notes.length === 0 ? (
            <p className="hint">{on ? "No notes yet. The agent saves a note when it learns something worth keeping." : "Memory is off for this agent. Turn it on in Edit if you want it to keep notes."}</p>
          ) : (
            <ul className="ops__rows" aria-label="Memory notes">
              {data.notes.map((note) => (
                <li key={note.id} className="ops__row ops__row--wrap">
                  <StateChip label={NOTE_KIND_LABEL[note.kind]} tone="muted" />
                  <span className="ops__text ops__noteText">{note.text}</span>
                  <span className="muted small ops__notemeta">
                    Created {relativeTime(note.createdAt)} · Last confirmed {relativeTime(note.confirmedAt)} · Expires {formatLocalTime(note.expiresAt, now)}
                  </span>
                  <button type="button" className="act act--ghost" aria-label={`Delete note: ${note.text}`} disabled={busy} onClick={() => void act(() => deleteOpsAgentNote(agent.id, note.id), "Could not delete the note.")}>
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          )
        }
      </LoadableBlock>
      {clearing && (
        <ConfirmDialog
          title="Clear all memory?"
          body={`Every note ${agent.name} saved is deleted. It starts its next run with no notes.`}
          confirmLabel="Clear memory"
          danger
          onCancel={() => setClearing(false)}
          onConfirm={() => {
            setClearing(false);
            void act(() => clearOpsAgentMemory(agent.id), "Could not clear the memory.");
          }}
        />
      )}
    </Section>
  );
}
