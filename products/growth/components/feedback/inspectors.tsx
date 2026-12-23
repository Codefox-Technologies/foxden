"use client";

import NextLink from "next/link";
import { useEffect, useState } from "react";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { Link } from "@/packages/brand/react/Link";
import type { BlockPanels } from "@/components/email-editor/Inspector";
import { askChoicesAction } from "./actions";

type Choices = Awaited<ReturnType<typeof askChoicesAction>>;

function useChoices(): Choices | null {
  const [choices, setChoices] = useState<Choices | null>(null);
  useEffect(() => {
    let live = true;
    void askChoicesAction().then((c) => live && setChoices(c), () => live && setChoices({ sites: [] }));
    return () => {
      live = false;
    };
  }, []);
  return choices;
}

const ALIGN = [
  { value: "left", label: "Left" },
  { value: "center", label: "Centre" },
];

function ReviewPanel({ block, set }: Parameters<BlockPanels[string]>[0]) {
  const choices = useChoices();
  if (block.type !== "review") return null;
  const sites = choices?.sites ?? [];
  const picked = block.siteIds;
  return (
    <>
      {choices && sites.length === 0 ? (
        <p className="growth-muted">
          No place to ask yet.{" "}
          <Link asChild>
            <NextLink href="/reviews">Add one on Reviews</NextLink>
          </Link>
          , then come back to choose it.
        </p>
      ) : (
        <fieldset className="growth-stack-tight">
          <legend className="growth-muted">Where to ask, up to three. Everyone the email goes to is asked the same way.</legend>
          {sites.map((s) => (
            <Checkbox
              key={s.id}
              label={s.name}
              checked={picked.includes(s.id)}
              disabled={!picked.includes(s.id) && picked.length >= 3}
              onCheckedChange={(on: boolean) => set({ siteIds: on ? [...picked, s.id] : picked.filter((x) => x !== s.id) })}
            />
          ))}
        </fieldset>
      )}
      <Field label="Alignment">
        <Segmented label="Buttons' alignment" size="sm" value={block.align} onValueChange={(v) => set({ align: v as "left" | "center" })} options={ALIGN} />
      </Field>
    </>
  );
}

/** It goes as it is, or comes out. No new one is made. */
function KeptPanel({ block }: Parameters<BlockPanels[string]>[0]) {
  return (
    <p className="growth-muted">
      {block.type === "survey" ? "This survey is asked as it was made, and its answers are on each contact's page." : "This link opens the programme's sign-up form. Referrals are not counted any more."} Take the block out if you do not want it.
    </p>
  );
}

export const feedbackPanels: BlockPanels = { survey: KeptPanel, review: ReviewPanel, referral: KeptPanel };
