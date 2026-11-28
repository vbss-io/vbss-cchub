import { Router, type Request, type RequestHandler, type Response } from "express";
import { NotFoundError } from "../delegation-launch.js";
import { asString, sendError } from "../route-helpers.js";
import { broadcast } from "../sse.js";
import { DecisionConflictError, getDecision, listDecisions, mergeDecision, parseDecisionStatus, updateDecision, type DecisionPatch } from "./decision-store.js";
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
  return { status, snoozedUntil: snoozedUntil as number | null | undefined, resolution: resolution as string | null | undefined, chosenOption: chosenOption as string | null | undefined };
}

export function decisionRouter(): Router {
  const router = Router();

  router.get(
    "/decisions",
    handle((req, res) => {
      const status = asString(req.query.status);
      res.json(listDecisions({ status: status === null ? null : parseDecisionStatus(status, "status"), projectId: asString(req.query.projectId) }));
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
      const decision = updateDecision(String(req.params.id), parsePatch(object(req.body ?? {}, "body")));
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
