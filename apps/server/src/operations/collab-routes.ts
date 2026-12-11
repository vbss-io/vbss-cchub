import { Router, type Request, type RequestHandler, type Response } from "express";
import { NotFoundError } from "../delegation-launch.js";
import { getSettings } from "../delegation-store.js";
import { asString, sendError } from "../route-helpers.js";
import { broadcast } from "../sse.js";
import { ACTIVITY_LIMIT_MAX, listActivity } from "./activity.js";
import { getInvestigation, listInvestigations, listMessages } from "./collab-store.js";
import { parseApproval } from "./approval.js";
import { ALERT_APPROVAL_TOOLS } from "./approved-actions.js";
import { RUN_TOKEN_HEADER } from "./run-token.js";
import { approveProposal, getProposal, listNotifications, listProposals, markNotificationRead, OpsConflictError, rejectProposal, collapseByFact } from "./hub-actions.js";
import { INVESTIGATION_STATUSES, PROPOSAL_STATUSES, type InvestigationStatus, type ProposalStatus } from "./types.js";
import { bad, object } from "./validation.js";

const handle =
  (action: (req: Request, res: Response) => void): RequestHandler =>
  (req, res) => {
    try {
      action(req, res);
    } catch (err) {
      if (err instanceof OpsConflictError) {
        res.status(err.status).json({ error: err.message, code: "conflict" });
        return;
      }
      sendError(res, err);
    }
  };

function queryLimit(value: unknown, max: number): number | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? Math.min(parsed, max) : bad(`limit must be an integer between 1 and ${max}`);
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], name: string): T | null {
  const text = asString(value);
  if (text === null) return null;
  return allowed.find((item) => item === text) ?? bad(`${name} must be one of: ${allowed.join(", ")}`);
}

function optionalRepo(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return typeof value === "string" && value.trim() !== "" ? value.trim() : bad("repo must be a non-empty string or null");
}

export function collabRouter(): Router {
  const router = Router();

  router.get(
    "/activity",
    handle((req, res) => {
      res.json(listActivity({ agentId: asString(req.query.agentId), projectId: asString(req.query.projectId), limit: queryLimit(req.query.limit, ACTIVITY_LIMIT_MAX) }));
    }),
  );

  router.get(
    "/investigations",
    handle((req, res) => {
      const status = oneOf<InvestigationStatus>(req.query.status, INVESTIGATION_STATUSES, "status");
      res.json(listInvestigations({ status, agentId: asString(req.query.agentId), limit: queryLimit(req.query.limit, 500) }));
    }),
  );

  router.get(
    "/investigations/:id",
    handle((req, res) => {
      const investigation = getInvestigation(String(req.params.id));
      if (!investigation) throw new NotFoundError("investigation not found");
      res.json({ ...investigation, messages: listMessages(investigation.id) });
    }),
  );

  router.get(
    "/proposals",
    handle((req, res) => {
      res.json(listProposals({ status: oneOf<ProposalStatus>(req.query.status, PROPOSAL_STATUSES, "status"), limit: queryLimit(req.query.limit, 500) }));
    }),
  );

  router.get(
    "/proposals/:id",
    handle((req, res) => {
      const proposal = getProposal(String(req.params.id));
      if (!proposal) throw new NotFoundError("proposal not found");
      res.json(proposal);
    }),
  );

  router.post(
    "/proposals/:id/approve",
    handle((req, res) => {
      const body = object(req.body ?? {}, "body");
      res.json(approveProposal(String(req.params.id), { repo: optionalRepo(body.repo) }));
    }),
  );

  router.post(
    "/proposals/:id/reject",
    handle((req, res) => {
      res.json(rejectProposal(String(req.params.id)));
    }),
  );

  router.get(
    "/notifications",
    handle((req, res) => {
      res.json(listNotifications({ unread: req.query.unread === "1", limit: queryLimit(req.query.limit, 500) }));
    }),
  );

  router.post(
    "/notifications/:id/read",
    handle((req, res) => {
      const approval = parseApproval(object(req.body ?? {}, "body").approval, ALERT_APPROVAL_TOOLS);
      const notification = markNotificationRead(String(req.params.id), Date.now(), approval);
      broadcast("operations", { changedAt: Date.now() });
      res.json(notification);
    }),
  );

  return router;
}

const ALERTS_MAX = 20;

export function alertsRouter(): Router {
  const router = Router();

  router.get(
    "/alerts",
    handle((req, res) => {
      if (req.header(RUN_TOKEN_HEADER) !== undefined) {
        res.status(403).json({ error: "operations run tokens are only accepted by the agent api" });
        return;
      }
      res.json({ critical: getSettings().features.operations ? collapseByFact(listNotifications({ unread: true, severity: "critical", limit: 200 })).slice(0, ALERTS_MAX) : [] });
    }),
  );

  return router;
}
