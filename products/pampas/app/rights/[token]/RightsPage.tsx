"use client";
import { useEffect, useRef, useState } from "react";
import { ApiError, createClient, DEFAULT_STRINGS, formatString, type Answers, type RightsView } from "@codefoxai/pampas-core";
import { Form } from "@codefoxai/pampas-react";
import { Button, Label } from "@/packages/brand/react/controls";
import { formatBytes, formatDate } from "@codefox/shared/format";
import { Input } from "@/components/ui/input";
import { Icon } from "@/packages/brand/react/icons";
import { CopyRow } from "@/packages/brand/react/Frame";

const SESSION_KEY = "pampas:rights";
const client = createClient({ baseUrl: "" });
const S = DEFAULT_STRINGS;

type Phase = "loading" | "ready" | "not_found" | "gone" | "deleted" | "error";

// §9 step-up: any rights call may answer 401 otp_required — the page gates inline and
// retries the one failed call after verify.
const needsOtp = (e: unknown): boolean => e instanceof ApiError && e.status === 401 && e.code === "otp_required";
const OTP_LOCK = new Set(["otp_locked", "otp_limit"]);
// Refusals about the typed code sit under the code field; the rest under the block.
const OTP_CODE_FIELD = new Set(["otp_incorrect", "otp_expired"]);
// The server's reissue cooldown (lib/recipients/otp.ts): inside it a resend sends nothing.
const RESEND_COOLDOWN_S = 60;

/** The respondent-facing words for a refused OTP call, with the attempts left when the server says. */
function otpMessage(e: unknown): { code: string | null; message: string } {
  const code = e instanceof ApiError ? e.code : null;
  const attempts = e instanceof ApiError && e.body && typeof e.body === "object"
    ? (e.body as Record<string, unknown>).attemptsRemaining
    : undefined;
  const message = code === "otp_incorrect" && typeof attempts === "number" && Number.isFinite(attempts)
    ? formatString(S.otpIncorrectAttempts, { attempts })
    : code ? S.errors[code] ?? S.unavailable : S.unavailable;
  return { code, message };
}

