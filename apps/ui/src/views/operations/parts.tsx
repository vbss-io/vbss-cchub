import { useState, type ReactNode } from "react";
import { copyText } from "../../memory-clipboard";
import type { EnvPair, StaleInfo, Tone } from "../../operations-model";
import { toggleItem } from "../../operations-model";
import type { SourceProblem } from "../../operations-problems";
import type { Loadable, OpsSourceCheck } from "../../operations-types";
import { formatLocalTime } from "../../routine-model";
import { relativeTime } from "../../time";

export function StateChip({ label, tone }: { label: string; tone: Tone }) {
  return <span className={`tag tag--${tone}`}>{label}</span>;
}

export function ProjectSlug({ slug, label = "Slug:" }: { slug: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="ops__slug">
      <span className="muted small">
        {label} <code>{slug}</code>
      </span>
      <button
        type="button"
        className="act act--ghost"
        aria-label={`Copy slug ${slug}`}
        onClick={() => {
          void copyText(slug).then((ok) => {
            setCopied(ok);
            if (ok) setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </span>
  );
}

interface ReportRowProps {
  title: string;
  agent: string;
  createdAt: number;
  unread: boolean;
  onOpen: () => void;
}

export function ReportRow({ title, agent, createdAt, unread, onOpen }: ReportRowProps) {
  return (
    <li className="ops__plainrow">
      <button type="button" className={`ops__linkbtn ${unread ? "ops__unread" : ""}`} onClick={onOpen}>
        {title}
      </button>
      <span className="muted small">{agent}</span>
      <span className="spacer" />
      <time className="muted small">{relativeTime(createdAt)}</time>
    </li>
  );
}

export function SourceProblemView({ problem }: { problem: SourceProblem }) {
  const setup = problem.kind === "setup";
  return (
    <div className="ops__check" role="region" aria-label={setup ? "What the source needs" : "Why it needs attention"}>
      <p className={setup ? "ops__setup" : "error ops__error"}>{problem.message}</p>
      <RawProblems raw={problem.raw} />
    </div>
  );
}

export function RawProblems({ raw }: { raw: readonly string[] }) {
  if (raw.length === 0) return null;
  return (
    <details className="ops__details">
      <summary>Details</summary>
      <ul className="ops__plain ops__rawproblems">
        {raw.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
    </details>
  );
}

export function BackBar({ onBack, label = "Back" }: { onBack: () => void; label?: string }) {
  return (
    <div className="ops__crumbs">
      <button type="button" className="act act--ghost" onClick={onBack}>
        {label}
      </button>
    </div>
  );
}

export function ErrorLine({ text }: { text: string | null }) {
  if (text === null) return null;
  return (
    <p className="error ops__error" role="alert">
      {text}
    </p>
  );
}

interface ListEditorProps {
  label: string;
  items: string[];
  placeholder?: string;
  hint?: string;
  addLabel: string;
  onChange: (items: string[]) => void;
}

export function StringListEditor({ label, items, placeholder, hint, addLabel, onChange }: ListEditorProps) {
  const update = (index: number, value: string) => onChange(items.map((item, at) => (at === index ? value : item)));
  return (
    <fieldset className="ops__list">
      <legend>{label}</legend>
      {hint !== undefined && <small className="hint">{hint}</small>}
      {items.map((item, index) => (
        <div key={index} className="ops__listrow">
          <input className="in" aria-label={`${label} ${index + 1}`} value={item} placeholder={placeholder} onChange={(event) => update(index, event.target.value)} />
          <button type="button" className="act act--ghost" aria-label={`Remove ${label} ${index + 1}`} onClick={() => onChange(items.filter((_, at) => at !== index))}>
            Remove
          </button>
        </div>
      ))}
      <div>
        <button type="button" className="act" onClick={() => onChange([...items, ""])}>
          {addLabel}
        </button>
      </div>
    </fieldset>
  );
}

interface EnvEditorProps {
  pairs: EnvPair[];
  onChange: (pairs: EnvPair[]) => void;
}

export function EnvEditor({ pairs, onChange }: EnvEditorProps) {
  const update = (index: number, change: Partial<EnvPair>) => onChange(pairs.map((pair, at) => (at === index ? { ...pair, ...change } : pair)));
  return (
    <fieldset className="ops__list">
      <legend>Environment variables</legend>
      <small className="hint">Only values that are not secret. Secrets go in the env file.</small>
      {pairs.map((pair, index) => (
        <div key={index} className="ops__listrow ops__listrow--pair">
          <input className="in" aria-label={`Variable name ${index + 1}`} value={pair.key} placeholder="NAME" onChange={(event) => update(index, { key: event.target.value })} />
          <input className="in" aria-label={`Variable value ${index + 1}`} value={pair.value} placeholder="value" onChange={(event) => update(index, { value: event.target.value })} />
          <button type="button" className="act act--ghost" aria-label={`Remove variable ${index + 1}`} onClick={() => onChange(pairs.filter((_, at) => at !== index))}>
            Remove
          </button>
        </div>
      ))}
      <div>
        <button type="button" className="act" onClick={() => onChange([...pairs, { key: "", value: "" }])}>
          Add variable
        </button>
      </div>
    </fieldset>
  );
}

interface ChipPickerProps {
  label: string;
  options: { id: string; label: string }[];
  selected: string[];
  empty: string;
  onChange: (selected: string[]) => void;
}

export function ChipPicker({ label, options, selected, empty, onChange }: ChipPickerProps) {
  const known = new Set(options.map((option) => option.id));
  const orphans = selected.filter((id) => !known.has(id)).map((id) => ({ id, label: id }));
  const all = [...options, ...orphans];
  return (
    <fieldset className="ops__list">
      <legend>{label}</legend>
      {all.length === 0 && <small className="hint">{empty}</small>}
      <div className="ops__chips">
        {all.map((option) => (
          <label key={option.id} className={`ops__chipcheck ${selected.includes(option.id) ? "ops__chipcheck--on" : ""}`}>
            <input type="checkbox" checked={selected.includes(option.id)} onChange={() => onChange(toggleItem(selected, option.id))} />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function Section({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="ops__section" aria-label={title}>
      <div className="ops__sectionhead">
        <h2>{title}</h2>
        <span className="spacer" />
        {actions}
      </div>
      {children}
    </section>
  );
}

export function StaleTag() {
  return (
    <span className="tag tag--hold" title="The last refresh failed, so this number may be out of date.">
      stale
    </span>
  );
}

export function StaleBanner({ since, error, what = "data" }: { since: number | null; error: string; what?: string }) {
  const when = since === null ? "an earlier load" : formatLocalTime(since, Date.now());
  return (
    <p className="callout callout--warn ops__stale" role="status">
      Showing {what} from {when}; refresh failed: {error}
    </p>
  );
}

export interface StaleItem {
  what: string;
  info: StaleInfo | null;
}

export function StaleBanners({ items }: { items: StaleItem[] }) {
  return (
    <>
      {items.map((item) => (item.info === null ? null : <StaleBanner key={item.what} what={item.what} since={item.info.since} error={item.info.error} />))}
    </>
  );
}

interface LoadableBlockProps<T> {
  value: Loadable<T>;
  since: number | null;
  loading: string;
  banner?: boolean;
  quiet?: boolean;
  children: (data: T, stale: boolean) => ReactNode;
}

export function LoadableBlock<T>({ value, since, loading, banner = true, quiet = false, children }: LoadableBlockProps<T>) {
  if (value.status === "loading") return <p className="hint">{loading}</p>;
  if (value.status === "loaded") return <>{children(value.data, false)}</>;
  if (value.last === null) return quiet ? <p className="hint">Unavailable until Operations loads.</p> : <ErrorLine text={value.error} />;
  return (
    <>
      {banner && <StaleBanner since={since} error={value.error} />}
      {children(value.last, true)}
    </>
  );
}

export function Figure({ count, stale }: { count: number | null; stale: boolean }) {
  return (
    <>
      {count === null ? "unknown" : count}
      {stale && count !== null && (
        <>
          {" "}
          <StaleTag />
        </>
      )}
    </>
  );
}
