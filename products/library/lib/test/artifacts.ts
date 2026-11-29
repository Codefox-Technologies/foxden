/** Fixtures for artifacts' tests (lib/artifacts/, e2e/artifacts/): an artifact page saved the way the editor saves one. */
import type { Db } from "@/lib/db/client";
import type { BlobStore } from "@/lib/files/store";
import type { Viewer } from "@/lib/spaces/access";
import { saveArtifact, type ArtifactSaved } from "@/lib/artifacts/write";
import type { ArtifactFile } from "@/lib/artifacts/zip";

export async function seedArtifact(
  owner: Viewer,
  spaceId: string,
  opts: { title?: string; html: string; files?: ArtifactFile[]; channel?: "editor" | "mcp" },
  d: { db?: Db; store?: BlobStore } = {},
): Promise<ArtifactSaved> {
  const saved = await saveArtifact(
    {
      actor: { id: owner.id, kind: "person" },
      viewer: owner,
      target: { spaceId, parentId: null, title: opts.title ?? "An artifact" },
      html: opts.html,
      files: opts.files,
      channel: opts.channel ?? "editor",
    },
    d,
  );
  if (!saved.ok) throw new Error(`seedArtifact: ${saved.reason}: ${saved.message}`);
  return saved;
}

/** A PNG's first bytes: enough to be stored and served as one. */
export const PNG_BYTES = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
