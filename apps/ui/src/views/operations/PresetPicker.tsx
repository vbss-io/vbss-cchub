import { SOURCE_KIND_LABEL, SOURCE_MODE_LABEL } from "../../operations-model";
import type { OpsPresets, OpsSourcePreset } from "../../operations-types";

interface Props {
  presets: OpsPresets;
  onPick: (preset: OpsSourcePreset) => void;
  onScratch: () => void;
  onCancel: () => void;
}

export function PresetPicker({ presets, onPick, onScratch, onCancel }: Props) {
  return (
    <section className="panel ops__form" aria-label="Pick a preset">
      <h3>New source</h3>
      <p className="hint">Start from a ready-made preset, or fill the form yourself. A preset only prefills the form; nothing is created until you save.</p>
      <ul className="ops__cards" aria-label="Source presets">
        {presets.presets.map((preset) => (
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
      {presets.problems.length > 0 && (
        <details className="ops__details">
          <summary>
            {presets.problems.length} preset {presets.problems.length === 1 ? "file" : "files"} could not be loaded
          </summary>
          <ul className="ops__plain">
            {presets.problems.map((problem) => (
              <li key={`${problem.file}:${problem.reason}`}>
                <code>{problem.file}</code>: {problem.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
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
