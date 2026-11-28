import { useState } from "react";
import { errorText } from "../../hub-request";
import { createOpsEnvTemplate } from "../../operations-api";
import type { OpsSourcePreset } from "../../operations-types";
import { ErrorLine } from "./parts";

interface Props {
  preset: OpsSourcePreset;
  onTemplateCreated: (path: string) => void;
}

export function PresetGuide({ preset, onTemplateCreated }: Props) {
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);

  const create = async () => {
    setBusy(true);
    setError(null);
    setCreated(null);
    try {
      const made = await createOpsEnvTemplate(preset.id, path.trim());
      setCreated(made.path);
      onTemplateCreated(made.path);
    } catch (err) {
      setError(errorText(err, "Could not create the env file template."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="ops__preset" aria-label={`${preset.name} preset`}>
      <h4 className="ops__subhead">{preset.name}</h4>
      <p className="ops__text">{preset.description}</p>
      {preset.steps.length > 0 && (
        <div>
          <h4 className="ops__subhead">Steps</h4>
          <ol className="ops__plain" aria-label="Preset steps">
            {preset.steps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
        </div>
      )}
      {preset.docsUrl !== undefined && (
        <p className="ops__meta">
          More details:{" "}
          <a href={preset.docsUrl} target="_blank" rel="noreferrer">
            {preset.docsUrl}
          </a>
        </p>
      )}
      {preset.env.length > 0 && (
        <div className="ops__stack">
          <h4 className="ops__subhead">Environment keys</h4>
          <ul className="ops__rows" aria-label="Environment keys">
            {preset.env.map((item) => (
              <li key={item.key} className="ops__row ops__row--wrap">
                <code>{item.key}</code>
                <span className={`tag ${item.required ? "tag--hold" : "tag--muted"}`}>{item.required ? "Required" : "Optional"}</span>
                {item.secret && <span className="tag tag--pend">Secret</span>}
                <span className="muted small ops__envdesc">
                  {item.description}
                  {item.example !== undefined && item.example.length > 0 && <> Example: {item.example}</>}
                </span>
              </li>
            ))}
          </ul>
          <p className="hint">Secrets go in the env file, never in the form. The template has the keys and descriptions and leaves every value empty.</p>
          <div className="ops__listrow">
            <input className="in" aria-label="Env file location" value={path} placeholder="Absolute path of a new .env file" onChange={(event) => setPath(event.target.value)} />
            <button type="button" className="act" disabled={busy || path.trim().length === 0} onClick={() => void create()}>
              Create env file template
            </button>
          </div>
          <ErrorLine text={error} />
          {created !== null && (
            <p className="hint" role="status">
              Created {created}. Fill in the values there and keep it as the env file of this source.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
