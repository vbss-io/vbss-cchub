import { dailySessionsForDate } from "./daily.js";
import { db } from "./db.js";

type Statement = ReturnType<typeof db.prepare>;

let hubLaunchedStmt: Statement | null = null;

function hubLaunchedQuery(): Statement {
  hubLaunchedStmt ??= db.prepare(`
    SELECT 1 AS hit FROM hub_runs WHERE session_id = @sessionId
    UNION ALL
    SELECT 1 AS hit FROM hub_tasks WHERE session_id = @sessionId
    LIMIT 1
  `);
  return hubLaunchedStmt;
}

export function isHubLaunchedSession(sessionId: string): boolean {
  return hubLaunchedQuery().get({ sessionId }) !== undefined;
}

export function hadUserActivityOn(date: string): boolean {
  return dailySessionsForDate(date).some((session) => !isHubLaunchedSession(session.sessionId));
}
