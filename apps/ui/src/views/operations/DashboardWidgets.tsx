import { Markdown } from "../../markdown";
import {
  allocationAmount,
  allocationSentence,
  changeView,
  coverageText,
  dashNumber,
  missingText,
  periodChip,
  soFarText,
  staleText,
  trendPath,
  valueText,
  type DashAllocation,
  type DashNeedItem,
  type DashNeedTarget,
  type DashNeeds,
  type DashRenderedWidget,
  type DashShare,
  type DashTable,
  type DashTrend,
  type DashValue,
} from "../../operations-dashboard";

export interface WidgetActions {
  onOpenTarget: (target: DashNeedTarget) => void;
  onMarkRead?: (notificationId: string) => void;
}

function Change({ value }: { value: DashValue }) {
  const view = changeView(value.change, value.unit, value.better);
  if (view.direction === "none" && view.text === "") return null;
  return (
    <span className={`ops-dash__change ops-dash__change--${view.tone}${view.muted ? " ops-dash__change--muted" : ""}`} title={view.title ?? undefined}>
      {view.text}
    </span>
  );
}

function PeriodChip({ value }: { value: DashValue }) {
  const text = periodChip(value.period);
  return text === null ? null : <span className="chip ops-dash__period">{text}</span>;
}

function SoFar({ current, unit }: { current: DashValue["current"]; unit: string | null }) {
  const text = soFarText(current, unit);
  return text === null ? null : <p className="muted small ops-dash__sofar">{text}</p>;
}

function Coverage({ value }: { value: { coverage?: { used: number; total: number } | null } }) {
  const text = coverageText(value);
  return text === null ? null : <span className="muted small ops-dash__coverage">{text}</span>;
}

function Stale({ value }: { value: { stale: { ageDays: number } | null } }) {
  const text = staleText(value.stale);
  return text === null ? null : <span className="tag tag--pend ops-dash__stale">{text}</span>;
}

const Missing = ({ value }: { value: Pick<DashValue, "sourceId" | "metric" | "sourceName" | "state" | "note"> }) => <p className="ops-dash__missing muted small">{missingText(value)}</p>;

export function KpiWidget({ label, note, value }: { label: string; note?: string; value: DashValue }) {
  return (
    <article className="ops-dash__card ops-dash__kpi" aria-label={label}>
      <h3 className="ops-dash__label">{label}</h3>
      {value.state === "ok" ? (
        <>
          <p className="ops-dash__big">{valueText(value)}</p>
          <p className="ops-dash__meta">
            <PeriodChip value={value} />
            <Change value={value} />
            <Stale value={value} />
            <Coverage value={value} />
          </p>
          <SoFar current={value.current} unit={value.unit} />
        </>
      ) : (
        <Missing value={value} />
      )}
      {note !== undefined && <p className="muted small">{note}</p>}
    </article>
  );
}

function PeriodCell({ period, value, unit }: { period: DashValue["period"]; value: number | null; unit: string | null }) {
  if (value === null) return <span className="muted">-</span>;
  return (
    <>
      <span className="ops-dash__num">{dashNumber(value, unit)}</span>
      {period !== null && <span className="ops-dash__sub">{periodChip(period)}</span>}
    </>
  );
}

