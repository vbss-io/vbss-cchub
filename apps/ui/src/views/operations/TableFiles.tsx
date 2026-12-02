import { useState } from "react";
import { errorText } from "../../hub-request";
import { fetchOpsTableFiles, fetchOpsTableTemplate } from "../../operations-api";
import { useRemote } from "../../operations-hooks";
import { ErrorLine, LoadableBlock } from "./parts";

export const TABLE_FORMAT_LINES: readonly string[] = [
  "Name each file *.metrics.csv and put it in this folder (not in subfolders). Comma or semicolon separated, with a header row.",
  "Columns: metric, value and from are required. from is a day (2026-01-31), a month (2026-01) or a year (2026).",
  "Optional: to (a day), unit (a currency code such as USD becomes money), project, completeness (complete or partial).",
  "Any other column is a dimension. Rows with the same metric, dimensions, project and period are added up. Bad rows are skipped and counted.",
];

function downloadText(fileName: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: "text/csv" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

export function TableFilesHelp() {
  const [error, setError] = useState<string | null>(null);
  const download = async () => {
    setError(null);
    try {
      const template = await fetchOpsTableTemplate();
      downloadText(template.fileName, template.content);
    } catch (err) {
      setError(errorText(err, "Could not load the template."));
    }
  };
  return (
    <div className="ops__tables" role="group" aria-label="Numbers from files">
      <h4 className="ops__subhead">Numbers from files</h4>
      <ul className="ops__tablelines">
        {TABLE_FORMAT_LINES.map((line) => (
          <li key={line} className="hint">
            {line}
          </li>
        ))}
      </ul>
      <div className="ops__cardhead">
        <button type="button" className="act act--ghost" onClick={() => void download()}>
          Download template
        </button>
        <span className="hint">Set the mode to Collect to read these files into numbers.</span>
      </div>
      <ErrorLine text={error} />
    </div>
  );
}

export function TableFilesList({ sourceId, version }: { sourceId: string; version: number | string }) {
  const { value, since } = useRemote(() => fetchOpsTableFiles(sourceId), `table-files|${sourceId}`, version, "Could not read the table files.");
  return (
    <div className="ops__tables" role="region" aria-label="Table files">
      <h4 className="ops__subhead">Numbers from files</h4>
      <LoadableBlock value={value} since={since} loading="Reading the files...">
        {(read) =>
          read.files.length === 0 ? (
            <p className="hint">No *.metrics.csv file in this folder yet. Upload one, or download the template from Edit.</p>
          ) : (
            <ul className="ops__rows">
              {read.files.map((file) => (
                <li key={file.name} className="ops__row">
                  <strong className="ops__name">{file.name}</strong>
                  <span className="muted small">
                    {file.skipped !== null ? `Skipped: ${file.skipped}` : `${file.rows} ${file.rows === 1 ? "row" : "rows"} · ${file.series} series${file.rowsSkipped > 0 ? ` · ${file.rowsSkipped} skipped` : ""}`}
                  </span>
                  {file.skipped === null && file.notes.length > 0 && (
                    <ul className="ops__tablelines">
                      {file.notes.map((note) => (
                        <li key={note} className="hint">
                          {note}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )
        }
      </LoadableBlock>
    </div>
  );
}
