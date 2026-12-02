import { Router } from "express";
import { NotFoundError } from "../delegation-launch.js";
import { sendError } from "../route-helpers.js";
import { broadcast } from "../sse.js";
import { collectionGate, enqueueCollection, isCollectSource } from "./collector.js";
import { checkSource } from "./source-check.js";
import { isTableFileName } from "./table-files.js";
import { getSource } from "./store.js";
import { assertPathSource, decodeUpload, parseUploadName, UploadRefused, writeUpload } from "./upload.js";
import { bad, object } from "./validation.js";

export function uploadRouter(): Router {
  const router = Router();

  router.post("/sources/:id/upload", async (req, res) => {
    try {
      const source = getSource(String(req.params.id));
      if (!source || source.archivedAt !== null) throw new NotFoundError("source not found");
      assertPathSource(source);
      const body = object(req.body ?? {}, "body");
      if (body.replace !== undefined && typeof body.replace !== "boolean") bad("replace must be a boolean");
      const fileName = parseUploadName(body.fileName);
      const bytes = decodeUpload(body.contentBase64);
      const file = writeUpload(source, fileName, bytes, body.replace === true);
      broadcast("operations", { changedAt: Date.now() });
      const checked = await checkSource(source);
      if (isTableFileName(fileName) && isCollectSource(checked.source) && collectionGate() === null) {
        void enqueueCollection(source.id).catch((error: unknown) => console.error(`operations collection of ${source.id} failed: ${String(error)}`));
      }
      res.status(201).json({ file, source: checked.source, check: checked.check });
    } catch (err) {
      if (err instanceof UploadRefused) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      sendError(res, err);
    }
  });

  return router;
}
