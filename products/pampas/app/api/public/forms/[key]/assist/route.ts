import { NextResponse } from "next/server";
import { loadPublished } from "@/lib/forms/service";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { jsonError, rateLimitedResponse, clientIp } from "@/lib/http";
import { readJson } from "@codefox/shared/http/body";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
import { aiReadyForForm, forgetAiReady, llmClient } from "@/lib/ai/client";
import { fixGrammar, GRAMMAR_MAX_CHARS } from "@/lib/ai/grammar";
import { verifyPasswordProof } from "@/lib/responses/password-gate";
import { closedState, submittedResponseCount } from "@/lib/forms/closing";
export const dynamic = "force-dynamic";

// Only long_text holds prose. short_text is deliberately out: a name, a company or a job title is not prose, and a
// model "correcting" someone's own name is worse than no help.
const ASSISTABLE = new Set(["long_text"]);

/** The body beside a 404 `ai_unavailable`: AI is not set up, so a retry will not help. */
const NOT_SET_UP = { message: "AI is not set up on this server.", retry: false };

export async function OPTIONS(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const pub = await loadPublished(key);
  const o = checkOrigin(req, pub?.form.allowedOrigins ?? []);
  return new Response(null, { status: 204, headers: o.ok ? corsHeaders(o.origin) : {} });
}

export async function POST(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const pub = await loadPublished(key);
  const o = checkOrigin(req, pub?.form.allowedOrigins ?? []);
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  // Per IP, so an embedded page cannot turn Pampas' AI allowance into a free grammar proxy.
  const rl = rateLimitInfo("assist", clientIp(req), { max: 12, windowMs: 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl, h);
  const body = await readJson<{ text?: unknown; fieldType?: unknown; pw?: unknown }>(req, GRAMMAR_MAX_CHARS + 2_000);
  if (!body.ok) return jsonError(body.error, 400, {}, h);
  if (!pub) return jsonError("form_not_found", 404, {}, h);
  // A password-protected form spends nothing for someone who has not unlocked it: the same proof
  // the form and the draft routes take.
  const pw = typeof body.value.pw === "string" ? body.value.pw : undefined;
  if (pub.form.passwordHash && !verifyPasswordProof(pw, pub.form.id, pub.form.passwordHash)) return jsonError("password_required", 401, {}, h);
  // The client already hides the button, but a form with AI off must refuse outright. 404 `ai_unavailable` means "not
  // set up": the renderer stops offering the button rather than inviting a retry.
  if (!(await aiReadyForForm(pub.form.settings, pub.form.passwordHash !== null))) return jsonError("ai_unavailable", 404, NOT_SET_UP, h);
  const text = typeof body.value.text === "string" ? body.value.text : "";
  const fieldType = typeof body.value.fieldType === "string" ? body.value.fieldType : "long_text";
  if (!ASSISTABLE.has(fieldType)) return jsonError("assist_unsupported_field", 400, {}, h);
  // Only for a form that takes responses and asks for prose: never a free grammar service on any form's address.
  const def = pub.version.definition;
  if (!def.fields.some((f) => ASSISTABLE.has(f.type))) return jsonError("assist_unsupported_field", 400, {}, h);
  if (closedState(pub.form.status, def, await submittedResponseCount(pub.form.id), new Date(), pub.version.withdrawnAt).closed) return jsonError("form_closed", 409, {}, h);
  if (text.length > GRAMMAR_MAX_CHARS) return jsonError("too_long", 400, {}, h);
  const result = await fixGrammar(llmClient(), text, fieldType);
  if (result.status === "unavailable") {
    // A race with the cached gate: Admin refused (no model, AI off, a limit).
    // Drop the cache so the next payload hides the button, and say "not set up".
    if (result.reason !== "provider_error") {
      forgetAiReady();
      return jsonError("ai_unavailable", 404, NOT_SET_UP, h);
    }
    // A timeout or an outage: worth another try.
    return jsonError("ai_unavailable", 503, {}, h);
  }
  return NextResponse.json({ text: result.text }, { headers: h });
}
