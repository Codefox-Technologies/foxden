"use client";

import NextLink from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { Switch } from "@/packages/brand/react/Choice";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  Drawer,
  DrawerHeader,
  useConfirm,
} from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { SettingsRow } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { toast } from "@/packages/brand/react/Toaster";
import { type GuideAskView } from "@/components/guides/GuideWaiting";
import { askerOf, ReleaseCard } from "@/components/review/ReleaseCard";
import { RELEASE_SAYS } from "@/lib/outward/release-words";

type Act = () => Promise<ActionState>;
type ReasonAct = (prev: ActionState, form: FormData) => Promise<ActionState>;

export interface ArchiveCopy {
  html: string;
  address: string;
}

/** Taking an email out of the archive stops a public page: asked first, as showing it is. */
function useTakeOut(name: string) {
  const confirm = useConfirm();
  return () =>
    confirm({
      title: `Take ${name} out of the public archive?`,
      message: "It leaves the archive at once, for anyone with the address. You can show it again later.",
      confirmLabel: "Take it out",
      cancelLabel: "Keep it",
      tone: "danger",
    });
}

function useRun() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const run = async (
    act: () => Promise<ActionState>,
    title: string,
  ): Promise<boolean> => {
    setBusy(true);
    const done = await answerOf(act());
    setBusy(false);
    if (done.error) {
      toast(title, { tone: "danger", description: done.error });
      return false;
    }
    toast(done.notice ?? title, { tone: "success" });
    router.refresh();
    return true;
  };
  return { busy, run };
}

const copyFrame = (name: string, copy: ArchiveCopy, height = 520) => (
  <PreviewFrame
    html={copy.html}
    title={`${name}, as a visitor to the archive sees it`}
    address={copy.address}
    scale={0.7}
    height={height}
  />
);

