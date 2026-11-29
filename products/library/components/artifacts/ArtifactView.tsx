import { eq } from "drizzle-orm";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { artifactOrigins } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { organisations } from "@/lib/db/schema";
import { frameGuardPolicy } from "@/lib/artifacts/csp";
import { artifactVersion } from "@/lib/artifacts/read";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { EmptyState } from "@/packages/brand/react/feedback";
import { allowScriptsAction } from "./actions";
import { ArtifactEditor, DownloadFolder } from "./ArtifactEditor";
import { DroppedList } from "./SaveNotes";
import { VersionFrame } from "./VersionFrame";

/** The reader fields' values for a member reading their own organisation's artifact: themselves. */
function readerOf(user: { name: string; email: string }, company: string): Record<string, string> {
  const [first = "", ...rest] = user.name.trim().split(/\s+/);
  return { first_name: first, last_name: rest.join(" "), name: user.name, email: user.email, company };
}

/**
 * An artifact (design §10) on its page: its latest version in its sandboxed frame, with its reader
 * fields filled in as the person reading it, and the way to download it as its folder. An editor gets
 * the source editor and the upload beside it, and is told what the frame leaves out. A version that tried
 * to leave its frame says so, and is shown with its scripts off until an editor allows them again or saves
 * a new version.
 */
export async function ArtifactView({ pageId, title, version, canEdit = false, trashed = false }: { pageId: string; title?: string; version: { number: number; markdown: string | null } | null; canEdit?: boolean; trashed?: boolean }) {
  if (trashed) return <p className="lib-muted">An interactive page in the trash is not shown. Restore it to see it again.</p>;
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const [latest, [org]] = await Promise.all([
    version ? artifactVersion(getDb(), { organisationId: viewer.organisationId, pageId }, version.number) : null,
    getDb().select({ name: organisations.name }).from(organisations).where(eq(organisations.id, viewer.organisationId)),
  ]);
  const guard = frameGuardPolicy(artifactOrigins());
  const reader = readerOf(user, org?.name ?? "");
  const name = title ?? "Interactive page";
  return (
    <div className="lib-artifact-page">
      {latest?.sandboxFlag && (
        <div className="lib-banner" role="note" aria-label="Scripts are off">
          <span>This version tried to open something outside its frame, so it is shown with its scripts off.</span>
          {canEdit && (
            <ActionForm action={allowScriptsAction.bind(null, pageId, latest.number)}>
              <button type="submit" className="fx-btn fx-btn-sm">Allow its scripts again</button>
            </ActionForm>
          )}
        </div>
      )}
      {canEdit && latest && latest.dropped.length > 0 && (
        <details className="lib-banner lib-artifact-notes">
          <summary>Shown without {latest.dropped.length === 1 ? "one thing" : `${latest.dropped.length} things`} it names from outside itself</summary>
          <DroppedList dropped={latest.dropped} />
        </details>
      )}
      {canEdit ? (
        <ArtifactEditor pageId={pageId} title={name} guard={guard} version={latest?.number ?? null} reader={reader} />
      ) : latest ? (
        <div className="lib-artifact-view">
          <div className="lib-artifact-tools" role="toolbar" aria-label="Interactive page">
            <DownloadFolder pageId={pageId} version={latest.number} />
          </div>
          <VersionFrame pageId={pageId} version={latest.number} title={name} guard={guard} reader={reader} />
        </div>
      ) : (
        <EmptyState title="Nothing here yet" hint="Nobody has saved this interactive page yet." />
      )}
    </div>
  );
}
