import { useState } from "react";
import { errorText } from "../../hub-request";
import { actOnOpsDecision, fetchOpsDecisions, mergeOpsDecision, updateOpsDecision } from "../../operations-api";
import { useRemote } from "../../operations-hooks";
import {
  acknowledgePatch,
  actionFor,
  actionLine,
  canActOn,
  cutQuestion,
  DECISION_STATUS_LABEL,
  DECISION_STATUS_TONE,
  DECISION_STATUSES,
  decisionsByDue,
  decisionsWithStatus,
  DEFAULT_SNOOZE_KEY,
  duplicateCandidates,
  followDefault,
  followUpDays,
  followUpDaysProblem,
  hasActions,
  canJudge,
  doneDecisions,
  isDone,
  resultReady,
  resultsFirst,
  FOLLOW_UP_DEFAULT_DAYS,
  followUpsDue,
  hasSimilar,
  raisedLabel,
  reopenPatch,
  resolutionProblem,
  runPatch,
  noteFitsOption,
  RESOLUTION_MAX,
  resolutionNote,
  resolvePatch,
  similarQuestion as similarQuestionOf,
  SNOOZE_OPTIONS,
  snoozePatch,
} from "../../operations-decisions";
import { isOverdue } from "../../operations-due";
import { agentName, dataOf, isStale, projectName } from "../../operations-model";
import { projectsSummary } from "../../operations-readable";
import type { OpsActBody, OpsAgent, OpsDecision, OpsDecisionPatch, OpsDecisionStatus, OpsProject } from "../../operations-types";
import { formatLocalTime } from "../../routine-model";
import { relativeTime } from "../../time";
import { useDecisionUndo } from "../../operations-undo";
import { ActionRunLine } from "./ActionRunLine";
import { actAvailability, ActOnThis, useActOptions, useActSupport } from "./ActOnThis";
import { ChooseOptionDialog } from "./ChooseOptionDialog";
import { DecisionActDialog, type ActMode, type ActPreset } from "./DecisionActDialog";
import { DecisionActionDialog, type ActionChoice } from "./DecisionActionDialog";
import { EarlierAttempts } from "./EarlierAttempts";
import { FollowUpCard } from "./FollowUpCard";
import { VerdictControls } from "./VerdictControls";
import { ErrorLine, Figure, LoadableBlock, StateChip } from "./parts";

interface Shared {
  agents: OpsAgent[];
  projects: OpsProject[];
  now: number;
  onChanged: () => Promise<void>;
  onOpenReport: (id: string) => void;
}

interface InboxProps extends Shared {
  version: number;
  projectId?: string;
}

export type InboxView = OpsDecisionStatus | "followup" | "done";

interface ListProps extends Shared {
  items: OpsDecision[];
  shown: InboxView;
  everyDecision: OpsDecision[];
}

export interface DecisionCardProps {
  decision: OpsDecision;
  agents: OpsAgent[];
  projects: OpsProject[];
  now: number;
  busy: boolean;
  duplicateOfQuestion?: string | null;
  similarQuestion?: string | null;
  onPatch: (patch: OpsDecisionPatch) => void;
  onPatchStrict?: (patch: OpsDecisionPatch) => Promise<void>;
  canAct?: boolean;
  onAct?: (body: OpsActBody) => Promise<void>;
  onMerge: (into: string) => void;
  onOpenReport: (id: string) => void;
}

interface PickerProps {
  selfId: string;
  busy: boolean;
  onMerge: (into: string) => void;
  onCancel: () => void;
}

