/**
 * Corsac as a gate step's source (lib/rooms/gate/steps/step.ts's `SourceAdapter`): how the
 * engine's reconciliation asks it, on the schedule and before a gated item after a gap. It reads the
 * step's live document (`GET /api/v1/documents/{id}`) with the service identity's key and answers Corsac's
 * word for it; only `completed` is done.
 *
 * - A document Corsac answers 404 for (deleted there, or handed to someone else, so not the key's any
 *   more) is `gone`: not done, so a gate it had opened shuts. Library never reads anyone else's documents.
 * - No document yet (not asked for, or still being made) and one Corsac refused are not done either.
 * - Corsac not answering throws, which the engine counts as unavailable: locked.
 */
import type { SourceAdapter } from "@/lib/rooms/gate/steps/step";
import { connection, CorsacError, getDocument } from "./client";
import { liveDocument } from "./documents";

export const corsacSource: SourceAdapter = {
  name: "corsac",
  async read({ db, step, inviteeId, signal }) {
    const conn = connection();
    if (!conn) throw new Error("Corsac is not connected");
    const doc = await liveDocument(db, step.id, inviteeId);
    if (!doc) return { done: false, why: "none" };
    if (doc.status !== "sent" || !doc.corsacDocumentId) return { done: false, why: doc.status, ref: doc.corsacDocumentId };
    try {
      // The engine's budget is the signal; this read has no clock of its own.
      const live = await getDocument(conn, doc.corsacDocumentId, { signal, timeoutMs: 600_000 });
      return { done: live.status === "completed", why: live.status, ref: live.id };
    } catch (err) {
      if (err instanceof CorsacError && err.status === 404) return { done: false, why: "gone", ref: doc.corsacDocumentId };
      throw err;
    }
  },
};
