import { db } from "../db.js";

db.exec(`
  CREATE TABLE IF NOT EXISTS ops_run_sources (
    run_id    TEXT NOT NULL,
    source_id TEXT NOT NULL,
    PRIMARY KEY (run_id, source_id)
  );
`);

export function recordSourceServed(runId: string, sourceId: string): void {
  db.prepare(`INSERT OR IGNORE INTO ops_run_sources (run_id, source_id) VALUES (?, ?)`).run(runId, sourceId);
}

export function sourcesServedToRun(runId: string): string[] {
  const rows = db.prepare(`SELECT source_id FROM ops_run_sources WHERE run_id = ? ORDER BY source_id`).all(runId) as { source_id: string }[];
  return rows.map((row) => row.source_id);
}
