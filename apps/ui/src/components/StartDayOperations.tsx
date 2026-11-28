import { useEffect, useState } from "react";
import { fetchOpsBriefing } from "../operations-api";
import { operationsLine } from "../operations-line";

interface Props {
  onOpen: () => void;
}

export function StartDayOperations({ onOpen }: Props) {
  const [line, setLine] = useState<string>("");

  useEffect(() => {
    let alive = true;
    fetchOpsBriefing()
      .then((briefing) => {
        if (alive) setLine(operationsLine(briefing));
      })
      .catch(() => {
        if (alive) setLine("");
      });
    return () => {
      alive = false;
    };
  }, []);

  if (line === "") return null;
  return (
    <div className="startday__ops" role="group" aria-label="Operations">
      <span className="startday__title">Operations</span>
      <span className="startday__opstext" title={line}>
        {line}
      </span>
      <button type="button" className="act" onClick={onOpen}>
        Open Operations
      </button>
    </div>
  );
}
