import { Router, type Request, type RequestHandler, type Response } from "express";
import { NotFoundError } from "../delegation-launch.js";
import { asString, sendError } from "../route-helpers.js";
import { broadcast } from "../sse.js";
import { DecisionConflictError, getDecision, listDecisions, mergeDecision, parseDecisionStatus, updateDecision, updateDecisionProjects, updateFollowUp, type DecisionPatch, type FollowUpPatch } from "./decision-store.js";
import { resolveProjectRef } from "./project-slug.js";
import { listProjects } from "./store.js";
import { bad, object } from "./validation.js";

const handle =
  (action: (req: Request, res: Response) => void): RequestHandler =>
  (req, res) => {
    try {
      action(req, res);
    } catch (err) {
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

export function decisionRouter(): Router {
  const router = Router();

  router.get(
    "/decisions",
    handle((req, res) => {
      const status = asString(req.query.status);
      const followUp = asString(req.query.followUp);
      if (followUp !== null && followUp !== "due") bad('followUp must be "due"');
      res.json(listDecisions({ status: status === null ? null : parseDecisionStatus(status, "status"), projectId: asString(req.query.projectId), followUpDue: followUp === "due" }));
    }),
  );

  router.get(
    "/decisions/:id",
    handle((req, res) => {
      const decision = getDecision(String(req.params.id));
      if (!decision) throw new NotFoundError("decision not found");
      res.json(decision);
    }),
  );

  router.patch(
    "/decisions/:id",
    handle((req, res) => {
      const body = object(req.body ?? {}, "body");
      const id = String(req.params.id);
      const projects = body.projects === undefined ? null : parseProjects(body.projects);
      const current = getDecision(id);
      if (!current) throw new NotFoundError("decision not found");
      const followOnly = current.status === "resolved" && hasFollowUp(body) && (body.status === undefined || body.status === "resolved");
      if (!followOnly && body.outcome !== undefined && body.outcome !== null) bad("outcome applies to a resolved decision");
      const unchanged = (field: "chosenOption" | "resolution"): boolean => body[field] === undefined || body[field] === null || body[field] === current[field];
      const repeatsResolved = current.status === "resolved" && body.status === "resolved" && !hasFollowUp(body) && unchanged("chosenOption") && unchanged("resolution");
      let decision = followOnly ? updateFollowUp(id, parseFollowUpPatch(body)) : repeatsResolved ? current : body.status === undefined && projects !== null ? null : updateDecision(id, parsePatch(body));
      if (projects !== null) decision = updateDecisionProjects(id, projects);
      broadcast("operations", { changedAt: Date.now() });
      res.json(decision);
    }),
  );

  router.post(
    "/decisions/:id/merge",
    handle((req, res) => {
      const body = object(req.body ?? {}, "body");
      if (typeof body.into !== "string" || body.into.trim() === "") bad("into must be the id of the decision to merge into");
      const decision = mergeDecision(String(req.params.id), (body.into as string).trim());
      broadcast("operations", { changedAt: Date.now() });
      res.json(decision);
    }),
  );

  return router;
}
