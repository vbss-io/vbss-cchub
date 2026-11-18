import { Router } from "express";
import { NotFoundError } from "../delegation-launch.js";
import { sendError } from "../route-helpers.js";
import { checkSource } from "./source-check.js";
import { getSource } from "./store.js";

export function sourceTestRouter(): Router {
  const router = Router();

  router.post("/sources/:id/test", async (req, res) => {
    try {
      const source = getSource(String(req.params.id));
      if (!source || source.archivedAt !== null) throw new NotFoundError("source not found");
      const result = await checkSource(source);
      res.json({ source: result.source, check: result.check });
    } catch (err) {
      sendError(res, err);
    }
  });

  return router;
}
