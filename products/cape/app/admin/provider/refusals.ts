/**
 * Settings → Provider's refusals (stage 6), and review F5 (screens I6): a repair, create or raise Telnyx refused names
 * what Telnyx said (`detail`); the 409s say why trying again can't help. Null: not the provider's own — the shared words.
 */
export const PROVIDER_REFUSED: Record<string, string> = {
  public_key_shape: "That public key is not an Ed25519 key. Copy it again from Mission Control (32 bytes, base64).",
  account_sid_shape: "An account ID is a UUID: eight characters, then groups of four, four, four and twelve.",
  api_key_refused: "Telnyx refused this API key. Check you copied all of it, and that it has not been deleted.",
  account_not_found: "This account ID does not answer for this key. It must be the same account the key belongs to.",
  telnyx_unavailable: "Telnyx did not answer. Nothing was changed: try again in a minute.",
  api_key_required: "Enter the API key; the saved one can no longer be opened on this server.",
  app_not_on_account: "That TeXML app is not on this account.", connection_not_on_account: "That connection is not on this account.",
  provider_env_managed: "This account is managed by the server's environment.", rate_limited: "Too many tries in a minute. Wait a moment and try again.",
  number_on_other_connection: "That number is on another connection.",
  confirmation_mismatch: "Type the number exactly as shown to confirm.", cost_changed: "Telnyx's price changed since you searched. Check the new price and confirm again.",
  number_unavailable: "That number was just taken. Search again.", requirements_apply: "Numbers in this country need documents. Order them in Mission Control.",
  client_required: "Choose which line this number is for.", order_refused: "Telnyx refused the order. Check the account's balance in Mission Control.",
  nothing_to_raise: "There is nothing to raise: Cape’s outbound profile isn’t on this account, or its limit is already Cape’s budget.",
  nothing_to_repair: "There is nothing to repair: it already matches what Cape needs.",
  resource_not_capes: "That one isn’t Cape’s, so Cape won’t change it. Change it in Mission Control if you need to.",
  provider_not_connected: "No Telnyx account is connected yet. Connect one above first.",
  provider_credentials_unreadable: "The saved API key can’t be opened on this server. Enter the key again above.",
  number_points_elsewhere: "That number answers somewhere else.",
  twilio_not_configured: "This server has no Twilio account yet. Set all six Twilio settings in the server’s settings (the Connect Twilio steps on this page list them), then restart Cape.",
  twilio_credentials_refused: "Twilio refused the server’s API key. Check TWILIO_API_KEY_SID and TWILIO_API_KEY_SECRET belong to TWILIO_ACCOUNT_SID and have not been deleted.",
  twilio_unavailable: "Twilio did not answer. Nothing was changed: try again in a minute.",
  fallback_bin_url_invalid: "That is not a TwiML Bin URL. Copy it from the Bin’s page in the Twilio Console: it starts https://handler.twilio.com/twiml/EH.",
  fallback_bin_is_hangup_bin: "That is Bin 1’s URL. Paste the URL of the second Bin, the one with the message.",
};
const TELNYX_SAID: Record<string, string> = { repair_failed: "Telnyx refused the repair", create_failed: "Telnyx refused to create it", raise_failed: "Telnyx refused to raise the limit" };

const PROVIDER_NAME: Record<string, string> = { twilio: "Twilio", telnyx: "Telnyx" };
const CONSOLE: Record<string, string> = { Twilio: "the Twilio Console", Telnyx: "Mission Control" };

export function providerRefusal(code: string, body: Record<string, unknown>): string | null {
  if (TELNYX_SAID[code]) return typeof body.detail === "string" && body.detail ? `${TELNYX_SAID[code]}: ${body.detail}` : `${TELNYX_SAID[code]}.`;
  // A setup route for the other driver: name the one this instance runs (it was "runs on Twilio" on a Telnyx one too).
  if (code === "driver_setup_unsupported") {
    const runs = typeof body.driver === "string" ? PROVIDER_NAME[body.driver] ?? body.driver : null;
    return runs ? `This instance runs on ${runs}, so this setting doesn’t apply to it.` : "This setting is for another phone provider than the one this instance runs on.";
  }
  // The read-back is the proof, never the provider's 2xx (`lib/provider/not-applied.ts`).
  if (code === "attach_not_applied") {
    const provider = typeof body.provider === "string" ? body.provider : "The provider";
    return `${provider} accepted the change, but ${typeof body.e164 === "string" ? body.e164 : "the number"} reads back on ${typeof body.readsBack === "string" ? body.readsBack : "something else"}, not Cape, so it isn’t counted as attached. Check the number in ${CONSOLE[provider] ?? "your provider’s console"}, then try again.`;
  }
  return PROVIDER_REFUSED[code] ?? null;
}
