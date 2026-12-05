import { Router, type Request, type RequestHandler, type Response } from "express";
import { NotFoundError } from "../delegation-launch.js";
import { sendError } from "../route-helpers.js";
import { broadcast } from "../sse.js";
import { assertChainAgents, chainAgentIds, parseChainConfig, parseChainConfigPatch, parseChainName, parseChainState } from "./chain-validation.js";
import { cancelChainRun, chainRunView, chainView, reconcileChain, startChainRun } from "./chain-runner.js";
import { createChain, getChain, listChainRuns, listChains, updateChain } from "./chain-store.js";
import { OpsConflictError } from "./hub-actions.js";
import { OpsRunRefused } from "./runner.js";
import { assertChainScheduleFree } from "./schedule-deps.js";
import { getAgent } from "./store.js";
import { bad, object } from "./validation.js";

const notifyChanged = (): void => broadcast("operations", { changedAt: Date.now() });

const handle =
  (action: (req: Request, res: Response) => void): RequestHandler =>
  (req, res) => {
    try {
      action(req, res);
    } catch (err) {
      if (err instanceof OpsRunRefused) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      if (err instanceof OpsConflictError) {
        res.status(err.status).json({ error: err.message, code: "conflict" });
        return;
      }
      sendError(res, err);
    }
  };

const bodyOf = (req: Request): Record<string, unknown> => object(req.body ?? {}, "body");

const usableAgent = (id: string): boolean => {
  const agent = getAgent(id);
  return agent !== null && agent.state !== "archived";
};

function existingChain(req: Request): NonNullable<ReturnType<typeof getChain>> {
  const chain = getChain(String(req.params.id));
  if (!chain) throw new NotFoundError("chain not found");
  return chain;
}

const RUNS_LIMIT_DEFAULT = 20;
const RUNS_LIMIT_MAX = 50;

function limitOf(value: unknown): number {
  if (typeof value !== "string" || value.trim() === "") return RUNS_LIMIT_DEFAULT;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? Math.min(parsed, RUNS_LIMIT_MAX) : bad(`limit must be an integer between 1 and ${RUNS_LIMIT_MAX}`);
}

export function chainRouter(): Router {
  const router = Router();

  router.get("/chains", handle((req, res) => void res.json(listChains({ includeArchived: req.query.archived === "1" }).map(chainView))));

  router.post(
    "/chains",
    handle((req, res) => {
      const body = bodyOf(req);
      const name = parseChainName(body.name);
      const config = parseChainConfig(body.config);
      assertChainAgents(config, usableAgent);
      const chain = createChain(name, config);
      reconcileChain(chain.id);
      notifyChanged();
      res.status(201).json(chainView(chain));
    }),
  );

  router.get("/chains/:id", handle((req, res) => void res.json(chainView(existingChain(req)))));

  router.put(
    "/chains/:id",
    handle((req, res) => {
      const current = existingChain(req);
      const body = bodyOf(req);
      const config = body.config === undefined ? undefined : parseChainConfigPatch(body.config, current.config);
      if (config) {
        assertChainAgents(config, usableAgent);
        assertChainScheduleFree(current.id, config.schedule);
      }
      const chain = updateChain(current.id, { name: body.name === undefined ? undefined : parseChainName(body.name), config });
      reconcileChain(chain.id);
      notifyChanged();
      res.json(chainView(chain));
    }),
  );

  router.post(
    "/chains/:id/state",
    handle((req, res) => {
      const current = existingChain(req);
      const state = parseChainState(bodyOf(req).state);
      if (current.state === "archived" && state !== "archived") {
        const unusable = chainAgentIds(current.config).flatMap((id) => {
          const agent = getAgent(id);
          return agent === null ? [id] : agent.state === "archived" ? [agent.name] : [];
        });
        if (unusable.length > 0) {
          res.status(409).json({ error: `chain has archived or missing agents: ${unusable.join(", ")}`, code: "invalid-agents" });
          return;
        }
      }
      const chain = updateChain(current.id, { state });
      reconcileChain(chain.id, current.state);
      notifyChanged();
      res.json(chainView(chain));
    }),
  );

  router.post(
    "/chains/:id/run",
    handle((req, res) => {
      res.status(202).json(chainRunView(startChainRun(existingChain(req).id, { trigger: "manual" })));
    }),
  );

  router.get(
    "/chains/:id/runs",
    handle((req, res) => {
      res.json(listChainRuns(existingChain(req).id, limitOf(req.query.limit)).map(chainRunView));
    }),
  );

  router.post(
    "/chain-runs/:id/cancel",
    handle((req, res) => {
      const run = cancelChainRun(String(req.params.id));
      notifyChanged();
      res.json(run);
    }),
  );

  return router;
}
