import {
  adminGatewayBackend,
  createLlmClient,
  forgetGatewayStatus,
  gatewayReadiness,
  resolveAiMode,
  type AiMode,
  type GatewayNotReady,
  type LlmClient,
  type ModelTier,
} from "@codefox/shared/ai";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { adminConnected, env } from "@/lib/config/env";
import type { FormSettings } from "@/lib/db/schema/forms";
import type { GatewayRefusal } from "@/lib/ai/words";

/**
 * Pampas' LLM client, by the suite's one AI rule (`@codefox/shared/ai/mode.ts`):
 *
 *  - **Connected to Codefox Admin** ("everything is done in Admin"): Admin's gateway, and only it.
 *    Which model serves each tier, the vendor keys, Pampas' limits and spend, and the prices all live in Admin.
 *    Pampas asks for a tier (`fast`, `best`) and never names a model, and proves it is Pampas calling by signing the
 *    raw body with the feed secret it already holds for the access feed. A retired AI key left in `.env`
 *    (AI_API_KEY, AI_MODEL_*...) is read by nothing here (the container is not handed it) and named by `foxden doctor`: there is no vendor path.
 *  - **Not connected:** no backend, AI is off. **Unconfigured is the normal case, not an error** (the estate's rule, stated in
 *    products/corsac/lib/ai/client.ts): `createLlmClient` answers `configured: false`, and every caller checks that
 *    and takes its own path. Nothing about serving or submitting a form may require it.
 *
 * Pampas keeps no budget or price table: Admin holds those for the gateway.
 *
 * NO `import "server-only"` here, deliberately: the same factory must work from
 * a plain-Node job worker if AI ever moves onto the queue (ruling 12).
 */
export function aiMode(): AiMode {
  const e = env();
  return resolveAiMode(e, { connected: adminConnected(e) }).mode;
}

export function llmClient(): LlmClient {
  const e = env();
  if (aiMode() !== "gateway") return createLlmClient({ backends: [] });
  const secret = e.CODEFOX_AUTH_FEED_SECRET!;
  return createLlmClient({
    backends: [
      adminGatewayBackend({
        baseUrl: e.CODEFOX_AUTH_ORIGIN!,
        app: "pampas",
        // The gateway binds app and path into the signed string, so a
        // signature minted here verifies for this route and no other.
        signRequest: (timestamp, app, path, rawBody) =>
          signBody(signedGatewayPayload(timestamp, app, path, rawBody), secret),
      }),
    ],
  });
}

/** True when Pampas can reach a model: through Codefox Admin's gateway, the only way. */
export function aiConfigured(): boolean {
  return aiMode() !== "off";
}

/**
 * Who the respondent-facing privacy disclosure names as the AI provider.
 * Through Admin, the vendor behind a tier is Admin's routing decision and can
 * change without Pampas knowing, so the disclosure names the gateway it does
 * know rather than guessing a vendor. With AI off, there is none.
 */
export function aiProviderName(): string | null {
  return aiMode() === "gateway" ? "Foxden Admin's AI gateway" : null;
}

/** The refusals that mean AI is not set up for Pampas at all, as opposed to unavailable for a moment. */
export function aiNotSetUp(reason: Awaited<ReturnType<typeof aiNotReadyReason>>): boolean {
  return reason === "not_configured" || reason === "admin_no_model" || reason === "admin_ai_off";
}

/**
 * The provider the public disclosure may name. Left out only while AI is not set up (no key or model in Admin, or
 * AI switched off for Pampas), so a connected Admin with no AI key does not make the form claim AI use it cannot
 * have. A passing refusal (a limit reached, Admin not answering) keeps the notice: answers sent then can still be
 * read by AI later.
 */
export async function aiProviderForDisclosure(opts: { fetchImpl?: typeof fetch } = {}): Promise<string | null> {
  return aiNotSetUp(await aiNotReadyReason("best", opts)) ? null : aiProviderName();
}

