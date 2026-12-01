import { useEffect, useRef, useState, type ReactNode } from "react";
import { errorText } from "../../hub-request";
import { fetchOpsActOptions } from "../../operations-api";
import {
  ACT_PROMPT_MAX,
  ACT_QUESTION_MAX,
  ACT_TITLE_MAX,
  actAgentLabel,
  actLengthProblem,
  actStatusAllowsResolve,
  ACTION_COST_NOTE,
  BUSY_HINT,
  firstFreeAgent,
  followUpDays,
  followUpDaysProblem,
  FOLLOW_UP_DEFAULT_DAYS,
  noteFitsOption,
  orderedActAgents,
  resolutionProblem,
  resolvePatch,
  RESOLUTION_MAX,
  TASK_LINE_HINT,
  taskLineUntouched,
} from "../../operations-decisions";
import type { OpsActBody, OpsActOptions, OpsDecision } from "../../operations-types";
import { ErrorLine } from "./parts";

export type ActMode = "investigate" | "delegate";

export interface ActPreset {
  on: boolean;
  option: string;
  note: string;
  follow: boolean;
  days: string;
}

interface Props {
  mode: ActMode;
  prefetched?: OpsActOptions;
  preset?: ActPreset;
  decision: OpsDecision;
  onCancel: () => void;
  onAct: (body: OpsActBody) => Promise<void>;
}

interface FormProps extends Props {
  options: OpsActOptions;
}

interface ShellProps {
  title: string;
  label: string;
  starting: boolean;
  onCancel: () => void;
  children: ReactNode;
  footer: ReactNode;
  problem?: string | null;
}

const TITLES: Record<ActMode, string> = { investigate: "Investigate", delegate: "Delegate" };

function Shell({ title, label, starting, onCancel, children, footer, problem = null }: ShellProps) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !starting) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, starting]);

  return (
    <div className="modal__overlay" onClick={starting ? undefined : onCancel}>
      <div className="modal modal--wide ops__actiondialog" role="dialog" aria-modal="true" aria-label={label} aria-busy={starting} onClick={(event) => event.stopPropagation()}>
        <header className="modal__header">
          <h2>{title}</h2>
        </header>
        <div className="modal__body">{children}</div>
        {problem !== null && (
          <div className="ops__actionerr">
            <ErrorLine text={problem} />
          </div>
        )}
        <footer className="modal__footer ops__actionfoot">{footer}</footer>
      </div>
    </div>
  );
}

function Counter({ text, max }: { text: string; max: number }) {
  return (
    <small className="hint">
      {text.trim().length} of {max} characters
    </small>
  );
}

interface ResolveState {
  on: boolean;
  option: string;
  note: string;
  follow: boolean;
  days: string;
}

const RESOLVE_INITIAL: ResolveState = { on: false, option: "", note: "", follow: true, days: FOLLOW_UP_DEFAULT_DAYS };

function resolveProblems(state: ResolveState): { note: string | null; days: string | null } {
  if (!state.on) return { note: null, days: null };
  const note = resolutionProblem(state.note) ?? (state.option !== "" && !noteFitsOption(state.note, state.option) ? "The note is too long to go with this option. Shorten it." : null);
  return { note, days: state.follow ? followUpDaysProblem(state.days) : null };
}

function resolveFields(state: ResolveState): Pick<OpsActBody, "resolve" | "chosenOption" | "resolution" | "followUpInDays"> {
  if (!state.on) return {};
  const patch = resolvePatch(state.note, state.option === "" ? undefined : state.option, state.follow ? followUpDays(state.days) : null);
  return { resolve: true, ...(patch.chosenOption === undefined ? {} : { chosenOption: patch.chosenOption }), ...(patch.resolution === undefined ? {} : { resolution: patch.resolution }), ...(patch.followUpInDays === undefined ? {} : { followUpInDays: patch.followUpInDays }) };
}

interface ResolveBlockProps {
  decision: OpsDecision;
  state: ResolveState;
  disabled: boolean;
  onChange: (next: ResolveState) => void;
}

