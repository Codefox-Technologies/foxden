"use client";

import type { ActionState } from "@codefox/shared/http/action";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Chip } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { SettingsGroup, SettingsRow, SuiteManagedRow } from "@/packages/brand/react/Frame";
import { Input, PasswordInput } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { errorMessage, toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";

type Provider = "turnstile" | "hcaptcha";
const PROVIDER_NAME: Record<Provider, string> = { turnstile: "Cloudflare Turnstile", hcaptcha: "hCaptcha" };
const WHERE_TO_GET: Record<Provider, string> = {
  turnstile: "In Cloudflare's dashboard: Turnstile, then Add widget. Add the address people open your forms on, choose Managed, and copy both keys.",
  hcaptcha: "In hCaptcha's dashboard: add a site for the address people open your forms on, and copy its site key and your account's secret.",
};

/**
 * Where this server's captcha keys come from, and so what this card can do:
 * - `admin`: Codefox Admin is connected, so it sets them, on the server; this card says what is in use and leads there.
 * - `server`: Pampas runs alone and the server's settings file holds keys; they win, so they are shown, not edited.
 * - `own`: Pampas runs alone and keeps its own, saved here; they take effect at once, with no restart.
 */
export type CaptchaCardState =
  | { kind: "admin"; href: string | null; inUse: Provider | null }
  | { kind: "server"; provider: Provider }
  | { kind: "own"; saved: { provider: Provider; siteKey: string } | null };

const DESCRIPTION = "A form set to ask for a captcha (Share, then Access) shows a challenge from the provider before it is sent. It needs a provider's keys, set once for every form.";

export function CaptchaCard({ state, save, clear }: {
  state: CaptchaCardState;
  save: (input: { provider: string; siteKey: string; secret: string }) => Promise<ActionState>;
  clear: () => Promise<ActionState>;
}) {
  if (state.kind === "admin") {
    return (
      <SettingsGroup title="Captcha" description={DESCRIPTION}>
        <SuiteManagedRow
          label="Captcha keys"
          value={state.inUse ? PROVIDER_NAME[state.inUse] : "Not set"}
          href={state.href}
          hint={state.inUse ? "Set on Pampas' page in Foxden Admin." : "Not set yet, so no form can ask for a captcha. Add them on Pampas' page in Foxden Admin."}
        />
      </SettingsGroup>
    );
  }
  if (state.kind === "server") {
    return (
      <SettingsGroup title="Captcha" description={DESCRIPTION}>
        <SettingsRow label="Captcha keys" hint={`${PROVIDER_NAME[state.provider]}, set in this server's settings file. Keys set there are the ones in use, so they are changed there.`}>
          <Chip tone="success">In use</Chip>
        </SettingsRow>
      </SettingsGroup>
    );
  }
  return <OwnKeys saved={state.saved} save={save} clear={clear} />;
}

function OwnKeys({ saved, save, clear }: {
  saved: { provider: Provider; siteKey: string } | null;
  save: (input: { provider: string; siteKey: string; secret: string }) => Promise<ActionState>;
  clear: () => Promise<ActionState>;
}) {
  const [provider, setProvider] = useState<Provider>(saved?.provider ?? "turnstile");
  const [siteKey, setSiteKey] = useState(saved?.siteKey ?? "");
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const confirm = useConfirm();

  function run(work: () => Promise<ActionState>, done: string, failed: string) {
    setError(undefined);
    startTransition(async () => {
      try {
        const result = await work();
        if (result.error) {
          setError(result.error);
          return;
        }
        setSecret("");
        toast(done, { tone: "success" });
        router.refresh();
      } catch (err) {
        if (isRedirect(err)) throw err;
        setError(errorMessage(err));
        toastError(failed, err);
      }
    });
  }

  return (
    <SettingsGroup title="Captcha" description={DESCRIPTION}>
      <SettingsRow label="Captcha keys" hint={saved ? `${PROVIDER_NAME[saved.provider]}. Forms set to ask for a captcha use these keys.` : "Not set yet, so no form can ask for a captcha."}>
        <Chip tone={saved ? "success" : "neutral"}>{saved ? "In use" : "Not set"}</Chip>
      </SettingsRow>
      <form
        className="grid justify-items-start gap-4 px-4 py-3"
        onSubmit={(event) => {
          event.preventDefault();
          run(() => save({ provider, siteKey, secret }), "Captcha keys saved", "Could not save the captcha keys");
        }}
      >
        <Segmented
          label="Provider"
          options={[{ value: "turnstile", label: PROVIDER_NAME.turnstile }, { value: "hcaptcha", label: PROVIDER_NAME.hcaptcha }]}
          value={provider}
          onValueChange={(next) => { setProvider(next as Provider); setError(undefined); }}
        />
        <p className="fx-hint max-w-md">{WHERE_TO_GET[provider]}</p>
        <Field className="w-full max-w-md" label="Site key" hint="Public: it is sent to every respondent's browser.">
          <Input value={siteKey} autoComplete="off" spellCheck={false} onValueChange={(next) => { setSiteKey(next); setError(undefined); }} required />
        </Field>
        <Field className="w-full max-w-md" label="Secret key" hint={saved ? "The saved one is never shown. Paste it again, or a new one, to save a change." : "It is checked with the provider, stored encrypted and never shown again."}>
          <PasswordInput value={secret} autoComplete="off" onValueChange={(next) => { setSecret(next); setError(undefined); }} required />
        </Field>
        {error ? <Alert tone="danger" size="sm" live="assertive">{error}</Alert> : null}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" loading={pending} loadingLabel="Checking…">{saved ? "Save new keys" : "Save keys"}</Button>
          {saved ? (
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={async () => {
                const sure = await confirm({
                  title: "Remove the captcha keys?",
                  message: "Forms set to ask for a captcha are sent without one until keys are saved again.",
                  confirmLabel: "Remove keys",
                });
                if (sure) run(clear, "Captcha keys removed", "Could not remove the captcha keys");
              }}
            >
              Remove keys
            </Button>
          ) : null}
        </div>
      </form>
    </SettingsGroup>
  );
}
