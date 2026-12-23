"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import "@/components/journeys/journeys.css";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { RadioCards } from "@/packages/brand/react/Choice";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { zoneWords } from "@/components/journeys/zone";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** The browser's time zone goes with it: the journey's waits and dates read in it until someone changes it. */
export function NewJourneyForm({
  action,
  starters,
  chosen,
  topics,
  defaultTopic,
  senders,
}: {
  action: Action;
  starters: Array<{ id: string; name: string; about: string; mark: ReactNode; steps: ReactNode }>;
  chosen: string;
  topics: Array<{ id: string; name: string }>;
  /** The topic most people are subscribed to. */
  defaultTopic: string | null;
  senders: Array<{ id: string; label: string; email: string; isDefault: boolean }>;
}) {
  const [zone, setZone] = useState("UTC");
  useEffect(() => setZone(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"), []);
  const noTopic = topics.length === 0;
  // The name follows the chosen starter until the person writes their own.
  const [starter, setStarter] = useState(chosen);
  const [name, setName] = useState<string | null>(null);
  const picked = starters.find((s) => s.id === starter);
  const shownName = name ?? picked?.name ?? "";
  const [sender, setSender] = useState(senders.find((s) => s.isDefault)?.id ?? senders[0]?.id ?? "");
  const from = senders.find((s) => s.id === sender);
  // A starter picked by a press brings its steps and Create into view on a phone; a pick made with the arrow keys
  // stays put, so the keys can walk the list.
  const side = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  const follow = () => {
    if (!pressed.current) return;
    pressed.current = false;
    const el = side.current;
    if (!el || !window.matchMedia("(max-width: 899px)").matches) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    requestAnimationFrame(() => el.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" }));
  };
  return (
    <ActionForm action={action} messageAt="start">
      <div className="growth-jn-new-layout">
        <div
          onPointerDown={() => (pressed.current = true)}
          onChange={(e) => {
            const t = e.target as HTMLInputElement;
            if (t.name === "starter") {
              setStarter(t.value);
              setName((n) => (n === "" ? null : n));
              follow();
            }
          }}
        >
          <RadioCards
            name="starter"
            legend="Start from"
            defaultValue={chosen}
            options={starters.map((s) => ({ value: s.id, label: s.name, icon: s.mark, description: s.about }))}
            className="growth-journey-starter-choices"
          />
        </div>
        <div className="growth-jn-new-side" ref={side}>
          {picked ? (
            <section className="growth-jn-new-steps" aria-live="polite">
              <h2 className="growth-jn-new-steps-head">{picked.name}, step by step</h2>
              {picked.steps}
            </section>
          ) : null}
          <Field label="Name it" hint="Only your team sees it.">
            <Input name="name" maxLength={120} value={shownName} onChange={(e) => setName(e.target.value)} placeholder="Untitled journey" />
          </Field>
          <Field label="Topic" hint="Its emails go out on it; fixed once it starts.">
            <Select name="topicId" defaultValue={defaultTopic ?? topics[0]?.id ?? ""} disabled={noTopic} search={false}>
              {noTopic ? <option value="">No topic yet</option> : null}
              {topics.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="From" hint={from ? `As ${from.email}. Each email may name its own later.` : "Each email may name its own later."}>
            <Select name="senderId" value={sender} onChange={(e) => setSender(e.target.value)} disabled={senders.length === 0} search={false}>
              {senders.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </Select>
          </Field>
          <input type="hidden" name="timeZone" value={zone} />
          <p className="growth-muted growth-jn-footnote">Its waits and dates read {zoneWords(zone).replace(/^(?!in )/, "in ")}; its settings can change that.</p>
          <span>
            {noTopic ? <Button type="button" variant="primary" disabled>Create the draft</Button> : <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Creating the draft">Create the draft</SubmitButton>}
          </span>
        </div>
      </div>
    </ActionForm>
  );
}
