import { Router, type Request, type RequestHandler, type Response } from "express";
import { NotFoundError } from "../delegation-launch.js";
import { sendError } from "../route-helpers.js";
import { PAUSED_REASON, stopInvestigations } from "./coordinator.js";
import { askAgent, followUpReport, OpsRunRefused, pauseAll, QUESTION_MAX, resumeAll, runAgent } from "./runner.js";
import { agentRunView, agentRunViews, agentStats } from "./stats.js";
import { getAgent } from "./store.js";
import { bad, object, requiredText } from "./validation.js";

const STATS_DAYS_DEFAULT = 30;
const STATS_DAYS_MAX = 365;

const handle =
  (action: (req: Request, res: Response) => void): RequestHandler =>
  (req, res) => {
    try {
      action(req, res);
    } catch (err) {
      if (err instanceof OpsRunRefused) {
        res.status(err.status).json({ error: err.message, code: err.code, run: err.run ? agentRunView(err.run) : null });
        return;
      }
      sendError(res, err);
    }
  };

function existingAgentId(req: Request): string {
  const id = String(req.params.id);
  if (!getAgent(id)) throw new NotFoundError("agent not found");
  return id;
}

function queryInt(value: unknown, name: string, fallback: number, max: number): number {
  if (typeof value !== "string" || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? Math.min(parsed, max) : bad(`${name} must be an integer between 1 and ${max}`);
}

const questionOf = (body: Record<string, unknown>): string => requiredText(body.question, "question", QUESTION_MAX).trim();

function optionalProjectId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return typeof value === "string" && value.trim().length > 0 ? value : bad("projectId must be a non-empty string");
}

export function runRouter(): Router {
  const router = Router();

  router.post(
    "/agents/:id/run",
    handle((req, res) => {
      const { run } = runAgent(existingAgentId(req), { trigger: "manual" });
      res.status(202).json({ run: agentRunView(run), queued: run.status === "waiting" });
    }),
  );

  router.post(
    "/agents/:id/ask",
    handle((req, res) => {
      const id = existingAgentId(req);
      const body = object(req.body ?? {}, "body");
      const { run } = askAgent(id, questionOf(body), optionalProjectId(body.projectId));
      res.status(202).json({ run: agentRunView(run) });
    }),
  );

  router.post(
    "/reports/:id/follow-up",
    handle((req, res) => {
      const { run } = followUpReport(String(req.params.id), questionOf(object(req.body ?? {}, "body")));
      res.status(202).json({ run: agentRunView(run) });
    }),
  );

  router.get(
    "/agents/:id/runs",
    handle((req, res) => {
      const id = existingAgentId(req);
      res.json(agentRunViews(id, queryInt(req.query.limit, "limit", 50, 500)));
    }),
  );

  router.get(
    "/agents/:id/stats",
    handle((req, res) => {
      const id = existingAgentId(req);
      res.json(agentStats(id, queryInt(req.query.days, "days", STATS_DAYS_DEFAULT, STATS_DAYS_MAX)));
    }),
  );

  router.post(
    "/pause-all",
    handle((req, res) => {
      const body = object(req.body ?? {}, "body");
      if (body.cancelActive !== undefined && typeof body.cancelActive !== "boolean") bad("cancelActive must be a boolean");
      const result = pauseAll(body.cancelActive === true);
      stopInvestigations(PAUSED_REASON);
      res.json(result);
    }),
  );

  router.post(
    "/resume",
    handle((_req, res) => {
      res.json(resumeAll());
    }),
  );

  return router;
}
