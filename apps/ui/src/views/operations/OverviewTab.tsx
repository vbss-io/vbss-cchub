import { useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { errorText } from "../../hub-request";
import type { OperationsState } from "../../operations-hooks";
import { pauseOperations, resumeOperations } from "../../operations-api";
import { agentName, dataOf, failedCheck, isStale, needsAttention, SOURCE_STATE_LABEL, SOURCE_STATE_TONE } from "../../operations-model";
import { formatLocalTime } from "../../routine-model";
import { relativeTime } from "../../time";
import { pendingProposals, unreadNotifications } from "../../operations-collab";
import { DecisionsPreview } from "./DecisionsInbox";
import { PendingProposalsPreview, UnreadNotifications } from "./NeedsYou";
import { CheckReasons, ErrorLine, Figure, LoadableBlock, Section, StaleBanner, StateChip } from "./parts";

interface Props {
  state: OperationsState;
  now: number;
  onOpenAgent: (id: string) => void;
  onOpenReport: (id: string) => void;
  onOpenSources: () => void;
  onOpenProposals: () => void;
}

export function OverviewTab({ state, now, onOpenAgent, onOpenReport, onOpenSources, onOpenProposals }: Props) {
  const { overview, agents, sources, projects, decisions, proposals, notifications, since, reload } = state;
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

  const agentList = dataOf(agents) ?? [];
  const overviewData = dataOf(overview);
  const overviewStale = isStale(overview);
  const counts = overviewData?.counts ?? null;
  const decisionList = dataOf(decisions);
  const proposalList = dataOf(proposals);
  const notificationList = dataOf(notifications);
  const tiles: { label: string; value: number | null; stale: boolean }[] = [
    { label: "Agents", value: counts?.agents ?? null, stale: overviewStale },
    { label: "Active", value: counts?.activeAgents ?? null, stale: overviewStale },
    { label: "Sources", value: counts?.sources ?? null, stale: overviewStale },
    { label: "Ready", value: counts?.readySources ?? null, stale: overviewStale },
    { label: "Unread reports", value: counts?.unreadReports ?? null, stale: overviewStale },
    { label: "Open decisions", value: decisionList === null ? null : decisionList.length, stale: isStale(decisions) },
    { label: "Pending proposals", value: proposalList === null ? null : pendingProposals(proposalList).length, stale: isStale(proposals) },
    { label: "Unread notifications", value: notificationList === null ? null : unreadNotifications(notificationList).length, stale: isStale(notifications) },
  ];

  return (
    <div className="ops__stack">
      {overview.status === "failed" && (overview.last === null ? <ErrorLine text={overview.error} /> : <StaleBanner since={since.overview} error={overview.error} />)}
      {overviewData !== null &&
        (overviewData.paused ? (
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
        ))}
      <ErrorLine text={error} />

      <ul className="ops__tiles" aria-label="Counts">
        {tiles.map((tile) => (
          <li key={tile.label} className="ops__tile">
            <strong>
              <Figure count={tile.value} stale={tile.stale} />
            </strong>
            <span className="muted small">{tile.label}</span>
          </li>
        ))}
      </ul>

      <Section title="Needs you">
        <div>
          <h3 className="ops__subhead">Decisions</h3>
          <DecisionsPreview decisions={decisions} since={since.decisions} agents={agentList} projects={dataOf(projects) ?? []} now={now} onChanged={reload} onOpenReport={onOpenReport} />
        </div>
        <div>
          <h3 className="ops__subhead">Proposals to approve</h3>
          <PendingProposalsPreview proposals={proposals} since={since.proposals} agents={agentList} onOpenProposals={onOpenProposals} />
        </div>
        <div>
          <h3 className="ops__subhead">Notifications</h3>
          <UnreadNotifications notifications={notifications} since={since.notifications} agents={agentList} onChanged={reload} />
        </div>
      </Section>

      <Section title="Next runs">
        <LoadableBlock value={overview} since={since.overview} loading="Loading the next runs..." banner={false} quiet>
          {(data) =>
            data.nextRuns.length === 0 ? (
              <p className="hint">Nothing is scheduled. Give an active agent a schedule to see its next run here.</p>
            ) : (
              <ul className="ops__rows">
                {data.nextRuns.map((next) => (
                  <li key={next.routineId} className="ops__row">
                    <button type="button" className="act act--ghost ops__link" onClick={() => onOpenAgent(next.agentId)}>
                      {next.agentName}
                    </button>
                    <span className="spacer" />
                    <span className="muted small">{formatLocalTime(next.nextFireAt, now)}</span>
                  </li>
                ))}
              </ul>
            )
          }
        </LoadableBlock>
      </Section>

      <Section title="Recent reports">
        <LoadableBlock value={overview} since={since.overview} loading="Loading the recent reports..." banner={false} quiet>
          {(data) =>
            data.recentReports.length === 0 ? (
              <p className="hint">No reports yet. Run an agent to get the first one.</p>
            ) : (
              <ul className="ops__rows">
                {data.recentReports.map((report) => (
                  <li key={report.id} className="ops__row">
                    <button type="button" className={`act act--ghost ops__link ${report.read ? "" : "ops__unread"}`} onClick={() => onOpenReport(report.id)}>
                      {report.title}
                    </button>
                    <span className="muted small">{agentName(agentList, report.agentId)}</span>
                    <span className="spacer" />
                    <time className="muted small">{relativeTime(report.createdAt)}</time>
                  </li>
                ))}
              </ul>
            )
          }
        </LoadableBlock>
      </Section>

      <Section
        title="Sources needing attention"
        actions={
          <button type="button" className="act act--ghost" onClick={onOpenSources}>
            All sources
          </button>
        }
      >
        <LoadableBlock value={sources} since={since.sources} loading="Loading the sources...">
          {(list) => {
            const attention = list.filter(needsAttention);
            return attention.length === 0 ? (
              <p className="hint">{list.length === 0 ? "No sources yet." : "Every source is ready."}</p>
            ) : (
              <ul className="ops__rows">
                {attention.map((source) => {
                  const failed = failedCheck(source);
                  return (
                    <li key={source.id} className="ops__row ops__row--wrap">
                      <strong className="ops__name">{source.name}</strong>
                      <StateChip label={SOURCE_STATE_LABEL[source.state]} tone={SOURCE_STATE_TONE[source.state]} />
                      {source.lastCheck !== null && failed === null && <span className="muted small">{source.lastCheck.summary}</span>}
                      {failed !== null && <CheckReasons check={failed} />}
                    </li>
                  );
                })}
              </ul>
            );
          }}
        </LoadableBlock>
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
