/**
 * A provider answered a number change 2xx, yet the number does not read back as changed. The read-back is the proof,
 * never the 2xx, so nothing is counted as attached and no `numbers` row is made. The attach routes answer it as
 * `502 attach_not_applied` with what the number reads back as, so Settings → Provider says what happened instead of
 * "The request failed".
 */
export class AttachNotApplied extends Error {
  readonly code = "attach_not_applied";
  constructor(prefix: string, readonly e164: string, readonly readsBack: string, target: string) {
    super(`${prefix}: ${e164} reads back on ${readsBack}, not ${target}`);
  }
  response(provider: "Telnyx" | "Twilio"): Response {
    console.warn(`[cape] ${this.message}`);
    return Response.json({ code: this.code, provider, e164: this.e164, readsBack: this.readsBack }, { status: 502, headers: { "cache-control": "no-store" } });
  }
}
