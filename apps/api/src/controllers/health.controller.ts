import type { Request, Response } from "express";
import {
  getDatabaseStatus,
  type DatabaseStatus,
} from "../config/database";

type HealthResponse = {
  success: boolean;
  message: string;
  database: {
    status: DatabaseStatus;
  };
  timestamp: string;
};

export function healthResponse(
  status: DatabaseStatus,
  timestamp: string,
): { statusCode: number; body: HealthResponse } {
  if (status === "disconnected") {
    return {
      statusCode: 503,
      body: {
        success: false,
        message: "Database unavailable",
        database: { status },
        timestamp,
      },
    };
  }

  return {
    statusCode: 200,
    body: {
      success: true,
      message: "DocuLens API is running",
      database: { status },
      timestamp,
    },
  };
}

export function getHealth(_req: Request, res: Response): void {
  const { statusCode, body } = healthResponse(
    getDatabaseStatus(),
    new Date().toISOString(),
  );
  res.status(statusCode).json(body);
}
