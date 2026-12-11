import pino from "pino";
import { env } from "../config/env";

export const logger = pino({
  level: env.NODE_ENV === "production" ? "info" : "debug",
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      "req.headers[\"x-goog-api-key\"]",
      "res.headers[\"set-cookie\"]",
      "apiKey",
      "GEMINI_API_KEY",
      "*.apiKey",
      "*.GEMINI_API_KEY",
    ],
    censor: "[redacted]",
  },
});
