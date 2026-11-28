import { Router, type Request, type RequestHandler, type Response } from "express";
import { NotFoundError } from "../delegation-launch.js";
import { sendError } from "../route-helpers.js";
import { broadcast } from "../sse.js";
import { clearNotes, forgetNote, listActiveNotes } from "./agent-memory.js";
import { getAgent } from "./store.js";
import { memoryOf } from "./validation.js";

const handle =
  (action: (req: Request, res: Response) => void): RequestHandler =>
  (req, res) => {
    try {
      action(req, res);
    } catch (err) {
      sendError(res, err);
    }
  };

function agentOf(req: Request): NonNullable<ReturnType<typeof getAgent>> {
  const agent = getAgent(String(req.params.id));
  if (!agent) throw new NotFoundError("agent not found");
  return agent;
}

export function memoryRouter(): Router {
  const router = Router();

  router.get(
    "/agents/:id/memory",
    handle((req, res) => {
      const agent = agentOf(req);
      res.json({ notes: listActiveNotes(agent.id, memoryOf(agent.config)) });
    }),
  );

  router.delete(
    "/agents/:id/memory/:noteId",
    handle((req, res) => {
      forgetNote(agentOf(req).id, String(req.params.noteId));
      broadcast("operations", { changedAt: Date.now() });
      res.json({ ok: true });
    }),
  );

  router.delete(
    "/agents/:id/memory",
    handle((req, res) => {
      const cleared = clearNotes(agentOf(req).id);
      broadcast("operations", { changedAt: Date.now() });
      res.json({ ok: true, cleared });
    }),
  );

  return router;
}
