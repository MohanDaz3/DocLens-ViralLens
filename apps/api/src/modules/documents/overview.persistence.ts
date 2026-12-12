import mongoose from "mongoose";
import { DocumentModel } from "../../models/document.model";
import { OVERVIEW_VERSION } from "./document-overview";
import { toPublicDocument } from "./documents.service";
import { toStoredDocument } from "./documents.store";
import type { DocumentOverview, PublicDocument } from "./documents.types";

export async function claimDocumentOverview(ownerId: string, documentId: string): Promise<"claimed" | "ready" | "busy" | "missing"> {
  if (!mongoose.isValidObjectId(documentId) || !mongoose.isValidObjectId(ownerId)) return "missing";
  const claimed = await DocumentModel.updateOne(
    {
      _id: documentId,
      owner: ownerId,
      $or: [
        { overview: { $exists: false } },
        { overview: null },
        { "overview.status": { $in: ["pending", "failed"] } },
      ],
    },
    {
      $set: {
        "overview.status": "processing",
        "overview.summary": null,
        "overview.keywords": [],
        "overview.version": OVERVIEW_VERSION,
        "overview.message": null,
        "overview.errorCategory": null,
      },
    },
  );
  if (claimed.modifiedCount === 1) return "claimed";
  const current = await DocumentModel.findOne({ _id: documentId, owner: ownerId }).select("overview.status");
  if (!current) return "missing";
  return current.get("overview") && (current.get("overview") as { status?: string }).status === "ready" ? "ready" : "busy";
}

export async function saveDocumentOverview(ownerId: string, documentId: string, overview: DocumentOverview): Promise<PublicDocument | null> {
  if (!mongoose.isValidObjectId(documentId) || !mongoose.isValidObjectId(ownerId)) return null;
  const document = await DocumentModel.findOneAndUpdate(
    { _id: documentId, owner: ownerId },
    { $set: { overview } },
    { new: true },
  );
  return document ? toPublicDocument(toStoredDocument(document)) : null;
}
