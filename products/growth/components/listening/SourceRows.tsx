"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf, useHeld } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Checkbox, Switch } from "@/packages/brand/react/Choice";
import { Button, buttonClass, Chip, Select, type ChipTone } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { List, ListItem } from "@/packages/brand/react/List";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { toast } from "@/packages/brand/react/Toaster";
import { type DataChoices, NETWORKS, REVIEW_OPTION, REVIEW_PACE, SOCIAL_OPTIONS, SOCIAL_PACE } from "@/lib/listening/sources/data-options";
import { WEB_OPTIONS } from "@/lib/listening/sources/web-options";
import { FEED_FORMATS, type FeedFormat } from "@/lib/listening/sources/feed-address";
import { saveSourceKeyAction, addFeedAction, readSourceNowAction, removeFeedAction, saveRedditAppAction, setMastodonServersAction, setSourceOnAction } from "@/app/(app)/listening/source-actions";
import { RedditDialog, type RedditApp } from "./BoughtData";
import { SourceMark } from "./ItemFace";
import { MastodonServersDialog } from "./MastodonServers";
import type { ListeningSource } from "@/lib/listening/sources/types";
import type { SourceStateKind } from "@/lib/listening/sources/state";
import { FEED_COPY, MASTODON_COPY, SOURCE_STATE_WORDS, SOURCES_COPY } from "@/lib/listening/sources/words";
import "./sources.css";

export interface SourceRowData {
  id: string;
  label: string;
  covers: string;
  cannot: string;
  termsUrl: string;
  everyMinutes: number;
  on: boolean;
  state: SourceStateKind;
  waitingUntil: string | null;
  detail: string | null;
  lastReadAt: string | null;
  lastFound: number;
  editor?: ListeningSource["editor"];
  dataChoices?: DataChoices;
  credit?: ListeningSource["credit"];
  /** Drawn when the source reads less than it could. */
  note: string | null;
  setupProblem: string | null;
  watchProblem?: string;
  servers: string[];
  caveat: string | null;
}

export interface FeedRowData {
  id: string;
  url: string;
  title: string;
  state: "ok" | "failing" | "not_a_feed";
  detail: string | null;
  lastReadAt: string | null;
}

const TONE: Readonly<Record<SourceStateKind, ChipTone>> = { on: "success", off: "quiet", needs_setup: "warning", waiting: "warning", stopped_today: "warning", failing: "danger" };

function StateChip({ s }: { s: SourceRowData }) {
  const words =
    s.state === "waiting" && s.waitingUntil ? (
      <>
        Waiting until <WaitUntil at={s.waitingUntil} />
      </>
    ) : s.state === "failing" ? (
      s.lastReadAt ? (
        <>
          Not answering since <LocalTime at={s.lastReadAt} format="time" />
        </>
      ) : (
        SOURCE_STATE_WORDS.failingNever
      )
    ) : s.state === "stopped_today" ? (
      SOURCE_STATE_WORDS.stoppedToday
    ) : s.state === "needs_setup" ? (
      SOURCE_STATE_WORDS.needsSetup
    ) : s.on ? (
      SOURCE_STATE_WORDS.on
    ) : (
      SOURCE_STATE_WORDS.off
    );
  return (
    <Chip size="sm" tone={TONE[s.state]}>
      {words}
    </Chip>
  );
}

/** Its date too once the browser knows it is not today (after mounting, so nothing hydrates differently). */
function WaitUntil({ at }: { at: string }) {
  const [today, setToday] = useState(true);
  useEffect(() => setToday(new Date(at).toDateString() === new Date().toDateString()), [at]);
  return <LocalTime at={at} format={today ? "time" : "datetime"} />;
}

