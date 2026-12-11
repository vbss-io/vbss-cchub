import { Router, type Request, type RequestHandler, type Response } from "express";
import { NotFoundError } from "../delegation-launch.js";
import { asString, sendError } from "../route-helpers.js";
import { broadcast } from "../sse.js";
import { actionDigest, actionViews } from "./decision-action-parse.js";
import { actOptions, parseActBody } from "./decision-act.js";
import { actOnDecision, DecisionActionRefused, ensureDecisionActions, resolveAndRunAction } from "./decision-actions.js";
import { DecisionConflictError, getDecision, listDecisions, mergeDecision, parseDecisionStatus, recordDecisionApproval, recordVerdict, updateDecision, updateDecisionProjects, updateFollowUp, type DecisionPatch, type FollowUpPatch, type Verdict } from "./decision-store.js";
import { parseApproval } from "./approval.js";
import { DECISION_APPROVAL_TOOLS } from "./approved-actions.js";
import { resolveProjectRef } from "./project-slug.js";
import { listProjects } from "./store.js";
import type { DecisionRecord } from "./types.js";
import { bad, object } from "./validation.js";

type ViewedDecision = Omit<DecisionRecord, "actions"> & { actions: ReturnType<typeof actionViews> };

export const decisionListView = (decision: DecisionRecord): ViewedDecision => ({ ...decision, actions: actionViews(decision.actions, decision.question) });

export const decisionFullView = (decision: DecisionRecord): ViewedDecision => ({ ...decision, actions: decision.actions.map((action) => ({ ...action, truncated: false, digest: actionDigest(action, decision.question) })) });

const handle =
  (action: (req: Request, res: Response) => void): RequestHandler =>
  (req, res) => {
    try {
      action(req, res);
    } catch (err) {
      if (err instanceof DecisionActionRefused) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      if (err instanceof DecisionConflictError) {
        res.status(err.status).json({ error: err.message, code: "invalid-transition" });
        return;
      }
      sendError(res, err);
    }
  };

function parsePatch(body: Record<string, unknown>): DecisionPatch {
  const status = parseDecisionStatus(body.status);
  const snoozedUntil = body.snoozedUntil;
  if (snoozedUntil !== undefined && snoozedUntil !== null && (typeof snoozedUntil !== "number" || !Number.isInteger(snoozedUntil))) bad("snoozedUntil must be an integer timestamp in milliseconds");
  const resolution = body.resolution;
  if (resolution !== undefined && resolution !== null && typeof resolution !== "string") bad("resolution must be a string");
  const chosenOption = body.chosenOption;
  if (chosenOption !== undefined && chosenOption !== null && typeof chosenOption !== "string") bad("chosenOption must be a string");
  return { status, snoozedUntil: snoozedUntil as number | null | undefined, resolution: resolution as string | null | undefined, chosenOption: chosenOption as string | null | undefined, ...parseFollowUpFields(body) };
}

function parseFollowUpFields(body: Record<string, unknown>): Pick<FollowUpPatch, "followUpInDays" | "followUpAt"> {
  for (const field of ["followUpInDays", "followUpAt"]) {
    const value = body[field];
    if (value !== undefined && value !== null && (typeof value !== "number" || !Number.isInteger(value))) bad(`${field} must be an integer`);
  }
  return { followUpInDays: body.followUpInDays as number | null | undefined, followUpAt: body.followUpAt as number | null | undefined };
}

function parseFollowUpPatch(body: Record<string, unknown>): FollowUpPatch {
  if (body.outcome !== undefined && body.outcome !== null && typeof body.outcome !== "string") bad("outcome must be a string");
  return { ...parseFollowUpFields(body), outcome: body.outcome as string | null | undefined };
}

function parseRunAction(body: Record<string, unknown>): { option: string; expectedUpdatedAt: number; actionDigest: string } | null {
  const run = body.runAction;
  if (run === undefined || run === null || run === false) return null;
  if (run !== true) return bad("runAction must be a boolean");
  if (body.status !== "resolved") bad("runAction needs status resolved");
  const chosen = body.chosenOption;
  if (typeof chosen !== "string" || chosen === "") bad("runAction needs chosenOption");
  if (body.actionOption !== chosen) bad("actionOption must equal chosenOption");
  if (typeof body.expectedUpdatedAt !== "number" || !Number.isInteger(body.expectedUpdatedAt)) bad("runAction needs expectedUpdatedAt, the updatedAt of the decision as it was shown");
  if (typeof body.actionDigest !== "string" || body.actionDigest === "") bad("runAction needs actionDigest, the digest of the action as it was shown");
  if (body.projects !== undefined) bad("runAction cannot be combined with projects");
  if (body.outcome !== undefined && body.outcome !== null) bad("outcome applies to a resolved decision");
  return { option: chosen as string, expectedUpdatedAt: body.expectedUpdatedAt as number, actionDigest: body.actionDigest as string };
}

function parseVerdict(body: Record<string, unknown>): Verdict | null {
  if (body.worked === undefined) return null;
  if (typeof body.worked !== "boolean") bad("worked must be a boolean");
  if (body.status !== undefined && body.status !== "resolved") bad("worked applies to a decided decision");
  if (body.outcome !== undefined && body.outcome !== null && typeof body.outcome !== "string") bad("outcome must be a string");
  for (const field of ["followUpInDays", "followUpAt", "projects", "runAction", "snoozedUntil"]) if (body[field] !== undefined && body[field] !== null) bad(`worked cannot be combined with ${field}`);
  return { worked: body.worked as boolean, outcome: (body.outcome ?? null) as string | null };
}