export function RightsPage() {
  const [phase, setPhase] = useState<Phase>("loading");
  const [view, setView] = useState<RightsView | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<"download" | "delete" | null>(null);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null); // editSaved after a successful edit
  const [newLink, setNewLink] = useState<string | null>(null); // the link an edit minted: shown, since nothing else carries it
  const [editError, setEditError] = useState<string | null>(null);
  const [otpOpen, setOtpOpen] = useState(false);
  const [otpMasked, setOtpMasked] = useState<string | null>(null); // set by requestOtp — null until the click (§9: gesture-only)
  const [otpCode, setOtpCode] = useState("");
  const [otpBusy, setOtpBusy] = useState(false);
  const [otpLocked, setOtpLocked] = useState(false);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [otpCodeError, setOtpCodeError] = useState<string | null>(null);
  const [otpNotice, setOtpNotice] = useState<string | null>(null);
  const [otpCooldown, setOtpCooldown] = useState(0);
  const stepUpRetry = useRef<(() => void) | null>(null); // the one 401'd call to re-run after verify
  // The token lives in memory + sessionStorage only — never in the URL after
  // mount, never in props, never in the SSR HTML (§6's hosted-page rule).
  const tokenRef = useRef<string | null>(null);
  const wasConfirming = useRef(false);

  // After the render that re-enables the code field (it is disabled while a call is out).
  const refocusCode = useRef(false);
  useEffect(() => {
    if (otpBusy || !refocusCode.current) return;
    refocusCode.current = false;
    const el = document.getElementById("pf-rights-otp-code");
    if (el instanceof HTMLInputElement) { el.focus(); el.select(); }
  }, [otpBusy, otpCodeError]);

  useEffect(() => {
    if (otpCooldown <= 0) return;
    const t = setTimeout(() => setOtpCooldown((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [otpCooldown]);

  // Delete inline-confirm focus contract: confirm button on open, back to the trigger on
  // cancel (after a completed delete both elements are gone — the lookups just miss).
  useEffect(() => {
    if (confirming) { wasConfirming.current = true; document.getElementById("pf-rights-confirm-delete")?.focus(); }
    else if (wasConfirming.current) { wasConfirming.current = false; document.getElementById("pf-rights-delete")?.focus(); }
  }, [confirming]);

  async function fetchView(): Promise<void> {
    const tok = tokenRef.current;
    if (!tok) return;
    try {
      const v = await client.getRights(tok);
      setView(v);
      setPhase("ready");
    } catch (e) {
      if (needsOtp(e)) { gateOtp(() => void fetchView()); return; }
      // A dead token stays dead: clear the stored copy so a reload doesn't retry it.
      if (e instanceof ApiError && e.status === 410) { sessionStorage.removeItem(SESSION_KEY); setPhase("gone"); }
      else if (e instanceof ApiError && e.status === 404) { sessionStorage.removeItem(SESSION_KEY); setPhase("not_found"); }
      else setPhase("error");
    }
  }

  useEffect(() => {
    const m = location.pathname.match(/^\/rights\/(.+)$/);
    let tok: string | null;
    if (m) {
      try {
        tok = decodeURIComponent(m[1]);
      } catch {
        tok = null; // malformed %-encoding — same not_found state as no token
      }
      if (tok !== null) {
        history.replaceState(null, "", "/rights"); // tokenless URL immediately
        sessionStorage.setItem(SESSION_KEY, tok);
      }
    } else {
      tok = sessionStorage.getItem(SESSION_KEY); // reload within the session
    }
    if (!tok) {
      setPhase("not_found");
      return;
    }
    tokenRef.current = tok;
    void fetchView();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function gateOtp(retry: () => void) {
    stepUpRetry.current = retry;
    setOtpMasked(null); // every gate starts at the request gesture — codes never fire on render
    setOtpCode("");
    setOtpError(null);
    setOtpCodeError(null);
    setOtpOpen(true);
  }

  // A refusal about the code keeps what was typed and selects it, so the next try is just typing.
  function flagCode(message: string) {
    setOtpCodeError(message);
    refocusCode.current = true;
  }

  function failOtp(e: unknown) {
    const { code, message } = otpMessage(e);
    if (code && OTP_LOCK.has(code)) setOtpLocked(true);
    if (code && OTP_CODE_FIELD.has(code)) flagCode(message);
    else setOtpError(message);
  }

  async function requestCode() {
    const tok = tokenRef.current;
    if (!tok || otpBusy || otpLocked || (otpMasked !== null && otpCooldown > 0)) return;
    setOtpBusy(true);
    setOtpError(null);
    setOtpCodeError(null);
    try {
      const r = await client.requestOtp({ rightsToken: tok });
      setOtpNotice(otpMasked === null ? `Code sent to ${r.maskedEmail}.` : r.reissued ? S.otpResent : S.otpNotResent);
      setOtpMasked(r.maskedEmail);
      setOtpCooldown(RESEND_COOLDOWN_S);
      queueMicrotask(() => document.getElementById("pf-rights-otp-code")?.focus());
    } catch (e) {
      failOtp(e);
    } finally {
      setOtpBusy(false);
    }
  }

  async function verifyCode() {
    const tok = tokenRef.current;
    if (!tok || otpBusy || otpLocked) return;
    if (otpCode.length !== 6) { flagCode(S.otpCodeShort); return; }
    setOtpBusy(true);
    setOtpError(null);
    setOtpCodeError(null);
    try {
      const r = await client.verifyOtp({ rightsToken: tok, code: otpCode });
      client.setRespondentSession(r.session); // the bearer rides every later call
      setOtpOpen(false);
      setOtpMasked(null);
      setOtpCode("");
      const retry = stepUpRetry.current;
      stepUpRetry.current = null;
      retry?.();
    } catch (e) {
      failOtp(e);
    } finally {
      setOtpBusy(false);
    }
  }

  async function onDownload() {
    const tok = tokenRef.current;
    if (!tok || !view || busy) return;
    setBusy("download");
    try {
      const blob = await client.downloadRights(tok);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `your-answers-${view.responseId}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      if (needsOtp(e)) gateOtp(() => void onDownload());
      else setPhase("error");
    } finally {
      setBusy(null);
    }
  }

  async function onConfirmDelete() {
    const tok = tokenRef.current;
    if (!tok || busy) return;
    setBusy("delete");
    try {
      await client.deleteRights(tok);
      sessionStorage.removeItem(SESSION_KEY);
      setPhase("deleted");
    } catch (e) {
      // The user already confirmed — after verify the delete just re-runs.
      if (needsOtp(e)) gateOtp(() => void onConfirmDelete());
      else setPhase("error");
    } finally {
      setBusy(null);
      setConfirming(false);
    }
  }

  async function onEditSubmitted(answers: Answers) {
    const tok = tokenRef.current;
    if (!tok) return;
    try {
      const r = await client.editRights(tok, answers);
      // Rotation: the edit minted a NEW rights token — the old link is dead and this page
      // must not keep it anywhere.
      tokenRef.current = r.rightsToken;
      sessionStorage.setItem(SESSION_KEY, r.rightsToken);
      setEditing(false);
      setNotice(S.editSaved);
      setNewLink(r.rightsUrl);
      await fetchView(); // re-read under the new token
    } catch (e) {
      setEditing(false);
      if (needsOtp(e)) { gateOtp(() => void onEditSubmitted(answers)); return; }
      setEditError(e instanceof ApiError ? S.errors[e.code] ?? S.unavailable : S.unavailable);
    }
  }

  // The inline step-up block (app chrome — components/ui, not the package's OtpGate).
  // requestOtp fires ONLY on the explicit click; its response carries the masked email.
  const otpBlockInner = (
    <div>
      {otpMasked === null ? (
        <>
          <p className="text-sm text-muted">We&apos;ll email a six-digit code to the address this response belongs to.</p>
          <Button variant="primary" className="mt-3" onClick={() => void requestCode()} disabled={otpBusy || otpLocked}>
            {S.otpRequest}
          </Button>
        </>
      ) : (
        <form noValidate onSubmit={(e) => { e.preventDefault(); void verifyCode(); }}>
          <p role="status" className="text-sm text-muted">{otpNotice}</p>
          <div className="mt-3">
            <Label htmlFor="pf-rights-otp-code">{S.otpCodeLabel}</Label>
            <Input
              id="pf-rights-otp-code"
              className="mt-1 max-w-44 text-center tracking-widest"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={otpCode}
              disabled={otpBusy || otpLocked}
              aria-invalid={otpCodeError ? true : undefined}
              aria-describedby={otpCodeError ? "pf-rights-otp-code-error" : undefined}
              onChange={(e) => { setOtpCode(e.target.value.replace(/\D/g, "").slice(0, 6)); if (otpCodeError) setOtpCodeError(null); if (otpError) setOtpError(null); }}
            />
            {otpCodeError && <p id="pf-rights-otp-code-error" role="alert" className="mt-1.5 text-sm text-danger">{otpCodeError}</p>}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="submit" variant="primary" disabled={otpBusy || otpLocked}>{S.otpVerify}</Button>
            <Button type="button" variant="ghost" onClick={() => void requestCode()} disabled={otpBusy || otpLocked || otpCooldown > 0}>
              {otpCooldown > 0 ? formatString(S.otpResendIn, { seconds: otpCooldown }) : S.otpResend}
            </Button>
          </div>
        </form>
      )}
      {otpError && <p role="alert" className="mt-2 text-sm text-danger">{otpError}</p>}
    </div>
  );

  // Initial load gated: nothing else exists to show yet — the block IS the page.
  if (otpOpen && !view) {
    return <Card title={S.otpTitle} icon="mail">{otpBlockInner}</Card>;
  }

  if (phase === "loading") {
    return <p role="status" className="py-12 text-center text-muted">Loading your answers…</p>;
  }
  if (phase === "not_found") {
    return (
      <Card title="Link not recognised" icon="link">
        <p className="text-muted">This link isn&apos;t valid. It may have been replaced, or the response it pointed to no longer exists.</p>
      </Card>
    );
  }
  if (phase === "gone") {
    return (
      <Card title="Response deleted">
        <p className="text-muted">This response has been deleted, so there is nothing to show here.</p>
      </Card>
    );
  }
  if (phase === "deleted") {
    return (
      <Card title="Answers deleted">
        <p className="text-muted">
          Your answers have been deleted. Copies already emailed to the form owner or sent to their connected systems are theirs to delete.
        </p>
      </Card>
    );
  }
  if (phase === "error" || !view) {
    return (
      <Card title="Something went wrong">
        <p className="text-muted">We couldn&apos;t load your answers just now. Reload the page to try again.</p>
      </Card>
    );
  }

  if (editing && view.definition) {
    return (
      <div className="rounded-lg border border-border bg-card p-4 shadow-sm sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <h1 className="font-heading text-xl font-semibold">{view.formName}</h1>
          <Button variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
        </div>
        {/* Preview mode (definition, no formKey): the Form itself makes NO network calls —
            the submit payload lands in onSubmitted and editRights is the one write; file
            uploads render read-only (ruling 10). */}
        <div className="pf-host mt-4">
          <Form definition={view.definition} initialAnswers={view.values as Answers} hidden={view.hidden} onSubmitted={({ answers }) => void onEditSubmitted(answers)} />
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-border bg-card p-4 shadow-sm sm:p-6">
      <h1 className="font-heading text-xl font-semibold">{view.formName}</h1>
      <p className="mt-1 text-sm text-muted">
        {view.submittedAt
          ? `Submitted ${formatDate(view.submittedAt)}`
          : "Submitted"}
      </p>
      {notice && <p role="status" className="mt-3 rounded-md border border-border bg-accent-soft px-3 py-2 text-sm">{notice}</p>}
      {newLink && <CopyRow className="mt-3" label={S.newRightsLink} hint={S.newRightsLinkHint} value={newLink} />}
      {editError && <p role="alert" className="mt-3 text-sm text-danger">{editError}</p>}

      <dl className="mt-6 space-y-4">
        {view.answers.map((a) => (
          <div key={a.fieldKey}>
            <dt className="text-sm font-medium text-muted">{a.label}</dt>
            <dd className="mt-0.5 whitespace-pre-wrap break-words">
              {/* a file answer's text is its raw file ids — the file list below IS the answer */}
              {a.files?.length ? null : a.text ?? <span className="text-muted">—</span>}
              {a.files?.length ? (
                <ul className="mt-1 space-y-1">
                  {a.files.map((f) => (
                    <li key={f.fileId} className="text-sm">
                      {f.url ? (
                        <a href={f.url} className="text-accent-ink underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                          {f.name}
                        </a>
                      ) : (
                        <span className="text-muted">{f.name}</span>
                      )}
                      <span className="ml-2 text-muted">
                        {formatBytes(f.size)}
                        {f.expired ? " · expired" : f.url ? "" : " · unavailable"}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </dd>
          </div>
        ))}
      </dl>

      {otpOpen ? (
        <div className="mt-8 border-t border-border pt-4">
          <h2 className="font-heading text-base font-semibold">{S.otpTitle}</h2>
          <div className="mt-2">{otpBlockInner}</div>
          <Button variant="ghost" className="mt-3" onClick={() => { stepUpRetry.current = null; setOtpOpen(false); }} disabled={otpBusy}>
            Cancel
          </Button>
        </div>
      ) : (
        <div className="mt-8 flex flex-wrap items-center gap-3 border-t border-border pt-4">
          <Button variant="primary" onClick={onDownload} disabled={busy !== null}>
            {busy === "download" ? "Preparing…" : "Download a copy"}
          </Button>
          {view.editable && (
            <Button variant="secondary" onClick={() => { setNotice(null); setEditError(null); setEditing(true); }} disabled={busy !== null}>
              {S.editAnswers}
            </Button>
          )}
          {confirming ? (
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm text-danger">Delete your answers? This can&apos;t be undone.</span>
              <Button id="pf-rights-confirm-delete" variant="danger" onClick={onConfirmDelete} disabled={busy !== null}>
                {busy === "delete" ? "Deleting…" : "Yes, delete"}
              </Button>
              <Button variant="ghost" onClick={() => setConfirming(false)} disabled={busy !== null}>
                Cancel
              </Button>
            </div>
          ) : (
            <Button id="pf-rights-delete" variant="danger" onClick={() => setConfirming(true)} disabled={busy !== null}>
              Delete my answers
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** A status or gate: one narrow card, its emblem above the title when it has one. */
function Card({ title, icon, children }: { title: string; icon?: "mail" | "link"; children: React.ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-md rounded-lg border border-border bg-card p-5 shadow-md sm:p-7">
      {icon && (
        <span aria-hidden className="mb-3 flex size-11 items-center justify-center rounded-full bg-accent-soft text-accent-ink">
          <Icon name={icon} size={20} />
        </span>
      )}
      <h1 className="font-heading text-xl font-semibold">{title}</h1>
      <div className="mt-2">{children}</div>
    </div>
  );
}