/** A client component, so the rows' words are built where the library's list reads them for its tooltips. */
export function SourceRows({
  sources,
  feeds,
  manager,
  companyServer,
  reddit,
}: {
  sources: readonly SourceRowData[];
  feeds: readonly FeedRowData[];
  manager: boolean;
  /** Offered first in Mastodon's Set up. */
  companyServer: string | null;
  /** Never its secret. */
  reddit?: RedditApp;
}) {
  const [settingUp, setSettingUp] = useState<string | null>(null);
  return (
    <>
      <List label={SOURCES_COPY.open} variant="dense" className="growth-source-list">
        {sources.map((s) => (
          <SourceRow key={s.id} s={s} manager={manager} onSetUp={() => setSettingUp(s.editor === "key" ? s.id : s.editor ?? null)} />
        ))}
      </List>
      {manager ? sources.filter(s => s.editor === "key" && settingUp === s.id).map(s =>
        <SourceKeyDialog key={s.id} source={s} close={() => setSettingUp(null)} />) : null}
      {manager ? <FeedsDialog open={settingUp === "feeds"} onOpenChange={(open) => setSettingUp(open ? "feeds" : null)} feeds={feeds} /> : null}
      {manager ? (
        <MastodonServersDialog
          open={settingUp === "mastodon"}
          onOpenChange={(open) => setSettingUp(open ? "mastodon" : null)}
          servers={sources.find((s) => s.editor === "mastodon")?.servers ?? []}
          offered={companyServer}
          save={setMastodonServersAction}
        />
      ) : null}
      {manager && reddit ? <RedditDialog open={settingUp === "reddit"} onOpenChange={(open) => setSettingUp(open ? "reddit" : null)} app={reddit} save={saveRedditAppAction} /> : null}
    </>
  );
}

function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = (act: () => Promise<ActionState>) =>
    start(async () => {
      const done = await answerOf(act());
      toast(done.error ?? done.notice ?? "Done.", { tone: done.error ? "danger" : "success" });
      router.refresh();
    });
  return { pending, run };
}

function SourceRow({ s, manager, onSetUp }: { s: SourceRowData; manager: boolean; onSetUp: () => void }) {
  const { pending, run } = useRun();
  const readable = !s.watchProblem && s.on && s.state !== "needs_setup" && s.state !== "waiting" && s.state !== "stopped_today";
  return (
    <ListItem
      title={s.label}
      wrap
      lead={<SourceMark source={s.id} network={null} size="row" />}
      sub={
        <span className="growth-source-lines">
          <span>{s.covers}</span>
          <span className="growth-source-cannot">{s.cannot}</span>
          {s.on && s.watchProblem && !s.setupProblem && <span className="growth-source-note">{s.watchProblem}</span>}
          {s.setupProblem ? <span className="growth-source-note">{s.setupProblem}</span> : null}
          {s.note ? <span className="growth-source-note">{s.note}</span> : null}
          {s.servers.length ? <span className="growth-source-note">{MASTODON_COPY.reads(s.servers)}</span> : null}
          {s.caveat ? <span className="growth-source-cannot">{s.caveat}</span> : null}
          <span className="growth-source-facts">
            <span>{SOURCES_COPY.every(s.everyMinutes)}</span>
            <span>
              {s.lastReadAt ? (
                <>
                  Read <LocalTime at={s.lastReadAt} format="relative" />, {SOURCES_COPY.found(s.lastFound)}
                </>
              ) : (
                SOURCES_COPY.neverRead
              )}
            </span>
            <a href={s.termsUrl} target="_blank" rel="noopener noreferrer">
              {SOURCES_COPY.theirTerms}
            </a>
            {s.credit ? (
              <a href={s.credit.url} target="_blank" rel="noopener noreferrer">
                {s.credit.words}
              </a>
            ) : null}
          </span>
          {s.state === "failing" && s.detail ? <span className="growth-source-said">{s.detail}</span> : null}
        </span>
      }
      // A source simply on says so with a manager's switch: the chip is for a state that needs reading.
      meta={manager && s.on && s.state === "on" ? undefined : <StateChip s={s} />}
      trail={
        <span className="growth-source-actions">
          {readable ? (
            <Button size="sm" variant="ghost" loading={pending} loadingLabel="Asking…" onClick={() => run(() => readSourceNowAction(s.id))}>
              <Icon name="refresh-cw" size={14} />
              {SOURCES_COPY.readNow}
            </Button>
          ) : null}
          {manager && s.editor ? (
            <Button size="sm" onClick={onSetUp}>
              <Icon name="settings-2" size={14} />
              {SOURCES_COPY.setUp}
            </Button>
          ) : null}
          {manager ? (
            <Switch
              aria-label={`Read ${s.label}`}
              checked={s.on}
              disabled={!s.on && !!s.setupProblem}
              readOnly={pending}
              onCheckedChange={(on) => run(() => setSourceOnAction(s.id, on))}
            />
          ) : null}
        </span>
      }
    />
  );
}