function ResolveBlock({ decision, state, disabled, onChange }: ResolveBlockProps) {
  if (!actStatusAllowsResolve(decision)) return null;
  const problems = resolveProblems(state);
  const set = (change: Partial<ResolveState>) => onChange({ ...state, ...change });
  return (
    <div className="ops__alsoresolve">
      <label className="ops__pincheck">
        <input type="checkbox" checked={state.on} disabled={disabled} onChange={(event) => set({ on: event.target.checked })} />
        <span>Also decide this now</span>
      </label>
      {state.on && (
        <div className="ops__ask" role="group" aria-label="Decide this now">
          <label className="field">
            <span>Chosen option</span>
            <select className="select" value={state.option} disabled={disabled} onChange={(event) => set({ option: event.target.value })}>
              <option value="">No option (resolve without one)</option>
              {decision.options.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Note (optional)</span>
            <textarea className="in area" value={state.note} disabled={disabled} onChange={(event) => set({ note: event.target.value })} />
          </label>
          <Counter text={state.note} max={RESOLUTION_MAX} />
          <ErrorLine text={problems.note} />
          <div className="ops__followup" role="group" aria-label="Follow-up">
            <label className="ops__pincheck">
              <input type="checkbox" checked={state.follow} disabled={disabled} onChange={(event) => set({ follow: event.target.checked })} />
              <span>Check the result in</span>
            </label>
            <input className="in" inputMode="numeric" aria-label="Days until the follow-up" value={state.days} disabled={!state.follow || disabled} onChange={(event) => set({ days: event.target.value })} />
            <span>days</span>
          </div>
          <ErrorLine text={problems.days} />
        </div>
      )}
    </div>
  );
}

const presetState = (preset: ActPreset | undefined): ResolveState => (preset === undefined ? RESOLVE_INITIAL : { on: preset.on, option: preset.option, note: preset.note, follow: preset.follow, days: preset.days });

function ActForm({ mode, preset, decision, options, onCancel, onAct }: FormProps) {
  const agents = orderedActAgents(options.agents);
  const [agentId, setAgentId] = useState(firstFreeAgent(agents)?.id ?? "");
  const [question, setQuestion] = useState(options.suggestedQuestion);
  const [workspace, setWorkspace] = useState("");
  const [repo, setRepo] = useState("");
  const [title, setTitle] = useState(options.suggestedTitle);
  const [prompt, setPrompt] = useState(options.suggestedPrompt);
  const [resolve, setResolve] = useState<ResolveState>(presetState(preset));
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const live = useRef(true);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    live.current = true;
    cancelRef.current?.focus();
    return () => {
      live.current = false;
    };
  }, []);

  const repos = options.workspaces.find((item) => item.name === workspace)?.repos ?? [];
  const resolveIssues = resolveProblems(resolve);
  const investigating = mode === "investigate";
  const questionProblem = investigating ? actLengthProblem(question, "The question", ACT_QUESTION_MAX) : null;
  const titleProblem = investigating ? null : actLengthProblem(title, "The title", ACT_TITLE_MAX);
  const promptProblem = investigating ? null : actLengthProblem(prompt, "The prompt", ACT_PROMPT_MAX);
  const untouched = !investigating && taskLineUntouched(prompt, options.suggestedPrompt);
  const busyAgent = investigating && agents.find((agent) => agent.id === agentId)?.busy === true;
  const ready = investigating ? agentId !== "" && questionProblem === null && !busyAgent : workspace !== "" && titleProblem === null && promptProblem === null && !untouched;
  const valid = ready && resolveIssues.note === null && resolveIssues.days === null;

  const body = (): OpsActBody =>
    investigating
      ? { kind: "investigate", agentId, question: question.trim(), ...resolveFields(resolve) }
      : { kind: "delegate", workspace, ...(repo === "" ? {} : { repo }), title: title.trim(), prompt, ...resolveFields(resolve) };

  const submit = async () => {
    setPending(true);
    setProblem(null);
    try {
      await onAct(body());
    } catch (err) {
      if (!live.current) return;
      setPending(false);
      setProblem(errorText(err, "Could not start it."));
    }
  };

  return (
    <Shell
      title={`${TITLES[mode]} from this decision`}
      label={TITLES[mode]}
      starting={pending}
      onCancel={onCancel}
      problem={problem}
      footer={
        <>
          <button ref={cancelRef} type="button" className="act act--ghost" disabled={pending} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="act act--focus" disabled={!valid || pending} onClick={() => void submit()}>
            {pending ? "Starting..." : investigating ? "Run investigation" : "Start task"}
          </button>
        </>
      }
    >
      <dl className="ops__facts">
        <div className="ops__fact">
          <dt>Decision</dt>
          <dd>{decision.question}</dd>
        </div>
      </dl>
      <section className="ops__whatruns" aria-label="What will run">
        <h3 className="ops__subhead">What will run</h3>
        {investigating ? (
          <>
            <label className="field">
              <span>Assistant</span>
              <select className="select" value={agentId} disabled={pending || agents.length === 0} onChange={(event) => setAgentId(event.target.value)}>
                {agents.length === 0 && <option value="">No assistant available</option>}
                {agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {actAgentLabel(agent)}
                  </option>
                ))}
              </select>
            </label>
            {busyAgent && <p className="hint">{BUSY_HINT}</p>}
            <label className="field">
              <span>Question</span>
              <textarea className="in area" value={question} disabled={pending} onChange={(event) => setQuestion(event.target.value)} />
            </label>
            <Counter text={question} max={ACT_QUESTION_MAX} />
            <ErrorLine text={questionProblem} />
          </>
        ) : (
          <>
            <label className="field">
              <span>Workspace</span>
              <select
                className="select"
                value={workspace}
                disabled={pending}
                onChange={(event) => {
                  setWorkspace(event.target.value);
                  setRepo("");
                }}
              >
                <option value="">Pick a workspace</option>
                {options.workspaces.map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Repo (optional)</span>
              <select className="select" value={repo} disabled={pending || workspace === ""} onChange={(event) => setRepo(event.target.value)}>
                <option value="">No repo (run in the workspace)</option>
                {repos.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Title</span>
              <input className="in" value={title} disabled={pending} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <ErrorLine text={titleProblem} />
            <label className="field">
              <span>Prompt</span>
              <textarea className="in area ops__monoarea" value={prompt} disabled={pending} spellCheck={false} onChange={(event) => setPrompt(event.target.value)} />
            </label>
            <Counter text={prompt} max={ACT_PROMPT_MAX} />
            <ErrorLine text={promptProblem} />
            {untouched && promptProblem === null && <p className="hint">{TASK_LINE_HINT}</p>}
          </>
        )}
        <p className="hint">{investigating ? ACTION_COST_NOTE.investigate : "Starts a Claude task in that workspace with its own permissions."}</p>
      </section>
      <ResolveBlock decision={decision} state={resolve} disabled={pending} onChange={setResolve} />
    </Shell>
  );
}

