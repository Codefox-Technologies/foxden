"use client";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createClient, errorMessage, evaluate, validateAnswers, validateField, resolvePiping, resolveStrings, isEmpty, NUMERIC_TYPES, TEXT_TYPES, type Answers, type AnswerValue, type Field, type FormDefinition, type Page, type PampasClient, type PipingScope, type PublicForm, type Strings, type SubmitResult, ApiError } from "@codefoxai/pampas-core";
import { PampasBaseUrlContext, type UploadHandle, type AssistHandle, type HandoffHandle } from "./context";
import { readLocal, writeLocal, clearLocal, readSession, writeSession, clearStoredSession } from "./storage";
import { focusWhenReady } from "./focus/stack";

export type SaveState = "idle" | "saving" | "saved" | "offline" | "error";

const todayISO = () => new Date().toISOString().slice(0, 10);

// URL-prefill coercion (Plan 3 §5): raw query-param string -> a typed answer, or undefined
// to drop it. Ids are the contract for choice fields — labels never match.
function coercePrefill(f: Field, raw: string): AnswerValue | undefined {
  if ((TEXT_TYPES as readonly string[]).includes(f.type)) return raw;
  if ((NUMERIC_TYPES as readonly string[]).includes(f.type)) { const n = Number(raw); return Number.isFinite(n) ? n : undefined; }
  if (f.type === "date") return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : undefined;
  if (f.type === "select" || f.type === "picture_choice") return f.options?.some((o) => o.id === raw) ? raw : undefined;
  if (f.type === "yes_no") return raw === "true" ? true : raw === "false" ? false : undefined;
  return undefined; // multi_select, ranking, matrix, ... — no URL-prefill contract for these
}

// One seeding path for BOTH prefill sources (§5): URL/props params at definition-resolve
// time, and the recipient draft's server prefill — precedence is applied by the callers
// at merge time (recipient prefill > URL prefill > nothing; typed answers always win).
function seedFromParams(def: FormDefinition, params: Record<string, string>): Answers {
  const seeded: Answers = {};
  for (const [k, raw] of Object.entries(params)) {
    if (raw === "") continue; // an empty param holds no value (Number("") would coerce to 0)
    const f = def.fields.find((x) => x.key === k && x.prefillable);
    if (!f) continue;
    const v = coercePrefill(f, raw);
    if (v !== undefined) seeded[f.id] = v;
  }
  return seeded;
}

export interface UseFormOptions {
  formKey?: string; recipientToken?: string; resumeToken?: string;
  definition?: FormDefinition; baseUrl?: string;           // baseUrl falls back to PampasProvider
  mode?: "live" | "preview" | "offline-first";
  hidden?: Record<string, string>; utm?: Record<string, string>;
  strings?: Partial<Strings>; initialAnswers?: Answers;
  onReady?: () => void; onPageChange?: (pageId: string, index: number) => void;
  onSaveStateChange?: (s: SaveState) => void; onSubmitted?: (r: SubmitResult & { answers: Answers }) => void;
  onError?: (code: string) => void; onUnavailable?: () => void;
  // additive controller options `<Form>` forwards (documented, may grow):
  prefill?: Record<string, string>; preview?: string; initialPageId?: string;
  onSessionChange?: (token: string | null) => void; onTestModeChange?: (testMode: boolean) => void;
  // Authoring surface (the builder canvas): the definition is being EDITED, so answers are
  // scratch. Page navigation and the synthetic submit must never be gated on them — an
  // author clicking Next to look at page 2 is not a respondent skipping a required field.
  // Distinct from mode "preview", which is also the offline test surface and keeps its
  // validation honest.
  authoring?: boolean;
}

// Derived render STATE (never presentation) plus the DOM-focus wiring `<Form>` attaches.
export interface FocusApi {
  page: Page | null;                     // the current page object (null until the definition resolves)
  fieldsOnPage: Field[];                 // visible fields on the current page, definition order
  shownFields: Field[];                  // piping-resolved fields (focus: all; classic: current page)
  shownFieldsById: Map<string, Field>;
  scope: PipingScope;                    // the piping scope over current answers/variables
  history: string[];                     // focus-layout visited stack, current page seeded
  isLast: boolean;                       // focus layout: the active question is the last one
  activate: (fieldId: string) => void;   // jump back to a visited question
  back: () => void;
  next: () => void;                      // validate the active question, advance the stack
  pageRef: RefObject<HTMLDivElement | null>;   // classic page container — page-advance focus target
  formRef: RefObject<HTMLFormElement | null>;  // the <form> element — welcome-start focus scoping
  welcomeStarted: boolean;               // the welcome latch: Start pressed or a draft restored
  startWelcome: () => void;              // press Start (arms the post-welcome focus move)
}

export interface PasswordApi {
  value: string;
  setValue: (v: string) => void;         // also clears the gate error, as typing always did
  error: string | null;
  busy: boolean;
  submit: () => Promise<void>;
}

export interface ResumeApi {
  hasDraft: boolean;                     // a server draft exists — the resume-by-email control may show
  alreadySubmitted: boolean;             // resume mode: the draft was already submitted
  open: boolean; setOpen: (v: boolean) => void;
  email: string; setEmail: (v: string) => void; // also clears the send error, as typing always did
  busy: boolean; sentOk: boolean; error: string | null;
  /** The server has no mail service, so no email went out: the resume link itself, for the respondent to keep. */
  linkUrl: string | null;
  send: () => Promise<void>;
}

export interface OtpApi {
  gate: boolean;                         // pre-verify gate is up — nothing of the form exists client-side
  overlay: boolean;                      // mid-fill session expiry — the form stays mounted beneath
  maskedEmail: string;
  verified: (session: string) => void;   // OtpGate's onVerified continuation
}

export interface UseFormReturn {
  // §6 contract — these twelve names are frozen:
  pages: Page[]; currentPage: number; goTo: (index: number) => void;
  answers: Answers; setAnswer: (fieldId: string, value: unknown) => void;
  visible: Set<string>; required: Set<string>; errors: Record<string, string>;
  saveState: SaveState; submit: () => Promise<void>;
  status: "loading" | "ready" | "password" | "otp" | "closed" | "done" | "unavailable";
  session: { verified: boolean; maskedEmail?: string } | null;
  // documented extras <Form> needs (additive, may grow):
  definition: FormDefinition | null; focus: FocusApi; uploads: UploadHandle | null; assist: AssistHandle | null; handoffs: HandoffHandle | null;
  password: PasswordApi | null; resume: ResumeApi | null; otp: OtpApi | null;
  // chrome extras (additive):
  client: PampasClient | null;
  mode: "live" | "preview" | "offline-first";
  strings: Strings; locale: string;
  remote: PublicForm | null;             // the live payload (honeypot, captcha, closed copy, disclosure)
  error: string | null;                  // load/terminal error code behind status "unavailable"
  busy: boolean;                         // a submit is in flight
  done: SubmitResult | null;
  closedNow: boolean;                    // form_closed arrived mid-fill (vs. remote.closed at load)
  hp: string; setHp: (v: string) => void; // honeypot value — rides the submit body
  // epoch: bumped whenever the solved token is spent, so the host remounts its widget for a fresh one
  captcha: { needed: boolean; setToken: (token: string) => void; epoch: number };
  next: () => void;                      // classic layout: validate this page, advance (branch-aware)
  back: () => void;                      // classic layout: the previous page on the path, skipping jumped-over pages
}

