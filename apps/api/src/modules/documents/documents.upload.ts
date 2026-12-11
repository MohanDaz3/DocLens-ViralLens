import type { NextFunction, Request, Response } from "express";
import Busboy from "busboy";
import { HttpError } from "../../utils/http-error";
import type { IncomingPdf } from "./documents.types";

type UploadRequest = Request & {
  pdfUpload?: IncomingPdf;
};

export function createPdfUpload(maxBytes: number) {
  return function pdfUpload(req: Request, _res: Response, next: NextFunction): void {
    const contentType = req.headers["content-type"];
    if (!contentType?.toLowerCase().includes("multipart/form-data")) {
      next(new HttpError(400, "Choose a PDF to upload."));
      return;
    }

    let settled = false;
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      next(error);
    };

    let parser: ReturnType<typeof Busboy>;
    try {
      parser = Busboy({
        headers: req.headers,
        limits: { files: 1, fileSize: maxBytes + 1 },
      });
    } catch {
      next(new HttpError(400, "The upload could not be read."));
      return;
    }

    let sawFile = false;
    parser.on("file", (name, stream, info) => {
      if (name !== "file" || sawFile) {
        stream.resume();
        return;
      }
      sawFile = true;
      let exceeded = false;
      stream.on("limit", () => {
        exceeded = true;
      });
      (req as UploadRequest).pdfUpload = {
        stream,
        mimetype: info.mimeType ?? "",
        originalname: info.filename ?? "document.pdf",
        exceededLimit: () => exceeded || stream.truncated === true,
      };
      finish();
    });
    parser.on("error", () => {
      finish(new HttpError(400, "The upload could not be read."));
    });
    parser.on("finish", () => {
      if (!sawFile) finish(new HttpError(400, "Choose a PDF to upload."));
    });
    req.pipe(parser);
  };
}

export function readUploadedFile(req: Request): IncomingPdf | undefined {
  return (req as UploadRequest).pdfUpload;
}
