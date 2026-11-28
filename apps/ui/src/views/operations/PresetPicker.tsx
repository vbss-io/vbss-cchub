import { SOURCE_KIND_LABEL, SOURCE_MODE_LABEL } from "../../operations-model";
import type { OpsPresets, OpsSourcePreset } from "../../operations-types";

export function PresetProblems({ problems }: { problems: OpsPresets["problems"] }) {
  if (problems.length === 0) return null;
  return (
    <div className="callout callout--warn" role="status" aria-label="Preset problems">
      <strong>
        {problems.length} preset {problems.length === 1 ? "file" : "files"} could not be loaded
      </strong>
      <ul className="ops__plain">
        {problems.map((problem) => (
          <li key={`${problem.file}:${problem.reason}`}>
            <code>{problem.file}</code>: {problem.reason}
          </li>
        ))}
      </ul>
    </div>
  );
}

interface Props {
  presets: OpsPresets | null;
  onPick: (preset: OpsSourcePreset) => void;
  onScratch: () => void;
  onCancel: () => void;
}

export function PresetPicker({ presets, onPick, onScratch, onCancel }: Props) {
  const list = presets?.presets ?? [];
  const problems = presets?.problems ?? [];
  return (
    <section className="panel ops__form" aria-label="Pick a preset">
      <h3>New source</h3>
      <p className="hint">Start from a ready-made preset, or fill the form yourself. A preset only prefills the form; nothing is created until you save.</p>
      {presets === null && <p className="hint">Loading the presets...</p>}
      {presets !== null && list.length === 0 && <p className="hint">No presets are available yet. Start from scratch, or add a preset folder in Settings.</p>}
      {list.length > 0 && (
        <ul className="ops__cards" aria-label="Source presets">
          {list.map((preset) => (
            <li key={preset.id} className="ops__card" aria-label={preset.name}>
              <div className="ops__cardhead">
                <strong className="ops__name">{preset.name}</strong>
                <span className="chip">{SOURCE_KIND_LABEL[preset.kind]}</span>
                <span className="chip">{SOURCE_MODE_LABEL[preset.mode]}</span>
                <span className="spacer" />
                <button type="button" className="act act--focus" aria-label={`Use the ${preset.name} preset`} onClick={() => onPick(preset)}>
                  Use this preset
                </button>
              </div>
              <p className="ops__text">{preset.description}</p>
            </li>
          ))}
        </ul>
      )}
      <PresetProblems problems={problems} />
      <div className="actions">
        <button type="button" className="act act--ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="act" onClick={onScratch}>
          Start from scratch
        </button>
      </div>
    </section>
  );
}