export function ArchiveEntryControls({
  name,
  state,
  copy,
  leavesOut,
  show,
  hide,
  askHref = null,
}: {
  name: string;
  /** `cannot`: no Show then, and the reason is said beside it. */
  state: "shown" | "waiting" | "hidden" | "none" | "cannot";
  copy: ArchiveCopy | null;
  leavesOut: string;
  show: Act;
  hide: Act;
  /** A tool's ask: where its waiting card is, or null where this is that page. */
  askHref?: string | null;
}) {
  const { busy, run } = useRun();
  const takeOut = useTakeOut(name);
  const [viewing, setViewing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="growth-actions">
      {copy ? (
        <Button variant="ghost" size="sm" onClick={() => setViewing(true)}>
          <Icon name="eye" /> Preview
        </Button>
      ) : null}
      {state === "waiting" && askHref ? (
        <NextLink href={askHref} className={buttonClass({ variant: "primary", size: "sm" })}>
          Open the ask
        </NextLink>
      ) : null}
      {(state === "none" || state === "hidden") && copy ? (
        <Button
          variant="secondary"
          size="sm"
          loading={busy}
          onClick={() => setConfirming(true)}
        >
          Show it in the archive
        </Button>
      ) : null}
      {state === "shown" ? (
        <Button
          variant="ghost"
          size="sm"
          loading={busy}
          onClick={async () => {
            if (await takeOut()) await run(hide, "Take it out");
          }}
        >
          Take it out
        </Button>
      ) : null}
      {copy ? (
        <Drawer open={viewing} onClose={() => setViewing(false)}>
          <DrawerHeader title={name} subtitle={leavesOut} />
          <div className="growth-archive-drawer">
            {copyFrame(name, copy, 640)}
          </div>
        </Drawer>
      ) : null}
      {copy ? (
        <Dialog
          open={confirming}
          onClose={() => (busy ? undefined : setConfirming(false))}
        >
          <DialogContent size="lg" closeLabel="Close">
            <DialogTitle>{`Show ${name} in the public archive?`}</DialogTitle>
            <DialogDescription>{`Exactly this copy shows at once at ${copy.address}, for anyone with the address. ${leavesOut}`}</DialogDescription>
            <div className="growth-dialog-body">
              {copyFrame(name, copy, 360)}
            </div>
            <DialogFooter>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => setConfirming(false)}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                loading={busy}
                onClick={async () => {
                  if (await run(show, "Show it")) setConfirming(false);
                }}
              >
                Show it
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}


/** Show it is bound to the fingerprint of the copy drawn here. An agent reads it and decides nothing. */
export function ArchiveWaiting({
  name,
  ask,
  copy,
  leavesOut,
  release,
  sendBack,
  reasonMax,
}: {
  name: string;
  ask: GuideAskView;
  copy: ArchiveCopy;
  leavesOut: string;
  /** Null for an agent: it reads the card and decides nothing. */
  release: Act | null;
  sendBack: ReasonAct | null;
  reasonMax: number;
}) {
  return (
    <ReleaseCard
      id="archive"
      {...askerOf(ask)}
      asks="show this in the public archive"
      release={
        release
          ? {
              says: RELEASE_SAYS.archiveEntry(copy.address),
              release: { shape: "bare", act: release },
              failWords: "Not shown",
              sendBack: sendBack ? { shape: "form", act: sendBack, fields: {} } : null,
              reasonMax,
              stays: "It stays out of the public archive.",
            }
          : null
      }
    >
      <p className="growth-muted">{`Nothing shows until a person shows it. ${leavesOut}`}</p>
      {copyFrame(name, copy, 420)}
    </ReleaseCard>
  );
}

export function ArchiveChoiceSwitch({
  topic,
  on,
  disabled,
  choose,
}: {
  topic: string;
  on: boolean;
  disabled: boolean;
  choose: (show: boolean) => Promise<ActionState>;
}) {
  const { busy, run } = useRun();
  const [value, setValue] = useState(on);
  return (
    <Switch
      label={`Show it in ${topic}'s public archive once it has gone`}
      checked={value}
      disabled={disabled}
      readOnly={busy}
      onCheckedChange={async (next) => {
        setValue(next);
        if (!(await run(() => choose(next), "Public archive"))) setValue(!next);
      }}
    />
  );
}

export function ArchiveSettingsForm({
  archive,
  host,
  forms,
  manage,
  addressFixed,
  words,
  action,
}: {
  archive: {
    on: boolean;
    slug: string;
    searchEngines: boolean;
    showNew: boolean;
    formId: string | null;
  };
  host: string;
  forms: Array<{ id: string; name: string }>;
  manage: boolean;
  /** Why the address cannot change now, or null. */
  addressFixed: string | null;
  words: { manageOnly: string };
  action: ReasonAct;
}) {
  const router = useRouter();
  // Save fills only once something has changed.
  const [dirty, setDirty] = useState(false);
  return (
    <ActionForm
      action={action}
      className="growth-archive-form"
      onSuccess={(state) => {
        setDirty(false);
        toast(state.notice ?? "Saved", { tone: "success" });
        router.refresh();
      }}
      messageAt="end"
      footer={
        manage ? (
          <FormActions>
            <SubmitButton
              className={buttonClass({ variant: dirty ? "primary" : "secondary" })}
              pendingLabel="Saving…"
            >
              Save
            </SubmitButton>
          </FormActions>
        ) : (
          <p className="growth-muted">{words.manageOnly}</p>
        )
      }
    >
      <div className="growth-stack" onChange={() => setDirty(true)} onInput={() => setDirty(true)}>
        <div className="growth-archive-switches">
          <SettingsRow
            label="Public archive"
            hint="A public page of the emails shown, at the address below. Off, the page and every email on it answer that they are not here."
            control={
              <Switch
                name="on"
                defaultChecked={archive.on}
                disabled={!manage}
              />
            }
          />
          <SettingsRow
            label="Let search engines list it"
            hint="Its pages go in the sitemap for search engines to find. Off, every page says noindex; people with the address can still open it."
            control={
              <Switch
                name="searchEngines"
                defaultChecked={archive.searchEngines}
                disabled={!manage}
              />
            }
          />
          <SettingsRow
            label="Show new emails"
            hint="An email sent to this whole topic shows once it has gone, unless its Send stage says otherwise. A segment's never does by itself."
            control={
              <Switch
                name="showNew"
                defaultChecked={archive.showNew}
                disabled={!manage}
              />
            }
          />
        </div>
        <Field
          label="Address"
          hint={addressFixed ?? "Lowercase letters, digits and dashes."}
        >
          <Input
            name="address"
            defaultValue={archive.slug}
            maxLength={40}
            disabled={!manage || addressFixed !== null}
            leading={
              <span className="growth-archive-host">{`${host}/e/`}</span>
            }
          />
        </Field>
        <Field
          label="Get it by email"
          hint="A hosted form that offers this topic, linked at the top of the archive and under each email."
        >
          <Select
            name="formId"
            defaultValue={archive.formId ?? ""}
            disabled={!manage}
          >
            <option value="">None</option>
            {forms.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    </ActionForm>
  );
}
