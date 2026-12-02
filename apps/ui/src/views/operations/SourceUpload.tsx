import { useState } from "react";
import { errorText, HubRequestError } from "../../hub-request";
import { uploadOpsSourceFile } from "../../operations-api";
import type { OpsSource, OpsUploadResult } from "../../operations-types";
import { formatBytes, readFileBase64, UPLOAD_ACCEPT, UPLOAD_TOO_LARGE, validateUpload } from "../../operations-upload";
import { ErrorLine } from "./parts";

interface Props {
  source: OpsSource;
  onUploaded: (result: OpsUploadResult) => Promise<void>;
}

export function SourceUpload({ source, onUploaded }: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [inputKey, setInputKey] = useState(0);

  const problem = file === null ? null : validateUpload(file.name, file.size);

  const choose = (next: File | null) => {
    setDone(null);
    setError(null);
    setFile(next);
  };

  const upload = async () => {
    if (file === null) return;
    if (problem !== null) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const contentBase64 = await readFileBase64(file);
      const result = await uploadOpsSourceFile(source.id, { fileName: file.name, contentBase64, ...(replace ? { replace: true } : {}) });
      setDone(`${result.file.replaced ? "Replaced" : "Uploaded"} ${result.file.fileName} (${formatBytes(result.file.size)}).`);
      setFile(null);
      setReplace(false);
      setInputKey((current) => current + 1);
      await onUploaded(result);
    } catch (err) {
      setError(err instanceof HubRequestError && err.status === 413 ? UPLOAD_TOO_LARGE : errorText(err, "Could not upload the file."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ops__check" role="group" aria-label={`Upload a file to ${source.name}`}>
      <p className="hint">Adds one file to this folder. Agents never upload; only you do, from here. Up to 10 MB. A file named *.metrics.csv is read as numbers when the source collects.</p>
      <div className="ops__cardhead">
        <input key={inputKey} type="file" className="ops__file" aria-label={`File for ${source.name}`} accept={UPLOAD_ACCEPT} onChange={(event) => choose(event.target.files?.[0] ?? null)} />
        <label className="ops__chipcheck">
          <input type="checkbox" checked={replace} onChange={(event) => setReplace(event.target.checked)} /> Replace a file with the same name
        </label>
        <button type="button" className="act" disabled={busy || file === null || problem !== null} onClick={() => void upload()}>
          Send file
        </button>
      </div>
      <ErrorLine text={problem ?? error} />
      {done !== null && (
        <p className="hint" role="status">
          {done}
        </p>
      )}
    </div>
  );
}
