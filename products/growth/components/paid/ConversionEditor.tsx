"use client";

import { useState, type FormEvent } from "react";
import NextLink from "next/link";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Checkbox, CheckboxGroup } from "@/packages/brand/react/Choice";
import { Select } from "@/packages/brand/react/controls";
import { FormActions, FormSection } from "@/packages/brand/react/FormLayout";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Link } from "@/packages/brand/react/Link";
import { toast } from "@/packages/brand/react/Toaster";
import { HEAD } from "@/lib/brand/head";
import { NetworkMark, type AdChannel } from "@/components/moments/NetworkMarks";
import type { AdAccountPlatform } from "@/lib/db/schema";

/** The form the head's Save submits (`form` attribute): the page's head draws the button, this draws the fields. */
export const CONVERSION_FORM = "growth-ads-conversion";

export interface ConversionDraft {
  name: string;
  source: "signup" | "deal_won";
  forms: string[];
  valueRule: "none" | "fixed" | "deal";
  fixedValue: string;
  currency: string;
  destinations: Array<{ accountId: string; targetId: string; targetName: string; eventName: string }>;
}

export interface ConversionAccount {
  id: string;
  platform: AdAccountPlatform;
  channel: AdChannel;
  name: string;
  practice: boolean;
  unavailable: string | null;
  /** The places the account lists for conversions, or why they could not be read. */
  targets: Array<{ id: string; name: string }> | { error: string };
}

const META_EVENTS = ["Lead", "CompleteRegistration", "Purchase", "Subscribe", "Contact", "Schedule"];

/**
 * A conversion's cards (DESIGN 3.4): What counts (the name, the source, the forms, the value), Where (each ad account
 * used for conversions, with its place there: a Google action, a Meta dataset and its event, a LinkedIn rule or one made
 * for this) and How people are matched (words only). Save is the head's button.
 */