const FEED_TONE: Readonly<Record<FeedRowData["state"], ChipTone>> = { ok: "success", failing: "danger", not_a_feed: "warning" };

function DataFields({ reviews, saved }: { reviews: boolean; saved?: DataChoices }) {
  const [provider, setProvider] = useState<keyof typeof SOCIAL_OPTIONS>(saved?.provider ?? "socialcrawl");
  const option = reviews ? REVIEW_OPTION : SOCIAL_OPTIONS[provider];
  return <>
    {reviews ? <>
      <input type="hidden" name="provider" value="socialcrawl" />
      <Field label="SocialCrawl listings" hint={option.setup}>
        <Textarea name="listings" defaultValue={saved?.listings} rows={3} placeholder={"trustpilot example.com\ng2 product-slug"} />
      </Field>
    </> : <>
      <Field label="Data provider" hint={option.setup}>
        <Select name="provider" search={false} value={provider} onChange={event => setProvider(event.target.value as keyof typeof SOCIAL_OPTIONS)}>
          {Object.entries(SOCIAL_OPTIONS).map(([id, p]) => <option key={id} value={id}>{p.name}</option>)}
        </Select>
      </Field>
      {Object.entries(NETWORKS).map(([id, name]) => <Checkbox key={id} name="networks" value={id} defaultChecked={saved?.networks?.includes(id)} label={name} />)}
    </>}
    <p>{option.cost} <a href={option.terms} target="_blank" rel="noreferrer">Provider terms</a></p>
    <Field key={"key-" + provider} label={option.name + " API key"} hint="Enter the provider’s key each time you save. Changing providers clears the field.">
      <Input name="key" type="password" autoComplete="new-password" spellCheck={false} />
    </Field>
    <Checkbox key={provider} name="storage" label="I accept the charges and take responsibility for the provider and platform terms, including sharing queries and keeping result links." />
  </>;
}

