import { Chip } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { List, ListItem } from "@/packages/brand/react/List";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { getDb } from "@/lib/db/client";
import { listAnswers } from "@/lib/feedback/answers";
import { cutWhole } from "@/lib/feedback/clean";
import { contactWebAnswers } from "@/lib/feedback/web-results";
import { contactPampasAnswers } from "@/lib/feedback/pampas-answers";
import { listTestimonials } from "@/lib/feedback/testimonials";
import { SOURCE_COPY_TESTIMONIAL, TESTIMONIAL_STATE_COPY } from "@/lib/feedback/words";

const TONE = { low: "warning", middle: "neutral", high: "success" } as const;

export async function FeedbackContactCard({ contactId }: { contactId: string }) {
  const db = getDb();
  const [emailed, web, longer, said] = await Promise.all([
    listAnswers(db, { contactId, limit: 20 }).then((r) => r.rows),
    contactWebAnswers(db, contactId),
    contactPampasAnswers(db, contactId),
    listTestimonials(db, { contactId, limit: 20 }).then((r) => r.rows),
  ]);
  const answers = [
    ...emailed.map((a) => ({ id: a.id, surveyId: a.surveyId, surveyName: a.surveyName, where: a.latest ? "By email" : "By email, an earlier round", score: a.score as number | null, scaleMax: a.scaleMax, band: a.band as "low" | "middle" | "high" | null, bandWord: a.bandWord as string | null, chosen: [] as string[], comment: a.comment, answeredAt: a.answeredAt })),
    ...web.map((a) => ({ ...a, where: a.via === "site" ? "On your website" : "By the survey's link" })),
    ...longer.map((a) => ({ id: a.id, surveyId: a.surveyId, surveyName: a.surveyName, where: a.via === "email" ? "In a longer survey, from your email" : a.via === "site" ? "In a longer survey, on your website" : "In a longer survey", score: null, scaleMax: 0, band: null, bandWord: null, chosen: a.said ? [a.said] : [], comment: "", answeredAt: a.answeredAt })),
  ]
    .sort((x, y) => y.answeredAt.getTime() - x.answeredAt.getTime())
    .slice(0, 20);
  if (answers.length === 0 && said.length === 0) return null;
  return (
    <section className="growth-stack">
      <SectionHead title="Feedback" aside="Their words are theirs: keep them inside your team." />
        <div className="growth-stack">
          {answers.length ? (
            <List label="Survey answers">
              {answers.map((a) => (
                <ListItem
                  key={a.id}
                  title={a.surveyName}
                  sub={
                    <>
                      <LocalTime at={a.answeredAt} format="date" />
                      {`. ${a.where}`}
                      {a.chosen.length ? `. ${a.chosen.join(", ")}` : null}
                      {a.comment ? `. "${a.comment}"` : null}
                    </>
                  }
                  trail={
                    a.score !== null && a.band ? (
                      <span className="growth-chips">
                        <Chip size="sm" tone={TONE[a.band]}>
                          {a.score} of {a.scaleMax}
                        </Chip>
                        <span className="growth-muted">{a.bandWord}</span>
                      </span>
                    ) : undefined
                  }
                />
              ))}
            </List>
          ) : null}
          {said.length ? (
            <List label="Testimonials">
              {said.map((t) => (
                <ListItem
                  key={t.id}
                  href={`/reviews/testimonials/${t.id}`}
                  title={t.text.length > 90 ? `${cutWhole(t.text, 87).trimEnd()}…` : t.text}
                  sub={SOURCE_COPY_TESTIMONIAL[t.source]}
                  trail={
                    <span className="growth-chips">
                      <Chip size="sm" tone={TESTIMONIAL_STATE_COPY[t.state].tone}>
                        {TESTIMONIAL_STATE_COPY[t.state].label}
                      </Chip>
                      {t.featured ? (
                        <Chip size="sm" tone="accent">
                          Featured
                        </Chip>
                      ) : null}
                    </span>
                  }
                />
              ))}
            </List>
          ) : null}
        </div>
    </section>
  );
}
