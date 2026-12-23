import { requirePageActor } from "@/lib/auth/page";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { draftAvailability } from "@/lib/templates/draft";
import { CATEGORY_KEYS } from "@/lib/templates/look";
import { EmptyState } from "@/packages/brand/react/feedback";
import { galleryCards, workspaceTeams } from "@/templates/gallery";
import { TemplateGallery } from "@/components/templates/TemplateGallery";

export const dynamic = "force-dynamic";
export const metadata = { title: "Templates" };

/** `config.propose` browses and keeps templates; using one is an install, so an admin's in the app. */
export default async function TemplatesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePageActor("/templates");
  const caps = capabilitiesOf(actor);
  if (!caps.has("config.propose")) {
    return (
      <div className="wl-page">
        <EmptyState title="Templates are for people who set up boards" hint="Ask a manager to start a board from a template for you." />
      </div>
    );
  }
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const admin = caps.has("config.approve") && actor.channel === "ui";
  const [cards, teams, ai] = await Promise.all([galleryCards(actor), admin ? workspaceTeams(actor) : Promise.resolve([]), draftAvailability(actor)]);
  const category = ["all", "solutions", "yours", ...CATEGORY_KEYS].includes(one("c")) ? one("c") : "all";
  return (
    <div className="wl-page sx-tg-page">
      <TemplateGallery cards={cards} admin={admin} teams={teams} ai={ai}
        initial={{ category, query: one("q").slice(0, 100), preview: cards.some((c) => c.key === one("t")) ? one("t") : null, describe: one("describe") === "1" }} />
    </div>
  );
}
