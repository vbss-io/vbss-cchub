import { Router, type Request, type RequestHandler, type Response } from "express";
import { NotFoundError } from "../delegation-launch.js";
import { asString, sendError } from "../route-helpers.js";
import { parseCursor } from "./agent-output.js";
import { snapshotsResponse, type SnapshotScope } from "./agent-api.js";
import { buildBriefing } from "./briefing.js";
import { projectBrief } from "./project-brief.js";
import { resolveProjectRef } from "./project-slug.js";
import { getSource, listProjects, listSources } from "./store.js";

const handle =
  (action: (req: Request, res: Response) => void): RequestHandler =>
  (req, res) => {
    try {
      action(req, res);
    } catch (err) {
      sendError(res, err);
    }
  };

function hubScope(): SnapshotScope {
  return {
    sourceIds: listSources().map((source) => source.id),
    ownSource: (sourceId) => {
      if (sourceId === null) return;
      const source = getSource(sourceId);
      if (!source || source.archivedAt !== null) throw new NotFoundError("source not found");
    },
    project: (reference) => {
      const projects = listProjects();
      const id = resolveProjectRef(reference, projects);
      if (!projects.some((project) => project.id === id)) throw new NotFoundError("project not found");
      return id;
    },
    served: () => undefined,
  };
}

export function briefingRouter(): Router {
  const router = Router();

  router.get(
    "/briefing",
    handle((req, res) => {
      res.json(buildBriefing({ agentId: asString(req.query.agentId), projectsCursor: parseCursor(req.query.projectsCursor) }));
    }),
  );

  router.get(
    "/metrics",
    handle((req, res) => {
      res.json(snapshotsResponse(req, hubScope()));
    }),
  );

  router.get(
    "/projects/:id/brief",
    handle((req, res) => {
      res.json(projectBrief(String(req.params.id)));
    }),
  );

  return router;
}