export function TableWidget({ title, labels, table }: { title?: string; labels: string[]; table: DashTable }) {
  return (
    <article className="ops-dash__card ops-dash__tablecard" aria-label={title ?? "Numbers"}>
      {title !== undefined && <h3 className="ops-dash__label">{title}</h3>}
      <table className="ops-dash__table">
        <thead>
          <tr>
            <th scope="col">Number</th>
            <th scope="col">Latest</th>
            <th scope="col">Previous</th>
            <th scope="col">Change</th>
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, index) => {
            const { value, breakdown } = row;
            const label = labels[index] ?? value.metric;
            if (value.state !== "ok") {
              return (
                <tr key={index}>
                  <th scope="row">{label}</th>
                  <td colSpan={3}>
                    <Missing value={value} />
                  </td>
                </tr>
              );
            }
            return (
              <tr key={index}>
                <th scope="row">
                  <span className="ops-dash__rowlabel">{label}</span>
                  {breakdown !== null && (
                    <span className="ops-dash__sub ops-dash__breakdown">
                      {breakdown.items.map((item) => `${item.value} ${dashNumber(item.amount, value.unit)}`).join(" · ")}
                      {breakdown.more > 0 ? ` · +${breakdown.more} more` : ""}
                    </span>
                  )}
                </th>
                <td>
                  <PeriodCell period={value.period} value={value.value} unit={value.unit} />
                  <Stale value={value} />
                  <Coverage value={value} />
                  <SoFar current={value.current} unit={value.unit} />
                </td>
                <td>
                  <PeriodCell period={value.previous?.period ?? null} value={value.previous?.value ?? null} unit={value.unit} />
                </td>
                <td>
                  <Change value={value} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </article>
  );
}

export function ShareWidget({ title, share }: { title: string; share: DashShare }) {
  const unit = share.unit ?? "";
  return (
    <article className="ops-dash__card" aria-label={title}>
      <div className="ops-dash__sharehead">
        <h3 className="ops-dash__label">{title}</h3>
        {share.state === "ok" && share.total !== null && <span className="ops-dash__num">{dashNumber(share.total, unit)}</span>}
      </div>
      {share.state !== "ok" ? (
        <Missing value={share} />
      ) : (
        <>
          <ul className="ops-dash__bars">
            {share.rows.map((row) => (
              <li key={row.key + row.label}>
                <span className="ops-dash__barlabel">{row.label}</span>
                <span className="ops-dash__bar" aria-hidden="true">
                  <span style={{ width: `${Math.min(Math.max(row.pct ?? 0, 0), 100)}%` }} />
                </span>
                <span className="ops-dash__num">{dashNumber(row.value, unit)}</span>
                <span className="ops-dash__pct">{row.pct === null ? "" : `${Math.round(row.pct)}%`}</span>
              </li>
            ))}
          </ul>
          <p className="ops-dash__meta">
            {share.period !== null && <span className="chip ops-dash__period">{periodChip(share.period)}</span>}
            <Stale value={share} />
            {share.omitted > 0 && <span className="muted small">{share.omitted} without this period</span>}
            {share.current !== null && share.current !== undefined && <span className="muted small ops-dash__sofar">{soFarText(share.current, share.unit)}</span>}
            {(share.zero ?? 0) > 0 && <span className="muted small">{share.zero} with 0</span>}
          </p>
        </>
      )}
    </article>
  );
}

const TREND_W = 220;
const TREND_H = 56;

export function TrendWidget({ title, trend }: { title: string; trend: DashTrend }) {
  const last = trend.points[trend.points.length - 1];
  return (
    <article className="ops-dash__card" aria-label={title}>
      <h3 className="ops-dash__label">{title}</h3>
      {trend.state !== "ok" || last === undefined ? (
        <Missing value={trend} />
      ) : (
        <>
          <svg className="ops-dash__trend" viewBox={`0 0 ${TREND_W} ${TREND_H}`} role="img" aria-label={`${title}, ${trend.points.length} points`} preserveAspectRatio="none">
            <path d={trendPath(trend.points, TREND_W, TREND_H)} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          </svg>
          <p className="ops-dash__meta">
            <span className="ops-dash__num">{valueText(trend)}</span>
            <PeriodChip value={trend} />
            <Stale value={trend} />
            <Coverage value={trend} />
          </p>
        </>
      )}
    </article>
  );
}

export function AllocationWidget({ title, allocation }: { title: string; allocation: DashAllocation }) {
  const unit = allocation.unit;
  const money = (value: number): string => allocationAmount(value, unit);
  return (
    <article className="ops-dash__card ops-dash__tablecard ops-dash__allocation" aria-label={title}>
      <div className="ops-dash__sharehead">
        <h3 className="ops-dash__label">{title}</h3>
        {allocation.period !== null && <span className="chip ops-dash__period">{periodChip(allocation.period)}</span>}
      </div>
      {allocation.state !== "ok" ? (
        <>
          <p className="ops-dash__missing muted small">No numbers collected for this yet.</p>
          <ul className="ops-dash__splitlist">
            {allocation.lines.map((line) => (
              <li key={`${line.kind}:${line.label}`} className="muted small">
                {allocationSentence(line, allocation.period?.label ?? null)}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          {allocation.rows.length > 0 && (
            <table className="ops-dash__table">
              <thead>
                <tr>
                  <th scope="col">Project</th>
                  <th scope="col">Direct</th>
                  <th scope="col">Shared</th>
                  <th scope="col">Total</th>
                  <th scope="col">%</th>
                </tr>
              </thead>
              <tbody>
                {allocation.rows.map((row) => (
                  <tr key={row.projectId ?? "unassigned"}>
                    <th scope="row">
                      <span className="ops-dash__rowlabel">{row.name}</span>
                    </th>
                    <td className="ops-dash__num">{money(row.direct)}</td>
                    <td className="ops-dash__num">{money(row.shared)}</td>
                    <td className="ops-dash__num">{money(row.total)}</td>
                    <td>
                      {row.pctOfSplit === null ? (
                        <span className="muted">-</span>
                      ) : (
                        <span className="ops-dash__pctcell">
                          <span className="ops-dash__bar ops-dash__bar--thin" aria-hidden="true">
                            <span style={{ width: `${Math.min(Math.max(row.pctOfSplit, 0), 100)}%` }} />
                          </span>
                          <span className="ops-dash__pct">{Math.round(row.pctOfSplit)}%</span>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {allocation.more > 0 && <p className="muted small">{allocation.more} more projects not shown.</p>}
          <p className="ops-dash__allocfoot">
            Split across projects: <strong className="ops-dash__num">{money(allocation.totals.split)}</strong> · Not split (general): <strong className="ops-dash__num">{money(allocation.totals.general)}</strong> · Grand total: <strong className="ops-dash__num">{money(allocation.totals.grand)}</strong>
            {allocation.converted === true && <span className="muted small"> · includes amounts converted at fixed rates</span>}
          </p>
          <div className="ops-dash__split">
            <h4 className="ops-dash__sublabel">How this is split</h4>
            <ul className="ops-dash__splitlist">
              {allocation.lines.map((line) => (
                <li key={`${line.kind}:${line.label}`} className="muted small">
                  {allocationSentence(line, allocation.period?.label ?? null)}
                </li>
              ))}
            </ul>
            {allocation.notes.length > 0 && (
              <ul className="ops-dash__splitlist">
                {allocation.notes.map((note) => (
                  <li key={note} className="muted small">
                    {note}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </article>
  );
}

const SEVERITY_TAG: Readonly<Record<DashNeedItem["severity"], string>> = { critical: "hold", warning: "pend", info: "muted" };

export function NeedsWidget({ title, needs, actions }: { title?: string; needs: DashNeeds; actions: WidgetActions }) {
  return (
    <article className="ops-dash__card ops-dash__needs" aria-label={title ?? "Needs you"}>
      {title !== undefined && <h3 className="ops-dash__label">{title}</h3>}
      {needs.items.length === 0 ? (
        <p className="muted small">Nothing needs you right now.</p>
      ) : (
        <ul className="ops-dash__needlist">
          {needs.items.map((item) => (
            <li key={`${item.kind}:${item.id}`} className={`ops-dash__need ops-dash__need--${item.severity}${item.read === true ? " ops-dash__need--read" : ""}`}>
              <span className={`tag tag--${SEVERITY_TAG[item.severity]}`}>{item.overdue ? "Overdue" : item.kind === "follow-up" ? "Follow-up" : item.kind === "breach" ? "Number" : item.kind === "result" ? "Result" : item.kind === "alert" ? "Alert" : "Decision"}</span>
              <span className="ops-dash__needtext">
                <button type="button" className="ops-dash__link" onClick={() => actions.onOpenTarget(item.link)}>
                  {item.title}
                </button>
                {item.detail !== null && <span className="ops-dash__sub">{item.detail}</span>}
              </span>
              <span className="ops-dash__needbtns">
                <button type="button" className="act" onClick={() => actions.onOpenTarget(item.action.target)}>
                  {item.action.label}
                </button>
                {item.kind === "breach" && item.read === false && typeof item.notificationId === "string" && actions.onMarkRead !== undefined && (
                  <button type="button" className="act act--ghost" onClick={() => actions.onMarkRead?.(item.notificationId as string)}>
                    Mark read
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {needs.more > 0 && <p className="muted small">{needs.more} more in Needs you.</p>}
    </article>
  );
}

export function DashboardWidget({ widget, actions }: { widget: DashRenderedWidget; actions: WidgetActions }) {
  if (widget.type === "kpi") return <KpiWidget label={widget.label} note={widget.note} value={widget.resolved as DashValue} />;
  if (widget.type === "table") return <TableWidget title={widget.title} labels={widget.rows.map((row) => row.label)} table={widget.resolved as DashTable} />;
  if (widget.type === "share") return <ShareWidget title={widget.title} share={widget.resolved as DashShare} />;
  if (widget.type === "trend") return <TrendWidget title={widget.title} trend={widget.resolved as DashTrend} />;
  if (widget.type === "allocation") return <AllocationWidget title={widget.title} allocation={widget.resolved as DashAllocation} />;
  if (widget.type === "needs") return <NeedsWidget title={widget.title} needs={widget.resolved as DashNeeds} actions={actions} />;
  return (
    <article className="ops-dash__card" aria-label={widget.title ?? "Note"}>
      {widget.title !== undefined && <h3 className="ops-dash__label">{widget.title}</h3>}
      <Markdown text={widget.markdown} />
    </article>
  );
}
