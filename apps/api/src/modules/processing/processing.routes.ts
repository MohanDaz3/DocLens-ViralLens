import { timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { env } from "../../config/env";
import { HttpError } from "../../utils/http-error";
import { runProductionTick } from "./processing.runtime";

export const processingRouter = Router();

processingRouter.post("/tick", async (req, res, next) => {
  try {
    if (!env.PROCESSING_WORKER_SECRET) throw new HttpError(503, "The processing worker is not configured.");
    const header = req.get("authorization") ?? "";
    if (!authorized(header, env.PROCESSING_WORKER_SECRET)) throw new HttpError(401, "Authentication required.");
    const result = await runProductionTick();
    res.status(200).json({ success: true, message: result.claimed ? "Processing stage finished" : "No processing job was waiting", data: result });
  } catch (error: unknown) {
    next(error);
  }
});

function authorized(header: string, secret: string): boolean {
  const presented = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  const left = Buffer.from(presented);
  const right = Buffer.from(secret);
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
