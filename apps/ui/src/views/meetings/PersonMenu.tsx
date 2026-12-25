import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { assignMeetingLine, mergeMeetingPerson, renameMeetingPerson } from "../../meetings-api";
import { useAction } from "../../meetings-hooks";
import { personName } from "../../meetings-model";
import type { MeetingPersonLabel } from "../../meetings-types";

const EDGE = 8;
const GAP = 4;

interface Props {
  meetingId: string;
  segmentId: number;
  personId: number | null;
  linePersonId: number | null;
  people: MeetingPersonLabel[];
  anchor: HTMLElement;
  learns: boolean;
  onClose: (restoreFocus: boolean) => void;
}

function place(menu: HTMLElement, anchor: HTMLElement): void {
  const rect = anchor.getBoundingClientRect();
  const { clientWidth, clientHeight } = document.documentElement;
  const { offsetWidth: width, offsetHeight: height } = menu;
  const below = rect.bottom + GAP;
  const top = below + height > clientHeight - EDGE ? rect.top - height - GAP : below;
  menu.style.left = `${Math.max(EDGE, Math.min(rect.left, clientWidth - width - EDGE))}px`;
  menu.style.top = `${Math.max(EDGE, Math.min(top, clientHeight - height - EDGE))}px`;
}

const focusable = (menu: HTMLElement): HTMLElement[] => [...menu.querySelectorAll<HTMLElement>("input, button:not(:disabled)")];

export function PersonMenu({ meetingId, segmentId, personId, linePersonId, people, anchor, learns, onClose }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const action = useAction();
  const titleId = useId();
  const hintId = useId();
  const person = people.find((item) => item.id === personId) ?? null;
  const [name, setName] = useState(person?.name ?? "");
  const same = person ? people.filter((item) => item.id !== person.id) : [];
  const from = people.filter((item) => item.id !== linePersonId);
  const correct = (target: number | "new" | null) => act(() => assignMeetingLine(meetingId, segmentId, target), "Could not correct the line.");
  const act = (request: () => Promise<void>, what: string) =>
    void action.run(async () => {
      await request();
      onClose(true);
    }, what);

  useLayoutEffect(() => {
    const move = () => {
      if (box.current) place(box.current, anchor);
    };
    move();
    window.addEventListener("resize", move);
    window.addEventListener("scroll", move, true);
    return () => {
      window.removeEventListener("resize", move);
      window.removeEventListener("scroll", move, true);
    };
  });

  useEffect(() => {
    if (box.current) focusable(box.current)[0]?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!box.current?.contains(target) && !anchor.contains(target)) onClose(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [anchor, onClose]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
      return;
    }
    if (event.key !== "Tab" || !box.current) return;
    const items = focusable(box.current);
    const edge = event.shiftKey ? items[0] : items.at(-1);
    if (document.activeElement !== edge) return;
    event.preventDefault();
    (event.shiftKey ? items.at(-1) : items[0])?.focus();
  };

  const rename = (event: FormEvent) => {
    event.preventDefault();
    if (person) act(() => renameMeetingPerson(meetingId, person.id, name.trim()), "Could not save the name.");
  };

  return createPortal(
    <div ref={box} className="meet__whomenu" role="dialog" aria-labelledby={titleId} onKeyDown={onKeyDown}>
      <p id={titleId} className="meet__whotitle">
        {person ? personName(person) : "Who said this line?"}
      </p>
      {person && (
        <form onSubmit={rename}>
          <input className="in" value={name} maxLength={60} aria-label="Name" placeholder={`Name for ${personName({ ...person, name: null })}`} onChange={(event) => setName(event.target.value)} />
          <button type="submit" className="act act--focus" disabled={action.busy}>
            Save name
          </button>
        </form>
      )}
      {person && same.length > 0 && (
        <fieldset className="meet__whogroup">
          <legend>Same person as...</legend>
          {same.map((other) => (
            <button key={other.id} type="button" className="act" disabled={action.busy} onClick={() => act(() => mergeMeetingPerson(meetingId, person.id, other.id), "Could not merge the two people.")}>
              {personName(other)}
            </button>
          ))}
        </fieldset>
      )}
      <fieldset className="meet__whogroup">
        <legend>This line is from...</legend>
        {from.map((other) => (
          <button key={other.id} type="button" className="act" disabled={action.busy} onClick={() => correct(other.id)}>
            {personName(other)}
          </button>
        ))}
        <button type="button" className="act" aria-describedby={learns ? hintId : undefined} disabled={action.busy} onClick={() => correct("new")}>
          Somebody else
        </button>
        {learns && (
          <p id={hintId} className="hint">
            Similar lines follow as this person speaks more.
          </p>
        )}
        {linePersonId !== null && (
          <button type="button" className="act" disabled={action.busy} onClick={() => correct(null)}>
            Nobody (Others)
          </button>
        )}
      </fieldset>
      {action.error && (
        <p className="error" role="alert">
          {action.error}
        </p>
      )}
    </div>,
    document.body,
  );
}
