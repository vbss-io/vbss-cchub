import { EVERY_HOURS_MAX, EVERY_HOURS_MIN, SCHEDULE_KINDS, toggleDay, WEEKDAY_SHORT, type ScheduleKind } from "../../routine-model";

export interface ScheduleValue {
  scheduled: boolean;
  scheduleKind: ScheduleKind;
  time: string;
  days: number[];
  everyHours: string;
}

interface Props {
  value: ScheduleValue;
  onChange: (patch: Partial<ScheduleValue>) => void;
  checkboxLabel?: string;
  hint?: string;
}

const DAY_ORDER: readonly number[] = [1, 2, 3, 4, 5, 6, 0];

export function ScheduleFields({ value, onChange, checkboxLabel = "Run on a schedule", hint }: Props) {
  return (
    <fieldset className="ops__list">
      <legend>Schedule</legend>
      <label className="check">
        <input type="checkbox" checked={value.scheduled} onChange={(event) => onChange({ scheduled: event.target.checked })} />
        {checkboxLabel}
      </label>
      {value.scheduled && (
        <>
          <div className="rt__row">
            <label className="field rt__grow">
              <span>Repeats</span>
              <select className="select" value={value.scheduleKind} onChange={(event) => onChange({ scheduleKind: event.target.value as ScheduleKind })}>
                {SCHEDULE_KINDS.map((kind) => (
                  <option key={kind.key} value={kind.key}>
                    {kind.label}
                  </option>
                ))}
              </select>
            </label>
            {value.scheduleKind !== "interval" && (
              <label className="field">
                <span>Time</span>
                <input className="in rt__time" type="time" value={value.time} onChange={(event) => onChange({ time: event.target.value })} />
              </label>
            )}
            {value.scheduleKind === "interval" && (
              <label className="field">
                <span>Every (hours)</span>
                <input className="in rt__time" inputMode="numeric" value={value.everyHours} onChange={(event) => onChange({ everyHours: event.target.value })} />
              </label>
            )}
          </div>
          {value.scheduleKind === "weekdays" && (
            <div className="rt__days" role="group" aria-label="Days">
              {DAY_ORDER.map((day) => (
                <button key={day} type="button" className={`pill ${value.days.includes(day) ? "pill--on" : ""}`} aria-pressed={value.days.includes(day)} onClick={() => onChange({ days: toggleDay(value.days, day) })}>
                  {WEEKDAY_SHORT[day]}
                </button>
              ))}
            </div>
          )}
          {value.scheduleKind === "interval" && (
            <small className="hint">
              From {EVERY_HOURS_MIN} to {EVERY_HOURS_MAX} hours. Times are in this computer's local time.
            </small>
          )}
        </>
      )}
      {hint !== undefined && <small className="hint">{hint}</small>}
    </fieldset>
  );
}
