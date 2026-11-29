import type { Metadata } from "next";
import type { ReactNode } from "react";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { linkShareCard } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { NOT_DELIVERED_WORDS } from "@/lib/outsiders/deliver";
import { sharePath, VISIT_COOKIE } from "@/lib/outsiders/session";
import { logView } from "@/lib/shares/views";
import { emitShareOpened } from "@/lib/suite-events/rooms";
import { visitLink } from "@/lib/shares/visit";
import { PasswordStep, VerifyStep } from "@/components/shares/OutsideSteps";
import { SharedItem } from "@/components/shares/SharedItem";
import { EmptyState } from "@/packages/brand/react/feedback";
import { checkCodeAction, linkFrameAction, linkReportFrameAction, passwordAction, requestCodeAction } from "./actions";

/**
 * A share link (`/r/_s/<token>`, design §8.4): its steps, then what was shared. Served on the rooms' origin
 * when there is one (lib/outside/host.ts), without the member's session, never indexed and never sending
 * a referrer (../../layout.tsx). Every view of what was shared is logged (lib/shares/views.ts).
 */
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ token: string }> };

const visitOf = cache(async (token: string) => visitLink(getDb(), token, (await cookies()).get(VISIT_COOKIE)?.value));

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const visit = await visitOf((await params).token);
  if (visit.step !== "open") return { title: "Shared with you" };
  return { title: visit.delivery.page.title, ...linkShareCard(visit.share, visit.delivery.page.title) };
}

function Card({ organisation, title, hint, children }: { organisation?: string; title: string; hint?: string; children?: ReactNode }) {
  return (
    <main className="fx-screen lib-outside">
      <section className="fx-card fx-screen-card lib-outside-card" aria-labelledby="outside-title">
        {organisation && <p className="lib-outside-from">{organisation}</p>}
        <h1 id="outside-title" className="lib-outside-title">{title}</h1>
        {hint && <p className="lib-muted">{hint}</p>}
        {children}
      </section>
    </main>
  );
}

function Message({ organisation, words, moment = "notFound" }: { organisation?: string; words: { title: string; hint: string }; moment?: "notFound" | "waiting" | "empty" }) {
  return (
    <main className="fx-screen lib-outside">
      <section className="fx-card fx-screen-card lib-outside-card">
        {organisation && <p className="lib-outside-from">{organisation}</p>}
        <EmptyState bare moment={moment} title={words.title} hint={words.hint} />
      </section>
    </main>
  );
}

export default async function ShareLinkPage({ params }: Params) {
  const { token } = await params;
  const visit = await visitOf(token);
  switch (visit.step) {
    case "gone":
      return <Message words={NOT_DELIVERED_WORDS.gone} />;
    case "expired":
      return <Message organisation={visit.context.organisation} words={{ title: "This link has expired", hint: `Ask the person at ${visit.context.organisation} who sent it for a new one.` }} moment="empty" />;
    case "withdrawn":
      return <Message organisation={visit.context.organisation} words={NOT_DELIVERED_WORDS.withdrawn} moment="empty" />;
    case "refused":
      return <Message organisation={visit.context.organisation} words={NOT_DELIVERED_WORDS[visit.refusal.reason]} moment={visit.refusal.reason === "not-ready" ? "waiting" : "empty"} />;
    case "password":
      return (
        <Card organisation={visit.context.organisation} title="Enter the password" hint="This link is protected by a password.">
          <PasswordStep action={passwordAction.bind(null, token)} />
        </Card>
      );
    case "verify":
      return visit.mail ? (
        <Card organisation={visit.context.organisation} title="Check it is you" hint="This link asks for a code sent by email before it opens.">
          <VerifyStep bound={visit.bound} request={requestCodeAction.bind(null, token)} check={checkCodeAction.bind(null, token)} />
        </Card>
      ) : (
        <Message organisation={visit.context.organisation} words={{ title: "This cannot be opened right now", hint: "It asks for a code by email, which cannot be sent at the moment. Ask the person who shared it." }} moment="waiting" />
      );
    case "open": {
      const { share, delivery, visit: passed, context, sharer } = visit;
      await emitShareOpened(getDb(), { share, version: delivery.version.number });
      await logView(getDb(), { organisationId: share.organisationId, shareId: share.id, version: delivery.version.number, email: passed?.email ?? null, userAgent: (await headers()).get("user-agent") });
      const base = sharePath(token);
      return (
        <main className="lib-outside lib-outside-reading">
          <SharedItem
            page={delivery.page}
            version={delivery.version}
            from={`${sharer} at ${context.organisation} shared this with you`}
            paths={{ image: (hash) => `${base}/i/${hash}`, file: `${base}/file`, pdfData: `${base}/pdfjs` }}
            frame={{ mint: linkFrameAction.bind(null, token), report: linkReportFrameAction.bind(null, token) }}
            reader={passed?.email ? { email: passed.email } : {}}
          />
          <footer className="lib-outside-foot">Shared from {context.organisation}&apos;s Vulpes Library. Links inside it are shown as text.</footer>
        </main>
      );
    }
  }
}
