import NextLink from "next/link";
import { buttonClass } from "@/packages/brand/react/controls";
import { Facts, SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import { figure } from "@/lib/audience/words";
import type { FormRow, FormStats } from "@/lib/forms/forms";
import { PAMPAS_STANDING_COPY, PLACE_WORDS, type FormPlace, type PampasStanding } from "@/lib/forms/places";
import { practicePairWords } from "@/lib/forms/practice-pampas";
import { FORM_RECORD_COPY } from "@/lib/forms/words";

export function PampasStandingAlert({ standing }: { standing: PampasStanding }) {
  if (standing.state === "showing") return null;
  if (standing.state === "not_connected") {
    return (
      <Alert
        tone="warning"
        title="Pampas is not connected"
        action={
          standing.connectHref ? (
            <a className={buttonClass({ variant: "secondary", size: "sm" })} href={standing.connectHref}>
              <Icon name="external-link" /> Open Products in Admin
            </a>
          ) : undefined
        }
      >
        {standing.words} {standing.connectHref ? PAMPAS_STANDING_COPY.connect : PAMPAS_STANDING_COPY.connectAlone}
      </Alert>
    );
  }
  return <Alert tone={standing.state === "paused" ? "warning" : "info"}>{standing.words}</Alert>;
}

export function FormRecord({
  form,
  stats,
  topics,
  places,
}: {
  form: FormRow;
  stats: FormStats;
  /** Those not archived, by name. */
  topics: readonly string[];
  places: readonly FormPlace[];
}) {
  const practice = practicePairWords(form.pampasForm?.key ?? null);
  const made = form.pampasForm?.address ? form.pampasForm : null;
  return (
    <div className="growth-stack-loose">
      <section className="growth-stack" aria-labelledby="growth-form-record">
        <SectionHead id="growth-form-record" title="This form" aside={made ? FORM_RECORD_COPY.about : FORM_RECORD_COPY.aboutNotMade} />
        {practice ? <Alert tone="warning" title={practice.title}>{practice.words}</Alert> : null}
        <Facts
          items={[
            { label: "Built in Forms", value: made ? `${made.title} (version ${made.version})` : "Not made yet" },
            { label: "Joins people to", value: topics.length === 0 ? FORM_RECORD_COPY.noTopic : form.topicMode === "choose" ? FORM_RECORD_COPY.choose(topics) : FORM_RECORD_COPY.everyone(topics[0]!) },
            { label: "Confirmation", value: FORM_RECORD_COPY.confirms },
            { label: "Tags", value: form.tags.join(", ") },
            { label: "Sign-ups", value: `${figure(stats.signups)} (${figure(stats.confirmed)} confirmed)` },
            { label: "Last response", value: form.pampasLastAt ? <LocalTime at={form.pampasLastAt.toISOString()} format="relative" /> : "None yet" },
          ]}
        />
      </section>
      <section className="growth-stack" aria-labelledby="growth-form-places">
        <SectionHead id="growth-form-places" title="Where it is shown" aside={places.length ? FORM_RECORD_COPY.ownAddress : undefined} />
        {places.length ? (
          <Facts
            items={places.map((p) => ({
              label: PLACE_WORDS[p.kind],
              value: (
                <Link asChild>
                  <NextLink href={p.href}>{p.name}</NextLink>
                </Link>
              ),
            }))}
          />
        ) : (
          <p className="growth-muted">
            {FORM_RECORD_COPY.nowhere}
          </p>
        )}
      </section>
    </div>
  );
}