export function useForm(o: UseFormOptions): UseFormReturn {
  // recipientToken is mutually exclusive with formKey/definition: addressed mode is always
  // live against /r/* and ignores both (a definition prop must never leak fields while the
  // otp gate is up — no-oracle at the component tier).
  const isRecipient = !!o.recipientToken;
  // Resume mode is live against the existing draft; when both tokens ride together the
  // resume token drives loading and the recipient token only powers the OTP gate.
  const isResume = !!o.resumeToken;
  const mode = isRecipient || isResume ? "live" : o.mode ?? (o.definition && !o.formKey ? "preview" : o.definition ? "offline-first" : "live");
  const providerBaseUrl = useContext(PampasBaseUrlContext);
  const baseUrl = o.baseUrl ?? providerBaseUrl ?? "";
  const client = useMemo(() => (mode === "preview" ? null : createClient({ baseUrl })), [mode, baseUrl]);
  const [remote, setRemote] = useState<PublicForm | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const def = remote?.definition ?? (isRecipient || isResume ? null : o.definition) ?? null;
  const locale = def?.settings.locale ?? "en";
  const strings = useMemo<Strings>(() => {
    const base = resolveStrings(locale);
    return { ...base, ...o.strings, errors: { ...base.errors, ...(o.strings?.errors ?? {}) } };
  }, [locale, o.strings]);
  const [answers, setAnswersState] = useState<Answers>(() => o.initialAnswers ?? {});
  // The newest answers, ahead of the render: an onChange arriving after an await (an upload
  // finishing, the phone parser) merges into THIS, never into the answers of the render it
  // was created in, so it can no longer erase what was typed meanwhile.
  const answersRef = useRef(answers);
  answersRef.current = answers;
  const setAnswers = useCallback((next: Answers | ((prev: Answers) => Answers)) => {
    if (typeof next !== "function") { answersRef.current = next; setAnswersState(next); return; }
    setAnswersState((prev) => { const merged = next(prev); answersRef.current = merged; return merged; });
  }, []);
  const [pageIndex, setPageIndex] = useState(() => {
    if (mode !== "preview" || !o.initialPageId) return 0;
    const initialIndex = def?.pages.findIndex((page) => page.id === o.initialPageId) ?? -1;
    return initialIndex >= 0 ? initialIndex : 0;
  });
  const pageIndexRef = useRef(pageIndex); // read by late (post-await) answer writes
  pageIndexRef.current = pageIndex;
  const [focusVisited, setFocusVisited] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [hp, setHp] = useState(""); // honeypot value — humans never touch it; rides the submit body as `hp`
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<SubmitResult | null>(null);
  const [closedNow, setClosedNow] = useState(false); // form_closed arrived from createDraft — render the closed screen
  const [needsPassword, setNeedsPassword] = useState(false); // password_required from getForm/createDraft — render the gate
  const [pwValue, setPwValue] = useState("");
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwBusy, setPwBusy] = useState(false);
  const [pwTick, setPwTick] = useState(0); // bumped after a successful password exchange to re-run getForm with the proof
  const pwProof = useRef<string | null>(null); // sessionStorage["pampas:pw:<formKey>"], read/written only in effects and handlers (SSR-safe)
  const [saveState, setSaveStateRaw] = useState<SaveState>("idle");
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaNeeded, setCaptchaNeeded] = useState(false); // from load (mode "always") or a captcha_required submit rejection
  const [captchaEpoch, setCaptchaEpoch] = useState(0);
  // A provider token is single-use: once a submit has carried it, the server has spent it
  // (or found it expired), so a failed submit must drop it and ask the widget for a new one.
  const spendCaptchaToken = () => { setCaptchaToken(null); setCaptchaEpoch((n) => n + 1); };
  const setCaptchaTokenOrNull = useCallback((token: string) => setCaptchaToken(token || null), []);
  // §9 addressed mode: otpGate non-null = the pre-verify gate (holds the masked email);
  // otpOverlay = a mid-fill session expiry — the form stays MOUNTED underneath (answers
  // intact), the gate floats above, and replayRef holds the one failed call to re-run.
  const [otpGate, setOtpGate] = useState<string | null>(null);
  const [otpOverlay, setOtpOverlay] = useState(false);
  const [otpMasked, setOtpMasked] = useState(""); // last-known masked email — the overlay's hint line
  const [rssStored, setRssStored] = useState<string | null>(null); // drives the sessionStorage-persist effect
  const [rssTick, setRssTick] = useState(0); // bumped after a gate verify to re-run getRecipient with the session
  const [resumeSubmitted, setResumeSubmitted] = useState(false); // getDraft said "submitted" — render the resumeAlready card
  // §13 resume-by-email: hasDraft mirrors resumeToken.current into state (a ref can't drive
  // render) — the quiet footer control shows only while a server draft actually exists.
  const [hasDraft, setHasDraft] = useState(false);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [resumeEmail, setResumeEmail] = useState("");
  const [resumeBusy, setResumeBusy] = useState(false);
  const [resumeSentOk, setResumeSentOk] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [resumeLinkUrl, setResumeLinkUrl] = useState<string | null>(null);
  // One latch owns the welcome gate: fresh prefill never touches it; Start and every
  // draft-restoration path do. A resume token is a restoration surface from mount.
  const [welcomeRestoredOrStarted, setWelcomeRestoredOrStarted] = useState(isResume);

  const resumeToken = useRef<string | null>(null);
  const [serverHidden, setServerHidden] = useState<Record<string, string> | null>(null);
  const draftPromise = useRef<Promise<string | null> | null>(null);
  const latest = useRef<{ answers: Answers; pageId: string } | null>(null);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const backoffTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inflight = useRef<Promise<unknown> | null>(null);
  const backoff = useRef(2000);
  const submitting = useRef(false);
  const frozen = useRef(false); // set once the server tells us this response was already submitted — autosave stops for good
  const mounted = useRef(true);
  const readyFired = useRef(false); // onReady fires exactly once — including across password/otp regates
  const rssRef = useRef<string | null>(null); // the live session token (mirrors what the client carries)
  const everHadRss = useRef(false); // the persist effect only clears storage after it once held a session
  const sessionAdopted = useRef(false); // the stored session is read (effect-only) exactly once per mount
  const replayRef = useRef<(() => Promise<unknown>) | null>(null); // the one session-expired call to replay after re-verify
  const urlSeeded = useRef<Set<string>>(new Set()); // URL-prefilled ids the user hasn't edited — exactly what recipient prefill may overwrite
  const pageRef = useRef<HTMLDivElement | null>(null);
  const unsettledUploads = useRef<Record<string, number>>({}); // fieldId -> rows still uploading or failed (UploadHandle.report)
  const formRef = useRef<HTMLFormElement | null>(null);
  const pageFocusArmed = useRef(false); // false until the first pageIndex effect ran — focus moves only on page CHANGE, never on mount
  const welcomeFocusPending = useRef(false);

  const setSaveState = useCallback((s: SaveState) => { setSaveStateRaw(s); o.onSaveStateChange?.(s); }, [o.onSaveStateChange]);

  // Track mount state and guarantee every pending timer dies with the component — no setState
  // after unmount, no orphaned autosave firing into a torn-down form.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (pending.current) clearTimeout(pending.current);
      if (backoffTimer.current) clearTimeout(backoffTimer.current);
    };
  }, []);

  const clearPwProof = useCallback(() => {
    pwProof.current = null;
    if (o.formKey) { try { sessionStorage.removeItem(`pampas:pw:${o.formKey}`); } catch { /* partitioned storage */ } }
  }, [o.formKey]);

  // onReady fires exactly once per mount, whichever path gets there first — the no-client
  // shortcut, a successful getForm/getRecipient, or a GATE rendering (password and otp
  // gates ARE ready surfaces). The ref also swallows the re-fire after a regate resolves.
  const fireReady = useCallback(() => { if (!readyFired.current) { readyFired.current = true; o.onReady?.(); } }, [o.onReady]);

  // load definition (live) and restore the local mirror — effects only, never during render (SSR-safe)
  useEffect(() => {
    if (isRecipient || isResume) return; // addressed mode loads via getRecipient, resume mode via getDraft below
    if (!client || !o.formKey) { fireReady(); return; }
    let cancelled = false;
    if (pwProof.current === null) { try { pwProof.current = sessionStorage.getItem(`pampas:pw:${o.formKey}`); } catch { /* partitioned storage */ } }
    const pw = pwProof.current;
    client.getForm(o.formKey, pw ? { pw } : undefined).then((f) => { if (cancelled) return; setNeedsPassword(false); setRemote(f); fireReady(); }).catch((e: unknown) => {
      if (cancelled) return;
      if (e instanceof ApiError && e.code === "password_required") { clearPwProof(); setNeedsPassword(true); fireReady(); return; }
      if (e instanceof ApiError) { setLoadError(e.code); o.onError?.(e.code); } else { if (!o.definition) setLoadError("unavailable"); o.onUnavailable?.(); }
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, o.formKey, pwTick]);

  // §9 respondent session: dropping it clears the client bearer, the persisted copy (via
  // the effect below) and tells the host. No-op when no session is held — the gate paths
  // call this unconditionally.
  const clearSession = useCallback(() => {
    if (rssRef.current === null) return;
    rssRef.current = null;
    client?.setRespondentSession(null);
    setRssStored(null);
    // Storage is cleared here as well as by the persist effect below. A 401 that answers
    // before React has rendered the adopted session batches it straight back to null, so
    // the effect never sees one held and the dead session stayed stored. A callback, not
    // render, so still SSR-safe.
    if (o.recipientToken) clearStoredSession();
    o.onSessionChange?.(null);
  }, [client, o.onSessionChange, o.recipientToken]);

  // Load the addressed payload (recipient mode). The stored session (sessionStorage
  // "pampas:rss") is adopted once and tried first; a respondent_session_expired answer —
  // or an unverified otp arm despite our bearer — drops it, and the (retried) resolve
  // lands on the gate. The gate IS a ready surface (the password-gate precedent).
  useEffect(() => {
    if (!client || !o.recipientToken || isResume) return; // resume mode loads via getDraft below — the recipient token only powers the gate
    const c = client;
    const token = o.recipientToken;
    let cancelled = false;
    if (!sessionAdopted.current) {
      sessionAdopted.current = true;
      const s = readSession();
      if (s) { rssRef.current = s; c.setRespondentSession(s); setRssStored(s); }
    }
    const attempt = (retried: boolean): Promise<void> =>
      c.getRecipient(token).then((view) => {
        if (cancelled) return;
        if (view.authMode === "otp" && !("form" in view)) {
          clearSession(); // whatever bearer we carried didn't unlock — it's dead
          setOtpMasked(view.maskedEmail);
          setOtpGate(view.maskedEmail);
          fireReady();
          return;
        }
        if (view.authMode === "otp") setOtpMasked(view.verifiedEmail);
        setOtpGate(null);
        setRemote(view.form);
        fireReady();
      }).catch((e: unknown) => {
        if (cancelled) return;
        if (!retried && e instanceof ApiError && e.code === "respondent_session_expired") { clearSession(); return attempt(true); }
        if (e instanceof ApiError) { setLoadError(e.code); o.onError?.(e.code); } else { setLoadError("unavailable"); o.onUnavailable?.(); }
      });
    void attempt(false);
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, o.recipientToken, rssTick]);

  // §13 resume mode: read the draft and continue against the SAME token — never create.
  // The stored session is adopted first (an OTP recipient's draft demands one); a
  // respondent_session_expired lands on the gate via the shell-provided recipientToken —
  // the 401 itself carries no masked email, so a bare getRecipient resolves it. Plain /e
  // drafts (anonymous or link-recipient) never 401, so without a recipient token the
  // mapped error card is the out-of-contract fallback.
  useEffect(() => {
    if (!client || !o.resumeToken) return;
    const c = client;
    const rtok = o.resumeToken;
    let cancelled = false;
    if (!sessionAdopted.current) {
      sessionAdopted.current = true;
      const s = readSession();
      if (s) { rssRef.current = s; c.setRespondentSession(s); setRssStored(s); }
    }
    c.getDraft(rtok).then((d) => {
      if (cancelled) return;
      if (d.status === "submitted") { setResumeSubmitted(true); fireReady(); return; }
      resumeToken.current = rtok; // every later save/submit continues this draft — no create
      setWelcomeRestoredOrStarted(true);
      setHasDraft(true);
      setRemote({ key: d.formKey, versionNumber: d.versionNumber, definition: d.definition, disclosure: d.disclosure, closed: false });
      setAnswers(d.answers);
      if (d.hidden) setServerHidden(d.hidden);
      const i = d.currentPageId ? d.definition.pages.findIndex((x) => x.id === d.currentPageId) : -1;
      if (i >= 0) setPageIndex(i);
      fireReady();
    }).catch((e: unknown) => {
      if (cancelled) return;
      if (e instanceof ApiError && e.code === "respondent_session_expired" && o.recipientToken) {
        clearSession(); // whatever bearer we carried didn't unlock — it's dead
        return c.getRecipient(o.recipientToken).then((view) => {
          if (cancelled) return;
          if (view.authMode === "otp" && !("form" in view)) { setOtpMasked(view.maskedEmail); setOtpGate(view.maskedEmail); fireReady(); return; }
          setLoadError(e.code); o.onError?.(e.code); // a draft that 401s under a link recipient is out of contract
        }).catch(() => { if (!cancelled) { setLoadError(e.code); o.onError?.(e.code); } });
      }
      if (e instanceof ApiError) { setLoadError(e.code); o.onError?.(e.code); } else { setLoadError("unavailable"); o.onUnavailable?.(); }
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, o.resumeToken, rssTick]);

  // The writer of sessionStorage["pampas:rss"]: an effect, never render (SSR-safe);
  // clearSession above also drops it.
  useEffect(() => {
    if (!o.recipientToken) return;
    if (rssStored) { everHadRss.current = true; writeSession(rssStored); }
    else if (everHadRss.current) clearStoredSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rssStored]);

  // Captcha is needed from the start when the form says "always"; on_signal waits for a
  // captcha_required rejection from submit.
  useEffect(() => { if (remote?.captcha?.mode === "always") setCaptchaNeeded(true); }, [remote]);

  // Page-advance focus (Plan 3 carry): keyboard/AT users land at the top of the new page.
  // Armed only after the first run so mount never steals focus. The contains() guard keeps
  // a deliberately focused element inside the new page (the cross-page-error field focus)
  // from being stomped.
  useEffect(() => {
    if (!pageFocusArmed.current) { pageFocusArmed.current = true; return; }
    const el = pageRef.current;
    if (!el || el.contains(document.activeElement)) return;
    el.focus({ preventScroll: false });
  }, [pageIndex]);
  useEffect(() => {
    if (!welcomeRestoredOrStarted || !welcomeFocusPending.current) return;
    const focusWelcomeTarget = () => {
      const stage = def?.layout === "focus" ? formRef.current?.querySelector<HTMLElement>("[data-focus-active]") : null;
      if (stage) { welcomeFocusPending.current = false; focusWhenReady(stage); return true; } // self-disconnecting
      const target = def?.layout === "focus" ? null : pageRef.current;
      if (!target) return false;
      welcomeFocusPending.current = false;
      target.focus({ preventScroll: false });
      return true;
    };
    if (focusWelcomeTarget() || def?.layout !== "focus" || !formRef.current) return;
    const observer = new MutationObserver(() => {
      if (focusWelcomeTarget()) observer.disconnect();
    });
    observer.observe(formRef.current, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [welcomeRestoredOrStarted, def?.layout]);
  useEffect(() => {
    if (isRecipient || !o.formKey || !def || o.preview) return; // no local mirror in addressed mode — the server draft is the resume surface
    const local = readLocal(o.formKey);
    if (local) { setWelcomeRestoredOrStarted(true); resumeToken.current = local.resumeToken || null; if (resumeToken.current) setHasDraft(true); setAnswers(local.answers as Answers); const i = def.pages.findIndex((x) => x.id === local.currentPageId); if (i >= 0) setPageIndex(i); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o.formKey, !!def, o.preview]);

  // URL prefill — applied ONCE, when the definition first resolves, and only to fields
  // flagged prefillable. Declared AFTER the mirror-restore effect on purpose: both fire in
  // the same commit, so the functional merge below runs over the freshly restored mirror
  // answers and a mirror-restored (or initialAnswers) answer always wins. Ids seeded HERE
  // — and only these — are recorded in urlSeeded, marking exactly the values a recipient
  // draft's server prefill may later overwrite (§5: recipient prefill > URL params).
  const prefillDone = useRef(false);
  useEffect(() => {
    if (!def || prefillDone.current) return;
    prefillDone.current = true;
    if (!o.prefill) return;
    const seeded = seedFromParams(def, o.prefill);
    if (Object.keys(seeded).length) setAnswers((prev) => {
      for (const id of Object.keys(seeded)) if (!(id in prev)) urlSeeded.current.add(id); // idempotent under StrictMode's double-invoke
      return { ...seeded, ...prev };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [def, o.prefill]);

  // §5 precedence at merge time: the recipient draft's server prefill overwrites URL/props
  // prefill (the urlSeeded set) and fills blanks — but NEVER a value the user typed.
  const applyRecipientPrefill = useCallback((prefill: Record<string, string> | undefined) => {
    if (!prefill || !def) return;
    const seeded = seedFromParams(def, prefill);
    const ids = Object.keys(seeded);
    if (!ids.length) return;
    setAnswers((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const id of ids) {
        if (!(id in prev) || urlSeeded.current.has(id)) { next[id] = seeded[id]; changed = true; }
      }
      return changed ? next : prev;
    });
  }, [def]);

  // Clamp the current page whenever the definition changes underneath us (a fresh `remote`
  // fetch, or a host swapping `definition` in offline-first) so a stale index never points
  // past the end of a (possibly shorter) new page list.
  useEffect(() => {
    if (def && pageIndex > def.pages.length - 1) setPageIndex(def.pages.length - 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [def]);

  // Ruling 14: `today` is sampled ONCE per mount into state — never re-read during render —
  // so the eval context stays referentially honest (a re-render at midnight can't silently
  // flip date logic mid-fill; a remount re-samples).
  const [today] = useState(() => todayISO());
  // `o.hidden` is commonly a fresh object literal from the host every render; key on its
  // serialized content rather than identity so ctx/evalResult don't recompute needlessly.
  // Once the server has said which hidden values a draft holds (a resumed draft, a recipient's
  // draft with its server-set prefill), logic runs on those: they are what submit evaluates with.
  const hidden = serverHidden ?? o.hidden ?? {};
  const hiddenKey = JSON.stringify(hidden);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const ctx = useMemo(() => ({ now: today, currentPageId: def?.pages[pageIndex]?.id ?? "", hidden }), [def, pageIndex, hiddenKey, today]);
  const evalResult = useMemo(() => (def ? evaluate(def, answers, ctx) : null), [def, answers, ctx]);

  // Focus mode keeps navigation history in the controller beside pageIndex. Seed the first
  // visible field whenever a definition first resolves (or a restored draft selects a page);
  // revisits move to the end so the rendered stack never contains duplicate questions.
  useEffect(() => {
    if (!def || def.layout !== "focus" || !evalResult) return;
    const currentPage = def.pages[pageIndex];
    if (!currentPage) return;
    setFocusVisited((previous) => {
      const activeId = [...previous].reverse().find((id) => evalResult.visible.has(id));
      const active = activeId ? def.fields.find((field) => field.id === activeId) : undefined;
      if (active?.pageId === currentPage.id) return previous;
      const first = def.fields.find((field) => field.pageId === currentPage.id && evalResult.visible.has(field.id));
      return first ? [...previous.filter((id) => id !== first.id), first.id] : previous;
    });
  }, [def, evalResult, pageIndex]);

  // `schedule` is the only writer of the mirror's *answers* — but a token doesn't exist yet
  // at the moment of the FIRST write (before any draft is minted), so the mirror's
  // resumeToken starts out "". This is the one other permitted writer: a read-modify-write
  // that patches only the resumeToken field once a real one exists, leaving answers/page/
  // updatedAt exactly as `schedule` last left them. Without this, a reload before any second
  // edit restores an empty token, forcing a second draft and orphaning the first on the server.
  const persistToken = useCallback((tok: string) => {
    if (!o.formKey || mode === "preview" || o.preview) return;
    const local = readLocal(o.formKey);
    if (local) { writeLocal(o.formKey, { ...local, resumeToken: tok }); return; }
    if (latest.current) writeLocal(o.formKey, { resumeToken: tok, answers: latest.current.answers, currentPageId: latest.current.pageId, updatedAt: new Date().toISOString() });
  }, [o.formKey, mode, o.preview]);

  // Re-entrant: concurrent callers (autosave's debounced flush racing a Submit click) await
  // the SAME in-flight createDraft rather than each minting their own draft. Addressed mode
  // mints via /r/{token}/drafts (create-or-return) — the server delivers prefill here and
  // ONLY here, and it skips the password gate (ruling 16: the link is the credential).
  const ensureDraft = useCallback((): Promise<string | null> => {
    if (!client || (!o.formKey && !o.recipientToken && !o.resumeToken)) return Promise.resolve(null);
    if (resumeToken.current) return Promise.resolve(resumeToken.current);
    if (o.resumeToken) return Promise.resolve(null); // resume mode continues its existing draft — never creates
    if (draftPromise.current) return draftPromise.current;
    const c = client;
    const promise = (o.recipientToken
      ? c.createRecipientDraft(o.recipientToken, { hidden: o.hidden, utm: o.utm }).then((d) => {
          resumeToken.current = d.resumeToken;
          if (d.hidden) setServerHidden(d.hidden);
          setHasDraft(true);
          draftPromise.current = null;
          o.onTestModeChange?.(d.testMode);
          applyRecipientPrefill(d.prefill);
          return d.resumeToken;
        })
      : c.createDraft(o.formKey as string, { hidden: o.hidden, utm: o.utm, preview: o.preview, pw: pwProof.current ?? undefined, version: remote?.versionNumber }).then((d) => {
          resumeToken.current = d.resumeToken;
          setHasDraft(true);
          draftPromise.current = null;
          o.onTestModeChange?.(d.testMode);
          persistToken(d.resumeToken);
          return d.resumeToken;
        })
    ).catch((e: unknown) => {
      draftPromise.current = null;
      throw e;
    });
    draftPromise.current = promise;
    return promise;
  }, [client, o.formKey, o.recipientToken, o.resumeToken, o.hidden, o.utm, o.preview, o.onTestModeChange, persistToken, applyRecipientPrefill, remote?.versionNumber]);

  const resetTokenAndRedraft = useCallback((): Promise<string | null> => {
    resumeToken.current = null;
    draftPromise.current = null;
    if (o.formKey && !o.preview) clearLocal(o.formKey);
    return ensureDraft();
  }, [o.formKey, o.preview, ensureDraft]);

  // Mid-fill session expiry (§9): stop the timers (nothing may retry while gated), drop the
  // dead session, and float the gate ABOVE the form — never unmount it, answers stay put.
  const gateSession = useCallback(() => {
    if (pending.current) { clearTimeout(pending.current); pending.current = null; }
    if (backoffTimer.current) { clearTimeout(backoffTimer.current); backoffTimer.current = null; }
    clearSession();
    if (!mounted.current) return;
    setSaveState("idle");
    setOtpOverlay(true);
  }, [clearSession, setSaveState]);

  // Wraps every network call in addressed mode (save, upload, submit): a
  // respondent_session_expired rejection stashes the thunk (continuation included), gates
  // inline, and still rethrows so the caller can stand down its own bookkeeping; the
  // re-verify handler replays the stashed thunk exactly once.
  const withSession = useCallback(<T,>(thunk: () => Promise<T>): Promise<T> => {
    if (!o.recipientToken) return thunk();
    return thunk().catch((e: unknown) => {
      if (e instanceof ApiError && e.code === "respondent_session_expired") {
        replayRef.current = thunk;
        gateSession();
      }
      throw e;
    });
  }, [o.recipientToken, gateSession]);

  const handleVerified = useCallback((session: string) => {
    rssRef.current = session; // the client already carries it (OtpGate set it on verify)
    setRssStored(session); // persisted by the sessionStorage effect
    o.onSessionChange?.(session);
    const replay = replayRef.current;
    replayRef.current = null;
    setOtpOverlay(false);
    if (replay) { void withSession(replay).catch(() => { /* non-session failures surface through the next scheduled attempt */ }); return; }
    setOtpGate(null);
    setRssTick((t) => t + 1); // initial gate: re-run getRecipient with the fresh session
  }, [o.onSessionChange, withSession]);

  // A dead recipient link mid-fill (expired between load and save, or a single-use link
  // consumed elsewhere) is final: freeze like form_closed, surface the mapped error card.
  const freezeRecipientDead = useCallback((code: string) => {
    frozen.current = true;
    if (pending.current) { clearTimeout(pending.current); pending.current = null; }
    if (backoffTimer.current) { clearTimeout(backoffTimer.current); backoffTimer.current = null; }
    if (!mounted.current) return;
    setSaveState("idle");
    setLoadError(code);
  }, [setSaveState]);

  // The version on screen is no longer the one offered (withdrawn, or a newer one published since the page loaded).
  // Never mint a draft on another version and send this version's answers there: forget the dead draft, keep the
  // answers in the local mirror for the reload, and ask for the reload.
  const freezeVersionGone = useCallback((code: "version_withdrawn" | "version_changed") => {
    resumeToken.current = null;
    draftPromise.current = null;
    if (o.formKey && !o.preview) {
      const local = readLocal(o.formKey);
      if (local) writeLocal(o.formKey, { ...local, resumeToken: "" });
    }
    freezeRecipientDead(code);
  }, [o.formKey, o.preview, freezeRecipientDead]);

  // Upload capability for the file_upload widget (null in preview — the widget goes inert).
  // createUpload -> sequential parts -> complete. Two bounded retries, both mandated by §10:
  // upload_too_early (a fast respondent on a prefilled page beats the 3s draft age check)
  // waits 1600ms between up to three create retries; a failed part retries ONCE in place. Everything
  // else propagates as ApiError for the widget to map through strings.errors.
  const uploadPendingText = strings.uploadPending;
  const uploadHandle = useMemo<UploadHandle | null>(() => {
    if (!client) return null;
    const c = client;
    return {
      // The whole pipeline rides withSession: a session expiry anywhere in it (draft mint,
      // create, part, complete) gates inline; the rejection still reaches the widget, whose
      // error row + Retry stay the natural recovery for the file itself.
      upload: (fieldId, file, onProgress) => withSession(async () => {
        const tok = await ensureDraft();
        if (!tok) throw new ApiError("http_error", 0);
        const body = { fieldId, name: file.name, type: file.type || "application/octet-stream", size: file.size };
        let created: { uploadId: string; partSize: number; expiresAt: string };
        // The draft a file's first pick mints is 0s old against a 3s guard, so one 1.6s wait
        // was never enough: keep waiting (up to three times, ~4.8s) until the guard opens.
        for (let attempt = 0; ; attempt++) {
          try { created = await c.createUpload(tok, body); break; }
          catch (e) {
            if (!(e instanceof ApiError) || e.code !== "upload_too_early" || attempt >= 2) throw e;
            await new Promise((r) => setTimeout(r, 1600));
          }
        }
        const total = file.size;
        onProgress(0, total);
        try {
          for (let i = 0; i < Math.ceil(total / created.partSize); i++) {
            const chunk = file.slice(i * created.partSize, Math.min((i + 1) * created.partSize, total));
            try {
              await c.uploadPart(created.uploadId, tok, i, chunk);
            } catch {
              await c.uploadPart(created.uploadId, tok, i, chunk); // one in-place retry, then give up
            }
            onProgress(Math.min((i + 1) * created.partSize, total), total);
          }
          return await c.completeUpload(created.uploadId, tok);
        } catch (e) {
          // Retry starts a new upload, so this one is released on the server at once (best effort): an
          // unfinished upload otherwise holds a Max files slot and the draft's quota until it expires a day later.
          await c.deleteUpload(created.uploadId, tok).catch(() => {});
          throw e;
        }
      }),
      remove: (fileId) => withSession(async () => {
        const tok = await ensureDraft();
        if (!tok) throw new ApiError("http_error", 0);
        await c.deleteUpload(fileId, tok);
      }),
      report: (fieldId, unsettled) => {
        unsettledUploads.current[fieldId] = unsettled;
        // the "hasn't finished uploading" message goes as soon as nothing is left to wait for
        if (!unsettled) setErrors((prev) => { if (prev[fieldId] !== uploadPendingText) return prev; const { [fieldId]: _x, ...rest } = prev; return rest; });
      },
    };
  }, [client, ensureDraft, withSession, uploadPendingText]);

  // "Sign on my phone" for the signature widget. Same seam as uploads: every call
  // rides the draft's upload token and withSession, so a session expiry mid-handoff
  // gates inline like any other draft call.
  const handoffHandle = useMemo<HandoffHandle | null>(() => {
    if (!client) return null;
    const c = client;
    const tok = async () => { const t = await ensureDraft(); if (!t) throw new ApiError("http_error", 0); return t; };
    return {
      mint: (fieldId) => withSession(async () => c.mintHandoff(await tok(), fieldId)),
      status: (id) => withSession(async () => c.handoffStatus(id, await tok())),
      decide: (id, decision) => withSession(async () => { await c.decideHandoff(id, await tok(), decision); }),
    };
  }, [client, ensureDraft, withSession]);

  // AI grammar help for text fields. Null unless a live client exists AND the
  // loaded form reports AI on (`remote.ai`, gated server-side by aiEnabled + a
  // configured provider) — so preview forms and AI-off forms show no button. The
  // key comes off the loaded payload, so it works for hosted and addressed forms
  // alike without threading formKey through.
  // A 404 `ai_unavailable` means AI is not set up on the server (the payload's
  // `ai` was read before Admin refused): stop offering the button rather than
  // inviting a retry that cannot succeed. A 503 stays retryable.
  const [assistGone, setAssistGone] = useState(false);
  const assistHandle = useMemo<AssistHandle | null>(() => {
    if (!client || !remote?.ai || assistGone) return null;
    const c = client;
    const key = remote.key;
    return {
      fix: (text, fieldType) => c.assist(key, { text, fieldType, pw: pwProof.current ?? undefined }).then((r) => r.text, (e: unknown) => {
        if (e instanceof ApiError && e.code === "ai_unavailable" && e.status === 404) setAssistGone(true);
        throw e;
      }),
    };
  }, [client, remote?.ai, remote?.key, assistGone]);

  const freezeAlreadySubmitted = useCallback(() => {
    frozen.current = true;
    if (pending.current) { clearTimeout(pending.current); pending.current = null; }
    if (backoffTimer.current) { clearTimeout(backoffTimer.current); backoffTimer.current = null; }
    if (o.formKey && !o.preview) clearLocal(o.formKey);
    if (!mounted.current) return;
    setSaveState("idle");
    setErrors((prev) => ({ ...prev, __form: strings.errors.already_submitted ?? strings.unavailable }));
  }, [o.formKey, o.preview, strings, setSaveState]);

  // form_closed can only come from createDraft (submit stays open for existing drafts) — it is
  // final for this respondent, so freeze exactly like already_submitted (kill timers, frozen,
  // clear the mirror) but render the closed screen instead of an error banner.
  const freezeFormClosed = useCallback(() => {
    frozen.current = true;
    if (pending.current) { clearTimeout(pending.current); pending.current = null; }
    if (backoffTimer.current) { clearTimeout(backoffTimer.current); backoffTimer.current = null; }
    if (o.formKey && !o.preview) clearLocal(o.formKey);
    if (!mounted.current) return;
    setSaveState("idle");
    setClosedNow(true);
  }, [o.formKey, o.preview, setSaveState]);

  // password_required can only come from createDraft here (an expired proof mid-fill —
  // saveDraft/submit stay ungated once a draft exists). Unlike the freezes this is
  // recoverable: kill the timers so nothing retries while gated, drop the dead proof, and
  // show the gate again. Answers state and the local mirror are deliberately KEPT — the §9
  // OTP-expiry philosophy: re-auth inline, never lose work.
  const regatePassword = useCallback(() => {
    if (pending.current) { clearTimeout(pending.current); pending.current = null; }
    if (backoffTimer.current) { clearTimeout(backoffTimer.current); backoffTimer.current = null; }
    clearPwProof();
    if (!mounted.current) return;
    setSaveState("idle");
    setPwValue("");
    setPwError(null);
    setNeedsPassword(true);
  }, [clearPwProof, setSaveState]);

  // `flush` always reads `latest.current` — never a value captured at schedule time — so a
  // retry after failure (or a re-run because newer edits arrived mid-flight) always sends
  // the current answers, never a stale snapshot. `schedule` is the only writer of the local
  // mirror; this function only ever reads `latest.current` for the PUT body.
  const flush = useCallback((): Promise<void> => {
    if (frozen.current) return Promise.resolve();
    const c = client;
    if (!c || (!o.formKey && !o.recipientToken && !o.resumeToken) || !latest.current) return Promise.resolve();
    if (inflight.current) return inflight.current as Promise<void>;
    const snapshot = latest.current;
    setSaveState("saving");
    const run: Promise<void> = (async () => {
      let triedTokenReset = false;
      try {
        for (;;) {
          try {
            // The body is FIXED before the withSession thunk so a session-expiry replay
            // re-sends the exact same PUT (§9: replays the failed request, byte for byte).
            const updatedAt = new Date().toISOString();
            const body = { answers: snapshot.answers, currentPageId: snapshot.pageId, updatedAt };
            await withSession(async () => {
              const tok = await ensureDraft();
              if (!tok) return;
              await c.saveDraft(tok, body);
              backoff.current = 2000;
              if (mounted.current) setSaveState("saved");
            });
            return;
          } catch (e) {
            if (e instanceof ApiError && e.code === "already_submitted") { freezeAlreadySubmitted(); return; }
            if (e instanceof ApiError && e.code === "form_closed") { freezeFormClosed(); return; }
            if (e instanceof ApiError && e.code === "password_required") { regatePassword(); return; }
            if (e instanceof ApiError && e.code === "respondent_session_expired") return; // withSession gated + stashed; no backoff while gated
            if (e instanceof ApiError && (e.code === "link_used" || e.code === "recipient_expired" || e.code === "recipient_withdrawn")) { freezeRecipientDead(e.code); return; }
            // Resume mode can never re-mint (no formKey, and the token IS the draft): a dead
            // token is final — freeze with the mapped card instead of looping on a null draft.
            if (o.resumeToken && e instanceof ApiError && (e.code === "draft_not_found" || e.code === "version_withdrawn")) { freezeRecipientDead(e.code); return; }
            if (e instanceof ApiError && (e.code === "version_withdrawn" || e.code === "version_changed")) { freezeVersionGone(e.code); return; }
            if (!triedTokenReset && e instanceof ApiError && e.code === "draft_not_found") {
              triedTokenReset = true;
              // The re-mint itself can fail (rate-limited, network down, ...) — that must
              // NOT escape this catch (it would reject `run` unhandled and leave saveState
              // stuck on "saving" forever). Swallow it here and fall through to the normal
              // backoff path below, using the ORIGINAL error for the saveState verdict.
              let redrafted = false;
              try { await resetTokenAndRedraft(); redrafted = true; } catch { redrafted = false; }
              if (frozen.current || !mounted.current) return;
              if (redrafted) continue; // retry once with the freshly minted draft, same (still-latest) snapshot
            }
            if (mounted.current) {
              setSaveState(e instanceof ApiError ? "error" : "offline");
              if (backoffTimer.current) clearTimeout(backoffTimer.current);
              backoffTimer.current = setTimeout(() => { backoffTimer.current = null; void flush(); }, backoff.current);
              backoff.current = Math.min(backoff.current * 2, 30000);
            }
            return;
          }
        }
      } finally {
        inflight.current = null;
      }
    })().then(() => {
      // a successful (or abandoned) PUT that covered an older snapshot than what's now
      // latest triggers exactly one more flush, picking up whatever changed meanwhile.
      if (mounted.current && !frozen.current && latest.current && latest.current !== snapshot) void flush();
    });
    inflight.current = run;
    return run;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, o.formKey, o.recipientToken, o.resumeToken, ensureDraft, withSession, setSaveState, freezeAlreadySubmitted, freezeFormClosed, regatePassword, freezeRecipientDead, freezeVersionGone, resetTokenAndRedraft]);

  const schedule = useCallback((next: Answers, pageId: string) => {
    if (frozen.current) return;
    latest.current = { answers: next, pageId };
    if (!isRecipient && mode !== "preview" && o.formKey && !o.preview) {
      writeLocal(o.formKey, { resumeToken: resumeToken.current ?? "", answers: next, currentPageId: pageId, updatedAt: new Date().toISOString() });
    }
    if (!client) return;
    if (backoffTimer.current) { clearTimeout(backoffTimer.current); backoffTimer.current = null; }
    if (pending.current) clearTimeout(pending.current);
    pending.current = setTimeout(() => { pending.current = null; void flush(); }, 800);
  }, [client, o.formKey, o.preview, flush, mode, isRecipient]);

  useEffect(() => {
    const onVisibility = () => { if (document.visibilityState === "hidden") void flush(); };
    const onPageHide = () => { void flush(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => { document.removeEventListener("visibilitychange", onVisibility); window.removeEventListener("pagehide", onPageHide); };
  }, [flush]);

  const setAnswer = (fieldId: string, value: unknown) => {
    const v = value as AnswerValue; // §6 signature takes unknown; the widgets always hand AnswerValue
    urlSeeded.current.delete(fieldId); // a typed answer is the user's — recipient prefill may no longer overwrite it
    const next = { ...answersRef.current, [fieldId]: v }; setAnswers(next);
    setErrors((prev) => { if (!(fieldId in prev)) return prev; const { [fieldId]: _x, ...rest } = prev; return rest; });
    if (def) schedule(next, def.pages[pageIndexRef.current].id);
  };

  const submitPassword = async () => {
    if (!client || !o.formKey || pwBusy) return;
    // An empty gate is answered here, without a round trip (or a rate-limit slot) spent on it.
    if (!pwValue) { setPwError(strings.errors.password_required); document.getElementById("pf-password")?.focus(); return; }
    setPwBusy(true); setPwError(null);
    try {
      const r = await client.password(o.formKey, pwValue);
      pwProof.current = r.pw;
      try { sessionStorage.setItem(`pampas:pw:${o.formKey}`, r.pw); } catch { /* partitioned storage — the proof still lives in memory for this mount */ }
      if (!mounted.current) return;
      setPwValue("");
      setPwTick((t) => t + 1); // re-run getForm with the fresh proof; answers state stays untouched
    } catch (e) {
      if (!mounted.current) return;
      setPwError(e instanceof ApiError ? strings.errors[e.code] ?? strings.unavailable : strings.unavailable);
      queueMicrotask(() => document.getElementById("pf-password")?.focus()); // keep the field focused for a retry
    } finally {
      if (mounted.current) setPwBusy(false);
    }
  };

  // §13 resume-by-email: the whole send rides withSession so an OTP-recipient's expired
  // session gates inline and the replayed thunk re-sends (success copy included).
  const sendResumeLink = async () => {
    if (!client || resumeBusy) return;
    // The field's own check first (the email field's rule, validateField), so a typo is named under the field
    // and the server's email_invalid stays the backstop.
    const typed = resumeEmail.trim();
    const bad = !typed ? "required_missing" : validateField({ type: "email", validation: {} } as unknown as Field, typed) && "email_invalid";
    if (bad) { setResumeError(strings.errors[bad]); document.getElementById("pf-resume-email")?.focus(); return; }
    const c = client;
    setResumeBusy(true); setResumeError(null);
    try {
      await withSession(async () => {
        const tok = await ensureDraft();
        if (!tok) throw new ApiError("http_error", 0);
        await c.requestResumeLink(tok, resumeEmail);
        if (mounted.current) setResumeSentOk(true);
      });
    } catch (e) {
      if (!mounted.current) return;
      if (e instanceof ApiError && e.code === "respondent_session_expired") return; // gated + stashed — the overlay owns the surface
      // No mail service on the server: nothing was emailed, so show the link itself instead of "check your inbox".
      const linkUrl = e instanceof ApiError && e.code === "mail_off" ? (e.body as { resumeUrl?: unknown } | undefined)?.resumeUrl : undefined;
      if (typeof linkUrl === "string") { setResumeLinkUrl(linkUrl); return; }
      setResumeError(e instanceof ApiError ? strings.errors[e.code] ?? strings.unavailable : strings.unavailable);
    } finally {
      if (mounted.current) setResumeBusy(false);
    }
  };

  // ——— Derived render STATE (never presentation): the current page, the visible fields with
  // piping resolved, and the focus-layout history stack. Null/empty until a definition and
  // evaluation exist — `<Form>` gates rendering on that, exactly as before the extraction.
  const page = def && evalResult ? def.pages[pageIndex] ?? null : null;
  const fieldsOnPage = def && evalResult && page ? def.fields.filter((f) => f.pageId === page.id && evalResult.visible.has(f.id)) : [];
  const fieldsByKey = new Map(def ? def.fields.map((f) => [f.key, f] as const) : []);
  const scope = { answers, fieldsByKey, variables: evalResult?.variables ?? {}, hidden };
  // Classic only needs the current page. Focus keeps all visible/visited pages available for
  // its history stack, but a classic keystroke must not re-pipe the whole definition.
  const fieldsToPipe = def ? (def.layout === "focus" ? def.fields : fieldsOnPage) : [];
  const shownFields: Field[] = fieldsToPipe.map((f) => ({
    ...f,
    label: resolvePiping(f.label, scope),
    hint: f.hint ? resolvePiping(f.hint, scope) : undefined,
    options: f.options?.map((op) => ({ ...op, label: resolvePiping(op.label, scope) })),
    scale: f.scale && { ...f.scale, minLabel: f.scale.minLabel && resolvePiping(f.scale.minLabel, scope), maxLabel: f.scale.maxLabel && resolvePiping(f.scale.maxLabel, scope) },
  }));
  const shownFieldsById = new Map(shownFields.map((field) => [field.id, field]));
  const focusHistory = (() => {
    if (!def || !evalResult || !page) return focusVisited;
    const activeId = [...focusVisited].reverse().find((id) => evalResult.visible.has(id));
    const active = activeId ? def.fields.find((field) => field.id === activeId) : undefined;
    if (active?.pageId === page.id) return focusVisited;
    const first = fieldsOnPage[0];
    return first ? [...focusVisited.filter((id) => id !== first.id), first.id] : focusVisited;
  })();
  const focusVisibleHistory = evalResult ? focusHistory.filter((id, index) => evalResult.visible.has(id) && focusHistory.indexOf(id) === index) : [];
  const focusActiveId = focusVisibleHistory.at(-1) ?? null;

  // Returns the answers to carry on with (null = blocked). A REQUIRED ranking the respondent saw
  // and left in its shown order is answered with that order HERE, at Next / Submit, never on
  // render, so a visitor who only looks starts no draft and skews no "started" count. An
  // optional ranking nobody touched stays unanswered: its default order is no one's opinion.
  const validateFields = (candidates: Field[]): Answers | null => {
    if (!evalResult || o.authoring) return answersRef.current;
    const latestAnswers = answersRef.current;
    let current = latestAnswers;
    for (const f of candidates) {
      if (f.type === "ranking" && f.options?.length && evalResult.required.has(f.id) && isEmpty(current[f.id])) current = { ...current, [f.id]: f.options.map((op) => op.id) };
    }
    if (current !== latestAnswers) { setAnswers(current); if (def) schedule(current, def.pages[pageIndex].id); }
    const errs: Record<string, string> = {};
    for (const f of candidates) {
      if (unsettledUploads.current[f.id]) { errs[f.id] = strings.uploadPending; continue; }
      if (evalResult.required.has(f.id) && isEmpty(current[f.id])) { errs[f.id] = errorMessage(f, "required_missing", strings, locale); continue; }
      const code = validateField(f, current[f.id]); if (code) errs[f.id] = errorMessage(f, code, strings, locale);
    }
    setErrors(errs);
    const first = candidates.find((f) => errs[f.id]);
    if (first) { queueMicrotask(() => document.getElementById(`pf-${first.id}`)?.focus()); return null; }
    return current;
  };
  const validatePage = (): Answers | null => validateFields(fieldsOnPage);

  const goTo = (i: number, current: Answers = answers) => { if (!def) return; setPageIndex(i); o.onPageChange?.(def.pages[i].id, i); schedule(current, def.pages[i].id); };
  const onNext = () => { if (!def || !evalResult) return; const current = validatePage(); if (!current) return; const nextId = evalResult.nextPageId; const i = nextId ? def.pages.findIndex((x) => x.id === nextId) : pageIndex + 1; goTo(Math.min(Math.max(i, 0), def.pages.length - 1), current); };
  const onBack = () => { if (!def || !evalResult) return; const at = evalResult.path.indexOf(def.pages[pageIndex].id); const i = at > 0 ? def.pages.findIndex((x) => x.id === evalResult.path[at - 1]) : pageIndex - 1; goTo(Math.max(i, 0)); };

  const nextFocusField = (fieldId: string | null): Field | null => {
    if (!fieldId || !def || !evalResult) return null;
    const active = def.fields.find((field) => field.id === fieldId);
    if (!active) return null;
    const currentFields = def.fields.filter((field) => field.pageId === active.pageId && evalResult.visible.has(field.id));
    const position = currentFields.findIndex((field) => field.id === fieldId);
    if (position >= 0 && position + 1 < currentFields.length) return currentFields[position + 1];

    const seenPages = new Set([active.pageId]);
    let nextPageId = evalResult.nextPageId;
    while (nextPageId && !seenPages.has(nextPageId)) {
      seenPages.add(nextPageId);
      const pageEval = evaluate(def, answers, { ...ctx, currentPageId: nextPageId });
      const first = def.fields.find((field) => field.pageId === nextPageId && pageEval.visible.has(field.id));
      if (first) return first;
      nextPageId = pageEval.nextPageId;
    }
    return null;
  };
  const nextFocus = nextFocusField(focusActiveId);
  const focusIsLast = focusActiveId !== null && nextFocus === null;
  const activateFocus = (fieldId: string) => {
    if (!def) return;
    const position = focusVisibleHistory.indexOf(fieldId);
    if (position < 0) return;
    const field = def.fields.find((candidate) => candidate.id === fieldId);
    if (!field) return;
    setFocusVisited(focusVisibleHistory.slice(0, position + 1));
    const targetPage = def.pages.findIndex((candidate) => candidate.id === field.pageId);
    if (targetPage >= 0 && targetPage !== pageIndex) goTo(targetPage);
  };
  const onFocusBack = () => {
    const previous = focusVisibleHistory.at(-2);
    if (previous) activateFocus(previous);
  };
  const onFocusNext = () => {
    if (!def || !focusActiveId) return;
    const active = def.fields.find((field) => field.id === focusActiveId);
    const current = active ? validateFields([active]) : null;
    if (!active || !current) return;
    const next = nextFocusField(focusActiveId);
    if (!next) return;
    setFocusVisited((previous) => [...previous.filter((id) => id !== next.id), next.id]);
    const targetPage = def.pages.findIndex((candidate) => candidate.id === next.pageId);
    if (targetPage >= 0 && targetPage !== pageIndex) goTo(targetPage, current);
  };

  // Mints/reuses the draft AND submits inside ONE try/catch — a createDraft failure (e.g. a
  // 429 from ensureDraft) is just as much a submit failure as client.submit() rejecting, and
  // must be caught here rather than escaping to become an unhandled rejection with no visible
  // error. On a dead token (draft_not_found) mints a fresh draft and retries exactly once; a
  // version that is gone (version_withdrawn/version_changed) freezes and asks for a reload; on already_submitted, freezes autosave and surfaces the message instead of
  // retrying. Unmapped ApiError codes never leak their raw snake_case into the UI — they fall
  // back to strings.unavailable.
  const doSubmit = async (visibleAnswers: Answers, retried = false): Promise<void> => {
    if (!client) return;
    const c = client;
    const sentCaptcha = captchaToken !== null;
    try {
      // Mint + submit + success continuation ride ONE withSession thunk: a session expiry
      // gates inline and the re-verify replay re-runs the whole thing — including setDone —
      // so the thank-you still lands after the replayed submit.
      await withSession(async () => {
        const tok = await ensureDraft();
        if (!tok) { if (mounted.current) { setErrors({ __form: strings.unavailable }); o.onUnavailable?.(); } return; }
        const res = await c.submit(tok, { answers: visibleAnswers, hp, captchaToken: captchaToken ?? undefined });
        if (o.formKey && !o.preview) clearLocal(o.formKey);
        if (pending.current) { clearTimeout(pending.current); pending.current = null; }
        if (backoffTimer.current) { clearTimeout(backoffTimer.current); backoffTimer.current = null; }
        if (!mounted.current) return;
        setDone(res); o.onSubmitted?.({ ...res, answers: visibleAnswers });
      });
    } catch (e) {
      if (sentCaptcha && mounted.current) spendCaptchaToken();
      if (e instanceof ApiError) {
        if (e.code === "already_submitted") { freezeAlreadySubmitted(); o.onError?.(e.code); return; }
        if (e.code === "form_closed") { freezeFormClosed(); o.onError?.(e.code); return; }
        if (e.code === "password_required") { regatePassword(); o.onError?.(e.code); return; }
        if (e.code === "respondent_session_expired") return; // withSession gated + stashed — the overlay owns the surface
        if (e.code === "link_used" || e.code === "recipient_expired" || e.code === "recipient_withdrawn") { freezeRecipientDead(e.code); o.onError?.(e.code); return; }
        if (e.code === "captcha_required") {
          // The server wants proof-of-human before this submit lands: mount the widget (last
          // page — we're already there) and surface the ask; the solved token rides the retry.
          if (!mounted.current) return;
          setCaptchaNeeded(true);
          setErrors({ __form: strings.errors.captcha_required ?? strings.unavailable });
          o.onError?.(e.code);
          return;
        }
        if (e.code === "version_withdrawn" || e.code === "version_changed") { freezeVersionGone(e.code); o.onError?.(e.code); return; }
        if (!retried && e.code === "draft_not_found") {
          let newTok: string | null = null;
          try { newTok = await resetTokenAndRedraft(); } catch { newTok = null; }
          if (newTok && mounted.current && !frozen.current) { await doSubmit(visibleAnswers, true); return; }
        }
        if (!mounted.current) return;
        setErrors({ __form: strings.errors[e.code] ?? strings.unavailable }); o.onError?.(e.code);
      } else {
        if (!mounted.current) return;
        setErrors({ __form: strings.unavailable }); o.onUnavailable?.();
      }
    }
  };

  const onSubmit = async () => {
    if (!def || !evalResult || !page) return;
    if (submitting.current) return;
    const current = validatePage();
    if (!current) return;
    // Validate and submit over VISIBLE answers only: a field a logic rule has hidden again
    // (e.g. the user answered it, then flipped the branch back) never blocks submission and
    // never travels to the server — its answer stays in local state in case the branch flips
    // back. If a still-required field on ANOTHER page is missing, surface that on this page
    // and navigate there instead of failing silently.
    const lastCtx = { ...ctx, currentPageId: def.pages[def.pages.length - 1].id };
    const r = evaluate(def, current, lastCtx);
    const visibleAnswers: Answers = {};
    for (const key of Object.keys(current)) if (r.visible.has(key)) visibleAnswers[key] = current[key];
    const issues = o.authoring ? [] : validateAnswers(def, visibleAnswers, r);
    if (issues.length) {
      const first = issues[0];
      const badField = def.fields.find((f) => f.id === first.fieldId);
      if (badField && badField.pageId !== page.id) {
        const msg = errorMessage(badField, first.code, strings, locale);
        const pageIdx = def.pages.findIndex((pg) => pg.id === badField.pageId);
        setErrors({ __form: msg });
        if (pageIdx >= 0) {
          setPageIndex(pageIdx);
          if (def.layout === "focus") setFocusVisited((previous) => [...previous.filter((id) => id !== badField.id), badField.id]);
          o.onPageChange?.(badField.pageId, pageIdx);
          const fid = badField.id;
          queueMicrotask(() => document.getElementById(`pf-${fid}`)?.focus());
        }
      } else {
        setErrors(Object.fromEntries(issues.map((i) => {
          const f2 = def.fields.find((x) => x.id === i.fieldId);
          return [i.fieldId, f2 ? errorMessage(f2, i.code, strings, locale) : strings.errors[i.code] ?? strings.unavailable];
        })));
      }
      return;
    }
    submitting.current = true; setBusy(true);
    try {
      if (!client) {
        const ty = def.screens.thankYou;
        const synthetic: SubmitResult = { responseId: "preview", rightsToken: "preview", thankYou: { title: ty.title && resolvePiping(ty.title, scope), message: ty.message && resolvePiping(ty.message, scope), redirectUrl: ty.redirectUrl } };
        if (mounted.current) { setDone(synthetic); o.onSubmitted?.({ ...synthetic, answers: visibleAnswers }); }
        return;
      }
      await doSubmit(visibleAnswers);
    } finally {
      submitting.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  // §6 status: one value, derived in exactly the order `<Form>`'s gates always rendered.
  const status: UseFormReturn["status"] =
    needsPassword ? "password"
    : otpGate !== null && client !== null && isRecipient ? "otp"
    : loadError !== null ? "unavailable"
    : resumeSubmitted ? "done"
    : !def || !evalResult || !page ? "loading"
    : remote?.closed || closedNow ? "closed"
    : done ? "done"
    : "ready";

  // §6 session: only recipient (addressed) mode carries one — gate up = unverified with the
  // masked email; a held respondent session = verified. Link-auth recipients have none.
  const session: UseFormReturn["session"] = !o.recipientToken ? null
    : otpGate !== null ? { verified: false, maskedEmail: otpGate }
    : otpOverlay ? { verified: false, maskedEmail: otpMasked || undefined }
    : rssStored ? { verified: true, maskedEmail: otpMasked || undefined }
    : null;

  return {
    // §6 contract — frozen names:
    pages: def?.pages ?? [],
    currentPage: pageIndex,
    goTo,
    answers,
    setAnswer,
    visible: evalResult?.visible ?? new Set<string>(),
    required: evalResult?.required ?? new Set<string>(),
    errors,
    saveState,
    submit: onSubmit,
    status,
    session,
    // documented extras:
    definition: def,
    focus: {
      page, fieldsOnPage, shownFields, shownFieldsById, scope,
      history: focusHistory, isLast: focusIsLast,
      activate: activateFocus, back: onFocusBack, next: onFocusNext,
      pageRef, formRef,
      welcomeStarted: welcomeRestoredOrStarted,
      startWelcome: () => { welcomeFocusPending.current = true; setWelcomeRestoredOrStarted(true); },
    },
    uploads: uploadHandle,
    handoffs: handoffHandle,
    assist: assistHandle,
    password: needsPassword ? {
      value: pwValue,
      setValue: (v: string) => { setPwValue(v); if (pwError) setPwError(null); },
      error: pwError, busy: pwBusy, submit: submitPassword,
    } : null,
    resume: client ? {
      hasDraft, alreadySubmitted: resumeSubmitted,
      open: resumeOpen, setOpen: setResumeOpen,
      email: resumeEmail,
      setEmail: (v: string) => { setResumeEmail(v); if (resumeError) setResumeError(null); },
      busy: resumeBusy, sentOk: resumeSentOk, error: resumeError, linkUrl: resumeLinkUrl, send: sendResumeLink,
    } : null,
    otp: client && o.recipientToken ? {
      gate: otpGate !== null, overlay: otpOverlay,
      maskedEmail: otpGate ?? otpMasked, verified: handleVerified,
    } : null,
    // chrome extras:
    client, mode, strings, locale, remote,
    error: loadError, busy, done, closedNow,
    hp, setHp,
    captcha: { needed: captchaNeeded, setToken: setCaptchaTokenOrNull, epoch: captchaEpoch },
    next: onNext,
    back: onBack,
  };
}
