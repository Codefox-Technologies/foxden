import type { Answers, FormDefinition } from "./schema";
export interface Disclosure { text: string; privacyUrl?: string }
export interface PublicForm { key: string; versionNumber: number; definition: FormDefinition; disclosure?: Disclosure; closed: boolean; closedMessage?: string; passwordProtected?: boolean; honeypot?: string; ai?: boolean; captcha?: { provider: "turnstile" | "hcaptcha"; siteKey: string; mode: "always" | "on_signal" } }
export interface SubmitResult { responseId: string; rightsToken: string; rightsUrl?: string; thankYou: { title?: string; message?: string; redirectUrl?: string } }
export interface RightsView { responseId: string; formName: string; versionNumber: number; submittedAt: string | null; answers: Array<{ fieldKey: string; label: string; text: string | null; files?: Array<{ fileId: string; name: string; size: number; expired: boolean; url?: string }> }>; hidden: Record<string, string>; utm: Record<string, string>; editable: boolean; definition?: FormDefinition; values?: Record<string, unknown> }
export type RecipientView =
  | { authMode: "link"; status: string; form: PublicForm }
  | { authMode: "otp"; maskedEmail: string }
  | { authMode: "otp"; status: string; form: PublicForm; verifiedEmail: string };
/** `filesRemoved`: the questions whose attached file or signature was deleted since; it is no longer in `answers`. */
export type DraftRead =
  | { status: "draft"; formKey: string; versionNumber: number; definition: FormDefinition; disclosure: Disclosure; answers: Answers; filesRemoved?: string[]; hidden?: Record<string, string>; currentPageId: string | null; updatedAt: string; startedAt: string }
  | { status: "submitted" };
