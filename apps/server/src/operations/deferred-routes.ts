import { Router, type Request, type RequestHandler, type Response } from "express";
import { NotFoundError } from "../delegation-launch.js";
import { asString, sendError } from "../route-helpers.js";
import { broadcast } from "../sse.js";
import { DEFERRED_LIST_MAX, dismissDeferred, listPendingDeferred } from "./deferred-store.js";
import { listAgents } from "./store.js";

const handle =
  (action: (req: Request, res: Response) => void): RequestHandler =>
  (req, res) => {
    try {
      action(req, res);
    } catch (err) {
      sendError(res, err);
    }
  };

export function deferredRouter(): Router {
  const router = Router();

  router.get(
    "/deferred-questions",
    handle((req, res) => {
      const visible = new Set(listAgents().map((agent) => agent.id));
      const rows = listPendingDeferred({ from: asString(req.query.from), to: asString(req.query.to) })
        .filter((item) => visible.has(item.askerAgentId) && visible.has(item.targetAgentId))
        .slice(0, DEFERRED_LIST_MAX);
      res.json(rows.map((item) => ({ id: item.id, fromAgentId: item.askerAgentId, toAgentId: item.targetAgentId, question: item.question, createdAt: item.createdAt })));
    }),
  );

  router.delete(
    "/deferred-questions/:id",
    handle((req, res) => {
      const id = String(req.params.id);
      if (!dismissDeferred(id)) throw new NotFoundError("question not found or already handled");
      broadcast("operations", { changedAt: Date.now() });
      res.json({ dismissed: id });
    }),
  );

  return router;
}
