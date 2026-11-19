import { useEffect, useState } from "react";
import { errorText } from "../../hub-request";
import { Markdown } from "../../markdown";
import { followUpOpsReport, markOpsReportRead } from "../../operations-api";
import type { OperationsState } from "../../operations-hooks";
import { agentName, formatPeriod, sourceName } from "../../operations-model";
import type { OpsReport, OpsSource } from "../../operations-types";
import { relativeTime } from "../../time";
import { DecisionsInbox } from "./DecisionsInbox";
import { ErrorLine, Section } from "./parts";
import { QuestionBox } from "./QuestionBox";

interface Props {
  state: OperationsState;
  now: number;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}

const CONFIDENCE_TONE = { low: "hold", medium: "pend", high: "go" } as const;

function StructuredSections({ report, sources }: { report: OpsReport; sources: OpsSource[] }) {
  const data = report.structured;
  if (data === null) return null;
  return (
    <div className="ops__stack">
      {data.summary.length > 0 && (
        <Section title="Summary">
          <p className="ops__text">{data.summary}</p>
        </Section>
      )}
      <Section title="Facts">
        {data.facts.length === 0 ? (
          <p className="hint">No facts reported.</p>
        ) : (
          <ul className="ops__rows">
            {data.facts.map((fact, index) => (
              <li key={index} className="ops__row ops__row--wrap">
                <span className="ops__text">{fact.text}</span>
                <span className="chip">{fact.source}</span>
                {fact.period !== null && <span className="muted small">{fact.period}</span>}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Gaps">
        {data.gaps.length === 0 ? (
          <p className="hint">No gaps reported.</p>
        ) : (
          <ul className="ops__plain">
            {data.gaps.map((gap, index) => (
              <li key={index}>{gap}</li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Hypotheses">
        {data.hypotheses.length === 0 ? (
          <p className="hint">No hypotheses reported.</p>
        ) : (
          <ul className="ops__rows">
            {data.hypotheses.map((hypothesis, index) => (
              <li key={index} className="ops__row ops__row--wrap">
                <span className="ops__text">{hypothesis.text}</span>
                <span className={`tag tag--${CONFIDENCE_TONE[hypothesis.confidence]}`}>{hypothesis.confidence} confidence</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Recommendations">
        {data.recommendations.length === 0 ? (
          <p className="hint">No recommendations reported.</p>
        ) : (
          <ul className="ops__plain">
            {data.recommendations.map((recommendation, index) => (
              <li key={index}>{recommendation}</li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Decisions">
        {data.decisions.length === 0 ? (
          <p className="hint">No decisions requested.</p>
        ) : (
          <ul className="ops__rows">
            {data.decisions.map((decision, index) => (
              <li key={index} className="ops__row ops__row--col">
                <strong>{decision.question}</strong>
                {decision.options.length > 0 && (
                  <ul className="ops__plain">
                    {decision.options.map((option) => (
                      <li key={option}>{option}</li>
                    ))}
                  </ul>
                )}
                <span className="muted small">
                  Owner: {decision.owner ?? "not set"} · Due: {decision.due ?? "not set"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {data.sourcesUsed.length > 0 && (
        <Section title="Sources used">
          <ul className="ops__plain">
            {data.sourcesUsed.map((used) => (
              <li key={used.sourceId}>
                {sourceName(sources, used.sourceId)}
                {used.freshness !== null && <span className="muted small"> · data as of {used.freshness}</span>}
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

function ReportDetail({ report, state, onBack, onOpen }: { report: OpsReport; state: OperationsState; onBack: () => void; onOpen: (id: string) => void }) {
  const { agents, sources, reports, reload } = state;
  const parent = report.parentReportId === undefined || report.parentReportId === null ? null : (reports.find((item) => item.id === report.parentReportId) ?? null);
  const [error, setError] = useState<string | null>(null);
  const unread = report.readAt === null;

  const markRead = async () => {
    try {
      await markOpsReportRead(report.id);
      setError(null);
      await reload();
    } catch (err) {
      setError(errorText(err, "Could not mark the report as read."));
    }
  };

  useEffect(() => {
    if (unread) void markRead();
  }, [report.id]);

  return (
    <div className="ops__stack">
      <div className="ops__crumbs">
        <button type="button" className="act act--ghost" onClick={onBack}>
          Back to reports
        </button>
      </div>
      <div className="ops__cardhead">
        <h2 className="ops__title">{report.title}</h2>
        <span className="spacer" />
        {unread && (
          <button type="button" className="act" onClick={() => void markRead()}>
            Mark read
          </button>
        )}
      </div>
      <p className="ops__meta">
        {agentName(agents, report.agentId)} · {relativeTime(report.createdAt)} · {formatPeriod(report.periodFrom, report.periodTo)}
        {report.audience !== null && <> · For {report.audience}</>}
      </p>
      {parent !== null && (
        <p className="ops__meta">
          Follow-up to{" "}
          <button type="button" className="act act--ghost ops__link" onClick={() => onOpen(parent.id)}>
            {parent.title}
          </button>
        </p>
      )}
      <ErrorLine text={error} />
      {report.body.trim().length > 0 && (
        <div className="ops__body">
          <Markdown text={report.body} />
        </div>
      )}
      <StructuredSections report={report} sources={sources} />
      <Section title="Ask a follow-up">
        <QuestionBox
          label="Ask a follow-up about this report"
          placeholder="What should the agent look into further?"
          submitLabel="Ask a follow-up"
          failure="Could not ask the follow-up."
          success="Follow-up sent. The answer arrives as a new report linked to this one."
          onAsk={async (question) => {
            await followUpOpsReport(report.id, question);
            await reload();
          }}
        />
      </Section>
    </div>
  );
}

export function ReportsTab({ state, now, selectedId, onSelect }: Props) {
  const { reports, agents, decisions, projects, decisionsError, reload } = state;
  const selected = selectedId === null ? null : (reports.find((report) => report.id === selectedId) ?? null);
  if (selected !== null) return <ReportDetail key={selected.id} report={selected} state={state} onBack={() => onSelect(null)} onOpen={onSelect} />;
  return (
    <div className="ops__stack">
      <Section title="Decisions">
        <DecisionsInbox decisions={decisions} agents={agents} projects={projects} now={now} mode="inbox" loadError={decisionsError} onChanged={reload} onOpenReport={onSelect} />
      </Section>
      <h2 className="ops__title">Reports</h2>
      {reports.length === 0 ? (
        <p className="empty">No reports yet. Reports appear here when an agent finishes a run.</p>
      ) : (
        <ul className="ops__rows" aria-label="Report list">
          {reports.map((report) => (
            <li key={report.id} className="ops__row ops__row--wrap">
              <button type="button" className={`act act--ghost ops__link ${report.readAt === null ? "ops__unread" : ""}`} onClick={() => onSelect(report.id)}>
                {report.title}
              </button>
              <span className="muted small">{agentName(agents, report.agentId)}</span>
              <span className="muted small">{formatPeriod(report.periodFrom, report.periodTo)}</span>
              <span className="spacer" />
              <time className="muted small">{relativeTime(report.createdAt)}</time>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
