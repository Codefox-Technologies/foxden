import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { breadcrumbs, getPage } from "@/lib/pages/queries";
import { moveTargets } from "@/lib/spaces/move-targets";
import { planMove } from "@/lib/write/move";
import { MoveToSpaceForm } from "@/components/pages/MoveToSpaceForm";
import { spaceGroupWords } from "@/components/spaces/type-words";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { PageGlyphIcon } from "@/components/spaces/PageGlyph";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { Alert } from "@/packages/brand/react/Notice";
import { PageBand } from "@/components/shell/PageBand";
import { Crumbs, pageCrumbs } from "@/components/shell/Crumbs";

export const metadata: Metadata = { title: "Move to another space" };

/** One share the move ends, said for a person: who, or which room, stops seeing the page. */
const shareWords = (share: { kind: string; label: string }) => (share.kind === "room" ? share.label.replace(" (withdrawn from it)", "") : share.label);

/**
 * Moving a page to another space (§8.1), as one calm confirm before it happens: what moves, what stops
 * being shared (the shares and share links the move revokes), where to, and one choice about its history. A page in clash says why
 * it cannot move; a page open in the editor (the mover's own tab, a moment ago) says the move waits
 * for it. Without the edit right it is a 404, like a missing page.
 */
export default async function MovePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const page = await getPage(getDb(), viewer, (await params).id);
  if (!page || page.trashedAt) notFound();
  const plan = await planMove({ ...viewer, kind: user.kind }, page.id);
  if (!plan) notFound();
  // Grouped by type in the sidebar's order, the person's own space last; a client's space says first who can open it there (den gate G6).
  const spaces = (await moveTargets(getDb(), viewer, page.spaceId)).map(({ space: s, audience }) => ({ id: s.id, name: s.name, group: spaceGroupWords(s), audience }));
  const others = plan.pages.length - 1;
  const keyed = plan.pages.filter((p): p is typeof p & { key: string } => !!p.key);
  const from = page.space.name;
  return (
    <div className="lib-page lib-reading">
      <Crumbs items={pageCrumbs(page, await breadcrumbs(getDb(), page), [{ label: "Move" }])} />
      <PageBand>
        <PageHeader title={`Move ${page.title} to another space`} description={`Out of ${from}. Nothing happens until you press Move.`} />
      </PageBand>

      {plan.refusal ? (
        <Alert tone="warning" live="off" title="It cannot be moved yet">{plan.refusal}</Alert>
      ) : plan.open ? (
        <Alert tone="info" live="off" title={`${plan.open} is open in the editor`}>
          The move waits a few seconds for it to close, as it does once you leave the page. If someone is still writing in it, the move is refused and nothing changes.
        </Alert>
      ) : null}

      <SettingsCard id="move-pages" title="What moves" subtitle={others ? `${page.title} and the ${others === 1 ? "page" : `${others} pages`} inside it. They go last among the top-level pages of the space you choose.` : `${page.title}, on its own. It goes last among the top-level pages of the space you choose.`}>
        {others > 0 || keyed.length > 0 ? (
          <>
        {others > 0 && (
          <ul className="lib-rows lib-rows-ruled" aria-label="The pages inside it">
            {plan.pages.slice(1).map((p) => (
              <li key={p.id} className="lib-row-item">
                <PageGlyphIcon glyph="doc" />
                <span className="lib-row-title">{p.title}</span>
              </li>
            ))}
          </ul>
        )}
        {/* A key, a fixed name on screen, is its space's name for a page (0047): it stays behind, and an app or agent saving by it starts afresh there. */}
        {keyed.length > 0 && (
            <p className="fx-hint" data-keys-stay>
              {keyed.length === 1 && keyed[0]!.id === page.id
                ? <>Its fixed name <code>{keyed[0]!.key}</code> stays behind in {from}: an app or agent that saves to it by that name will start a new page there.</>
                : <>These fixed names stay behind in {from}: {keyed.map((p, i) => <span key={p.id}>{i ? ", " : ""}<code>{p.key}</code> ({p.title})</span>)}. An app or agent that saves by one of them will start a new page there.</>}
            </p>
        )}
          </>
        ) : null}
      </SettingsCard>

      <SettingsCard
        id="move-shares"
        title="What stops being shared"
        subtitle={plan.shares.length ? "Sharing does not follow a page to another space. Each of these ends with the move; share it again from there if it should go on." : "Nothing here is shared outside its space, so nothing stops."}
      >
        {plan.shares.length > 0 ? (
          <ul className="lib-rows lib-rows-ruled">
            {plan.shares.map((s, i) => (
              <li key={i} className="lib-row-item">
                <span className="lib-row-title">{shareWords(s)}</span>
                <span className="lib-row-meta">{plan.pages.find((p) => p.id === s.pageId)?.title}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </SettingsCard>

      {!plan.refusal && (
        <SettingsCard id="move-where" title="Where to">
          {spaces.length ? (
            <MoveToSpaceForm pageId={page.id} title={page.title} spaces={spaces} earlierVersions={plan.earlierVersions} />
          ) : (
            <EmptyState bare headingLevel={3} title="Nowhere else to put it" hint="There is no other space you can add pages to. Someone who manages another space can let you edit there." />
          )}
        </SettingsCard>
      )}
    </div>
  );
}
