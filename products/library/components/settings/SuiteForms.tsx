"use client";

import { useEffect, useState, useTransition } from "react";
import type { SuiteGraphApp } from "@codefox/shared/contracts/suite-graph.ts";
import { setSuiteLinksAction } from "@/app/(app)/settings/suite-actions";
import { Switch } from "@/packages/brand/react/Choice";
import { toast } from "@/packages/brand/react/Toaster";
import { orToast } from "@/components/settings/saved";

/**
 * The action takes every product's switch at once, so a flip posts them all as they now stand. A refusal
 * puts the one flipped back.
 */
export function SuiteLinksForm({ rows }: { rows: Array<{ app: SuiteGraphApp; name: string; on: boolean; status: string }> }) {
  const [on, setOn] = useState(() => Object.fromEntries(rows.map((r) => [r.app, r.on])));
  const [pending, start] = useTransition();
  const saved = rows.map((r) => `${r.app}:${r.on}`).join();
  useEffect(() => setOn(Object.fromEntries(rows.map((r) => [r.app, r.on]))), [saved]);
  const flip = (app: SuiteGraphApp, next: boolean) => {
    const now = { ...on, [app]: next };
    setOn(now);
    start(async () => {
      const form = new FormData();
      for (const r of rows) if (now[r.app]) form.set(r.app, "on");
      await orToast("Could not save what pages link to.", async () => {
        const result = await setSuiteLinksAction({}, form);
        if (result.error) throw new Error(result.error);
        if (result.notice) toast(result.notice, { tone: "success" });
      }, () => setOn((was) => ({ ...was, [app]: !next })));
    });
  };
  return (
    <ul className="lib-switch-rows" aria-label="Pages link to" aria-busy={pending || undefined}>
      {rows.map((r) => (
        <li key={r.app}>
          <Switch name={r.app} checked={!!on[r.app]} label={r.name} description={r.status} labelPosition="left" onCheckedChange={(next) => flip(r.app, next)} />
        </li>
      ))}
    </ul>
  );
}
