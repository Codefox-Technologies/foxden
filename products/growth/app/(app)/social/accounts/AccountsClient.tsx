"use client";

import { useState, useTransition, type ComponentProps } from "react";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { HEAD } from "@/lib/brand/head";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { RadioCards } from "@/packages/brand/react/Choice";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/packages/brand/react/Dialog";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input, PasswordInput } from "@/packages/brand/react/inputs";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
} from "@/packages/brand/react/Popover";
import { Accordion } from "@/packages/brand/react/Navigation";
import { Segmented } from "@/packages/brand/react/Filter";
import { toast } from "@/packages/brand/react/Toaster";
import NextLink from "next/link";
import { NetworkMark } from "@/components/moments/NetworkMarks";
import { SERVICE_ONLY_NETWORKS, type NetworkId } from "@/lib/social/networks/types";
import { PostingTimesDrawer, type PostingTimesInfo } from "@/components/social/PostingTimesDrawer";
import { SignatureDialog, type SetSignature } from "@/components/social/SignatureDialog";
import { PlaceDialog, type ListBoards } from "@/components/social/PlaceDialog";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;
export type Whose = "company" | "own";

const listed = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? ""));

export interface Tile {
  network: NetworkId;
  label: string;
  how: string;
  /** Null when this install can connect it now; else why not, in a sentence. */
  unavailable: string | null;
  /** LinkedIn: which of its two sign-ins this install offers. */
  scopes?: Array<"profiles" | "pages">;
  /** The company's accounts at the posting service can be added for this network. */
  service?: boolean;
  /** The company's posting service, by name, when one is chosen. */
  through?: string;
  /** Unavailable only until its app is set up once on Settings, Social networks. */
  setup?: boolean;
  /** Facebook and Instagram: the network's own sign-in is set up. */
  own?: boolean;
}

export interface Reconnect {
  account: string;
  network: NetworkId;
  whose: Whose;
  handle: string;
  server: string | null;
}

