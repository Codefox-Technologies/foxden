import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Check } from "lucide-react";
import { LinkButton, formatDate } from "@/components/ui";
import { db } from "@/db/client";
import { requirePartner } from "@/lib/portal-session";
import { partnerIntake } from "@/modules/portal/intake";
import { PageHeading } from "../../_heading";
import { Section } from "../../_parts";
import { FramedForm } from "./framed-form";

export const dynamic = "force-dynamic";

// The page's own heading, so the tab follows the instance's word for a lead.
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("portal"))("uploadTitle") };
}

/**
 * Upload a lead (Phase 3, S-1 and S-7).
 *
 * One short page: a line about what happens next, the form, nothing else.
 *
 * ## Why the form is Pampas' and not six inputs rendered here
 *
 * Three reasons, and none of them is "we own a forms product". The form changes
 * without a Fennec release — deploys here are `workflow_dispatch` and carry a
 * migration step, and adding "which of our clients is this like?" to a form
 * should not be a CRM release. Pampas writes an AI brief per response, which
 * becomes the first note on the lead. And the transport — the destination, the
 * pairing, the signing, the retry ladder, the delivery log — is already built
 * and tested; this phase extends one renderer rather than inventing a wire.
 *
 * ## Why it is framed rather than linked
 *
 * The partner never leaves this origin, never sees a second brand, and never
 * meets a Pampas sign-in. Pampas forbids framing by default and still does; the
 * exception is per form, opt-in, and named by the operator on the form's own
 * Allowed origins list. If that list does not name this instance the frame
 * simply refuses to render — which is the browser telling the truth, and why
 * the copy below says where to look.
 *
 * ## The token
 *
 * Minted here, server side, from the session — never from a query parameter the
 * partner could edit. See `intake-token.ts` for why that distinction is the
 * whole of S-3.
 */
export default async function PortalNewLeadPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requirePartner();
  const params = await searchParams;
  const [t, intake] = await Promise.all([
    getTranslations("portal"),
    partnerIntake(db, session),
  ]);

  // Null means this instance has not configured a form. The nav item is hidden
  // the same way, so reaching this URL by hand is the only way here — and a 404
  // is the honest answer to a page that does not exist for this workspace.
  if (!intake) notFound();

  // The same clock the first-response task will carry, so the promise on this
  // page and the deadline on somebody's desk are one number rather than two.
  const { src, dueAt } = intake;

  // The receipt (S-7). The form redirects here on submit, carrying back what the
  // partner typed — Pampas' own `redirectUrl` + `redirectParams`, so no bridge
  // between the two products had to be invented and nothing needed to learn to
  // talk across a frame.
  //
  // It is built from ONE string and never looks up what Fennec actually did with
  // the submission, which is what makes it byte-identical whether the company is
  // new, already ours, a customer, or was lost to a competitor last quarter.
  // Anything else would turn twenty submissions into a free read of our pipeline,
  // one company at a time, by anybody with a portal login. The partner learns the
  // truth later, on their own referrals list, about a record they are attached to.
  //
  // `name` and `company` are echoed from the query string — the partner's own
  // words, coming back to them. They decide nothing and are clamped and escaped
  // (React) before they are drawn.
  const one = (v: string | string[] | undefined) =>
    (Array.isArray(v) ? v[0] : v)?.slice(0, 120) ?? "";
  if (params.sent) {
    return (
      <div className="mx-auto max-w-xl">
        <section className="fx-card p-6 text-center sm:p-8" role="status">
          <span className="mx-auto grid size-12 place-items-center rounded-full bg-[var(--fx-accent-soft)] text-[var(--fx-accent-ink)]">
            <Check className="size-6" aria-hidden />
          </span>
          <h1 className="mt-4 text-2xl font-semibold tracking-[-0.03em] text-balance">{t("receiptTitle")}</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {t("receiptBody", {
              name: one(params.name) || t("uploadTitle"),
              company: one(params.company),
              date: formatDate(dueAt),
            })}
          </p>
          <LinkButton href="/portal/referrals" variant="primary" className="mt-6">
            {t("receiptLink")}
          </LinkButton>
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeading title={t("uploadTitle")} subtitle={t("uploadSubtitle")} />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section className="fx-card overflow-hidden p-0">
          <FramedForm src={src} title={t("uploadTitle")} notShowing={t("uploadNotShowing")} openInNewTab={t("uploadOpenInNewTab")} />
        </section>
        {/* What happens after they press send, so the promise is on the page
            before the form asks for anything. */}
        <Section title={t("howNextTitle")} className="self-start">
          <ol className="space-y-3 px-5 py-4">
            {[t("howNext1", { date: formatDate(dueAt) }), t("howNext2"), t("howNext3")].map((line, i) => (
              <li key={i} className="flex gap-3 text-sm">
                <span className="grid size-6 shrink-0 place-items-center rounded-full bg-[var(--fx-accent-soft)] text-xs font-semibold text-[var(--fx-accent-ink)]">
                  {i + 1}
                </span>
                <span className="pt-0.5 text-muted-foreground">{line}</span>
              </li>
            ))}
          </ol>
          <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground">
            {t("uploadFooter")}{" "}
            <Link href="/portal/referrals" className="font-medium text-[var(--fx-accent-ink)] hover:underline">
              {t("navReferrals")}
            </Link>
            .
          </p>
        </Section>
      </div>
    </div>
  );
}
