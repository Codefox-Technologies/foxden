import type { ReactNode } from "react";
import { headers } from "next/headers";
import { OWNER_CHIP, ROLE_COPY } from "@codefox/shared/access";
import { REQUEST_PATH_HEADER } from "@codefox/shared/auth/return-path.ts";
import { askOffered } from "@/lib/ask/limits";
import { viewerOf } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { bugReportDestination } from "@/lib/config/env";
import { accountInAdmin } from "@/lib/settings/account";
import { accountFace } from "@/lib/settings/workspace";
import { getDb } from "@/lib/db/client";
import { getPage, railNode, recentPages, spacePages, spacesWithPages } from "@/lib/pages/queries";
import { spaces as spacesTable } from "@/lib/db/schema";
import { inArray } from "drizzle-orm";
import { roomsEnabled } from "@/lib/rooms/enabled";
import { listRooms } from "@/lib/rooms/rooms";
import { sharedWithMeCount } from "@/lib/shares/read";
import { anothersPersonal, canEditPages, listSpaces, type SpaceView, type Viewer } from "@/lib/spaces/access";
import { markOf } from "@/lib/spaces/look";
import { spaceRecency } from "@/lib/spaces/pins";
import { listSpaceTypes } from "@/lib/spaces/types";
import { shellTypeOf } from "@/components/spaces/type-words";
import { LibraryShell, type ShellSpace, type ShellType } from "@/components/shell/LibraryShell";
import { railSections } from "@/components/shell/rail-sections";
import type { ScreenTree } from "@/components/shell/rail-trees";
import { PreviewProvider } from "@/components/preview/PreviewProvider";
import { waitingFor } from "@/lib/waiting/read";
import { pendingAccessRequests } from "@/lib/spaces/access-request";
import { inboxSourceFromEnv } from "@codefox/shared/notifications/inbox-http.ts";
import { ConfirmProvider } from "@/packages/brand/react/Dialog";
import { Toaster } from "@/packages/brand/react/Toaster";
import { UpdateBanner } from "@/packages/brand/react/Updates";

/**
 * Also draws the not-found page, so a wrong address keeps the way back. It loads what the rail and the
 * palette draw, already filtered by access, for a person someone else has signed in; of the pages, only
 * the tree of the space the screen is in.
 */
export async function SignedInChrome({ user, children }: { user: User; children: ReactNode }) {
  const viewer = viewerOf(user);
  const [spaces, withPages, shared, recents, rooms, types, recency, waiting, ask, face, path] = await Promise.all([
    listSpaces(getDb(), viewer),
    spacesWithPages(getDb(), viewer),
    sharedWithMeCount(getDb(), viewer),
    recentPages(getDb(), viewer, 6),
    roomsEnabled() ? listRooms(getDb(), viewer) : Promise.resolve([]),
    listSpaceTypes(getDb(), viewer.organisationId),
    spaceRecency(getDb(), viewer),
    Promise.all([waitingFor(getDb(), viewer, { limit: 0 }), pendingAccessRequests(getDb(), viewer)]).then(([w, r]) => w.total + r.length),
    askOffered(getDb(), viewer.organisationId),
    accountFace({ email: user.email, name: user.name }),
    headers().then((h) => h.get(REQUEST_PATH_HEADER)),
  ]);
  const facts = [...recency.entries()];
  const pinned = facts.filter(([, f]) => f.pinnedAt).sort(([, a], [, b]) => a.pinnedAt!.getTime() - b.pinnedAt!.getTime()).map(([id]) => id);
  const recent = facts.filter(([, f]) => f.visitedAt).sort(([, a], [, b]) => b.visitedAt!.getTime() - a.visitedAt!.getTime()).map(([id]) => id);
  // When each space was made: the rail hands out its g letters in that order, so a new space never takes an older
  // one's letter (ruling D: letters stable once given).
  const made = spaces.length ? new Map((await getDb().select({ id: spacesTable.id, createdAt: spacesTable.createdAt }).from(spacesTable).where(inArray(spacesTable.id, spaces.map((s) => s.id)))).map((r) => [r.id, r.createdAt.toISOString()])) : new Map<string, string>();
  const shellTypes = types.map(shellTypeOf);
  const shellSpaces = spaces.map((s) => ({ id: s.id, slug: s.slug, name: s.name, kind: s.kind, typeKey: s.type?.key ?? null, anothers: anothersPersonal(s, viewer), mark: markOf(s), canEdit: canEditPages(s), createdAt: made.get(s.id) ?? "", hasPages: withPages.has(s.id) }));
  const screen = await screenTree(viewer, path, spaces, shellTypes, shellSpaces);
  return (
    <ConfirmProvider>
      <div className="fx-shell">
        <PreviewProvider>
        <LibraryShell
          user={{ email: user.email, name: user.name, role: user.role, roleLabel: face.owner ? OWNER_CHIP : ROLE_COPY[user.role].chip }}
          face={face}
          types={shellTypes}
          spaces={shellSpaces}
          pinned={pinned}
          recent={recent}
          tree={screen}
          recents={recents.map((p) => ({ id: p.id, title: p.title, spaceName: p.spaceName }))}
          bugReports={bugReportDestination() !== null}
          sharedWithMe={shared}
          waiting={waiting}
          inbox={inboxSourceFromEnv(process.env, "/api/notifications")}
          settings={user.role === "admin" || !accountInAdmin(user)}
          ask={ask}
          rooms={rooms.map((r) => ({ id: r.id, name: r.name, space: r.space.name }))}
        >
          {children}
        </LibraryShell>
        <Toaster />
        {/* The chrome only draws for a signed-in person (requirePageUser), so the notice has nothing to wait for. */}
        <UpdateBanner product="library" app="library" />
        </PreviewProvider>
      </div>
    </ConfirmProvider>
  );
}

/**
 * From the address asked for (a page in the trash names no space). A space in a capped section gets no
 * pages: it is a row, never a tree.
 */
async function screenTree(viewer: Viewer, path: string | null, spaces: SpaceView[], types: ShellType[], shell: ShellSpace[]): Promise<ScreenTree> {
  const pathname = (path ?? "").split("?")[0]!;
  const slug = /^\/s\/([^/]+)/.exec(pathname)?.[1];
  const pageId = /^\/p\/([^/]+)/.exec(pathname)?.[1];
  const page = pageId ? await getPage(getDb(), viewer, pageId) : null;
  const live = page && !page.trashedAt ? page : null;
  const space = slug ? spaces.find((s) => s.slug === slug) : live ? spaces.find((s) => s.id === live.spaceId) : undefined;
  if (!space) return { spaceId: null, pageId: null, pages: null };
  const drawn = railSections(types, shell).some((x) => !x.capped && x.spaces.some((s) => s.id === space.id));
  return { spaceId: space.id, pageId: live?.id ?? null, pages: drawn ? (await spacePages(getDb(), viewer, space.id)).map(railNode) : null };
}