/** Anyone who cannot manage Growth connects for themself only. Reconnecting fixes whose it is and the network. */
export function ConnectDialog({
  tiles,
  manage,
  open,
  onOpenChange,
  reconnect,
  bluesky,
  mastodonToken,
}: {
  tiles: Tile[];
  manage: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reconnect: Reconnect | null;
  bluesky: Run;
  mastodonToken: Run;
}) {
  const router = useRouter();
  const [whose, setWhose] = useState<Whose>(manage ? "company" : "own");
  const [network, setNetwork] = useState<NetworkId>("bluesky");
  const chosenWhose = reconnect?.whose ?? whose;
  const chosen = reconnect?.network ?? network;
  const tile = tiles.find((t) => t.network === chosen);
  const done = (state: ActionState) => {
    onOpenChange(false);
    if (state.notice) toast(state.notice, { tone: "success" });
    router.refresh();
  };
  const hidden = (
    <>
      <input type="hidden" name="whose" value={chosenWhose} />
      {reconnect ? (
        <input type="hidden" name="account" value={reconnect.account} />
      ) : null}
    </>
  );
  const service = tile?.through ?? "the posting service";
  const onlyThrough = tile?.service && !tile.own && !tile.scopes?.length && chosen !== "bluesky" && chosen !== "mastodon";
  const throughService =
    tile?.service && !reconnect ? (
      <div className="growth-stack">
        <p className="growth-muted">
          {chosenWhose === "company"
            ? `${onlyThrough ? "Through" : "Or through"} ${service}: connect the company's account there first, then tick it here.`
            : `${onlyThrough ? "Through" : "Or through"} ${service}: connect your own account in a place of your own there, then tick it here. Only you publish to it.`}
        </p>
        <span>
          <NextLink className={buttonClass({ variant: onlyThrough ? "primary" : "secondary" })} href={chosenWhose === "company" ? "/social/accounts?through=service" : "/social/accounts?through=service&whose=own"}>
            {chosenWhose === "company" ? `Add from ${service}` : `Your own through ${service}`} <Icon name="arrow-right" />
          </NextLink>
        </span>
      </div>
    ) : null;
  const footer = (label: string) => (
    <FormActions>
      <Button
        type="button"
        variant="secondary"
        onClick={() => onOpenChange(false)}
      >
        Cancel
      </Button>
      <SubmitButton
        className={buttonClass({ variant: "primary" })}
        pendingLabel="Connecting…"
      >
        {label}
      </SubmitButton>
    </FormActions>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>
          {reconnect ? `Reconnect ${reconnect.handle}` : "Connect an account"}
        </DialogTitle>
        <DialogDescription className="growth-dialog-desc">
          {reconnect
            ? "Sign in again as the same account. Its posts and its history stay with it."
            : "Where your posts can go: the company's accounts, or your own. A post on your own account is only ever published by you."}
        </DialogDescription>
        <div className="growth-stack">
          {reconnect ? null : manage ? (
            <Segmented
              label="For whom"
              value={whose}
              onValueChange={(v) => setWhose(v as Whose)}
              options={[
                { value: "company", label: "For the company" },
                { value: "own", label: "For you" },
              ]}
            />
          ) : (
            <p className="growth-muted">
              For you: the company&apos;s accounts are connected by a person who
              can manage {HEAD.place}.
            </p>
          )}
          {reconnect ? null : (
            <RadioCards
              legend="Network"
              name="network-choice"
              value={network}
              onValueChange={(v: string) => {
                const next = v as NetworkId;
                setNetwork(next);
                // A LinkedIn profile is a person's own; pages are the company's.
                const t = tiles.find((x) => x.network === next);
                if (next === "linkedin" && manage) {
                  const profiles = t?.scopes?.includes("profiles");
                  const company = t?.scopes?.includes("pages") || t?.service;
                  if (profiles && !company) setWhose("own");
                  else if (company && !profiles) setWhose("company");
                }
              }}
              options={tiles.map((t) => ({
                value: t.network,
                label: t.label,
                description: t.setup && manage ? "Set it up once first, on Settings, Connections." : (t.unavailable ?? t.how),
                icon: <NetworkMark channel={t.network} size="lg" />,
                disabled: t.unavailable !== null,
              }))}
            />
          )}
          {!reconnect && manage && tiles.some((t) => t.setup) ? (
            <span>
              <NextLink className={buttonClass({ variant: "secondary", size: "sm" })} href="/settings/connections#posting">
                Set up {listed(tiles.filter((t) => t.setup).map((t) => t.label))}
              </NextLink>
            </span>
          ) : null}
          {tile?.unavailable ? (
            <p className="growth-muted">{tile.unavailable}</p>
          ) : null}
          {chosen === "bluesky" && !tile?.unavailable ? (
            <ActionForm
              action={bluesky}
              onSuccess={done}
              footer={footer(reconnect ? "Reconnect" : "Connect")}
            >
              {hidden}
              <div className="growth-stack">
                <Field
                  label="Handle"
                  hint="As people see it, such as larkmoor.bsky.social or your own domain."
                >
                  <Input
                    name="handle"
                    required
                    autoComplete="off"
                    spellCheck={false}
                    defaultValue={reconnect?.handle.replace(/^@/, "") ?? ""}
                  />
                </Field>
                <Field
                  label="App password"
                  hint="Make one in Bluesky's settings, under Privacy and security, App passwords, and name it after this app. It is kept sealed and never shown again."
                >
                  <PasswordInput
                    name="app_password"
                    required
                    autoComplete="off"
                  />
                </Field>
              </div>
            </ActionForm>
          ) : null}
          {chosen === "linkedin" && !tile?.unavailable ? (
            <div className="growth-stack">
              {tile?.scopes?.includes("profiles") && chosenWhose === "own" ? (
                <form
                  method="post"
                  action="/api/social/connect/linkedin"
                  className="growth-stack"
                >
                  {hidden}
                  <input type="hidden" name="scope" value="profiles" />
                  <p className="growth-muted">
                    Your LinkedIn profile: you sign in on LinkedIn and come
                    back. LinkedIn ends the connection after 60 days;
                    reconnecting is one click. A post to LinkedIn is always
                    released by a person, on its page.
                  </p>
                  <span>
                    <Button type="submit" variant="primary">
                      Continue to LinkedIn <Icon name="arrow-right" />
                    </Button>
                  </span>
                </form>
              ) : null}
              {tile?.scopes?.includes("pages") && chosenWhose === "company" ? (
                <form
                  method="post"
                  action="/api/social/connect/linkedin"
                  className="growth-stack"
                >
                  {hidden}
                  <input type="hidden" name="scope" value="pages" />
                  <p className="growth-muted">
                    The company&apos;s LinkedIn pages: sign in on LinkedIn, then
                    tick the pages you manage.
                  </p>
                  <span>
                    <Button
                      type="submit"
                      variant="primary"
                    >
                      Choose pages on LinkedIn <Icon name="arrow-right" />
                    </Button>
                  </span>
                </form>
              ) : null}
              {chosenWhose === "company" && !tile?.scopes?.includes("pages") && !tile?.service ? (
                <p className="growth-muted">
                  A LinkedIn profile is a person&apos;s own: choose &quot;For you&quot; to connect yours. The company&apos;s
                  LinkedIn pages need their own app set up on Settings, Connections.
                </p>
              ) : null}
              {chosenWhose === "own" && !tile?.scopes?.includes("profiles") ? (
                <p className="growth-muted">
                  Your own LinkedIn profile needs the app for profiles set up on Settings, Connections.
                </p>
              ) : null}
              {throughService}
            </div>
          ) : null}
          {(chosen === "facebook" || chosen === "instagram") &&
          !tile?.unavailable ? (
            chosenWhose === "company" && !tile?.own ? (
              throughService
            ) : chosenWhose === "company" ? (
              <div className="growth-stack">
                <form
                  method="post"
                  action="/api/social/connect/meta"
                  className="growth-stack"
                >
                  {hidden}
                  <p className="growth-muted">
                    The company&apos;s Facebook Pages and the Instagram
                    professional accounts linked to them: sign in with Facebook,
                    then tick the ones to connect. One sign-in gives both.
                  </p>
                  <span>
                    <Button type="submit" variant="primary">
                      Continue to Facebook <Icon name="arrow-right" />
                    </Button>
                  </span>
                </form>
                {throughService}
              </div>
            ) : tile?.service ? (
              throughService
            ) : (
              <p className="growth-muted">
                Facebook Pages and Instagram accounts are the company&apos;s: a
                person who can manage {HEAD.place} connects them.
              </p>
            )
          ) : null}
          {SERVICE_ONLY_NETWORKS.includes(chosen) && !tile?.unavailable ? throughService : null}
          {chosen === "mastodon" && !tile?.unavailable ? (
            <>
              <form
                method="post"
                action="/api/social/connect/mastodon"
                className="growth-stack"
              >
                {hidden}
                <Field
                  label="Your server"
                  hint="Its address, such as mastodon.social. You sign in there, and come back here."
                >
                  <Input
                    name="server"
                    required
                    autoComplete="off"
                    spellCheck={false}
                    defaultValue={reconnect?.server ?? ""}
                  />
                </Field>
                <FormActions>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => onOpenChange(false)}
                  >
                    Cancel
                  </Button>
                  <Button type="submit" variant="primary">
                    Continue to the server <Icon name="arrow-right" />
                  </Button>
                </FormActions>
              </form>
              <Accordion
                flush
                items={[
                  {
                    value: "token",
                    title: "Paste an access token instead",
                    content: (
                      <ActionForm
                        action={mastodonToken}
                        onSuccess={done}
                        footer={footer(reconnect ? "Reconnect" : "Connect")}
                      >
                        {hidden}
                        <div className="growth-stack">
                          <Field label="Your server">
                            <Input
                              name="server"
                              required
                              autoComplete="off"
                              spellCheck={false}
                              defaultValue={reconnect?.server ?? ""}
                            />
                          </Field>
                          <Field
                            label="Access token"
                            hint="Made on your server under Preferences, Development, New application, with write:statuses, write:media and read:statuses. It is kept sealed and never shown again."
                          >
                            <PasswordInput
                              name="token"
                              required
                              autoComplete="off"
                            />
                          </Field>
                        </div>
                      </ActionForm>
                    ),
                  },
                ]}
              />
            </>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function Connect({
  tiles,
  manage,
  bluesky,
  mastodonToken,
  primary = true,
}: {
  tiles: Tile[];
  manage: boolean;
  bluesky: Run;
  mastodonToken: Run;
  primary?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant={primary ? "primary" : "secondary"}
        onClick={() => setOpen(true)}
      >
        <Icon name="plus" /> Connect an account
      </Button>
      <ConnectDialog
        tiles={tiles}
        manage={manage}
        open={open}
        onOpenChange={setOpen}
        reconnect={null}
        bluesky={bluesky}
        mastodonToken={mastodonToken}
      />
    </>
  );
}

export function AccountMenu({
  account,
  tiles,
  manage,
  mayUse,
  mayDisconnect,
  posting,
  savePostingTimes,
  moveStranded,
  disconnectSaid = null,
  signature = null,
  saveSignature,
  check,
  disconnect,
  bluesky,
  mastodonToken,
  place = null,
  savePlace,
  listBoards,
}: {
  account: Reconnect & { label: string };
  tiles: Tile[];
  manage: boolean;
  mayUse: boolean;
  mayDisconnect: boolean;
  posting: PostingTimesInfo | null;
  savePostingTimes: ComponentProps<typeof PostingTimesDrawer>["save"];
  moveStranded: ComponentProps<typeof PostingTimesDrawer>["moveStranded"];
  /** What disconnecting does to the posts planned there, or null when nothing is. */
  disconnectSaid?: string | null;
  signature?: { words: string | null; mayChange: boolean } | null;
  saveSignature?: SetSignature;
  check: Run;
  disconnect: Run;
  bluesky: Run;
  mastodonToken: Run;
  /** A Pinterest board or a subreddit, when it names one. */
  place?: { kind: "board" | "subreddit"; value: string | null } | null;
  savePlace?: Run;
  listBoards?: ListBoards;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [timesOpen, setTimesOpen] = useState(false);
  const [sigOpen, setSigOpen] = useState(false);
  const [placeOpen, setPlaceOpen] = useState(false);
  const [pending, start] = useTransition();
  const run = (action: Run) =>
    start(async () => {
      const form = new FormData();
      form.set("account", account.account);
      const state = await answerOf(action({}, form));
      if (state.error) toast(state.error, { tone: "danger" });
      else if (state.notice) toast(state.notice, { tone: "success" });
      router.refresh();
    });
  const reconnectable = tiles.some(
    (t) => t.network === account.network && t.unavailable === null,
  );
  if (!mayUse && !mayDisconnect && !posting) return null;
  return (
    <>
      <Menu>
        <MenuTrigger
          className={buttonClass({ variant: "ghost", size: "sm" })}
          aria-label={`What to do with ${account.label} ${account.handle}`}
          aria-disabled={pending || undefined}
              aria-busy={pending || undefined}
        >
          <Icon name="more" />
        </MenuTrigger>
        <MenuContent align="end">
          {posting ? <MenuItem onSelect={() => setTimesOpen(true)}>Posting times</MenuItem> : null}
          {signature?.mayChange && saveSignature ? <MenuItem onSelect={() => setSigOpen(true)}>Signature</MenuItem> : null}
          {place && mayUse && savePlace ? <MenuItem onSelect={() => setPlaceOpen(true)}>{place.kind === "board" ? "Pinterest board" : "Subreddit"}</MenuItem> : null}
          {mayUse && reconnectable ? (
            <MenuItem onSelect={() => setOpen(true)}>Reconnect</MenuItem>
          ) : null}
          {mayUse ? (
            <MenuItem onSelect={() => run(check)}>Check now</MenuItem>
          ) : null}
          {mayDisconnect ? (
            <MenuItem
              tone="danger"
              onSelect={async () => {
                const yes = await confirm({
                  title: `Disconnect ${account.handle}?`,
                  message: `Its sign-in is deleted and nothing more goes to it. Its posts stay, with where they went. Connect it again any time.${disconnectSaid ? ` ${disconnectSaid}` : ""}`,
                  confirmLabel: "Disconnect",
                });
                if (yes) run(disconnect);
              }}
            >
              Disconnect
            </MenuItem>
          ) : null}
        </MenuContent>
      </Menu>
      <ConnectDialog
        tiles={tiles}
        manage={manage}
        open={open}
        onOpenChange={setOpen}
        reconnect={account}
        bluesky={bluesky}
        mastodonToken={mastodonToken}
      />
      {signature?.mayChange && saveSignature ? <SignatureDialog account={{ id: account.account, network: account.network, label: account.label, handle: account.handle }} words={signature.words} open={sigOpen} onClose={() => setSigOpen(false)} save={saveSignature} /> : null}
      {posting ? <PostingTimesDrawer info={posting} open={timesOpen} onClose={() => setTimesOpen(false)} save={savePostingTimes} moveStranded={moveStranded} /> : null}
      {place && mayUse && savePlace ? <PlaceDialog account={{ id: account.account, label: account.label, handle: account.handle }} kind={place.kind} value={place.value} open={placeOpen} onClose={() => setPlaceOpen(false)} save={savePlace} boards={listBoards} /> : null}
    </>
  );
}

export function ReconnectButton({
  account,
  tiles,
  manage,
  bluesky,
  mastodonToken,
}: {
  account: Reconnect;
  tiles: Tile[];
  manage: boolean;
  bluesky: Run;
  mastodonToken: Run;
}) {
  const [open, setOpen] = useState(false);
  // Reconnecting needs the network's way in set up first: a person who can manage the app is taken there; anyone
  // else is told who does it.
  if (!tiles.some((t) => t.network === account.network && t.unavailable === null))
    return manage ? (
      <NextLink className={buttonClass({ variant: "secondary", size: "sm" })} href="/settings/connections#posting">
        Set it up to reconnect
      </NextLink>
    ) : (
      <span className="growth-muted">A person who can manage {HEAD.place} sets it up to reconnect it.</span>
    );
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        Reconnect
      </Button>
      <ConnectDialog
        tiles={tiles}
        manage={manage}
        open={open}
        onOpenChange={setOpen}
        reconnect={account}
        bluesky={bluesky}
        mastodonToken={mastodonToken}
      />
    </>
  );
}
