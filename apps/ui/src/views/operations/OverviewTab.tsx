import { useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { errorText } from "../../hub-request";
import type { OperationsState } from "../../operations-hooks";
import { pauseOperations, resumeOperations } from "../../operations-api";
import { agentName, needsAttention, SOURCE_STATE_LABEL, SOURCE_STATE_TONE } from "../../operations-model";
import { formatLocalTime } from "../../routine-model";
import { relativeTime } from "../../time";
import { decisionCounts } from "../../operations-decisions";
import { DecisionsInbox } from "./DecisionsInbox";
import { ErrorLine, Section, StateChip } from "./parts";

interface Props {
  state: OperationsState;
  now: number;
  onOpenAgent: (id: string) => void;
  onOpenReport: (id: string) => void;
  onOpenSources: () => void;
}

export function OverviewTab({ state, now, onOpenAgent, onOpenReport, onOpenSources }: Props) {
  const { overview, agents, sources, projects, decisions, decisionsError, reload } = state;
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await reload();
    } catch (err) {
      setError(errorText(err, fallback));
    } finally {
      setBusy(false);
    }
  };

  if (overview === null) return <p className="hint">{state.loaded ? "Nothing to show yet." : "Loading Operations..."}</p>;

  const attention = sources.filter(needsAttention);
  const counts = overview.counts;
  const tiles: { label: string; value: number }[] = [
    { label: "Agents", value: counts.agents },
    { label: "Active", value: counts.activeAgents },
    { label: "Sources", value: counts.sources },
    { label: "Ready", value: counts.readySources },
    { label: "Unread reports", value: counts.unreadReports },
    { label: "Open decisions", value: decisionCounts(decisions).open },
  ];

  return (
    <div className="ops__stack">
      {overview.paused ? (
        <div className="callout callout--warn ops__banner" role="status">
          <span>Operations are paused. No agent runs, scheduled or manual, until you resume.</span>
          <span className="spacer" />
          <button type="button" className="act act--focus" disabled={busy} onClick={() => void run(() => resumeOperations(), "Could not resume Operations.")}>
            Resume
          </button>
        </div>
      ) : (
        <div className="ops__banner ops__banner--plain">
          <span className="muted small">Agents run on their schedules and when you start them.</span>
          <span className="spacer" />
          <button type="button" className="act" disabled={busy} onClick={() => setConfirming(true)}>
            Pause all
          </button>
        </div>
      )}
      <ErrorLine text={error} />

      <ul className="ops__tiles" aria-label="Counts">
        {tiles.map((tile) => (
          <li key={tile.label} className="ops__tile">
            <strong>{tile.value}</strong>
            <span className="muted small">{tile.label}</span>
          </li>
        ))}
      </ul>

      <Section title="Decisions waiting for you">
        <DecisionsInbox decisions={decisions} agents={agents} projects={projects} now={now} mode="open" loadError={decisionsError} onChanged={reload} onOpenReport={onOpenReport} />
      </Section>

      <Section title="Next runs">
        {overview.nextRuns.length === 0 ? (
          <p className="hint">Nothing is scheduled. Give an active agent a schedule to see its next run here.</p>
        ) : (
          <ul className="ops__rows">
            {overview.nextRuns.map((next) => (
              <li key={next.routineId} className="ops__row">
                <button type="button" className="act act--ghost ops__link" onClick={() => onOpenAgent(next.agentId)}>
                  {next.agentName}
                </button>
                <span className="spacer" />
                <span className="muted small">{formatLocalTime(next.nextFireAt, now)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Recent reports">
        {overview.recentReports.length === 0 ? (
          <p className="hint">No reports yet. Run an agent to get the first one.</p>
        ) : (
          <ul className="ops__rows">
            {overview.recentReports.map((report) => (
              <li key={report.id} className="ops__row">
                <button type="button" className={`act act--ghost ops__link ${report.read ? "" : "ops__unread"}`} onClick={() => onOpenReport(report.id)}>
                  {report.title}
                </button>
                <span className="muted small">{agentName(agents, report.agentId)}</span>
                <span className="spacer" />
                <time className="muted small">{relativeTime(report.createdAt)}</time>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section
        title="Sources needing attention"
        actions={
          <button type="button" className="act act--ghost" onClick={onOpenSources}>
            All sources
          </button>
        }
      >
        {attention.length === 0 ? (
          <p className="hint">{sources.length === 0 ? "No sources yet." : "Every source is ready."}</p>
        ) : (
          <ul className="ops__rows">
            {attention.map((source) => (
              <li key={source.id} className="ops__row">
                <strong className="ops__name">{source.name}</strong>
                <StateChip label={SOURCE_STATE_LABEL[source.state]} tone={SOURCE_STATE_TONE[source.state]} />
                {source.lastCheck !== null && <span className="muted small">{source.lastCheck.summary}</span>}
              </li>
            ))}
          </ul>
        )}
      </Section>

      {confirming && (
        <ConfirmDialog
          title="Pause all agents?"
          body="No new runs start until you resume. Runs already in progress finish unless you choose to cancel them."
          confirmLabel="Pause all"
          checkbox={{ label: "Also cancel running" }}
          onCancel={() => setConfirming(false)}
          onConfirm={(cancelActive) => {
            setConfirming(false);
            void run(() => pauseOperations(cancelActive), "Could not pause Operations.");
          }}
        />
      )}
    </div>
  );
}
