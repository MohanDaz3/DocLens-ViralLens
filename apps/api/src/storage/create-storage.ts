import mongoose from "mongoose";
import type { DocumentStorage } from "./document-storage";
import { bucketForConnection, GridFsStorage } from "./gridfs-storage";

export function createDocumentStorage(config: { DOCUMENT_STORAGE_PROVIDER: string }): DocumentStorage {
  if (config.DOCUMENT_STORAGE_PROVIDER !== "gridfs") {
    throw new Error(
      "DOCUMENT_STORAGE_PROVIDER must be gridfs. PDFs are stored in MongoDB GridFS, not on the local filesystem.",
    );
  }
  return new GridFsStorage(() => bucketForConnection(mongoose.connection));
}
