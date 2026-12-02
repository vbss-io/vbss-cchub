import { Router, type Request, type RequestHandler, type Response } from "express";
import { NotFoundError } from "../delegation-launch.js";
import { asString, sendError } from "../route-helpers.js";
import { getSnapshot, listCollectionRuns, listSnapshots } from "./collect-store.js";
import { collectionGate, enqueueCollection, isCollecting, isCollectSource, localDate } from "./collector.js";
import { projectGaps, projectOverview, projectsOverview } from "./overview.js";
import { getSource, getTimezone, listProjects } from "./store.js";
import { readTableFolder, TABLE_TEMPLATE, TABLE_TEMPLATE_NAME, type TableFileReport } from "./table-files.js";
import { bad } from "./validation.js";

const handle =
  (action: (req: Request, res: Response) => void): RequestHandler =>
  (req, res) => {
    try {
      action(req, res);
    } catch (err) {
      sendError(res, err);
    }
  };

function queryLimit(value: unknown, max: number): number | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? Math.min(parsed, max) : bad(`limit must be an integer between 1 and ${max}`);
}

function tableFilesOf(path: string): { files: TableFileReport[]; notes: string[] } {
  const read = readTableFolder(path, localDate(Date.now(), getTimezone()), listProjects());
  return { files: read.files, notes: read.notes };
}

function liveSource(req: Request): NonNullable<ReturnType<typeof getSource>> {
  const source = getSource(String(req.params.id));
  if (!source || source.archivedAt !== null) throw new NotFoundError("source not found");
  return source;
}

export function collectRouter(): Router {
  const router = Router();

  router.post(
    "/sources/:id/collect",
    handle((req, res) => {
      const source = liveSource(req);
      if (!isCollectSource(source)) bad("only mcp and folder sources in collect mode can be collected");
      const gate = collectionGate();
      if (gate) {
        res.status(409).json({ error: gate, code: "blocked" });
        return;
      }
      const queued = isCollecting();
      void enqueueCollection(source.id).catch((err: unknown) => console.error(`operations collection of ${source.id} failed: ${String(err)}`));
      res.status(202).json({ sourceId: source.id, status: queued ? "queued" : "running" });
    }),
  );

  router.get(
    "/sources/:id/table-files",
    handle((req, res) => {
      const source = liveSource(req);
      const config = source.config;
      if (config.kind !== "path") return bad("table files are read from folder sources");
      try {
        res.json({ ...tableFilesOf(config.path), collecting: isCollectSource(source) });
      } catch {
        res.status(409).json({ error: "the source folder cannot be read", code: "not-a-folder" });
      }
    }),
  );

  router.get("/table-template", handle((_req, res) => void res.json({ fileName: TABLE_TEMPLATE_NAME, content: TABLE_TEMPLATE })));

  router.get(
    "/sources/:id/collections",
    handle((req, res) => {
      const source = liveSource(req);
      res.json(listCollectionRuns(source.id, queryLimit(req.query.limit, 500)));
    }),
  );

  router.get(
    "/snapshots",
    handle((req, res) => {
      res.json(listSnapshots({ sourceId: asString(req.query.sourceId), limit: queryLimit(req.query.limit, 200) }));
    }),
  );

  router.get(
    "/snapshots/:id",
    handle((req, res) => {
      const snapshot = getSnapshot(String(req.params.id));
      if (!snapshot) throw new NotFoundError("snapshot not found");
      res.json(snapshot);
    }),
  );

  router.get("/projects/overview", handle((_req, res) => void res.json(projectsOverview())));

  router.get("/projects/gaps", handle((_req, res) => void res.json(projectGaps())));

  router.get("/projects/:id/overview", handle((req, res) => void res.json(projectOverview(String(req.params.id)))));

  return router;
}
