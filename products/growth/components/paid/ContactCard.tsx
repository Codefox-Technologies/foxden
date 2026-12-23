import NextLink from "next/link";
import { Chip } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { getDb } from "@/lib/db/client";
import { adsAnswerOf } from "@/lib/paid/permission";
import { currentQuestion } from "@/lib/paid/question";
import { SOURCE_WORDS } from "@/lib/paid/words";
import { recordAdsNoAction, recordAdsYesAction } from "./actions";
import { AnswerButtons } from "./AnswerButtons";
import "./paid.css";

const NAMED_SHORT = { google_ads: "Google", meta_ads: "Meta", linkedin_ads: "LinkedIn", microsoft_ads: "Microsoft" } as const;

/** Record a yes is on this screen only, with how they agreed required. */
export async function AdsContactCard({ contactId, who }: { contactId: string; who: string }) {
  const db = getDb();
  const [a, q] = await Promise.all([adsAnswerOf(db, contactId), currentQuestion(db)]);
  const where = a.source === "form" && a.form ? (
    <>
      on the{" "}
      <Link asChild>
        <NextLink href={`/forms/${a.form.id}`}>{a.form.name}</NextLink>
      </Link>{" "}
      form
    </>
  ) : a.source ? (
    SOURCE_WORDS[a.source]
  ) : null;
  return (
    <section className="growth-stack">
      <SectionHead title="Ads" actions={<AnswerButtons who={who} words={q.words} answer={a.answer} yes={recordAdsYesAction.bind(null, contactId)} no={recordAdsNoAction.bind(null, contactId)} />} />
      <p className="growth-ads-answer">
        {a.answer && a.since ? (
          <>
            <strong>{a.answer === "yes" ? "Said yes to ads" : "Said no to ads"}</strong> on <LocalTime at={a.since} format="date" />, {where}
            {a.by && (a.source === "member" || a.source === "tool") ? ` (${a.by})` : null}.
          </>
        ) : (
          <>
            <strong>Not asked yet.</strong> <span className="growth-muted">A form with Ask about ads, or the preferences page, asks them.</span>
          </>
        )}
        {a.answer === "yes" ? (
          <span className="growth-chips" aria-label="Platforms their yes names">
            {a.named.length ? a.named.map((n) => <Chip key={n} size="sm" tone="neutral">{NAMED_SHORT[n]}</Chip>) : <span className="growth-muted">Names no ad platform</span>}
          </span>
        ) : null}
      </p>
    </section>
  );
}