export interface EditResult { rightsToken: string; rightsUrl: string; editedAt: string }
export class ApiError extends Error { constructor(public code: string, public status: number, public path?: string, public body?: unknown) { super(code); this.name = "ApiError"; } }
export interface PampasClient {
  getForm(key?: string, opts?: { pw?: string }): Promise<PublicForm>;
  password(key: string, password: string): Promise<{ pw: string; expiresAt: string }>;
  createDraft(key?: string, body?: { hidden?: Record<string, string>; utm?: Record<string, string>; preview?: string; pw?: string; version?: number }): Promise<{ resumeToken: string; versionNumber: number; startedAt: string; testMode: boolean }>;
  saveDraft(resumeToken: string, body: { answers: Answers; currentPageId: string; updatedAt: string }): Promise<{ updatedAt: string }>;
  submit(resumeToken: string, body: { answers: Answers; hp?: string; captchaToken?: string }): Promise<SubmitResult>;
  /** Respondent-side AI text help (grammar fix). Needs no draft/session — the
   * form key gates it (aiEnabled) and rate-limits it. Returns the corrected text. */
  assist(key: string | undefined, body: { text: string; fieldType: string; pw?: string }): Promise<{ text: string }>;
  createUpload(resumeToken: string, body: { fieldId: string; name: string; type: string; size: number }): Promise<{ uploadId: string; partSize: number; expiresAt: string }>;
  uploadPart(uploadId: string, resumeToken: string, index: number, bytes: Blob): Promise<{ received: number; nextPart: number }>;
  completeUpload(uploadId: string, resumeToken: string): Promise<{ fileId: string; name: string; size: number }>;
  /** Removes an upload (a session id, or the file id complete returned) from the respondent's own unsubmitted draft. */
  deleteUpload(idOrFileId: string, resumeToken: string): Promise<void>;
  /** "Sign on my phone": mint a code for a signature field; poll it; then accept or discard what arrived. */
  mintHandoff(resumeToken: string, fieldId: string): Promise<{ id: string; url: string; expiresAt: string; qrSvg: string }>;
  handoffStatus(handoffId: string, resumeToken: string): Promise<{ id: string; state: "pending" | "captured" | "consumed" | "discarded"; pngBase64?: string; capturedAt?: string }>;
  decideHandoff(handoffId: string, resumeToken: string, decision: "accept" | "discard"): Promise<{ ok: true }>;
  getRights(token: string): Promise<RightsView>;
  deleteRights(token: string): Promise<{ deleted: true }>;
  downloadRights(token: string): Promise<Blob>;
  setRespondentSession(token: string | null): void;
  getRecipient(token?: string): Promise<RecipientView>;
  createRecipientDraft(token?: string, body?: { hidden?: Record<string, string>; utm?: Record<string, string> }): Promise<{ resumeToken: string; versionNumber: number; startedAt: string; testMode: boolean; prefill?: Record<string, string>; hidden?: Record<string, string> }>;
  getDraft(resumeToken: string): Promise<DraftRead>;
  requestOtp(body: { recipientToken?: string; rightsToken?: string }): Promise<{ maskedEmail: string; expiresAt: string; reissued: boolean }>;
  verifyOtp(body: { recipientToken?: string; rightsToken?: string; code: string }): Promise<{ session: string; expiresAt: string }>;
  requestResumeLink(resumeToken: string, email: string): Promise<{ sent: true }>;
  editRights(token: string, answers: Answers): Promise<EditResult>;
  stopReminders(token: string): Promise<{ stopped: true }>;
}
export function createClient(opts: { baseUrl: string; fetch?: typeof fetch; respondentSession?: string; formKey?: string; recipientToken?: string }): PampasClient {
  const base = opts.baseUrl.replace(/\/$/, "");
  const f = opts.fetch ?? globalThis.fetch.bind(globalThis);
  let session: string | null = opts.respondentSession ?? null;
  // Ruling 15: a client constructed with formKey/recipientToken may omit that per-call
  // argument; an unbound client called without one fails fast with a typed error — never
  // an accidental request to /forms/undefined. Explicit arguments always win.
  const bound = (given: string | undefined, fallback: string | undefined): string => {
    const v = given ?? fallback;
    if (v === undefined) throw new ApiError("client_not_bound", 0);
    return v;
  };
  // §9: the one code path that attaches the respondent session to every request while set
  const auth = () => (session ? { authorization: `Respondent ${session}` } : undefined);
  async function fail(res: Response): Promise<never> {
    const body: unknown = await res.json().catch(() => undefined);
    const json = body && typeof body === "object" ? body as Record<string, unknown> : {};
    throw new ApiError(String(json.code ?? "http_error"), res.status, typeof json.path === "string" ? json.path : undefined, body);
  }
  async function call<T>(method: string, path: string, body?: unknown, keepalive = false, headers?: Record<string, string>): Promise<T> {
    const res = await f(`${base}/api/public${path}`, {
      method, keepalive, credentials: "omit",
      headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...auth(), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) return fail(res);
    return (await res.json().catch(() => ({}))) as T;
  }
  const uploadToken = (tok: string) => ({ "x-pampas-upload-token": tok });
  return {
    getForm: async (key, o) => call("GET", `/forms/${encodeURIComponent(bound(key, opts.formKey))}`, undefined, false, o?.pw ? { "x-pampas-pw": o.pw } : undefined),
    password: (key, password) => call("POST", `/forms/${encodeURIComponent(key)}/password`, { password }),
    createDraft: async (key, body) => call("POST", `/forms/${encodeURIComponent(bound(key, opts.formKey))}/drafts`, body ?? {}),
    saveDraft: (tok, body) => call("PUT", `/drafts/${encodeURIComponent(tok)}`, body, true),
    submit: (tok, body) => call("POST", `/drafts/${encodeURIComponent(tok)}/submit`, body),
    assist: async (key, body) => call("POST", `/forms/${encodeURIComponent(bound(key, opts.formKey))}/assist`, body),
    createUpload: (tok, body) => call("POST", "/uploads", body, false, uploadToken(tok)),
    uploadPart: async (uploadId, tok, index, bytes) => {
      // bespoke: raw octet-stream body — call() would JSON-wrap it
      const res = await f(`${base}/api/public/uploads/${encodeURIComponent(uploadId)}/parts/${index}`, {
        method: "PUT", credentials: "omit",
        headers: { "content-type": "application/octet-stream", ...auth(), ...uploadToken(tok) },
        body: bytes,
      });
      if (!res.ok) return fail(res);
      return (await res.json().catch(() => ({}))) as { received: number; nextPart: number };
    },
    completeUpload: (uploadId, tok) => call("POST", `/uploads/${encodeURIComponent(uploadId)}/complete`, undefined, false, uploadToken(tok)),
    deleteUpload: async (id, tok) => { await call("DELETE", `/uploads/${encodeURIComponent(id)}`, undefined, false, uploadToken(tok)); },
    mintHandoff: (tok, fieldId) => call("POST", "/handoffs", { fieldId }, false, uploadToken(tok)),
    handoffStatus: (id, tok) => call("GET", `/handoffs/${encodeURIComponent(id)}`, undefined, false, uploadToken(tok)),
    decideHandoff: (id, tok, decision) => call("POST", `/handoffs/${encodeURIComponent(id)}`, { decision }, false, uploadToken(tok)),
    getRights: (token) => call("GET", `/rights/${encodeURIComponent(token)}`),
    deleteRights: (token) => call("DELETE", `/rights/${encodeURIComponent(token)}`),
    downloadRights: async (token) => {
      // bespoke: binary response — the zip resolves as a Blob, errors stay ApiError
      const res = await f(`${base}/api/public/rights/${encodeURIComponent(token)}/download`, { method: "POST", credentials: "omit", headers: auth() });
      if (!res.ok) return fail(res);
      return res.blob();
    },
    setRespondentSession: (token) => { session = token; },
    getRecipient: async (token) => call("GET", `/r/${encodeURIComponent(bound(token, opts.recipientToken))}`),
    createRecipientDraft: async (token, body) => call("POST", `/r/${encodeURIComponent(bound(token, opts.recipientToken))}/drafts`, body ?? {}),
    getDraft: (tok) => call("GET", `/drafts/${encodeURIComponent(tok)}`),
    requestOtp: (body) => call("POST", "/otp/request", body),
    verifyOtp: (body) => call("POST", "/otp/verify", body),
    requestResumeLink: (tok, email) => call("POST", `/drafts/${encodeURIComponent(tok)}/resume-link`, { email }),
    editRights: (token, answers) => call("PUT", `/rights/${encodeURIComponent(token)}`, { answers }),
    stopReminders: (token) => call("POST", "/recipients/stop", { token }),
  };
}