function SourceKeyDialog({ source, close }: { source: SourceRowData; close: () => void }) {
  const router = useRouter();
  const web = source.id === "web_search";
  const reviews = source.id === "external_reviews";
  const commercial = reviews || source.id === "social_search";
  const [provider, setProvider] = useState<keyof typeof WEB_OPTIONS>("perplexity");
  const option = WEB_OPTIONS[provider];
  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>Set up {source.label}</DialogTitle>
        <DialogDescription>{commercial ? (reviews ? REVIEW_PACE : SOCIAL_PACE) + " The provider collects the data. Saving replaces all settings and turns reading off until you enable it again." : web ? "Hourly search sends watch terms to the provider and can cost money. Up to 240 requests each UTC day. Saving replaces all settings and turns reading off until you enable it again." : "Use a read-only token for public repositories. Watch words go to the service. Only links and matches are kept."}</DialogDescription>
        <ActionForm action={saveSourceKeyAction.bind(null, source.id)}
          onSuccess={state => { toast(state.notice ?? "Saved.", { tone: "success" }); close(); router.refresh(); }}
          footer={<FormActions><SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">Save</SubmitButton></FormActions>}>
          <div className="growth-stack">
            {commercial ? <DataFields reviews={reviews} saved={source.dataChoices} /> : web ? <>
              <Field label="Search provider" hint={option.setup}>
                <Select name="provider" search={false} value={provider} onChange={event => setProvider(event.target.value as keyof typeof WEB_OPTIONS)}>
                  {Object.entries(WEB_OPTIONS).map(([id, p]) => <option key={id} value={id}>{p.name}</option>)}
                </Select>
              </Field>
              <p>{option.cost} <a href={option.terms} target="_blank" rel="noreferrer">Provider terms</a></p>
              {provider === "perplexity" ? (
                <Field label="Existing Search monitors" hint="Optional. One watch term = monitor ID per line. We read the latest 24 runs. Manage the schedule and billing in Perplexity, even after turning off this source.">
                  <Textarea name="monitors" rows={3} placeholder="watch term = mon_..." />
                </Field>
              ) : null}
              <Checkbox key={provider} name="storage" label="I can send these watch terms and my provider agreement allows storing result links." />
            </> : null}
            {!commercial && <Field label="Service key" hint="Saving a new key replaces the previous one. The key stays hidden.">
              <Input name="key" type="password" autoComplete="new-password" spellCheck={false} />
            </Field>}
            <Checkbox name="remove" label="Remove the key and turn this source off" />
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

function FeedsDialog({ open, onOpenChange, feeds }: { open: boolean; onOpenChange: (open: boolean) => void; feeds: readonly FeedRowData[] }) {
  const router = useRouter();
  const { pending, run } = useRun();
  const held = useHeld(pending);
  const [format, setFormat] = useState<FeedFormat>("feed");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>{FEED_COPY.setUpTitle}</DialogTitle>
        <DialogDescription>{FEED_COPY.setUpLine}</DialogDescription>
        <div className="growth-stack">
          {feeds.length ? (
            <List label={FEED_COPY.setUpTitle} variant="dense" className="growth-feed-list">
              {feeds.map((f) => (
                <ListItem
                  key={f.id}
                  title={f.title}
                  sub={f.detail ? `${f.url}, ${f.detail}` : f.url}
                  meta={
                    <Chip size="sm" tone={FEED_TONE[f.state]}>
                      {FEED_COPY.states[f.state]}
                    </Chip>
                  }
                  trail={
                    <Button size="sm" variant="ghost" {...held(f.id, () => run(() => removeFeedAction(f.id)))} leading={<Icon name="trash-2" size={14} />}>
                      Remove
                    </Button>
                  }
                />
              ))}
            </List>
          ) : (
            <p className="growth-muted">{FEED_COPY.none}</p>
          )}
          <ActionForm
            action={addFeedAction}
            onSuccess={(state) => {
              toast(state.notice ?? "Added.", { tone: "success" });
              router.refresh();
            }}
            footer={
              <FormActions>
                <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Checking the feed…">
                  {FEED_COPY.add}
                </SubmitButton>
              </FormActions>
            }
          >
            <div className="growth-stack">
              <Field label="What to read" hint="Only add feeds that allow you to keep and analyse entries, including AI reading when enabled.">
                <Select name="format" value={format} search={false} onChange={event => setFormat(event.target.value as FeedFormat)}>
                  {Object.entries(FEED_FORMATS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </Select>
              </Field>
              {format === "feed" || format === "discourse" ? (
                <Field label={format === "discourse" ? "Forum address" : FEED_COPY.address} hint={format === "discourse" ? "Use the forum home page. We check its feed of recent topics." : FEED_COPY.addressHint} required>
                  <Input key={format} name="url" type="url" inputMode="url" placeholder="https://" autoComplete="off" />
                </Field>
              ) : null}
            </div>
          </ActionForm>
          <p className="growth-muted">{FEED_COPY.kept}</p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
