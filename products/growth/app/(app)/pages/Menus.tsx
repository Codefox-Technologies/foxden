import { notFound } from "next/navigation";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { MenuEditor } from "@/components/pages/MenuEditor";
import { UrlDrawer } from "@/components/shell/UrlDrawer";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { listPageDomains } from "@/lib/pages/domains";
import { menuHref, siteMenuView } from "@/lib/pages/menus";
import { pageSite } from "@/lib/pages/context";
import { MENU_WORDS } from "@/lib/pages/words";
import { publishMenuAction, releaseMenuAskAction, saveMenuAction, sendBackMenuAskAction, takeMenuOffAction } from "./menu/actions";
import "@/components/pages/pages.css";

/**
 * The menu a menu block draws on the pages at one address: Swift's own, or one of the company's that serves pages
 * (`/pages?menu=1&address=`), in a drawer over Pages. Its items, its draft against what is live, the held publish, and the address's pages beside it.
 */
export async function Menus({ user, domainId, closeHref }: { user: User; domainId: string | null; closeHref: string }) {
  const db = getDb();
  const view = await siteMenuView(db, domainId);
  if ("error" in view) notFound();
  const [site, domains] = await Promise.all([pageSite(db), listPageDomains(db)]);
  const addresses = [{ id: null as string | null, host: site.host }, ...domains.filter((d) => d.serves === "pages" && !d.removedAt).map((d) => ({ id: d.id as string | null, host: d.host }))];
  const where = view.address.host ?? site.host;
  const path = (p: { slug: string; isHome: boolean }) => (view.address.domainId ? (p.isHome ? "/" : `/${p.slug}`) : `/l/${p.slug}`);
  const key = domainId ?? "";
  return (
    <UrlDrawer title={MENU_WORDS.title} subtitle={`What a menu block draws on your pages at ${where}.`} closeHref={closeHref}>
      {addresses.length > 1 ? (
        <SegmentedLinks className="growth-menu-address" label="Address" size="sm" value={key || "own"} href={(v) => menuHref(v === "own" ? null : v)} options={addresses.map((a) => ({ value: a.id ?? "own", label: a.host }))} />
      ) : null}
      <MenuEditor
        key={`${key}:${view.fingerprint}`}
        where={where}
        items={view.items}
        live={view.live}
        pages={view.pages.map((p) => ({ ...p, path: path(p) }))}
        fingerprint={view.fingerprint}
        ask={view.ask ? { items: view.ask.items, at: view.ask.at.toISOString(), by: view.ask.by ? { name: view.ask.by.name, agent: view.ask.by.agent } : null, note: view.ask.note, fingerprint: view.ask.fingerprint } : null}
        decide={user.kind !== "agent"}
        save={saveMenuAction.bind(null, key)}
        publish={publishMenuAction.bind(null, key)}
        takeOff={takeMenuOffAction.bind(null, key)}
        release={releaseMenuAskAction.bind(null, key)}
        sendBack={sendBackMenuAskAction.bind(null, key)}
      />
    </UrlDrawer>
  );
}
