import { Router } from "express";
import { authRouter } from "../modules/auth/auth.routes";
import { conversationRouter, documentsRouter } from "../modules/documents/documents.routes";
import { processingRouter } from "../modules/processing/processing.routes";
import { healthRouter } from "./health.routes";

export const apiRouter = Router();

apiRouter.use(healthRouter);
apiRouter.use("/auth", authRouter);
apiRouter.use("/documents", documentsRouter);
apiRouter.use("/internal/processing", processingRouter);
apiRouter.use("/conversations", conversationRouter);
