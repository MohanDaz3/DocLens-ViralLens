import type { NextFunction, Request, Response } from "express";
import { HttpError } from "../utils/http-error";
import { logger } from "../utils/logger";

export function errorHandler(
  error: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(error);
    return;
  }

  const statusCode = error instanceof HttpError ? error.statusCode : 500;
  const message =
    error instanceof HttpError ? error.message : "Internal server error";

  logger.error(
    {
      err: error,
      method: req.method,
      path: req.originalUrl,
      statusCode,
    },
    message,
  );

  const providerStatus = error instanceof HttpError ? error.providerStatus : null;
  const providerCode = error instanceof HttpError ? error.providerCode : null;
  res.status(statusCode).json({
    success: false,
    message,
    errors: error instanceof HttpError ? error.errors : [],
    ...(providerStatus !== null || providerCode !== null ? { providerStatus, providerCode } : {}),
  });
}
