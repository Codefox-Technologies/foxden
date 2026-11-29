import { Chip, Field, Input, Select } from "@brand/react/controls";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { Icon } from "@brand/react/icons";
import { ServerOpButton, ServerOpDialog } from "@/components/server-op";
import type { ConfigKey } from "@/modules/server-control/readers";

/** The three keys a product's captcha reads, saved and cleared together (`captcha-set`, `captcha-clear`). */
export const CAPTCHA_KEYS = ["CAPTCHA_PROVIDER", "CAPTCHA_SITE_KEY", "CAPTCHA_SECRET"] as const;

/** Whether a product's settings carry a captcha: all three keys are in its list. */
export function hasCaptcha(keys: readonly ConfigKey[]): boolean {
  return CAPTCHA_KEYS.every((key) => keys.some((row) => row.key === key));
}

/**
 * A product's captcha as one setting instead of three rows: a provider and its two keys, checked with the provider,
 * saved together and followed by a restart, so the product never starts holding only some of them (it refuses to).
 * The server sends no values, so this says whether keys are set and never which; the form starts empty.
 */
export function CaptchaSection({ product, keys, canSet, canClear }: {
  product: { id: string; name: string };
  keys: readonly ConfigKey[];
  canSet: boolean;
  canClear: boolean;
}) {
  const held = CAPTCHA_KEYS.filter((key) => keys.find((row) => row.key === key)?.set);
  const state = held.length === CAPTCHA_KEYS.length ? "set" : held.length === 0 ? "unset" : "partial";
  return (
    <SettingsGroup title="Captcha" description="Forms that ask for a captcha need a provider's keys, set once.">
      <SettingsRow
        icon={<Icon name="shield-check" />}
        label="Captcha keys"
        hint={state === "set"
          ? "Set. Forms that ask for a captcha use them."
          : state === "partial"
            ? `Only some of the keys are set, so ${product.name} will not start. Save all three, or remove them.`
            : "Not set, so no form can ask for a captcha."}
      >
        <span className="inline-flex flex-wrap items-center justify-end gap-2">
          <Chip tone={state === "set" ? "success" : state === "partial" ? "warning" : "neutral"}>{state === "set" ? "Set" : state === "partial" ? "Incomplete" : "Not set"}</Chip>
          {canSet && (
            <ServerOpDialog
              op="captcha-set"
              trigger={state === "set" ? "Change" : "Set up"}
              variant={state === "set" ? "secondary" : "primary"}
              title="Captcha keys"
              description={<>{state !== "set" && "Cloudflare Turnstile is free: in Cloudflare's dashboard open Turnstile, add a widget for the address people open your forms on, choose Managed, and copy its two keys. "}The keys are checked with the provider before they are saved. {product.name} restarts to use them, which cuts people off for a minute or two.{state === "set" ? " The current keys are never shown: paste the new ones." : ""}</>}
              done={`Captcha keys saved. ${product.name} is back and uses them.`}
              submit="Save and restart"
            >
              <input type="hidden" name="product" value={product.id} />
              <Field label="Provider">
                <Select name="provider" defaultValue="turnstile" required>
                  <option value="turnstile">Cloudflare Turnstile</option>
                  <option value="hcaptcha">hCaptcha</option>
                </Select>
              </Field>
              <Field label="Site key" hint="Public: it is sent to every respondent's browser."><Input name="siteKey" autoComplete="off" autoCapitalize="none" spellCheck={false} required /></Field>
              <Field label="Secret key" hint="It is never shown again."><Input name="secret" type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} required /></Field>
            </ServerOpDialog>
          )}
          {canClear && state !== "unset" && (
            <ServerOpButton
              op="captcha-clear"
              fields={{ product: product.id }}
              label="Remove"
              variant="ghost"
              done={`Captcha keys removed. ${product.name} is back without them.`}
              confirm={`Remove the captcha keys?\n\nForms set to ask for a captcha are sent without one, and ${product.name} restarts, which cuts people off for a minute or two.`}
            />
          )}
        </span>
      </SettingsRow>
    </SettingsGroup>
  );
}
