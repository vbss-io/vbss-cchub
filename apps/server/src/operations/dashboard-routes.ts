import { Router, type Request, type RequestHandler, type Response } from "express";
import { asString, sendError } from "../route-helpers.js";
import { broadcast } from "../sse.js";
import { customizeDashboard } from "./dashboard-customize.js";
import { applyProposal, discardProposal, getProposal, resetLayout, revertLayout, saveLayout } from "./dashboard-store.js";
import { catalogFor, dashboardView, renderDashboard, validateLayout } from "./dashboard.js";
import { OpsRunRefused } from "./runner.js";
import { agentRunView } from "./stats.js";
import { getAgent } from "./store.js";
import { bad, object, requiredText } from "./validation.js";

const notifyChanged = (): void => broadcast("operations", { changedAt: Date.now() });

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

const bodyOf = (req: Request): Record<string, unknown> => object(req.body ?? {}, "body");

const idOf = (req: Request): string => String(req.params.id);

export function dashboardRouter(): Router {
  const router = Router();

  router.get("/dashboard", handle((_req, res) => void res.json(dashboardView())));

  router.get("/dashboard/render", handle((req, res) => void res.json(renderDashboard({ page: asString(req.query.page), proposalId: asString(req.query.proposal) }))));

  router.get(
    "/dashboard/catalog",
    handle((req, res) => void res.json(catalogFor({ projectId: asString(req.query.projectId), sourceId: asString(req.query.sourceId), metric: asString(req.query.metric) }))),
  );

  router.put(
    "/dashboard",
    handle((req, res) => {
      const body = bodyOf(req);
      const parsed = validateLayout(body.layout);
      const note = body.note === undefined || body.note === null ? null : requiredText(body.note, "note", 200);
      saveLayout(parsed.layout, note ?? "Edited by hand");
      notifyChanged();
      res.json({ ...dashboardView(), warnings: parsed.warnings });
    }),
  );

  router.post(
    "/dashboard/revert",
    handle((req, res) => {
      revertLayout(requiredText(bodyOf(req).versionId, "versionId", 200));
      notifyChanged();
      res.json(dashboardView());
    }),
  );

  router.delete(
    "/dashboard",
    handle((_req, res) => {
      resetLayout();
      notifyChanged();
      res.json(dashboardView());
    }),
  );

  router.post(
    "/dashboard/customize",
    handle((req, res) => {
      const body = bodyOf(req);
      if (typeof body.agentId === "string" && getAgent(body.agentId) === null) bad("agentId does not name an assistant");
      const { run } = customizeDashboard(body.prompt, body.agentId);
      res.status(202).json({ run: agentRunView(run) });
    }),
  );

  router.post(
    "/dashboard/proposals/:id/apply",
    handle((req, res) => {
      const found = getProposal(idOf(req));
      const agentName = found?.agentId === null || found === null ? null : (getAgent(found.agentId)?.name ?? null);
      applyProposal(idOf(req), agentName);
      notifyChanged();
      res.json(dashboardView());
    }),
  );

  router.post(
    "/dashboard/proposals/:id/discard",
    handle((req, res) => {
      discardProposal(idOf(req));
      notifyChanged();
      res.json(dashboardView());
    }),
  );

  return router;
}
