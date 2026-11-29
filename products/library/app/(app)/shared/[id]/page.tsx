import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { organisations, users } from "@/lib/db/schema";
import { deliverable, NOT_DELIVERED_WORDS } from "@/lib/outsiders/deliver";
import { memberShare } from "@/lib/shares/read";
import { pinOf } from "@/lib/shares/share";
import { logView } from "@/lib/shares/views";
import { memberShareFrameAction, reportMemberShareFrameAction } from "@/components/shares/actions";
import { SharedBody, sharedVersionLine } from "@/components/shares/SharedItem";
import { Crumbs } from "@/components/shell/Crumbs";
import { PageBand } from "@/components/shell/PageBand";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";

type Params = { params: Promise<{ id: string }> };

export const metadata: Metadata = { title: "Shared with you" };

/**
 * A page shared with this colleague (design §8.4): view only, through the delivery boundary, so the share
 * reaches that one version and nothing else in its space. A share to someone else, or one that has
 * stopped, is the same 404 as a share that never was.
 */
export default async function SharedPage({ params }: Params) {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const id = (await params).id;
  const share = await memberShare(getDb(), viewer, id);
  if (!share) notFound();
  const delivery = await deliverable(getDb(), { organisationId: share.organisationId, pageId: share.pageId }, pinOf(share));
  if (!delivery.ok) {
    const words = NOT_DELIVERED_WORDS[delivery.reason];
    return (
      <div className="lib-page">
        <EmptyState moment={delivery.reason === "not-ready" ? "waiting" : "empty"} title={words.title} hint={words.hint} />
      </div>
    );
  }
  const [[by], [org]] = await Promise.all([
    getDb().select({ name: users.name }).from(users).where(eq(users.id, share.createdBy)),
    getDb().select({ name: organisations.name }).from(organisations).where(eq(organisations.id, viewer.organisationId)),
  ]);
  await logView(getDb(), { organisationId: share.organisationId, shareId: share.id, version: delivery.version.number, viewerId: user.id, userAgent: (await headers()).get("user-agent") });
  const [first = "", ...rest] = user.name.trim().split(/\s+/);
  // The shell's record frame (den canon v9, 4.1): its crumbs, the head band with the page's title, who shared it and
  // the version's line, then what was shared.
  return (
    <div className="lib-page lib-reading">
      <Crumbs items={[{ label: "Shared with me", href: "/shared" }, { label: delivery.page.title }]} />
      <PageBand>
        <PageHeader title={delivery.page.title} description={`${by?.name ?? "A colleague"} shared this with you`} />
        <p className="lib-scope">{sharedVersionLine(delivery.version)}</p>
      </PageBand>
      <article className="lib-shared" aria-label={delivery.page.title}>
        {/* The step between the screen's title and the page's own headings, which start a level below it. */}
        <h2 className="fx-sr-only">The page, as it was shared</h2>
        {/* A doc reads in the page card, as it does on its own page. */}
        <div className={delivery.page.kind === "doc" ? "lib-content-card" : "lib-shared"}>
          <SharedBody
            page={delivery.page}
            version={delivery.version}
            paths={{ image: (hash) => `/shared/${id}/i/${hash}`, file: `/shared/${id}/file` }}
            frame={{ mint: memberShareFrameAction.bind(null, id), report: reportMemberShareFrameAction }}
            reader={{ first_name: first, last_name: rest.join(" "), name: user.name, email: user.email, company: org?.name ?? "" }}
          />
        </div>
      </article>
    </div>
  );
}
