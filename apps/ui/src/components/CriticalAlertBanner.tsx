import { MONITOR_NAME } from "../operations-collab";
import type { OpsNotification } from "../operations-types";
import { relativeTime } from "../time";

interface Props {
  alerts: readonly OpsNotification[];
  agentNames: Readonly<Record<string, string>>;
  busy: boolean;
  error: string | null;
  onOpen: () => void;
  onMarkRead: (id: string) => void;
}

export function CriticalAlertBanner({ alerts, agentNames, busy, error, onOpen, onMarkRead }: Props) {
  const newest = [...alerts].sort((a, b) => b.createdAt - a.createdAt)[0];
  if (newest === undefined) return null;
  const more = alerts.length - 1;
  const agent = newest.agentId === null ? MONITOR_NAME : (agentNames[newest.agentId] ?? "An agent");

  return (
    <div className="critical-banner" role="alert">
      <div className="critical-banner__text">
        <strong className="critical-banner__title">{newest.title}</strong>
        <span className="critical-banner__meta">
          {agent} · {relativeTime(newest.createdAt)}
          {more > 0 && <> · +{more} more</>}
        </span>
        {error !== null && <span className="critical-banner__meta">{error}</span>}
      </div>
      <div className="critical-banner__actions">
        <button type="button" className="act critical-banner__btn" onClick={onOpen}>
          Open Needs you
        </button>
        <button type="button" className="act critical-banner__btn" disabled={busy} onClick={() => onMarkRead(newest.id)}>
          Mark as read
        </button>
      </div>
    </div>
  );
}