const FOLLOW_UP_FIELDS = ["followUpInDays", "followUpAt", "outcome"];
const hasFollowUp = (body: Record<string, unknown>): boolean => FOLLOW_UP_FIELDS.some((field) => body[field] !== undefined && body[field] !== null);

function parseProjects(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string" && item.trim() !== "")) return bad("projects must be an array of project ids or slugs");
  const projects = listProjects();
  const found: string[] = [];
  for (const reference of value as string[]) {
    const id = resolveProjectRef(reference.trim(), projects);
    if (!projects.some((project) => project.id === id)) bad(`unknown project "${reference}"`);
    if (!found.includes(id)) found.push(id);
  }
  return found;
}

function assertApprovedChange(body: Record<string, unknown>): void {
  if (body.runAction !== undefined && body.runAction !== null && body.runAction !== false) bad("an approved change cannot start an action: actions start only from the Hub app");
  if (body.projects !== undefined) bad("an approved change cannot move a decision between projects");
  if (body.status === undefined) bad("an approved change needs status");
}

export function decisionRouter(): Router {
  ensureDecisionActions();
  const router = Router();

  router.get(
    "/decisions",
    handle((req, res) => {
      const status = asString(req.query.status);
      const followUp = asString(req.query.followUp);
      if (followUp !== null && followUp !== "due") bad('followUp must be "due"');
      res.json(listDecisions({ status: status === null ? null : parseDecisionStatus(status, "status"), projectId: asString(req.query.projectId), followUpDue: followUp === "due" }).map(decisionListView));
    }),
  );

  router.get(
    "/decisions/:id",
    handle((req, res) => {
      const decision = getDecision(String(req.params.id));
      if (!decision) throw new NotFoundError("decision not found");
      res.json(decisionFullView(decision));
    }),
  );

  router.patch(
    "/decisions/:id",
    handle((req, res) => {
      const body = object(req.body ?? {}, "body");
      const id = String(req.params.id);
      const approval = parseApproval(body.approval, DECISION_APPROVAL_TOOLS);
      if (approval !== null) assertApprovedChange(body);
      const approved = (decision: DecisionRecord): DecisionRecord => (approval === null ? decision : recordDecisionApproval(id, approval));
      const verdict = parseVerdict(body);
      if (verdict !== null) {
        if (!verdict.worked && getDecision(id)?.actionRun?.status === "running") throw new DecisionActionRefused("already-ran", "the action is still running");
        const judged = approved(recordVerdict(id, verdict));
        broadcast("operations", { changedAt: Date.now() });
        res.json(decisionFullView(judged));
        return;
      }
      const run = parseRunAction(body);
      if (run !== null) {
        const decision = resolveAndRunAction({ id, patch: parsePatch(body), option: run.option, expectedUpdatedAt: run.expectedUpdatedAt, actionDigest: run.actionDigest });
        broadcast("operations", { changedAt: Date.now() });
        res.json(decisionFullView(decision));
        return;
      }
      const projects = body.projects === undefined ? null : parseProjects(body.projects);
      const current = getDecision(id);
      if (!current) throw new NotFoundError("decision not found");
      const followOnly = current.status === "resolved" && hasFollowUp(body) && (body.status === undefined || body.status === "resolved");
      if (!followOnly && body.outcome !== undefined && body.outcome !== null) bad("outcome applies to a resolved decision");
      if (approval !== null && followOnly && current.outcome !== null) throw new DecisionConflictError("the outcome is already recorded; an approved change never replaces it");
      const unchanged = (field: "chosenOption" | "resolution"): boolean => body[field] === undefined || body[field] === null || body[field] === current[field];
      const repeatsResolved = current.status === "resolved" && body.status === "resolved" && !hasFollowUp(body) && unchanged("chosenOption") && unchanged("resolution");
      let decision = followOnly ? updateFollowUp(id, parseFollowUpPatch(body)) : repeatsResolved ? current : body.status === undefined && projects !== null ? null : updateDecision(id, parsePatch(body));
      if (projects !== null) decision = updateDecisionProjects(id, projects);
      if (decision !== null) decision = approved(decision);
      broadcast("operations", { changedAt: Date.now() });
      res.json(decision === null ? decision : decisionFullView(decision));
    }),
  );

  router.get(
    "/decisions/:id/act-options",
    handle((req, res) => {
      const decision = getDecision(String(req.params.id));
      if (!decision) throw new NotFoundError("decision not found");
      res.json(actOptions(decision));
    }),
  );

  router.post(
    "/decisions/:id/act",
    handle((req, res) => {
      const id = String(req.params.id);
      if (!getDecision(id)) throw new NotFoundError("decision not found");
      const decision = actOnDecision({ id, ...parseActBody(req.body ?? {}) });
      broadcast("operations", { changedAt: Date.now() });
      res.json(decisionFullView(decision));
    }),
  );

  router.post(
    "/decisions/:id/merge",
    handle((req, res) => {
      const body = object(req.body ?? {}, "body");
      if (typeof body.into !== "string" || body.into.trim() === "") bad("into must be the id of the decision to merge into");
      const decision = mergeDecision(String(req.params.id), (body.into as string).trim());
      broadcast("operations", { changedAt: Date.now() });
      res.json(decisionFullView(decision));
    }),
  );

  return router;
}
