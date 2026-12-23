import type { MeetingSummary } from "../../meetings-types";

function SummaryList({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <h3 className="meet__subtitle">{title}</h3>
      <ul>
        {items.map((item, index) => (
          <li key={`${index}-${item}`}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

export function SummaryPanel({ summary, open = false }: { summary: MeetingSummary | null; open?: boolean }) {
  return (
    <details className="panel meet__summary" open={open}>
      <summary>Summary</summary>
      {summary === null ? (
        <p className="hint">No summary yet.</p>
      ) : (
        <div className="meet__summarybody">
          <p>{summary.overview}</p>
          <SummaryList title="Decisions" items={summary.decisions} />
          <SummaryList title="Actions" items={summary.actions} />
          <SummaryList title="Open questions" items={summary.openQuestions} />
        </div>
      )}
    </details>
  );
}
