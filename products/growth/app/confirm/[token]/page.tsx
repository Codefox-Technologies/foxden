import type { Metadata } from "next";
import NextLink from "next/link";
import { headers } from "next/headers";
import { firstHopClientIp } from "@codefox/shared/http/client-ip.ts";
import { ScreenSubmit } from "@/packages/brand/react/ScreenField";
import { Link } from "@/packages/brand/react/Link";
import { DeadLink } from "@/components/reader/DeadLink";
import { ReaderFrame } from "@/components/reader/ReaderFrame";
import { readerCompany } from "@/lib/campaigns/reader";
import { getDb } from "@/lib/db/client";
import { viewAllowed } from "@/lib/forms/guards";
import { readConfirm } from "@/lib/forms/signup";
import { CONFIRM_COPY, PUBLIC_FORM_COPY, topicList } from "@/lib/forms/words";
import { issue } from "@/lib/public/issued";
import { Alert } from "@/packages/brand/react/Notice";
import { tokenOf } from "@/lib/campaigns/tokens";
import { customerMetadata } from "@/lib/public/company-card";

export async function generateMetadata(): Promise<Metadata> {
  return { ...customerMetadata(await readerCompany(getDb()), "Confirm your sign-up"), robots: { index: false, follow: false } };
}
export const dynamic = "force-dynamic";


function withAddress(sentence: string, email: string) {
  const at = sentence.indexOf(email);
  if (!email || at < 0) return sentence;
  return (
    <>
      {sentence.slice(0, at)}
      <strong className="growth-signup-address">{email}</strong>
      {sentence.slice(at + email.length)}
    </>
  );
}

/**
 * Opening it changes nothing (a mail scanner opens links too): the button posts to
 * `/api/public/confirm/<token>`.
 */
export default async function ConfirmPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams?: Promise<{ again?: string }> }) {
  const { token } = await params;
  const again = (await searchParams)?.again === "1";
  const db = getDb();
  const company = await readerCompany(db);
  const card = (title: string, intro: React.ReactNode, opts: { mark?: "check"; children?: React.ReactNode } = {}) => (
    <ReaderFrame company={company} title={title} intro={intro} mark={opts.mark}>
      {opts.children}
    </ReaderFrame>
  );
  if (!viewAllowed(firstHopClientIp(await headers()) ?? "unknown")) return card(PUBLIC_FORM_COPY.tooMany.title, PUBLIC_FORM_COPY.tooMany.body);
  const view = await readConfirm(db, tokenOf(token));
  if (view.state === "invalid") return <DeadLink company={company} />;
  if (view.state === "expired") {
    return card(CONFIRM_COPY.expiredTitle, CONFIRM_COPY.expired, {
      children: view.formKey ? (
        <Link asChild>
          <NextLink href={`/s/${view.formKey}`} className="growth-reader-link">
            Sign up again
          </NextLink>
        </Link>
      ) : null,
    });
  }
  const topics = topicList(view.topics);
  if (view.state === "done") return card(CONFIRM_COPY.doneTitle, CONFIRM_COPY.done(topics, company.name), { mark: "check" });
  return card(CONFIRM_COPY.title(topics), withAddress(CONFIRM_COPY.body(view.email), view.email), {
    children: (
      <form method="post" action={`/api/public/confirm/${encodeURIComponent(token)}`} className="growth-signup-confirm">
        {again ? <Alert tone="warning">{CONFIRM_COPY.again}</Alert> : null}
        {/* Issued as the page is drawn: the button's post confirms only with it (a scanner's submit does not). */}
        <input type="hidden" name="issued" value={issue(token, "confirm")} />
        <ScreenSubmit pendingLabel="Confirming…">{CONFIRM_COPY.button}</ScreenSubmit>
      </form>
    ),
  });
}
