"use client";

import NextLink from "next/link";
import { useId, useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { RadioCards, Switch } from "@/packages/brand/react/Choice";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { ConfirmDialog } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { FormGrid } from "@/packages/brand/react/FormLayout";
import { Input, NumberInput } from "@/packages/brand/react/inputs";
import { count as counted } from "@/lib/audience/words";
import { HEAD } from "@/lib/brand/head";
import { testWords } from "@/lib/campaigns/words";
import type { SubjectTest as StoredTest } from "@/lib/db/schema";
import type { EmailDocument } from "@/lib/design/document";
import { EmailThumb } from "@/components/campaigns/EmailThumb";
import "@/components/emails/emails.css";

type Save = (prev: ActionState, form: FormData) => Promise<ActionState>;

export type SubjectTestValue = StoredTest;

const WAITS = [
  [60, "1 hour"],
  [120, "2 hours"],
  [240, "4 hours"],
  [480, "8 hours"],
  [1440, "1 day"],
  [2880, "2 days"],
] as const;

const WHAT = [
  { value: "subject", label: "The subject", description: "Each version has its own subject line; the email is the same." },
  { value: "body", label: "The email itself", description: "Each version is its own email, written in the editor. Version B starts as a copy of A." },
  { value: "sender", label: "Who it comes from", description: "Each version comes from another of your senders." },
] as const;
type What = (typeof WHAT)[number]["value"];

/** Switched off and saved, the test is removed (a test of the email itself after a confirm that names B and C). */
export function TestVersions({
  id,
  subjectA,
  test,
  receive,
  minGroup,
  save,
  senders,
  senderA,
  versions,
  companyAccent,
}: {
  id: string;
  subjectA: string;
  test: SubjectTestValue | null;
  receive: number;
  minGroup: number;
  save: Save;
  senders: ReadonlyArray<{ id: string; label: string }>;
  senderA: string | null;
  versions: Partial<Record<"b" | "c", EmailDocument>>;
  companyAccent: string | null;
}) {
  const formId = useId();
  const [on, setOn] = useState(test !== null);
  const [what, setWhat] = useState<What>(test?.what ?? "subject");
  const [count, setCount] = useState<"2" | "3">(test?.versions === 3 ? "3" : "2");
  const [share, setShare] = useState(String(test?.sharePercent ?? 20));
  const [pick, setPick] = useState<"auto" | "manual">(test?.pick ?? "auto");
  const [wait, setWait] = useState(String(test?.waitMinutes ?? 240));
  const [confirming, setConfirming] = useState(false);
  const n = Number(count) as 2 | 3;
  const shared = Math.max(0, Math.min(100, Number(share) || 0));
  const tested = Math.round((receive * shared) / 100);
  const each = Math.floor(tested / n);
  const rest = Math.max(0, receive - tested);
  const keys = n === 3 ? (["b", "c"] as const) : (["b"] as const);
  // The one sentence every release surface says: under Let me choose the rest wait for a person.
  const sizes = testWords({ pick, waitMinutes: Number(wait), what, versions: n }, { each, rest });
  const removingBody = !on && test?.what === "body";
  const submit = () => (document.getElementById(formId) as HTMLFormElement | null)?.requestSubmit();
  return (
    <section className="growth-emails-sec" aria-label="Test versions">
      <SectionHead title="Test versions" aside="Send each version to a small share first, then the one more people clicked to everyone else." />
      <ActionForm action={save} id={formId}>
          <div className="growth-stack">
            <Switch checked={on} onCheckedChange={setOn} label="Test before it goes to everyone" />
            {on ? (
              <>
                <RadioCards legend="What to test" name="what" value={what} onValueChange={(v) => setWhat(v as What)} options={WHAT.map((w) => ({ ...w }))} />
                <Field label="Versions" hint="One thing at a time: version A is the email as it is.">
                  <Segmented label="Versions" size="sm" value={count} onValueChange={(v) => setCount(v as "2" | "3")} options={[{ value: "2", label: "2 versions" }, { value: "3", label: "3 versions" }]} />
                </Field>
                <input type="hidden" name="versions" value={count} />
                {what === "subject" ? (
                  <>
                    <Field label="Subject A" hint="The email's own subject, from its editor.">
                      <Input value={subjectA || "No subject yet"} readOnly />
                    </Field>
                    <Field label="Subject B" required>
                      <Input name="subject" required maxLength={200} defaultValue={test?.what !== "body" && test?.what !== "sender" ? (test?.subject ?? "") : ""} placeholder="Another way to say it" />
                    </Field>
                    {n === 3 ? (
                      <Field label="Subject C" required>
                        <Input name="subject_c" required maxLength={200} defaultValue={test?.c?.subject ?? ""} placeholder="A third way to say it" />
                      </Field>
                    ) : null}
                  </>
                ) : null}
                {what === "body" ? (
                  <div className="growth-test-versions">
                    {keys.map((key) => (
                      <div key={key} className="growth-stack-tight growth-test-version">
                        <EmailThumb document={versions[key] ?? null} subject={subjectA} companyAccent={companyAccent} />
                        <span className="growth-muted">{versions[key] ? `Version ${key.toUpperCase()}` : `Version ${key.toUpperCase()} starts as a copy of A when you save the test.`}</span>
                        {versions[key] ? (
                          <NextLink className={buttonClass({ size: "sm" })} href={`/campaigns/${id}/write?version=${key}`}>
                            Write version {key.toUpperCase()}
                          </NextLink>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}
                {what === "sender" ? (
                  <>
                    <Field label="Version A comes from" hint="The email's own sender, chosen under Who it comes from.">
                      <Input value={senders.find((s) => s.id === senderA)?.label ?? "No sender yet"} readOnly />
                    </Field>
                    {keys.map((key) => (
                      <Field key={key} label={`Version ${key.toUpperCase()} comes from`} required>
                        <Select name={`sender_${key}`} defaultValue={(key === "b" ? test?.b?.senderId : test?.c?.senderId) ?? ""} required>
                          <option value="">Choose a sender</option>
                          {senders
                            .filter((s) => s.id !== senderA)
                            .map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.label}
                              </option>
                            ))}
                        </Select>
                      </Field>
                    ))}
                  </>
                ) : null}
                <FormGrid>
                  <Field label="Test on (% of the audience)" required hint={`From 10 to 50, split evenly. Each version needs at least ${minGroup} people.`}>
                    <NumberInput name="share" required min={10} max={50} step={1} value={share} onValueChange={setShare} />
                  </Field>
                  <Field label="Then wait" required>
                    <Select name="wait" value={wait} onChange={(e) => setWait(e.currentTarget.value)}>
                      {WAITS.map(([minutes, label]) => (
                        <option key={minutes} value={minutes}>
                          {label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </FormGrid>
                <RadioCards
                  legend="Who picks the version the rest get"
                  name="pick"
                  value={pick}
                  onValueChange={(v) => setPick(v as "auto" | "manual")}
                  options={[
                    { value: "auto", label: "Picked for you", description: "The one more people clicked, as part of your release, without asking again. A tie goes to the earliest version; no clicks at all, to A." },
                    { value: "manual", label: "Let me choose", description: `The rest wait until a person who can manage ${HEAD.place} picks one on the email's page.` },
                  ]}
                />
                <p className="growth-muted">{each >= minGroup ? sizes : `That gives each version ${counted(each, "person", "people")}: a test needs at least ${minGroup} on each. Test on a larger share, fewer versions, or a larger audience.`}</p>
              </>
            ) : (
              <input type="hidden" name="remove" value="1" />
            )}
            {on || test ? (
              <div className="growth-actions">
                {removingBody ? (
                  <Button type="button" variant="secondary" onClick={() => setConfirming(true)}>
                    Remove the test
                  </Button>
                ) : (
                  <Button type="submit" variant={on ? "primary" : "secondary"}>
                    {on ? "Save the test" : "Remove the test"}
                  </Button>
                )}
              </div>
            ) : null}
          </div>
      </ActionForm>
      <ConfirmDialog
        open={confirming}
        title="Remove the test?"
        message={`This deletes ${test?.versions === 3 ? "versions B and C" : "version B"} of the email. Version A, the email's own, stays.`}
        confirmLabel="Remove the test"
        onConfirm={() => {
          setConfirming(false);
          submit();
        }}
        onCancel={() => setConfirming(false)}
      />
    </section>
  );
}
