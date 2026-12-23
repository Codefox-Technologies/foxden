"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import NextLink from "next/link";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { CheckboxGroup, Switch } from "@/packages/brand/react/Choice";
import { Button, Select } from "@/packages/brand/react/controls";
import { FormActions, FormSection } from "@/packages/brand/react/FormLayout";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Link } from "@/packages/brand/react/Link";
import { Alert } from "@/packages/brand/react/Notice";
import { toast } from "@/packages/brand/react/Toaster";
import { NetworkMark, type AdChannel } from "@/components/moments/NetworkMarks";
import type { AdAccountPlatform } from "@/lib/db/schema";
import type { AudiencePreview } from "@/lib/paid/audiences";
import { AudienceStory } from "./AudienceStory";
import { MoreAbout } from "@/components/shell/MoreAbout";

/** The form the head's Save submits (`form` attribute): the page's head draws the button, this draws the fields. */
export const AUDIENCE_FORM = "growth-ads-audience";

export interface AudienceDraft {
  name: string;
  segmentId: string;
  kind: "people" | "companies";
  accountIds: string[];
  sendNames: boolean;
}

export interface EditorAccount {
  id: string;
  platform: AdAccountPlatform;
  channel: AdChannel;
  name: string;
  remoteId: string;
  practice: boolean;
  unavailable: string | null;
}

/**
 * An audience's three cards and its story (DESIGN 3.2): Who (the name, the segment, people or companies), Where (an
 * ad account per tick, one that cannot take an audience disabled with its reason, a line per platform on what it does
 * with it) and What goes; beside them the story card, read again as the choices change. Save is the form's one button,
 * at its foot (`saveLabel`; the UI pass's pattern 6), filled unless the page has another primary (`savePrimary`).
 */
