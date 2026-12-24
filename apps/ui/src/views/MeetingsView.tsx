import type { WorkspaceRecord } from "../delegation";
import { useMeetings } from "../meetings-hooks";
import { isActive } from "../meetings-model";
import type { MeetingsSubscribe } from "../meetings-types";
import type { SessionRecord } from "../types";
import { HistoryList } from "./meetings/HistoryList";
import { LiveMeeting } from "./meetings/LiveMeeting";
import { MeetingDetailView } from "./meetings/MeetingDetailView";
import { SetupCard } from "./meetings/SetupCard";
import { StartForm } from "./meetings/StartForm";
import { VoicesPanel } from "./meetings/VoicesPanel";
import "../settings.css";
import "../meetings.css";

interface Props {
  workspaces: WorkspaceRecord[];
  sessions: Record<string, SessionRecord>;
  subscribe: MeetingsSubscribe;
  enabled: boolean;
  param: string | null;
  onShow: (meetingId: string | null) => void;
}

export function MeetingsView({ workspaces, sessions, subscribe, enabled, param, onShow }: Props) {
  const store = useMeetings(subscribe, enabled, param);
  const { data, shownId } = store;
  const status = data.status;

  if (!enabled) return <p className="empty">The hub is not running, so Meetings is unavailable. It needs a live hub and is not shown with sample data.</p>;

  if (status === null || data.meetings === null) {
    return (
      <div className="view meet">
        {store.loadError ? (
          <div className="meet__row" role="alert">
            <p className="error">{store.loadError}</p>
            <button type="button" className="act" onClick={store.reload}>
              Retry
            </button>
          </div>
        ) : (
          <p className="empty" role="status">
            Loading Meetings...
          </p>
        )}
      </div>
    );
  }

  const past = data.meetings.filter((meeting) => !isActive(meeting.state));
  const leave = () => {
    store.release();
    onShow(null);
  };
  const stale = store.loadError && (
    <p className="error" role="alert">
      {store.loadError}
    </p>
  );

  if (shownId === null) {
    return (
      <div className="view meet">
        {stale}
        {status.ready ? (
          <StartForm
            workspaces={workspaces}
            sessions={sessions}
            onStarted={(detail) => {
              store.applyStarted(detail);
              onShow(detail.meeting.id);
            }}
            onRejected={store.reload}
          />
        ) : (
          <SetupCard status={status} onStatus={store.applyStatus} />
        )}
        <VoicesPanel status={status} onStatus={store.applyStatus} />
        <HistoryList meetings={past} onOpen={onShow} />
      </div>
    );
  }

  const detail = data.detail?.meeting.id === shownId ? data.detail : null;
  const gone = data.deletedId === shownId ? "This meeting was deleted." : store.detailError;

  if (!detail) {
    return (
      <div className="view meet">
        {gone ? (
          <div className="meet__row">
            <p className="error" role="alert">
              {gone}
            </p>
            <button type="button" className="act" onClick={leave}>
              Back to meetings
            </button>
          </div>
        ) : (
          <p className="empty" role="status">
            Loading meeting...
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="view meet">
      {stale}
      {isActive(detail.meeting.state) ? (
        <>
          <LiveMeeting key={detail.meeting.id} detail={detail} levels={store.levels} onMeeting={store.applyMeeting} onCard={store.applyCard} />
          <details className="meet__past">
            <summary>Past meetings ({past.length})</summary>
            <HistoryList meetings={past} onOpen={onShow} />
          </details>
        </>
      ) : (
        <MeetingDetailView
          key={detail.meeting.id}
          detail={detail}
          onBack={leave}
          onDeleted={() => {
            store.applyDeleted(detail.meeting.id);
            leave();
          }}
        />
      )}
    </div>
  );
}