export function ConversionEditor({
  initial,
  forms,
  accounts,
  readOnly = false,
  save,
  makeRule,
  saveLabel = "Save",
  savePrimary = true,
}: {
  initial: ConversionDraft;
  forms: Array<{ id: string; name: string }>;
  accounts: ConversionAccount[];
  readOnly?: boolean;
  save: (d: ConversionDraft) => Promise<ActionState>;
  makeRule: (accountId: string, name: string, type: string) => Promise<ActionState & { target?: { id: string; name: string } }>;
  /** The form's one Save, at its foot (the UI pass's pattern 6); filled unless the page has another primary. */
  saveLabel?: string;
  savePrimary?: boolean;
}) {
  const [d, setD] = useState<ConversionDraft>(initial);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<Record<string, Array<{ id: string; name: string }>>>({});
  const set = <K extends keyof ConversionDraft>(k: K, v: ConversionDraft[K]) => setD((was) => ({ ...was, [k]: v }));
  const destOf = (id: string) => d.destinations.find((x) => x.accountId === id) ?? null;
  const putDest = (id: string, patch: Partial<ConversionDraft["destinations"][number]> | null) =>
    setD((was) => {
      const others = was.destinations.filter((x) => x.accountId !== id);
      if (!patch) return { ...was, destinations: others };
      const have = was.destinations.find((x) => x.accountId === id) ?? { accountId: id, targetId: "", targetName: "", eventName: "" };
      return { ...was, destinations: [...others, { ...have, ...patch }] };
    });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (readOnly || busy) return;
    setBusy(true);
    try {
      const done = await answerOf(save(d));
      if (done?.error) toast(done.error, { tone: "danger" });
      else if (done?.notice) toast(done.notice, { tone: "success" });
    } finally {
      setBusy(false);
    }
  };

  const rule = async (a: ConversionAccount) => {
    const done = await answerOf(makeRule(a.id, `${d.name || "Conversion"} (${HEAD.name})`, d.source === "signup" ? "SIGN_UP" : "PURCHASE"));
    if (done.error || !done.target) return toast(done.error ?? "The rule could not be made.", { tone: "danger" });
    setMade((was) => ({ ...was, [a.id]: [...(was[a.id] ?? []), done.target!] }));
    putDest(a.id, { targetId: done.target.id, targetName: done.target.name });
    toast(done.notice ?? "Made the rule.", { tone: "success" });
  };

  return (
    <form id={CONVERSION_FORM} onSubmit={submit} className="growth-ads-editor-cards" aria-busy={busy || undefined}>
      <FormSection stacked title="What counts" description="Each time it happens is one event, told to the ad accounts below.">
          <Field label="Name">
            <Input value={d.name} onValueChange={(v) => set("name", v)} placeholder="Became a customer" maxLength={120} disabled={readOnly} required />
          </Field>
          <Field label="What happened">
            <Segmented
              label="What happened"
              value={d.source}
              onValueChange={(v) => setD((was) => ({ ...was, source: v as ConversionDraft["source"], valueRule: v === "signup" && was.valueRule === "deal" ? "none" : was.valueRule }))}
              options={[
                { value: "signup", label: "A sign-up" },
                { value: "deal_won", label: "A won deal in Customers" },
              ]}
            />
          </Field>
          {d.source === "signup" ? (
            forms.length ? (
              <Field label="Forms" hint="Confirmed sign-ups on these forms count. None ticked: any form.">
                <CheckboxGroup value={d.forms} onValueChange={(v) => set("forms", v)} options={forms.map((f) => ({ value: f.id, label: f.name, disabled: readOnly }))} />
              </Field>
            ) : (
              <p className="growth-muted">No form yet: any form&apos;s confirmed sign-ups will count.</p>
            )
          ) : (
            <p className="growth-muted">Deals won in Customers, as Results reads them; each one&apos;s person is the deal&apos;s primary contact. New leads in Customers are not a choice yet.</p>
          )}
          <Field label="Value">
            <Segmented
              label="Value"
              value={d.valueRule}
              onValueChange={(v) => set("valueRule", v as ConversionDraft["valueRule"])}
              options={[
                { value: "none", label: "None" },
                { value: "fixed", label: "A fixed value" },
                ...(d.source === "deal_won" ? [{ value: "deal", label: "The deal's value" }] : []),
              ]}
            />
          </Field>
          {d.valueRule === "fixed" ? (
            <div className="growth-ads-value">
              <Field label="Amount">
                <Input value={d.fixedValue} onValueChange={(v) => set("fixedValue", v)} inputMode="decimal" placeholder="49.90" disabled={readOnly} />
              </Field>
              <Field label="Currency">
                <Input value={d.currency} onValueChange={(v) => set("currency", v.toUpperCase())} maxLength={3} placeholder="GBP" disabled={readOnly} />
              </Field>
            </div>
          ) : d.valueRule === "deal" ? (
            <p className="growth-muted">In the deal&apos;s own currency, never converted.</p>
          ) : null}
      </FormSection>
      <FormSection stacked title="Where" description={`Each ad account it is told to, and where it is counted there.${accounts.length && accounts.every((a) => a.practice) ? " Practice accounts: nothing leaves this server." : ""}`}>
          {accounts.length ? (
            accounts.map((a) => {
              const on = destOf(a.id);
              const listed = "error" in a.targets ? [] : [...a.targets, ...(made[a.id] ?? [])];
              return (
                <div key={a.id} className="growth-ads-where">
                  <Checkbox
                    label={
                      <span className="growth-ads-account-choice">
                        <NetworkMark channel={a.channel} size="md" /> {a.name}
                      </span>
                    }
                    description={a.unavailable ?? ("error" in a.targets ? a.targets.error : a.practice && !accounts.every((x) => x.practice) ? "Practice: nothing leaves this server" : undefined)}
                    checked={!!on}
                    disabled={readOnly || (a.unavailable !== null && !on) || ("error" in a.targets && !on)}
                    onCheckedChange={(checked) => putDest(a.id, checked ? { targetId: listed[0]?.id ?? "", targetName: listed[0]?.name ?? "", eventName: a.platform === "meta" ? "Lead" : "" } : null)}
                  />
                  {on ? (
                    <div className="growth-ads-where-fields">
                      <Field
                        label={a.platform === "google" ? "Conversion action" : a.platform === "meta" ? "Dataset (pixel)" : a.platform === "linkedin" ? "Conversion rule" : "Where"}
                        hint={a.platform === "google" ? "Make one in Google Ads under Goals, Conversions, New conversion action, Import, Track conversions from clicks. Wait 6 hours before the first event." : undefined}
                      >
                        <Select
                          value={on.targetId}
                          disabled={readOnly}
                          onChange={(e) => {
                            const t = listed.find((x) => x.id === e.currentTarget.value);
                            putDest(a.id, { targetId: e.currentTarget.value, targetName: t?.name ?? e.currentTarget.value });
                          }}
                        >
                          <option value="">Choose</option>
                          {listed.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      {a.platform === "meta" ? (
                        <Field label="Event">
                          <Select value={on.eventName} disabled={readOnly} onChange={(e) => putDest(a.id, { eventName: e.currentTarget.value })}>
                            {META_EVENTS.map((n) => (
                              <option key={n} value={n}>
                                {n}
                              </option>
                            ))}
                          </Select>
                        </Field>
                      ) : null}
                      {a.platform === "linkedin" && !readOnly ? (
                        <Button type="button" variant="secondary" size="sm" onClick={() => rule(a)}>
                          Make a rule for this
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })
          ) : (
            <p className="growth-muted">
              No ad account is used for conversions yet.{" "}
              <Link asChild>
                <NextLink href="/ads#accounts">Ad accounts</NextLink>
              </Link>
            </p>
          )}
      </FormSection>
      <FormSection stacked title="How people are matched">
          <p className="growth-ads-answer">
            Each event goes to a platform only when the person clicked one of its ads (their click id came with their visit) or, where the platform matches by address, your rule on Settings, Privacy allows them; the address goes hashed, never as it is. Google takes events only with its own click id, six hours after the click.
          </p>
      </FormSection>
      {readOnly ? null : (
        <FormActions>
          <Button type="submit" variant={savePrimary ? "primary" : "secondary"}>
            {saveLabel}
          </Button>
        </FormActions>
      )}
    </form>
  );
}
