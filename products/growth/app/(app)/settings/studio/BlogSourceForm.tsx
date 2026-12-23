"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Switch } from "@/packages/brand/react/Choice";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Input, NumberInput } from "@/packages/brand/react/inputs";
import { ToggleGroup } from "@/packages/brand/react/Toggle";
import { toast } from "@/packages/brand/react/Toaster";
import { AccountFace } from "@/components/social/AccountFace";
import type { NetworkId } from "@/lib/social/networks/types";

type Account = { id: string; network: NetworkId; networkLabel: string; handle: string; displayName: string };
type Values = { isOn: boolean; accountIds: string[]; wordsBefore: string; plan: boolean; shortOnly: boolean; perDay?: number };
type Save = (input: Values) => Promise<{ error?: string; notice?: string }>;

/** A feed's row gives `perDay`; the blog's does not. */
export function BlogSourceForm({ initial, accounts, mayChange, save, feed = false }: { initial: Values; accounts: Account[]; mayChange: boolean; save: Save; feed?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [isOn, setOn] = useState(initial.isOn);
  const [ids, setIds] = useState(initial.accountIds);
  const [words, setWords] = useState(initial.wordsBefore);
  const [plan, setPlan] = useState(initial.plan ? "plan" : "leave");
  const [carry, setCarry] = useState(initial.shortOnly ? "short" : "all");
  const [perDay, setPerDay] = useState(initial.perDay ?? 3);
  const what = feed ? "entry" : "post";
  const submit = () =>
    start(async () => {
      const done = await answerOf(save({ isOn, accountIds: ids, wordsBefore: words, plan: plan === "plan", shortOnly: carry === "short", ...(feed ? { perDay } : {}) }));
      if (done.error) toast(done.error, { tone: "danger" });
      else {
        toast(done.notice ?? "Saved.", { tone: "success" });
        router.refresh();
      }
    });
  if (!mayChange) {
    const names = accounts.filter((a) => initial.accountIds.includes(a.id)).map((a) => `${a.networkLabel} ${a.handle}`);
    return (
      <p>
        {initial.isOn
          ? `A new ${feed ? "entry" : "blog post"} becomes a post draft for ${names.join(", ") || "no account connected now"}${feed ? `, at most ${initial.perDay ?? 3} a day` : ""}, ${initial.shortOnly ? "with its title, link and 300 characters only" : `carrying what the ${what} carries`}, ${initial.plan ? "planned at the next free posting time" : "left unplanned"}. A person who can manage this changes it.`
          : `Off: ${feed ? "its entries make" : "blog posts make"} no post drafts. A person who can manage this changes it.`}
      </p>
    );
  }
  return (
    <div className="growth-stack growth-field-column">
      <Switch label={feed ? "Make post drafts from it" : "A new blog post becomes a post draft"} checked={isOn} onCheckedChange={setOn} />
      {isOn ? (
        <>
          <Field label="Accounts" hint="The company's accounts each draft is for.">
            <ToggleGroup type="multiple" label="Accounts" value={ids} onValueChange={(v) => setIds([...v])} items={accounts.map((a) => ({ value: a.id, label: a.networkLabel, icon: <AccountFace network={a.network} name={a.displayName || a.handle} whose="company" logo={null} /> }))} />
          </Field>
          <Field label="Words before" hint={`Optional, put before each draft's own words, such as ${feed ? "Worth a read:" : "New on the blog:"}`}>
            <Input value={words} onValueChange={setWords} maxLength={100} />
          </Field>
          <Switch
            label="Title, link and 300 characters only"
            checked={carry === "short"}
            onCheckedChange={(v) => setCarry(v ? "short" : "all")}
            description={
              carry === "all"
                ? feed
                  ? "Off: its title and the words the feed publishes for it, with its pictures and its link. A network that cannot take it all gets its own version, cut to its limit."
                  : "Off: its headline and standfirst, and its whole text when your blog's feed carries whole posts, with its link and picture. A network that cannot take it all gets its own version, cut to its limit."
                : feed
                  ? "Its title, its link, and the first 300 characters of its summary. No picture."
                  : "Its headline, its link, and the first 300 characters of its description. No picture."
            }
          />
          {feed ? (
            <Field label="At most" hint="Drafts a day from this feed; the rest wait for the next day.">
              <NumberInput value={String(perDay)} onValueChange={(v) => setPerDay(Number(v) || 3)} min={1} max={10} step={1} />
            </Field>
          ) : null}
          <Field label="Plan it" hint="At the next free posting time of its accounts, or left unplanned.">
            <Segmented
              label="Plan it"
              value={plan}
              onValueChange={setPlan}
              options={[
                { value: "plan", label: "Next free time" },
                { value: "leave", label: "Unplanned" },
              ]}
            />
          </Field>
        </>
      ) : null}
      <FormActions>
        <Button variant="secondary" loading={pending} onClick={submit}>
          Save
        </Button>
      </FormActions>
    </div>
  );
}
