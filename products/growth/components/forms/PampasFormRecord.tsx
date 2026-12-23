import NextLink from "next/link";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { AppAction, FromApp } from "@/packages/brand/react/OtherApp";
import { Facts, SectionHead } from "@/packages/brand/react/Frame";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import type { FormInput, FormRow, FormStats } from "@/lib/forms/forms";
import { PAMPAS_COPY, pampasLinked, pampasOrigin } from "@/lib/forms/pampas";
import { practicePairWords } from "@/lib/forms/practice-pampas";
import { ArchiveFormButton } from "./ArchiveFormButton";
import { PampasFormSettings } from "./PampasForm";
import { PageHead } from "@/components/shell/PageHead";
import { StateMark } from "@/components/moments/StateMark";

/** A form of kind pampas has no page of its own. */
export function PampasFormRecord({
  form,
  stats,
  topics,
  save,
  archive,
  signups,
}: {
  form: FormRow;
  stats: FormStats;
  topics: ReadonlyArray<{ id: string; name: string; archivedAt?: Date | null }>;
  save: (input: FormInput) => Promise<ActionState>;
  archive: (() => Promise<{ error?: string }>) | null;
  signups: React.ReactNode;
}) {
  // A practice Pampas's form opens nowhere: no link to it.
  const practice = practicePairWords(form.pampasForm?.key ?? null);
  const origin = practice ? null : pampasOrigin();
  return (
    <>
      <PageHead composition="record"
      eyebrow={
        <span className="growth-trail">
          <NextLink href="/forms">Forms</NextLink>
        </span>
      }
        title={form.name}
        description="Takes sign-ups from a form you have in Forms: each response comes here, with the words the person agreed to."
        state={form.archivedAt ? <StateMark state="paused" label="Archived" /> : <FromApp app="pampas" />}
        actions={
          <>
            {origin ? (
              <AppAction app="pampas" href={`${origin}/forms`}>
                Open Forms
              </AppAction>
            ) : null}
            {archive && !form.archivedAt ? <ArchiveFormButton name={form.name} archive={archive} /> : null}
          </>
        }
      />
      <div className="growth-body">
        {pampasLinked() ? null : <Alert tone="warning" title="Pampas is not linked">{PAMPAS_COPY.notLinked} Nothing it sends is taken until it is.</Alert>}
        {practice ? <Alert tone="warning" title={practice.title}>{practice.words}</Alert> : null}
        <div className="growth-columns">
          <section className="growth-stack" aria-labelledby="growth-pampas-sends">
            <SectionHead id="growth-pampas-sends" title={form.pampasLastAt ? "Its responses come here" : "Finish in Pampas"} aside={form.pampasLastAt ? "Each response with its agreement ticked becomes a sign-up here, once the person confirms their address." : PAMPAS_COPY.finish(form.name)} />
            <Facts
              items={[
                { label: "Last delivery", value: form.pampasLastAt ? <LocalTime at={form.pampasLastAt.toISOString()} format="relative" /> : "None yet" },
                { label: "Paired with", value: form.pampasForm ? `${form.pampasForm.title} (version ${form.pampasForm.version}), the only form that may send here` : "No form yet: the first to send here becomes its pair" },
                { label: "Sign-ups", value: `${stats.signups} (${stats.confirmed} confirmed)` },
              ]}
            />
          </section>
          <section className="growth-stack" aria-labelledby="growth-pampas-settings">
            <SectionHead id="growth-pampas-settings" title="Settings" />
            <PampasFormSettings
              initial={{ name: form.name, topicIds: form.topicIds }}
              topics={topics.filter((t) => !t.archivedAt).map((t) => ({ id: t.id, name: t.name }))}
              save={save}
            />
          </section>
        </div>
        {signups}
      </div>
    </>
  );
}
