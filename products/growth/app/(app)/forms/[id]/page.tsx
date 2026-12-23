import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { listTopics } from "@/lib/audience/topics";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { formStats, getForm, shareOf } from "@/lib/forms/forms";
import { formPlaces, pampasStanding } from "@/lib/forms/places";
import "@/components/forms/forms.css";
import { FormHead } from "@/components/forms/FormHead";
import { FormRecord, PampasStandingAlert } from "@/components/forms/FormRecord";
import { FormSignups } from "@/components/forms/FormSignups";
import { ShareForm } from "@/components/forms/ShareForm";
import { FormSettings } from "@/components/forms/FormSettings";
import { PampasFormRecord } from "@/components/forms/PampasFormRecord";
import { HeldFormChange } from "@/components/forms/HeldFormChange";
import { FormSwitchedOff } from "@/components/forms/FormSwitchedOff";
import { confirmationProblem, formAskFingerprint } from "@/lib/forms/switched-off";
import { formChangeFingerprint, openFormChange, PART_WORDS, partText, SEND_BACK_MAX, type PublicFormPart } from "@/lib/forms/held-changes";
import { archiveFormAction, releaseFormChangeAction, saveFormAction, sendBackFormChangeAction, sendBackNewFormAction, turnOnFormAction } from "../actions";
import { postDestinationChoices } from "@/lib/forms/posts";

export const metadata: Metadata = { title: "Form" };
export const dynamic = "force-dynamic";

export default async function FormPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const db = getDb();
  const form = await getForm(db, id);
  if (!form) notFound();
  const [stats, topics] = await Promise.all([formStats(db, [form.id]).then((m) => m.get(form.id)!), listTopics(db)]);
  const manage = canManage(user);
  const save = saveFormAction.bind(null, form.id);
  const archive = archiveFormAction.bind(null, form.id);
  const signups = <FormSignups form={form} stats={stats} query={await searchParams} />;
  if (form.kind === "pampas") return <PampasFormRecord form={form} stats={stats} topics={topics} save={save} archive={manage ? archive : null} signups={signups} />;
  const mailProblem = await confirmationProblem(db);
  const live = topics.filter((t) => !t.archivedAt && form.topicIds.includes(t.id));
  const [standing, places] = await Promise.all([pampasStanding(db, form, live.length), formPlaces(db, form.id)]);
  const held = await openFormChange(db, form.id);
  const names = new Map(topics.map((t) => [t.id, t.name]));
  const heldView = held
    ? {
        askedBy: held.askedBy ? { name: (await userName(db, held.askedBy)) ?? "An agent", agent: (await userKind(db, held.askedBy)) === "agent" } : null,
        askedAt: held.askedAt.toISOString(),
        note: held.askNote,
        parts: (held.fields as PublicFormPart[]).map((part) => ({ label: PART_WORDS[part] ?? part, now: partText(part, form[part], names), asked: partText(part, (held.change as Record<string, unknown>)[part], names) })),
      }
    : null;
  return (
    <>
      <FormHead form={form} link={shareOf(form).link} archive={manage ? archive : null} />
      <div className="growth-body">
        {form.archivedAt ? null : <PampasStandingAlert standing={standing} />}
        {form.switchedOffAt && !form.archivedAt ? (
          <FormSwitchedOff
            blocked={mailProblem}
            ask={form.askedAt ? { askedBy: form.askedBy ? { name: (await userName(db, form.askedBy)) ?? "An agent", agent: (await userKind(db, form.askedBy)) === "agent" } : null, askedAt: form.askedAt.toISOString(), note: form.askNote } : null}
            decide={user.kind !== "agent"}
            turnOn={turnOnFormAction.bind(null, form.id, formAskFingerprint(form))}
            sendBack={form.askedAt ? sendBackNewFormAction.bind(null, form.id, formAskFingerprint(form)) : null}
            reasonMax={SEND_BACK_MAX}
          />
        ) : null}
        {held && heldView ? (
          <HeldFormChange
            change={heldView}
            decide={user.kind !== "agent"}
            release={releaseFormChangeAction.bind(null, form.id, held.id, formChangeFingerprint(held, form))}
            sendBack={sendBackFormChangeAction.bind(null, form.id, held.id)}
            reasonMax={SEND_BACK_MAX}
          />
        ) : null}
        <div className="growth-columns">
          <FormRecord form={form} stats={stats} topics={live.map((t) => t.name)} places={places} />
          <FormSettings
            initial={{
              name: form.name,
              topicMode: form.topicMode,
              topicIds: form.topicIds,
              tags: form.tags,
              asksAds: form.asksAds,
              addressFields: form.addressFields,
              signupDestinationIds: form.signupDestinationIds,
              leaveOutPeople: form.leaveOutPeople,
            }}
            topics={topics.filter((t) => !t.archivedAt || form.topicIds.includes(t.id)).map((t) => ({ id: t.id, name: t.name }))}
            made={Boolean(form.pampasForm)}
            destinations={await postDestinationChoices(db)}
            save={save}
            // One primary action: turning a waiting form on, or releasing a held change, leads while this viewer decides
            // it.
            lead={user.kind === "agent" || !((form.switchedOffAt && !form.archivedAt) || held)}
          />
        </div>
        {signups}
        <ShareForm form={form} />
      </div>
    </>
  );
}

async function userName(db: ReturnType<typeof getDb>, id: string): Promise<string | null> {
  const [row] = await db.select({ name: users.name }).from(users).where(eq(users.id, id)).limit(1);
  return row?.name ?? null;
}
async function userKind(db: ReturnType<typeof getDb>, id: string): Promise<string | null> {
  const [row] = await db.select({ kind: users.kind }).from(users).where(eq(users.id, id)).limit(1);
  return row?.kind ?? null;
}
