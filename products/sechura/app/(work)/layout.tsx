import { bugReportDestination } from "@/lib/config/env";
import { Connectivity } from "@/components/shell/Connectivity";
import { inboxSourceFromEnv } from "@codefox/shared/notifications/inbox-http.ts";
import { UpdateBanner } from "@/packages/brand/react/Updates";
import { hiddenPaletteSettings } from "@/components/config/areas";
import { accountFace, settingsAccess } from "@/lib/in-admin";
import type { ReactNode } from "react";
import { requirePageActor } from "@/lib/auth/page";
import { loadAccessScope } from "@/lib/access/boards";
import { withReadSnapshot } from "@/lib/db/tx";
import { Toaster } from "@/packages/brand/react/Toaster";
import { WorkNav } from "@/components/shell/WorkNav";
import { navBoards } from "@/lib/ui/nav-boards";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { UndoKeys } from "@/components/shell/UndoKeys";
import { workspaceAiAvailability } from "@/lib/ai/availability";
import { grantedLinks, suiteLinks } from "@codefox/shared/apps/registry.ts";
import { skipUndoAction, undoAction } from "./actions";
import { readClientClock } from "@/lib/core/workspace/settings";
import { listFolders } from "@/lib/core/workspace/folders";
import { readPreferences } from "@/lib/core/preferences/store";
import { WorkspaceProvider } from "@/components/shell/WorkspaceContext";

/** Every page in the group still guards itself: a layout is not an auth boundary. */
export default async function WorkLayout({ children, modal }: { children: ReactNode; modal: ReactNode }) {
  const actor = await requirePageActor();
  const canCreate = actor.channel === "ui" && capabilitiesOf(actor).has("config.propose");
  const [boards, clock, prefs, allFolders] = await withReadSnapshot(async (tx) => {
    const scope = await loadAccessScope(tx, actor);
    return [await navBoards(tx, scope),
      await readClientClock(tx, actor.principal.workspaceId), await readPreferences(tx, actor, ["favourites"]),
      // Archived ones too (the folders dialog never reuses their keys); the rail draws the live ones.
      await listFolders(tx, actor.principal.workspaceId, { includeArchived: true })] as const;
  });
  // Whoever can't arrange folders is sent only the ones the rail draws for them: a folder's name can say what they can't see.
  const folders = canCreate ? allFolders : allFolders.filter((f) => !f.archived && boards.some((b) => b.folderId === f.id));
  const p = actor.principal;
  const [face, ai, access] = await Promise.all([accountFace(p.email ?? "", p.name), workspaceAiAvailability(actor), settingsAccess(p)]);
  return (
    <div className="fx-shell">
      <WorkspaceProvider ai={{ column: ai.column, step: ai.step }} clock={clock} boards={boards} folders={folders} peopleInAdmin={!!access.inAdmin.people}>
      <WorkNav bugReports={p.kind === "member" && !!p.email && !!bugReportDestination()} source={inboxSourceFromEnv(process.env)} user={{ email: p.email ?? "", name: face.name ?? p.name, image: face.image, profileHref: face.profileHref, owner: face.owner, role: p.role ?? p.kind }} boards={boards} assistant={ai.assistant.available}
        favourites={prefs.favourites as string[] | undefined} folders={folders}
        hidePages={hiddenPaletteSettings(access)}
        canCreate={canCreate}
        // The raw environment: an apex alone names a host for every product, so only one CODEFOX_SUITE lists (or its
        // own origin names) is drawn.
        links={grantedLinks(suiteLinks("sechura", process.env), face.apps)} />
      <main id="main" tabIndex={-1} className="fx-shell-main"><Connectivity />{children}</main>
      {modal}
      <UndoKeys api={{ undo: undoAction, skip: skipUndoAction }} />
      <UpdateBanner app="sechura" product="sechura" />
      <Toaster />
      </WorkspaceProvider>
    </div>
  );
}
