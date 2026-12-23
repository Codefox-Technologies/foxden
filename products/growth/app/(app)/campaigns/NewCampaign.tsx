import { LocalTime } from "@/packages/brand/react/LocalTime";
import { UrlDrawer } from "@/components/shell/UrlDrawer";
import { createCampaignInPlanAction } from "@/app/(app)/plans/in-plan-actions";
import type { User } from "@/lib/auth/session";
import { newestLivePosts } from "@/lib/blog/posts";
import { listCampaigns } from "@/lib/campaigns/campaigns";
import { getDb } from "@/lib/db/client";
import { designContext, personValues } from "@/lib/design/context";
import { renderDocument } from "@/lib/design/render";
import { STARTERS } from "@/lib/design/starters";
import { listTemplates } from "@/lib/design/templates";
import { createCampaignAction } from "./actions";
import { StartChoices } from "./StartChoices";

export async function NewCampaign({ user, plan, closeHref }: { user: User; plan: string | null; closeHref: string }) {
  const db = getDb();
  const [templates, design, past, posts] = await Promise.all([
    listTemplates(db),
    designContext(db),
    listCampaigns(db, { states: ["sent", "sending", "paused", "cancelled", "scheduled"], limit: 6 }),
    newestLivePosts(db, 6),
  ]);
  const look = { ...design, values: personValues(user, design.company.name) };
  const thumbnail = (doc: unknown) => renderDocument(doc, look).html;
  return (
    <UrlDrawer title="New email" subtitle="Nothing goes until you send it." closeHref={closeHref}>
      <StartChoices
        action={plan ? createCampaignInPlanAction.bind(null, plan) : createCampaignAction}
        templates={templates.map((t) => ({ id: t.id, name: t.name, description: t.description, html: thumbnail(t.document) }))}
        starters={STARTERS.map((st) => ({ id: st.id, name: st.name, description: st.description, html: thumbnail(st.document()) }))}
        posts={posts.map((p) => ({ id: p.id, headline: p.headline, day: <>Published <LocalTime at={p.firstPublishedAt.toISOString()} format="date" /></>, cover: p.cover }))}
        past={past.rows.map((c) => ({
          id: c.id,
          name: c.name,
          subject: c.frozen?.subject ?? c.subject,
          when:
            c.state === "sent" && c.finishedAt ? (
              <>Sent <LocalTime at={c.finishedAt.toISOString()} format="date" /></>
            ) : c.startedAt ? (
              <>Started <LocalTime at={c.startedAt.toISOString()} format="date" /></>
            ) : c.state === "scheduled" && c.scheduledAt ? (
              <>Scheduled for <LocalTime at={c.scheduledAt.toISOString()} format="date" /></>
            ) : (
              ""
            ),
          html: thumbnail(c.frozen?.document ?? c.document),
        }))}
      />
    </UrlDrawer>
  );
}
