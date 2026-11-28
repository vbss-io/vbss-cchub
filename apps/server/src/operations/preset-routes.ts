import { Router, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { NotFoundError } from "../delegation-launch.js";
import { getSetting, setSetting } from "../delegation-store.js";
import { sendError } from "../route-helpers.js";
import { loadPresets, parsePresetDirs, writeEnvTemplate } from "./presets.js";
import { SETUP_GUIDE_VERSION, setupGuideMarkdown } from "./setup-guide.js";
import { MASK_HEADER, MASK_HEADER_VALUE, maskSecrets, unmaskConfig } from "./source-mask.js";
import { getSource } from "./store.js";
import { isObject, object } from "./validation.js";

const PRESET_DIRS_KEY = "operations.presetDirs";

export function getPresetDirs(): string[] {
  const raw = getSetting(PRESET_DIRS_KEY);
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

const setPresetDirs = (dirs: string[]): void => setSetting(PRESET_DIRS_KEY, JSON.stringify(dirs));

const handle =
  (action: (req: Request, res: Response) => void): RequestHandler =>
  (req, res) => {
    try {
      action(req, res);
    } catch (err) {
      sendError(res, err);
    }
  };

function withPresetDirs(req: Request, res: Response, next: NextFunction): void {
  let pending: string[] | undefined;
  if (req.method === "PUT" && isObject(req.body) && req.body.presetDirs !== undefined) {
    try {
      pending = parsePresetDirs(req.body.presetDirs);
    } catch (err) {
      sendError(res, err);
      return;
    }
  }
  const send = res.json.bind(res);
  res.json = ((body: unknown): Response => {
    if (res.statusCode >= 400 || !isObject(body)) return send(body);
    if (pending !== undefined) setPresetDirs(pending);
    return send({ ...body, presetDirs: getPresetDirs() });
  }) as Response["json"];
  next();
}

function unmaskSourceSave(req: Request, res: Response, next: NextFunction): void {
  if (req.header(MASK_HEADER) !== MASK_HEADER_VALUE || !isObject(req.body) || req.body.config === undefined) {
    next();
    return;
  }
  try {
    const stored = req.method === "PUT" ? getSource(String(req.params.id)) : null;
    req.body = { ...req.body, config: unmaskConfig(req.body.config, stored?.config ?? null) };
    next();
  } catch (err) {
    sendError(res, err);
  }
}

function maskWhenAsked(req: Request, res: Response, next: NextFunction): void {
  if (req.header(MASK_HEADER) !== MASK_HEADER_VALUE) {
    next();
    return;
  }
  if (req.path === "/setup-guide" || req.path === "/presets") {
    next();
    return;
  }
  const send = res.json.bind(res);
  res.json = ((body: unknown): Response => send(maskSecrets(body))) as Response["json"];
  next();
}

export function presetRouter(): Router {
  const router = Router();

  router.use(maskWhenAsked);
  router.post("/sources", unmaskSourceSave);
  router.put("/sources/:id", unmaskSourceSave);

  router.route("/settings").get(withPresetDirs).put(withPresetDirs);

  router.get("/presets", handle((_req, res) => void res.json(loadPresets(getPresetDirs()))));

  router.post(
    "/presets/:id/env-template",
    handle((req, res) => {
      const preset = loadPresets(getPresetDirs()).presets.find((item) => item.id === String(req.params.id));
      if (!preset) throw new NotFoundError("preset not found");
      res.json({ path: writeEnvTemplate(preset, object(req.body ?? {}, "body").path) });
    }),
  );

  router.get("/setup-guide", handle((_req, res) => void res.json({ markdown: setupGuideMarkdown(), version: SETUP_GUIDE_VERSION })));

  return router;
}