function DuplicatePicker({ selfId, busy, onMerge, onCancel }: PickerProps) {
  const [target, setTarget] = useState("");
  const { value } = useRemote(() => fetchOpsDecisions(), "duplicate-candidates", selfId, "Could not load the decisions.");
  const candidates = duplicateCandidates(dataOf(value) ?? [], selfId);
  return (
    <div className="ops__ask" role="group" aria-label="Duplicate of">
      {value.status === "loading" && <p className="hint">Loading the other decisions...</p>}
      <ErrorLine text={value.status === "failed" && value.last === null ? value.error : null} />
      {value.status === "loaded" && candidates.length === 0 && <p className="hint">There is no other open decision to merge into.</p>}
      {candidates.length > 0 && (
        <label className="field">
          <span>This is a duplicate of</span>
          <select className="select" value={target} onChange={(event) => setTarget(event.target.value)}>
            <option value="">Pick a decision</option>
            {candidates.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {cutQuestion(candidate.question)}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="actions">
        <button type="button" className="act act--ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="act act--focus" disabled={busy || target === ""} onClick={() => onMerge(target)}>
          Mark as duplicate
        </button>
      </div>
    </div>
  );
}

export function DecisionCard({ decision, agents, projects, now, busy, duplicateOfQuestion = null, similarQuestion = null, canAct = false, onPatch, onPatchStrict, onAct, onMerge, onOpenReport }: DecisionCardProps) {
  const [resolving, setResolving] = useState(false);
  const [merging, setMerging] = useState(false);
  const [similarHidden, setSimilarHidden] = useState(false);
  const [note, setNote] = useState("");
  const [snoozeKey, setSnoozeKey] = useState(DEFAULT_SNOOZE_KEY);
  const [follow, setFollow] = useState<boolean | null>(null);
  const [followDays, setFollowDays] = useState(FOLLOW_UP_DEFAULT_DAYS);
  const [running, setRunning] = useState<string | null>(null);
  const [switching, setSwitching] = useState<{ mode: ActMode; preset: ActPreset } | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const offerUndo = useDecisionUndo();
  const acting = canAct && onAct !== undefined && canActOn(decision);
  const availability = actAvailability(acting, useActOptions(decision, acting));
  const status = decision.status;
  const days = SNOOZE_OPTIONS.find((option) => option.key === snoozeKey)?.days ?? 1;
  const noteProblem = resolutionProblem(note);
  const tooLongFor = decision.options.filter((option) => !noteFitsOption(note, option));
  const projectsLabel = projectsSummary(decision.projects.map((id) => projectName(projects, id)));
  const raised = raisedLabel(decision.raisedCount);
  const settled = status === "resolved";
  const topic = decision.topic ?? null;
  const chosen = decision.chosenOption ?? null;
  const settledNote = resolutionNote(decision);
  const followOn = follow ?? followDefault(decision);
  const lined = hasActions(decision);
  const sendStrict = (patch: OpsDecisionPatch): Promise<void> => (onPatchStrict === undefined ? Promise.resolve(onPatch(patch)) : onPatchStrict(patch));
  const pendingAction = running === null ? null : actionFor(decision, running);
  const decided = (started: boolean): void => offerUndo?.(decision.id, started);
  const actAndUndo =
    onAct === undefined
      ? undefined
      : async (body: OpsActBody): Promise<void> => {
          await onAct(body);
          if (body.resolve === true) decided(true);
        };
  const daysProblem = followOn ? followUpDaysProblem(followDays) : null;
  const followValue = followOn ? followUpDays(followDays) : null;
  const outcome = decision.outcome ?? null;
  const followUpAt = decision.followUpAt ?? null;

  return (
    <li className="ops__card" aria-label={decision.question}>
      <div className="ops__cardhead">
        <strong className="ops__name">{decision.question}</strong>
        <StateChip label={DECISION_STATUS_LABEL[status]} tone={DECISION_STATUS_TONE[status]} />
        {isDone(decision) && <span className="chip">Done</span>}
        {resultReady(decision) && <span className="chip">Result ready</span>}
        {topic !== null && topic.length > 0 && <span className="chip">{topic}</span>}
        {raised !== null && <span className="chip">{raised}</span>}
        {!settled && isOverdue(decision.due, now) && <StateChip label="Overdue" tone="hold" />}
        <span className="spacer" />
        <button type="button" className="act act--ghost" onClick={() => onOpenReport(decision.reportId)}>
          Open report
        </button>
      </div>
      <ActionRunLine decision={decision} agents={agents} now={now} onOpenReport={onOpenReport} />
      {!settled && !similarHidden && similarQuestion !== null && decision.similarTo != null && (
        <div className="ops__ask" role="group" aria-label="Looks similar">
          <p className="ops__meta">Looks similar to: {similarQuestion}</p>
          <div className="actions">
            <button type="button" className="act" disabled={busy} onClick={() => onMerge(decision.similarTo as string)}>
              Same decision
            </button>
            <button type="button" className="act act--ghost" onClick={() => setSimilarHidden(true)}>
              Different
            </button>
          </div>
        </div>
      )}
      {decision.duplicateOf !== undefined && decision.duplicateOf !== null && <p className="ops__meta">Duplicate of {duplicateOfQuestion ?? "another decision"}</p>}
      {decision.options.length > 0 &&
        (settled ? (
          <ul className="ops__plain">
            {decision.options.map((option) => (
              <li key={option}>{option}</li>
            ))}
          </ul>
        ) : (
          <div className={`ops__optionbtns ${lined ? "ops__optionbtns--lined" : ""}`} role="group" aria-label="Resolve with an option">
            {decision.options.map((option) => {
              const action = actionFor(decision, option);
              if (action !== null) {
                const line = actionLine(action, action.kind === "investigate" ? agentName(agents, action.agentId) : "");
                return (
                  <button key={option} type="button" className="act ops__option ops__option--action" disabled={busy} onClick={() => setRunning(option)}>
                    <span className="ops__optiontext">
                      <svg className="ops__optionmark" viewBox="0 0 10 10" width={10} height={10} aria-hidden="true" focusable="false">
                        <path d="M2 1 L9 5 L2 9 z" fill="currentColor" />
                      </svg>
                      {option}
                    </span>
                    <span className="ops__optionline" title={line}>
                      {line}
                    </span>
                  </button>
                );
              }
              return (
                <button key={option} type="button" className={`act ${lined ? "ops__option" : ""}`} disabled={busy} onClick={() => setRunning(option)}>
                  {lined ? <span className="ops__optiontext">{option}</span> : option}
                  {lined && <span className="ops__optionline" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        ))}
      {!settled && decision.options.length > 0 && <p className="ops__decidehint">Deciding records your choice. Nothing runs unless an option shows ▶ or you use the buttons below.</p>}
      {canAct && actAndUndo !== undefined && <ActOnThis decision={decision} busy={busy} onAct={actAndUndo} />}
      <p className="ops__meta">
        {agentName(agents, decision.agentId)}
        {" · "}
        {decision.projects.length === 0 ? (
          <span className="chip">General</span>
        ) : projectsLabel.title === null ? (
          decision.projects.map((id) => (
            <span key={id} className="chip">
              {projectName(projects, id)}
            </span>
          ))
        ) : (
          <span className="chip" title={projectsLabel.title}>
            {projectsLabel.text}
          </span>
        )}{" "}
        · Owner: {decision.owner ?? "not set"} · Due: {decision.due ?? "not set"} · Asked {relativeTime(decision.createdAt)}
      </p>
      {status === "snoozed" && <p className="ops__meta">{decision.snoozedUntil === null ? "Snoozed until unknown" : `Snoozed until ${formatLocalTime(decision.snoozedUntil, now)}`}</p>}
      {settled && chosen !== null && (
        <p className="ops__meta">
          Chosen: <strong>{chosen}</strong>
        </p>
      )}
      <EarlierAttempts decision={decision} />
      {settled && outcome !== null && (
        <>
          <p className="ops__meta">Outcome{decision.outcomeAt === null || decision.outcomeAt === undefined ? "" : ` on ${formatLocalTime(decision.outcomeAt, now)}`}</p>
          <p className="ops__text ops__preline">{outcome}</p>
        </>
      )}
      {settled && outcome === null && followUpAt !== null && <p className="ops__meta">Follow-up on {formatLocalTime(followUpAt, now)}</p>}
      {settled && canJudge(decision) && <VerdictControls busy={busy} onPatch={onPatch} />}
      {settled && (decision.resolution === null ? <p className="ops__text">No resolution note.</p> : settledNote !== null && settledNote.length > 0 ? <p className="ops__text">{settledNote}</p> : null)}

      {resolving ? (
        <div className="ops__ask">
          <label className="field">
            <span>Note (optional)</span>
            <textarea className="in area" value={note} onChange={(event) => setNote(event.target.value)} />
          </label>
          <small className="hint">
            {note.trim().length} of {RESOLUTION_MAX} characters
          </small>
          {tooLongFor.length > 0 && noteProblem === null && <small className="hint">The note is too long to go with: {tooLongFor.map((option) => cutQuestion(option, 40)).join(", ")}. Shorten it to pick {tooLongFor.length === 1 ? "that option" : "those options"}.</small>}
          {decision.options.length > 0 && <small className="hint">Pick an option above to decide with it, or confirm to decide without one.</small>}
          <ErrorLine text={noteProblem} />
          <div className="ops__followup" role="group" aria-label="Follow-up">
            <label className="ops__pincheck">
              <input type="checkbox" checked={followOn} onChange={(event) => setFollow(event.target.checked)} />
              <span>Check the result in</span>
            </label>
            <input className="in" inputMode="numeric" aria-label="Days until the follow-up" value={followDays} disabled={!followOn} onChange={(event) => setFollowDays(event.target.value)} />
            <span>days</span>
          </div>
          <ErrorLine text={daysProblem} />
          <ErrorLine text={inlineError} />
          <div className="actions">
            <button type="button" className="act act--ghost" onClick={() => setResolving(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="act act--focus"
              disabled={busy || noteProblem !== null || daysProblem !== null}
              onClick={() => {
                setInlineError(null);
                sendStrict(resolvePatch(note, undefined, followValue)).then(
                  () => decided(false),
                  (err: unknown) => setInlineError(errorText(err, "Could not update the decision.")),
                );
              }}
            >
              Decide
            </button>
          </div>
        </div>
      ) : (
        <div className="ops__cardhead">
          {status === "open" && (
            <button type="button" className="act" disabled={busy} onClick={() => onPatch(acknowledgePatch())}>
              Acknowledge
            </button>
          )}
          {(status === "open" || status === "acknowledged") && (
            <>
              <select className="select" aria-label="Snooze for" value={snoozeKey} onChange={(event) => setSnoozeKey(event.target.value)}>
                {SNOOZE_OPTIONS.map((option) => (
                  <option key={option.key} value={option.key}>
                    {option.label}
                  </option>
                ))}
              </select>
              <button type="button" className="act" disabled={busy} onClick={() => onPatch(snoozePatch(Date.now(), days))}>
                Snooze
              </button>
            </>
          )}
          {!settled && (
            <button type="button" className="act act--focus" disabled={busy} onClick={() => setResolving(true)}>
              Decide
            </button>
          )}
          {!settled && (
            <button type="button" className="act" disabled={busy} aria-pressed={merging} onClick={() => setMerging(!merging)}>
              Duplicate of...
            </button>
          )}
          {status !== "open" && (
            <button type="button" className="act act--ghost" disabled={busy} onClick={() => onPatch(reopenPatch())}>
              Reopen
            </button>
          )}
        </div>
      )}
      {running !== null && pendingAction !== null && (
        <DecisionActionDialog
          decision={decision}
          option={running}
          action={pendingAction}
          agents={agents}
          initialNote={note}
          onCancel={() => setRunning(null)}
          onResolveOnly={async (choice: ActionChoice) => {
            await sendStrict(resolvePatch(choice.note, running, choice.followUpInDays));
            setRunning(null);
            decided(false);
          }}
          onRun={async (choice: ActionChoice, seenUpdatedAt: number, digest: string | undefined) => {
            await sendStrict(runPatch(choice.note, running, choice.followUpInDays, seenUpdatedAt, digest));
            setRunning(null);
            decided(true);
          }}
        />
      )}
      {running !== null && pendingAction === null && (
        <ChooseOptionDialog
          decision={decision}
          option={running}
          initialNote={note}
          act={availability}
          onCancel={() => setRunning(null)}
          onDecide={async (choice: ActionChoice) => {
            await sendStrict(resolvePatch(choice.note, running, choice.followUpInDays));
            setRunning(null);
            decided(false);
          }}
          onSwitch={(mode, preset) => {
            setRunning(null);
            setSwitching({ mode, preset });
          }}
        />
      )}
      {switching !== null && actAndUndo !== undefined && (
        <DecisionActDialog
          mode={switching.mode}
          prefetched={availability.status === "ready" ? availability.options : undefined}
          preset={switching.preset}
          decision={decision}
          onCancel={() => setSwitching(null)}
          onAct={async (body: OpsActBody) => {
            await actAndUndo(body);
            setSwitching(null);
          }}
        />
      )}
      {merging && !resolving && !settled && <DuplicatePicker selfId={decision.id} busy={busy} onMerge={onMerge} onCancel={() => setMerging(false)} />}
    </li>
  );
}

export const duplicateQuestion = (decision: OpsDecision, everyDecision: readonly OpsDecision[]): string | null => {
  const target = decision.duplicateOf ?? null;
  if (target === null) return null;
  const found = everyDecision.find((item) => item.id === target);
  return found === undefined ? null : cutQuestion(found.question);
};

function DecisionList({ items, shown, everyDecision, agents, projects, now, onChanged, onOpenReport }: ListProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const visible = shown === "followup" ? followUpsDue(items, now) : shown === "done" ? doneDecisions(items) : shown === "resolved" ? decisionsWithStatus(items, shown) : shown === "open" ? resultsFirst(decisionsByDue(decisionsWithStatus(items, shown))) : decisionsByDue(decisionsWithStatus(items, shown));

  const run = async (decision: OpsDecision, action: () => Promise<unknown>) => {
    setBusy(decision.id);
    setError(null);
    try {
      await action();
      await onChanged();
    } catch (err) {
      setError(errorText(err, "Could not update the decision."));
    } finally {
      setBusy(null);
    }
  };

  const canAct = useActSupport(visible.find((item) => canActOn(item))?.id ?? null);

  const runAct = async (decision: OpsDecision, body: OpsActBody): Promise<void> => {
    setBusy(decision.id);
    setError(null);
    try {
      await actOnOpsDecision(decision.id, body);
    } catch (err) {
      setBusy(null);
      await onChanged().catch(() => undefined);
      throw err;
    }
    try {
      await onChanged();
    } catch (err) {
      setError(errorText(err, "Could not update the decision."));
    } finally {
      setBusy(null);
    }
  };

  const runStrict = async (decision: OpsDecision, change: OpsDecisionPatch): Promise<void> => {
    setBusy(decision.id);
    setError(null);
    try {
      await updateOpsDecision(decision.id, change);
    } catch (err) {
      setBusy(null);
      await onChanged().catch(() => undefined);
      throw err;
    }
    try {
      await onChanged();
    } catch (err) {
      setError(errorText(err, "Could not update the decision."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <ErrorLine text={error} />
      {visible.length === 0 ? (
        <p className="hint">{shown === "open" ? "No open decisions. Agents raise them in their reports." : shown === "followup" ? "No follow-ups are due." : shown === "done" ? "No decisions are done yet." : shown === "resolved" ? "No decisions have been decided yet." : `No ${DECISION_STATUS_LABEL[shown].toLowerCase()} decisions.`}</p>
      ) : (
        <ul className="ops__cards" aria-label={shown === "followup" ? "Follow-ups due" : shown === "done" ? "Done decisions" : `${DECISION_STATUS_LABEL[shown]} decisions`}>
          {visible.map((decision) =>
            shown === "followup" ? (
              <FollowUpCard key={decision.id} decision={decision} agents={agents} projects={projects} now={now} busy={busy !== null} onPatch={(change) => void run(decision, () => updateOpsDecision(decision.id, change))} onOpenReport={onOpenReport} />
            ) : (
              <DecisionCard
                key={decision.id}
                decision={decision}
                agents={agents}
                projects={projects}
                now={now}
                busy={busy !== null}
                duplicateOfQuestion={duplicateQuestion(decision, everyDecision)}
                similarQuestion={similarQuestionOf(decision, everyDecision)}
                onPatch={(change) => void run(decision, () => updateOpsDecision(decision.id, change))}
                onPatchStrict={(change) => runStrict(decision, change)}
                canAct={canAct}
                onAct={(body) => runAct(decision, body)}
                onMerge={(into) => void run(decision, () => mergeOpsDecision(decision.id, into))}
                onOpenReport={onOpenReport}
              />
            ),
          )}
        </ul>
      )}
    </>
  );
}

const mergedAway = (items: readonly OpsDecision[] | null): boolean => (items ?? []).some((item) => item.duplicateOf !== undefined && item.duplicateOf !== null);

export function DecisionsInbox({ version, projectId, ...shared }: InboxProps) {
  const [view, setView] = useState<InboxView>("open");
  const status: OpsDecisionStatus = view === "followup" || view === "done" ? "resolved" : view;
  const scope = projectId === undefined ? {} : { projectId };
  const key = `${view}|${projectId ?? ""}`;
  const primary = useRemote(() => (view === "followup" ? Promise.resolve<OpsDecision[]>([]) : fetchOpsDecisions({ status, ...scope })), key, version, "Could not load the decisions.");
  const due = useRemote(() => fetchOpsDecisions({ followUp: "due", ...scope }), `followups-due|${projectId ?? ""}`, version, "Could not load the follow-ups.");
  const { value, since } = view === "followup" ? due : primary;
  const items = dataOf(value);
  const dueCount = followUpsDue(dataOf(due.value), shared.now).length;
  const needTargets = (status === "resolved" && view !== "followup" && mergedAway(items)) || hasSimilar(items);
  const targets = useRemote(() => (needTargets ? fetchOpsDecisions(projectId === undefined ? {} : { projectId }) : Promise.resolve([])), `targets|${needTargets}|${projectId ?? ""}`, version, "Could not load the decisions.");

  return (
    <div className="ops__stack">
      <div className="ops__tabs" role="group" aria-label="Decision status">
        {DECISION_STATUSES.map((item) => (
          <button key={item} type="button" className={`pill ${view === item ? "pill--on" : ""}`} aria-pressed={view === item} onClick={() => setView(item)}>
            {DECISION_STATUS_LABEL[item]}
            {view === item && (
              <span className="pill__count">
                <Figure count={items === null ? null : item === "resolved" ? decisionsWithStatus(items, "resolved").length : items.length} stale={isStale(value)} />
              </span>
            )}
          </button>
        ))}
        <button type="button" className={`pill ${view === "done" ? "pill--on" : ""}`} aria-pressed={view === "done"} onClick={() => setView("done")}>
          Done
          {view === "done" && (
            <span className="pill__count">
              <Figure count={items === null ? null : doneDecisions(items).length} stale={isStale(value)} />
            </span>
          )}
        </button>
        {(dueCount > 0 || view === "followup") && (
          <button type="button" className={`pill ${view === "followup" ? "pill--on" : ""}`} aria-pressed={view === "followup"} onClick={() => setView("followup")}>
            Follow-up due ({dueCount})
          </button>
        )}
      </div>
      <LoadableBlock value={value} since={since} loading="Loading decisions...">
        {(list) => <DecisionList items={list} shown={view} everyDecision={dataOf(targets.value) ?? []} {...shared} />}
      </LoadableBlock>
    </div>
  );
}
