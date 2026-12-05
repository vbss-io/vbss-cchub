import { Router, type NextFunction, type Request, type Response } from "express";
import { BadRequestError } from "../delegation-launch.js";
import { sendError } from "../route-helpers.js";
import { exportAllReports, getReportDir, parseReportDir, setReportDir } from "./report-export.js";
import { getReportGitSettings, parseReportGitSettings, setReportGitSettings, type ReportGitSettings } from "./report-git.js";
import { isObject } from "./validation.js";

function withReportDir(req: Request, res: Response, next: NextFunction): void {
  let pending: { dir?: string | null; git?: Partial<ReportGitSettings> } | undefined;
  if (req.method === "PUT" && isObject(req.body) && (req.body.reportDir !== undefined || req.body.reportGit !== undefined)) {
    try {
      pending = {
        ...(req.body.reportDir === undefined ? {} : { dir: parseReportDir(req.body.reportDir) }),
        ...(req.body.reportGit === undefined ? {} : { git: parseReportGitSettings(req.body.reportGit) }),
      };
    } catch (err) {
      sendError(res, err);
      return;
    }
  }
  const send = res.json.bind(res);
  res.json = ((body: unknown): Response => {
    if (res.statusCode >= 400 || !isObject(body)) return send(body);
    if (pending?.dir !== undefined) setReportDir(pending.dir);
    if (pending?.git !== undefined) setReportGitSettings(pending.git);
    return send({ ...body, reportDir: getReportDir(), reportGit: getReportGitSettings() });
  }) as Response["json"];
  next();
}

export function reportExportRouter(): Router {
  const router = Router();

  router.route("/settings").get(withReportDir).put(withReportDir);

  router.post("/reports/export", (_req, res) => {
    try {
      const dir = getReportDir();
      if (dir === null) throw new BadRequestError("set reportDir in the operations settings first");
      res.json(exportAllReports(dir));
    } catch (err) {
      sendError(res, err);
    }
  });

  return router;
}
