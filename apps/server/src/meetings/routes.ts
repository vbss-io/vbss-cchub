import { Router, type Request, type RequestHandler, type Response } from "express";
import { getSettings } from "../delegation-store.js";
import { sendError } from "../route-helpers.js";
import { bodyOf, parseAssignment, parseCardPatch, parseMerge, parsePersonName, parseQuestion, parseStart } from "./input.js";
import { exportMarkdown } from "./markdown.js";
import type { MeetingsService } from "./service.js";
import { MeetingError } from "./types.js";

const handle =
  (action: (req: Request, res: Response) => unknown): RequestHandler =>
  async (req, res) => {
    try {
      await action(req, res);
    } catch (err) {
      if (err instanceof MeetingError) res.status(err.status).json({ error: err.message });
      else sendError(res, err);
    }
  };

const idOf = (req: Request): string => String(req.params.id);
const cardIdOf = (req: Request): string => String(req.params.cardId);
const numberOf = (value: unknown): number => (/^[1-9]\d{0,8}$/.test(String(value)) ? Number(value) : 0);

export function meetingsRouter(service: MeetingsService): Router {
  const router = Router();
  router.use((_req, res, next) => {
    if (getSettings().features.meetings) next();
    else res.status(404).json({ error: "the Meetings plugin is off" });
  });
  router.get("/status", handle((_req, res) => res.json(service.status())));
  router.post(
    "/assets/install",
    handle((req, res) => {
      if (bodyOf(req.body).confirm !== true) throw new MeetingError(400, "confirm the download with {confirm:true}");
      res.json(service.install(bodyOf(req.body).voices === true));
    }),
  );
  router.post("/assets/cancel", handle(async (_req, res) => res.json(await service.cancelInstall())));
  router.get("/", handle((_req, res) => res.json({ meetings: service.list() })));
  router.post("/", handle(async (req, res) => res.status(201).json(await service.start(parseStart(req.body)))));
  router.get("/:id", handle((req, res) => res.json(service.detail(idOf(req)))));
  router.post("/:id/pause", handle((req, res) => res.json(service.pause(idOf(req)))));
  router.post("/:id/resume", handle((req, res) => res.json(service.resume(idOf(req)))));
  router.post("/:id/stop", handle((req, res) => res.json(service.stop(idOf(req)))));
  router.post("/:id/ask", handle((req, res) => res.json(service.ask(idOf(req), parseQuestion(req.body)))));
  router.post("/:id/cards/:cardId/deepen", handle((req, res) => res.json(service.deepen(idOf(req), cardIdOf(req)))));
  router.patch("/:id/cards/:cardId", handle((req, res) => res.json(service.patchCard(idOf(req), cardIdOf(req), parseCardPatch(req.body)))));
  router.patch("/:id/people/:personId", handle((req, res) => res.json(service.renamePerson(idOf(req), numberOf(req.params.personId), parsePersonName(req.body)))));
  router.post("/:id/people/:personId/merge", handle((req, res) => res.json(service.mergePerson(idOf(req), numberOf(req.params.personId), parseMerge(req.body)))));
  router.patch("/:id/segments/:segmentId", handle((req, res) => res.json(service.assignSegment(idOf(req), numberOf(req.params.segmentId), parseAssignment(req.body)))));
  router.get(
    "/:id/export",
    handle((req, res) => {
      const detail = service.detail(idOf(req));
      const day = new Date(detail.meeting.startedAt).toISOString().slice(0, 10);
      res.setHeader("content-disposition", `attachment; filename="meeting-${day}-${detail.meeting.id.slice(0, 8)}.md"`);
      res.type("text/markdown; charset=utf-8").send(exportMarkdown(detail));
    }),
  );
  router.delete(
    "/:id",
    handle((req, res) => {
      service.remove(idOf(req));
      res.status(204).end();
    }),
  );
  return router;
}