export function AudienceEditor({
  audienceId,
  initial,
  segments,
  accounts,
  platformLines,
  story: firstStory,
  matched,
  readOnly = false,
  stopped,
  save,
  preview,
  saveLabel = "Save",
  savePrimary = true,
}: {
  audienceId: string | null;
  initial: AudienceDraft;
  segments: Array<{ id: string; name: string; kind: "dynamic" | "frozen"; count: number }>;
  accounts: EditorAccount[];
  platformLines: Partial<Record<AdAccountPlatform, string>>;
  story: AudiencePreview | null;
  matched?: Array<{ platform: AdAccountPlatform; words: string }>;
  readOnly?: boolean;
  /** A paused or removed audience: its story says who was sent. */
  stopped?: "paused" | "removed";
  save: (d: AudienceDraft) => Promise<ActionState>;
  preview: (d: { segmentId: string; kind: AudienceDraft["kind"]; accountIds: string[]; audienceId: string | null }) => Promise<{ story?: AudiencePreview; error?: string }>;
  saveLabel?: string;
  savePrimary?: boolean;
}) {
  const [d, setD] = useState<AudienceDraft>(initial);
  const [story, setStory] = useState<AudiencePreview | null>(firstStory);
  const [busy, setBusy] = useState(false);
  const first = useRef(true);
  const set = <K extends keyof AudienceDraft>(k: K, v: AudienceDraft[K]) => setD((was) => ({ ...was, [k]: v }));
  const segment = segments.find((s) => s.id === d.segmentId) ?? null;
  const chosen = accounts.filter((a) => d.accountIds.includes(a.id));
  const linkedIn = chosen.some((a) => a.platform === "linkedin");

  // The story read again a moment after the last change of who or where.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      if (firstStory) return;
    }
    if (!d.segmentId) {
      setStory(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      const got = await answerOf(preview({ segmentId: d.segmentId, kind: d.kind, accountIds: d.accountIds, audienceId }));
      if (got.story) setStory(got.story);
    }, 250);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the story follows who and where only
  }, [d.segmentId, d.kind, d.accountIds.join(",")]);

  // Practice accounts are said once, in the section's words, when every account is one.
  const allPractice = accounts.length > 0 && accounts.every((a) => a.practice);

  const choose = (kind: AudienceDraft["kind"]) => {
    // A company audience goes to LinkedIn only: the other ticks come off, and the card says why.
    setD((was) => ({ ...was, kind, accountIds: kind === "companies" ? was.accountIds.filter((id) => accounts.find((a) => a.id === id)?.platform === "linkedin") : was.accountIds }));
  };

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

  return (
    <form id={AUDIENCE_FORM} onSubmit={submit} className="growth-ads-editor" aria-busy={busy || undefined}>
      <div className="growth-ads-editor-cards">
        <FormSection stacked title="Who" description="People come in as they match the segment and leave as they stop.">
            <Field label="Segment" hint={segments.length ? (story && segment ? undefined : "Choose one to see who will be sent.") : "No segment yet: make one first."}>
              <Select value={d.segmentId} onChange={(e) => set("segmentId", e.currentTarget.value)} disabled={readOnly} required>
                <option value="">Choose a segment</option>
                {segments.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.count.toLocaleString("en-GB")})
                  </option>
                ))}
              </Select>
            </Field>
            {!readOnly ? (
              <span className="growth-muted growth-ads-make-segment">
                <Link asChild>
                  <NextLink href={`/segments/new?back=${encodeURIComponent(audienceId ? `/ads/${audienceId}` : "/ads?new=audience")}`}>Make a segment</NextLink>
                </Link>
              </span>
            ) : null}
            {segment?.kind === "frozen" ? <Alert tone="info">A frozen segment does not change: this audience sends the same people every day, less anyone who says no.</Alert> : null}
            <Field label="Name" hint="Left blank, it takes the segment's name.">
              <Input value={d.name} onValueChange={(v) => set("name", v)} placeholder={segment?.name ?? ""} maxLength={120} disabled={readOnly} />
            </Field>
            {/* The hint is there for both choices, so pressing one never moves the control under the hand. */}
            <Field label="An audience of" hint="Companies are the ones these people work at, by name and email domain, and go to LinkedIn only.">
              <Segmented
                label="An audience of"
                value={d.kind}
                onValueChange={(v) => choose(v as AudienceDraft["kind"])}
                options={[
                  { value: "people", label: "People" },
                  { value: "companies", label: "Companies" },
                ]}
              />
            </Field>
        </FormSection>
        <FormSection stacked title="Where" description={`The ad accounts it is kept in step with.${allPractice ? " Practice accounts: nothing leaves this server." : ""}`}>
            {accounts.length ? (
              <CheckboxGroup
                label="Ad accounts"
                value={d.accountIds}
                onValueChange={(v) => set("accountIds", v)}
                options={accounts.map((a) => ({
                  value: a.id,
                  label: (
                    <span className="growth-ads-account-choice">
                      <NetworkMark channel={a.channel} size="md" /> {a.name}
                    </span>
                  ),
                  description: a.unavailable ?? (d.kind === "companies" && a.platform !== "linkedin" ? "A company audience goes to LinkedIn only." : `${a.remoteId}${a.practice && !allPractice ? ", practice" : ""}`),
                  disabled: readOnly || (a.unavailable !== null && !initial.accountIds.includes(a.id)) || (d.kind === "companies" && a.platform !== "linkedin"),
                }))}
              />
            ) : (
              <p className="growth-muted">
                No ad account is used for audiences yet.{" "}
                <Link asChild>
                  <NextLink href="/ads#accounts">Ad accounts</NextLink>
                </Link>
              </p>
            )}
            {/* Each chosen platform's caveats, folded: the card leads with the choice. */}
            {[...new Set(chosen.map((a) => a.platform))].some((p) => platformLines[p]) ? (
              <MoreAbout title="What each platform does with it">
                {[...new Set(chosen.map((a) => a.platform))].map((p) =>
                  platformLines[p] ? (
                    <p key={p} className="growth-ads-platform-line">
                      {platformLines[p]}
                    </p>
                  ) : null,
                )}
              </MoreAbout>
            ) : null}
        </FormSection>
        <FormSection stacked title="What goes">
            {d.kind === "companies" ? (
              <p className="growth-ads-answer">Each company&apos;s name and its email domain, in plain text: a company is not a person.</p>
            ) : (
              <p className="growth-ads-answer">Each address, lower-cased and hashed (SHA-256) on this server. A platform matches the hash against its own users&apos; hashed addresses; the address itself never leaves.</p>
            )}
            {linkedIn && d.kind === "people" ? (
              <Switch
                label="Also send first and last names to LinkedIn"
                description="LinkedIn matches by them when an address does not. LinkedIn takes names in plain text."
                checked={d.sendNames}
                onCheckedChange={(on) => set("sendNames", on)}
                disabled={readOnly}
              />
            ) : null}
        </FormSection>
        {readOnly ? null : (
          <FormActions>
            <Button type="submit" variant={savePrimary ? "primary" : "secondary"}>
              {saveLabel}
            </Button>
          </FormActions>
        )}
      </div>
      {/* Beside the cards once a segment is chosen; until then the Segment field says what it will show (the UI pass). */}
      {story && segment ? (
        <aside className="growth-ads-editor-story" aria-label={stopped ? "Who was sent" : "Who will be sent"}>
          <AudienceStory story={story} segment={segment} matched={matched} stopped={stopped} />
        </aside>
      ) : null}
    </form>
  );
}