/**
 * Whether the form's own switch lets AI read its answers. An explicit choice (`aiEnabled` true or false) always
 * stands. With none made, a form is open to AI, except a password-protected one: its answers were put behind a
 * password on purpose, so nothing sends them to a model until the owner turns AI on for that form. Computed, not
 * stored, so removing the password gives back the default and no migration rewrites a form.
 */
export function effectiveAiEnabled(settings: FormSettings, passwordSet: boolean): boolean {
  return settings.aiEnabled ?? !passwordSet;
}

/** AI is on for a form when the instance can reach a model and the form's effective switch is on. */
export function aiAvailableForForm(settings: FormSettings, passwordSet: boolean): boolean {
  return aiConfigured() && effectiveAiEnabled(settings, passwordSet);
}

// Can a call actually be served right now?
//
// `aiConfigured()` only says Admin is connected. A fresh install is connected
// with no model Admin can use for Pampas, and then every call answers 503, so a
// control drawn on `aiConfigured()` alone fails when clicked. The suite's one
// readiness check (`gatewayReadiness`, `@codefox/shared/ai/gateway-status.ts`)
// asks Admin's `POST /api/llm/status`, cached for 30 seconds; this maps its
// answer into the words Pampas' AI services already use (`./words`).

/** Forget the cached status (tests; a call the gateway just refused). */
export function forgetAiReady(): void {
  forgetGatewayStatus();
}

const PAMPAS_WORDS: Record<GatewayNotReady, "not_configured" | GatewayRefusal> = {
  gateway_off: "not_configured",
  gateway_app_disabled: "admin_ai_off",
  gateway_limit_reached: "admin_limit_reached",
  gateway_has_no_key: "admin_no_model",
  gateway_refused: "admin_refused",
  gateway_unreachable: "admin_refused",
};

/**
 * Why a call on `tier` would not be served now, as `not_configured` or one of
 * Admin's refusals, or null when it would. An Admin that predates `/status`
 * cannot say, so connected is enough there and the call's own answer decides.
 */
export async function aiNotReadyReason(
  tier: ModelTier,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<"not_configured" | GatewayRefusal | null> {
  const e = env();
  const secret = e.CODEFOX_AUTH_FEED_SECRET;
  const reason = await gatewayReadiness({
    origin: aiMode() === "gateway" ? e.CODEFOX_AUTH_ORIGIN : null,
    app: "pampas",
    signRequest: (timestamp, app, path, rawBody) => signBody(signedGatewayPayload(timestamp, app, path, rawBody), secret!),
    tier,
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  });
  return reason ? PAMPAS_WORDS[reason] : null;
}

/** True when a call on `tier` would be served now: `aiNotReadyReason` as a yes or no. */
export async function aiReady(tier: ModelTier, opts: { fetchImpl?: typeof fetch } = {}): Promise<boolean> {
  return (await aiNotReadyReason(tier, opts)) === null;
}

/**
 * The respondent's grammar help: on for the form (`aiAvailableForForm`) and the
 * gateway says its tier (`fast`) would be served now. The public payload and the
 * /assist route both read this, so the button is never drawn for a call that 503s.
 */
export async function aiReadyForForm(settings: FormSettings, passwordSet: boolean, opts: { fetchImpl?: typeof fetch } = {}): Promise<boolean> {
  return aiAvailableForForm(settings, passwordSet) && aiReady("fast", opts);
}

/**
 * Admin → Usage, where Pampas' AI is switched on or off, limited and routed —
 * or null when this instance knows no Admin origin. Built from the suite's
 * origin helper (`CODEFOX_AUTH_ORIGIN`, or `admin.<CODEFOX_APEX>`), never a
 * literal host, so it is right on every deployment.
 */
export function adminUsageUrl(): string | null {
  const origin = originFor("management", env() as unknown as Record<string, string | undefined>);
  return origin ? `${origin}/usage` : null;
}
