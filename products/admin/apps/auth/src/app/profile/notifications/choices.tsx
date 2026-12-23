"use client";

import { useEffect } from "react";
import type { EmailPreferences, EmailTopic, NoticeExtra, PreferencesChange } from "@codefox/shared/notifications/email.ts";
import { changeToLevel, levelOf, levelsOffered, type NoticeLevel } from "@codefox/shared/notifications/levels.ts";
import { APP_IDS, type AppId } from "@codefox/shared/contracts/events.ts";
import { Button } from "@brand/react/controls";
import { Segmented } from "@brand/react/Filter";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { Alert } from "@brand/react/Notice";
import { SkeletonRows } from "@brand/react/Skeleton";
import { SuiteHead } from "@brand/react/SuiteHead";
import { useEmailPreferences } from "@brand/react/use-email-preferences";
import { productName } from "@/lib/workspace-products";

const LEVEL_WORDS: Record<NoticeLevel, string> = { email: "Bell and email", bell: "Bell", off: "Off" };

interface AppChoices {
  app: AppId;
  topics: EmailTopic[];
  extras: NoticeExtra[];
}

const appOf = (id: string) => id.slice(0, id.indexOf(":"));

/** The merged wire (`<app>:<topic>`) by app, the console's own last. */
function byApp(prefs: EmailPreferences): AppChoices[] {
  return [...APP_IDS.filter((app) => app !== "management"), "management" as const].map((app) => ({
    app,
    topics: prefs.topics.filter((t) => appOf(t.id) === app),
    extras: (prefs.extras ?? []).filter((e) => appOf(e.id) === app),
  })).filter((row) => row.topics.length > 0);
}

/** One change that moves each of these apps to the level, or to the nearest it offers: an app with no mail keeps its bell. */
function changeFor(rows: readonly AppChoices[], level: NoticeLevel): PreferencesChange {
  const changes = rows.map((row) => changeToLevel(row.topics, levelsOffered(row.topics).includes(level) ? level : "bell"));
  return { email: Object.assign({}, ...changes.map((c) => c.email)), inbox: Object.assign({}, ...changes.map((c) => c.inbox)) };
}

/** What an app tells, for the row: its topics by name. A mix chosen before says so instead. */
function about({ topics }: AppChoices, level: NoticeLevel | null): string {
  if (level === null) return "Your own mix from before. Pick one to replace it.";
  const kept = topics.filter((t) => t.inbox === undefined);
  if (level === "off" && kept.length > 0) return `Always in the bell: ${names(kept)}.`;
  return names(topics);
}

const names = (topics: readonly EmailTopic[]) => {
  const all = topics.map((t) => t.label.slice(t.label.indexOf(": ") + 2));
  const shown = all.slice(0, 4).map((name, i) => (i === 0 ? name : name.charAt(0).toLowerCase() + name.slice(1)));
  return all.length > 4 ? `${shown.join(", ")} and ${all.length - 4} more` : shown.join(", ");
};

export function NoticeChoices() {
  const { preferences, failed, load, apply, setExtra } = useEmailPreferences("/api/inbox?preferences=1");
  useEffect(load, [load]);

  const problem = failed && (
    <Alert className="mt-5" tone="danger" live="assertive" title={preferences ? "That was not saved" : "Your choices did not load"} action={<Button size="sm" onClick={load}>Try again</Button>} />
  );
  if (!preferences) return problem || <SkeletonRows rows={8} />;

  const rows = byApp(preferences);
  const silent = ((preferences as { silent?: string[] }).silent ?? []).map((app) => productName(app as AppId));
  const levels = rows.map((row) => levelOf(row.topics));
  // "Bell and email" for every app is each app at the most it offers.
  const every = (["email", "bell", "off"] as const).find((level) => rows.every((row, i) => levels[i] === (levelsOffered(row.topics).includes(level) ? level : "bell")));
  const options = (offered: readonly NoticeLevel[]) => offered.map((value) => ({ value, label: LEVEL_WORDS[value] }));

  return (
    <>
      {problem}
      {silent.length > 0 && (
        <Alert className="mt-5" tone="warning" title={`${silent.join(", ")} did not answer`} action={<Button size="sm" onClick={load}>Try again</Button>}>
          Its choices are not shown, and stay as they are.
        </Alert>
      )}
      <SettingsGroup className="mt-5">
        {rows.length > 1 && (
          <SettingsRow
            label="Every app"
            control={<Segmented size="sm" label="Every app" value={every ?? ""} options={options(preferences.mail ? ["email", "bell", "off"] : ["bell", "off"])} onValueChange={(level) => apply(changeFor(rows, level as NoticeLevel))} />}
          />
        )}
        {rows.map((row, i) => (
          <div key={row.app}>
            <SettingsRow
              icon={<SuiteHead app={row.app} size={24} />}
              label={productName(row.app)}
              hint={about(row, levels[i]!)}
              control={<Segmented size="sm" label={productName(row.app)} value={levels[i] ?? ""} options={options(levelsOffered(row.topics))} onValueChange={(level) => apply(changeFor([row], level as NoticeLevel))} />}
            />
            {/* How often a digest comes is asked only of somebody who gets one. */}
            {row.extras.filter((extra) => !extra.id.endsWith(":digest") || row.topics.some((t) => t.email === "digest")).map((extra) => (
              <SettingsRow
                key={extra.id}
                dense
                className="pl-12"
                label={extra.label}
                hint={extra.hint}
                control={<Segmented size="sm" label={`${productName(row.app)}: ${extra.label}`} value={extra.value} options={extra.options} onValueChange={(value) => setExtra(extra.id, value)} />}
              />
            ))}
          </div>
        ))}
      </SettingsGroup>
    </>
  );
}