export function DecisionActDialog(props: Props) {
  const { mode, decision, onCancel, prefetched } = props;
  const [options, setOptions] = useState<OpsActOptions | null>(prefetched ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (prefetched !== undefined && attempt === 0) return undefined;
    let live = true;
    setLoadError(null);
    fetchOpsActOptions(decision.id).then(
      (loaded) => {
        if (!live) return;
        if (loaded === null) setLoadError("This Hub version cannot start an action from a decision.");
        else setOptions(loaded);
      },
      (err: unknown) => {
        if (live) setLoadError(errorText(err, "Could not load the options."));
      },
    );
    return () => {
      live = false;
    };
  }, [decision.id, attempt]);

  if (options !== null) return <ActForm {...props} options={options} />;
  return (
    <Shell
      title={`${TITLES[mode]} from this decision`}
      label={TITLES[mode]}
      starting={false}
      onCancel={onCancel}
      footer={
        <>
          <button type="button" className="act act--ghost" onClick={onCancel}>
            Cancel
          </button>
          {loadError !== null && (
            <button type="button" className="act" onClick={() => setAttempt(attempt + 1)}>
              Try again
            </button>
          )}
        </>
      }
    >
      {loadError === null ? (
        <p className="hint" role="status">
          Loading the options...
        </p>
      ) : (
        <ErrorLine text={loadError} />
      )}
    </Shell>
  );
}
