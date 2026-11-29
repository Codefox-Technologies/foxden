"use client";
import React, { Suspense, useMemo, type ReactNode } from "react";
import { formatString, resolvePiping, resolveTheme, type Answers, type Disclosure, type FormDefinition, type Strings, type SubmitResult, type Theme } from "@codefoxai/pampas-core";
import { AssistContext, HandoffContext, PreviewFieldClickContext, StringsContext, UploadContext } from "./context";
import { DEFAULT_COMPONENTS, FieldShell } from "./fields";
import type { FieldComponents } from "./fields/types";
import { GateMark, OtpGate } from "./OtpGate";
import { PageNav } from "./PageNav";
import { themeVars } from "./theme";
import { useForm, type SaveState, type UseFormOptions } from "./useForm";

const FocusLayout = React.lazy(() => import("./FocusLayout"));

export type { SaveState };
export interface FormProps {
  baseUrl?: string; formKey?: string; definition?: FormDefinition; mode?: "live" | "preview" | "offline-first";
  // Live-addressed mode (§9 tiers 3/4): a recipient token INSTEAD of formKey/definition —
  // mutually exclusive; the payload (and the no-oracle rule) come from the token resolve.
  recipientToken?: string;
  // Resume mode (§13): continue an EXISTING draft by its resume token — mount reads the
  // draft (definition + answers + page) and every later save/submit rides the same token;
  // nothing is ever created. May carry recipientToken ALONGSIDE: the draft read's 401
  // holds no recipient token, so the shell's copy is what powers the OTP gate.
  resumeToken?: string;
  initialAnswers?: Answers; // seeds answer state once, on mount — any mode (the edit surface's consumer)
  onSessionChange?(token: string | null): void;
  initialPageId?: string; onFieldClick?(fieldId: string): void;
  hidden?: Record<string, string>; utm?: Record<string, string>; prefill?: Record<string, string>; preview?: string; strings?: Partial<Strings>; components?: Partial<FieldComponents>;
  theme?: Partial<Theme>; previewScreen?: "welcome" | "thankYou";
  // The builder canvas sets this: navigation and the synthetic submit stop being gated on
  // answers, so an author can page through the form they are editing without filling it in.
  authoring?: boolean;
  disclosure?: Disclosure;
  colorScheme?: "light" | "dark" | "system";
  onReady?(): void; onPageChange?(pageId: string, index: number): void; onSaveStateChange?(s: SaveState): void;
  onSubmitted?(r: SubmitResult & { answers: Answers }): void; onTestModeChange?(testMode: boolean): void; onError?(code: string): void; onUnavailable?(): void;
  renderLoading?(): ReactNode; renderError?(code: string): ReactNode;
  // Captcha seam: the PACKAGE never loads a third-party script — the host renders the widget
  // (and owns the script tag) through this render prop; the token flows back via onToken.
  renderCaptcha?(ctx: { provider: "turnstile" | "hcaptcha"; siteKey: string; onToken(token: string): void }): ReactNode;
}

function colorSchemeForTheme(explicit: FormProps["colorScheme"], background: string | undefined): NonNullable<FormProps["colorScheme"]> {
  if (explicit) return explicit;
  if (!background || !/^#[0-9A-Fa-f]{6}$/.test(background)) return "system";
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(background.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5 ? "dark" : "light";
}

const PREVIEW_DISCLOSURE: Disclosure = {
  text: "Privacy disclosure will appear here on the published form.",
};

function DisclosureFooter({ disclosure }: { disclosure: Disclosure | undefined }) {
  if (!disclosure) return null;
  return (
    <footer className="pf-disclosure">
      <span>{disclosure.text}</span>
      {disclosure.privacyUrl ? <>{" "}<a href={disclosure.privacyUrl} target="_blank" rel="noreferrer">Privacy policy</a></> : null}
    </footer>
  );
}

// The controller options are exactly the non-presentation props — `components`/`theme`/
// `render*`/`previewScreen`/`disclosure`/`colorScheme`/`onFieldClick` stay `<Form>`-only.
function propsToOptions(p: FormProps): UseFormOptions {
  return {
    formKey: p.formKey, recipientToken: p.recipientToken, resumeToken: p.resumeToken,
    definition: p.definition, baseUrl: p.baseUrl, mode: p.mode,
    hidden: p.hidden, utm: p.utm, strings: p.strings, initialAnswers: p.initialAnswers,
    prefill: p.prefill, preview: p.preview, initialPageId: p.initialPageId, authoring: p.authoring,
    onReady: p.onReady, onPageChange: p.onPageChange, onSaveStateChange: p.onSaveStateChange,
    onSubmitted: p.onSubmitted, onError: p.onError, onUnavailable: p.onUnavailable,
    onSessionChange: p.onSessionChange, onTestModeChange: p.onTestModeChange,
  };
}

export function Form(p: FormProps) {
  const f = useForm(propsToOptions(p));
  const { mode, client, remote, error: loadError, definition: def, locale, strings,
    answers, currentPage: pageIndex, errors, hp, setHp, busy, done, closedNow,
    visible, required, saveState, captcha,
    password, resume, otp, focus, uploads, assist, handoffs,
    setAnswer, next: onNext, back: onBack, submit: onSubmit,
  } = f;
  const { page } = focus;
  const resolvedTheme = useMemo(() => def ? resolveTheme(def.theme, p.theme) : null, [def, p.theme]);
  const colorScheme = colorSchemeForTheme(p.colorScheme, resolvedTheme?.background);

  if (password) return (
    <div className="pf-form pf-form--password" data-color-scheme={colorScheme}>
      <form noValidate onSubmit={(e) => { e.preventDefault(); void password.submit(); }}>
        <GateMark kind="lock" />
        <h1>{strings.passwordTitle}</h1>
        <div className={`pf-field${password.error ? " pf-field--error" : ""}`}>
          <label className="pf-label" htmlFor="pf-password">{strings.passwordLabel}</label>
          <input id="pf-password" className="pf-input" type="password" autoComplete="current-password" value={password.value} onChange={(e) => password.setValue(e.target.value)}
            aria-invalid={password.error ? true : undefined} aria-describedby={password.error ? "pf-password-error" : undefined} />
          {password.error && <p id="pf-password-error" className="pf-error" role="alert">{password.error}</p>}
        </div>
        <button type="submit" className="pf-button" disabled={password.busy}>{strings.passwordSubmit}</button>
      </form>
    </div>
  );
  // The pre-verify OTP gate (§9): a full ready surface, leaking NOTHING of the form — no
  // definition exists client-side yet. Never the password gate: a recipient link bypasses
  // it entirely (ruling 16), whatever passwordProtected says in the payload.
  if (otp?.gate && client && p.recipientToken) return (
    <div className="pf-form pf-form--otp" data-color-scheme={colorScheme}>
      <OtpGate client={client} recipientToken={p.recipientToken} maskedEmail={otp.maskedEmail} strings={strings} onVerified={otp.verified} />
    </div>
  );
  if (loadError) return <div className="pf-form pf-form--error" data-color-scheme={colorScheme}>{p.renderError?.(loadError) ?? <p>{strings.errors[loadError] ?? strings.unavailable}</p>}</div>;
  // §13: the resume link points at a draft that was already submitted — a quiet final card, no form.
  if (resume?.alreadySubmitted) return <div className="pf-form pf-form--closed pf-resume-already" data-color-scheme={colorScheme}><p>{strings.resumeAlready}</p></div>;
  if (!def || !page) return <div className="pf-form pf-form--loading" data-color-scheme={colorScheme}>{p.renderLoading?.() ?? null}</div>;
  const disclosure = mode === "preview" ? PREVIEW_DISCLOSURE : p.disclosure ?? remote?.disclosure;
  if (remote?.closed) return <div className="pf-form pf-form--closed" data-color-scheme={colorScheme} lang={locale} style={resolvedTheme ? themeVars(resolvedTheme) : undefined}><p>{remote.closedMessage ?? strings.closed}</p><DisclosureFooter disclosure={disclosure} /></div>;
  if (closedNow) return <div className="pf-form pf-form--closed" data-color-scheme={colorScheme} lang={locale} style={resolvedTheme ? themeVars(resolvedTheme) : undefined}><p>{remote?.closedMessage ?? strings.errors.form_closed}</p><DisclosureFooter disclosure={disclosure} /></div>;

  const components = { ...DEFAULT_COMPONENTS, ...p.components } as FieldComponents;
  const forceWelcome = mode === "preview" && p.previewScreen === "welcome";
  const forceThankYou = mode === "preview" && p.previewScreen === "thankYou";
  const showWelcome = forceWelcome || (!forceThankYou && mode !== "preview" && !!def.screens.welcome && !focus.welcomeStarted);
  const outlineButtons = (resolvedTheme?.buttonStyle ?? "solid") === "outline";
  const shownDone = done ?? (forceThankYou ? {
    responseId: "preview",
    rightsToken: "preview",
    thankYou: {
      title: def.screens.thankYou.title && resolvePiping(def.screens.thankYou.title, focus.scope),
      message: def.screens.thankYou.message && resolvePiping(def.screens.thankYou.message, focus.scope),
      redirectUrl: def.screens.thankYou.redirectUrl,
    },
  } satisfies SubmitResult : null);

  return (
    <StringsContext.Provider value={strings}>
      <UploadContext.Provider value={uploads}>
      <HandoffContext.Provider value={handoffs}>
      <AssistContext.Provider value={assist}>
      <PreviewFieldClickContext.Provider value={mode === "preview" ? p.onFieldClick ?? null : null}>
        <>
        <form ref={focus.formRef} className={`pf-form pf-form--${def.layout} pf-form--density-${resolvedTheme?.density ?? "regular"}${resolvedTheme?.coverStyle === "full" ? " pf-form--cover-full" : ""}`} style={resolvedTheme ? themeVars(resolvedTheme) : undefined} data-color-scheme={colorScheme} lang={locale} noValidate onSubmit={(e) => {
        e.preventDefault();
        if (def.layout === "focus") {
          if (!focus.isLast) { focus.next(); return; }
          void onSubmit();
          return;
        }
        // Implicit submission (e.g. Enter in a single-text-input page) fires this handler
        // directly — there's no type="submit" button on a non-last page (see PageNav) to
        // route it through onNext. On any page but the last, treat it as "advance" (with
        // this page's validation) instead of running the full submit routine early.
        if (pageIndex < def.pages.length - 1) { onNext(); return; }
        void onSubmit();
      }}>
        {shownDone ? (
          <div className="pf-thankyou" role="status">
            <svg className="pf-thankyou-mark" viewBox="0 0 48 48" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="24" cy="24" r="22" strokeWidth="1.5" />
              <path d="M15 24.5l6.5 6.5L33 18.5" />
            </svg>
            <h2>{shownDone.thankYou.title ?? strings.thankYou}</h2>
            {shownDone.thankYou.message && <p>{shownDone.thankYou.message.split(/(https?:\/\/[^\s<>"]+)/).map((part, i) => i % 2 ? <a key={i} href={part} target="_blank" rel="noreferrer">{part}</a> : part)}</p>}
            {forceThankYou && def.screens.thankYou.coverImage && <img className="pf-cover" src={def.screens.thankYou.coverImage} alt="" />}
            {/* §10: the token link + keep-private line — only when the server minted one
                (preview's synthetic result has no rightsUrl, so preview shows nothing) */}
            {shownDone.rightsUrl && <>
              <p className="pf-rights"><a href={shownDone.rightsUrl} target="_blank" rel="noreferrer">{strings.rightsLinkLabel}</a></p>
              <p className="pf-rights-note">{strings.rightsKeepPrivate}</p>
            </>}
          </div>
        ) : showWelcome && def.screens.welcome ? (
          <div className="pf-welcome">
            {resolvedTheme?.logo && <img className="pf-logo" src={resolvedTheme.logo} alt="" />}
            {def.screens.welcome.title && <h1>{def.screens.welcome.title}</h1>}
            {def.screens.welcome.message && <p>{def.screens.welcome.message}</p>}
            {def.screens.welcome.coverImage && <img className="pf-cover" src={def.screens.welcome.coverImage} alt="" />}
            <button type="button" className={`pf-button${outlineButtons ? " pf-button--outline" : ""}`} onClick={() => {
              if (forceWelcome) return;
              focus.startWelcome();
            }}>{strings.start}</button>
          </div>
        ) : (
          <>
            {/* Honeypot (spec §9 a): name comes from the server, form="pf-none" detaches it from
                any host <form>, offscreen-absolute via .pf-hp (never display:none — cruder bots
                skip those). Only rendered once `remote` is known — SSR and preview render none. */}
            {remote?.honeypot && <input type="text" name={remote.honeypot} value={hp} onChange={(e) => setHp(e.target.value)} form="pf-none" tabIndex={-1} autoComplete="off" aria-hidden="true" className="pf-hp" />}
            {def.layout === "focus" ? (
              <Suspense fallback={<div className="pf-form--loading">{p.renderLoading?.() ?? null}</div>}>
                <FocusLayout
                  definition={def}
                  fields={focus.shownFields}
                  visible={visible}
                  visited={focus.history}
                  answers={answers}
                  setAnswer={setAnswer}
                  errors={errors}
                  required={required}
                  components={components}
                  locale={locale}
                  strings={strings}
                  theme={resolvedTheme!}
                  busy={busy}
                  isLast={focus.isLast}
                  beforeNav={<>
                    {/* Captcha (spec §9): the host renders the widget via the render prop — the
                        package never loads the script. Last page only: the token is minted next to Submit. */}
                    {captcha.needed && remote?.captcha && p.renderCaptcha && pageIndex === def.pages.length - 1 && (
                      <div className="pf-captcha" key={captcha.epoch}>{p.renderCaptcha({ provider: remote.captcha.provider, siteKey: remote.captcha.siteKey, onToken: captcha.setToken })}</div>
                    )}
                    {errors.__form && <p className="pf-error pf-error--form" role="alert">{errors.__form}</p>}
                  </>}
                  onActivate={focus.activate}
                  onBack={focus.back}
                  onNext={focus.next}
                  onSubmit={() => void onSubmit()}
                />
              </Suspense>
            ) : (
              <>
                {/* every classic page opens with identity and place: the brand mark
                    persists, and the eyebrow says where in the form you are */}
                {resolvedTheme?.logo && <img className="pf-logo" src={resolvedTheme.logo} alt="" />}
                {/* aria-hidden: the nav's progressbar already announces position — the
                    eyebrow is its visual, top-of-page echo */}
                {def.pages.length > 1 && (
                  <p className="pf-page-eyebrow" aria-hidden="true">{formatString(strings.progress, { page: pageIndex + 1, total: def.pages.length })}</p>
                )}
                {page.title && <h1 className="pf-page-title">{page.title}</h1>}
                {page.coverImage && <img className="pf-cover" src={page.coverImage} alt="" />}
                <div key={page.id} className="pf-page" data-page={page.id} tabIndex={-1} ref={focus.pageRef} onKeyDown={(e) => {
                  // Enter in a one-line answer moves on (Next, or Submit on the last page). The
                  // browser only does this itself when a page has a single text input and a
                  // submit button, so a classic page of several questions never advanced.
                  const t = e.target as HTMLInputElement;
                  if (e.key !== "Enter" || e.defaultPrevented || e.nativeEvent.isComposing || t.tagName !== "INPUT") return;
                  if (["button", "checkbox", "radio", "file", "submit", "reset", "image", "range", "color"].includes(t.type)) return;
                  e.preventDefault();
                  focus.formRef.current?.requestSubmit();
                }}>
                  {focus.fieldsOnPage.map((field) => { const shown = focus.shownFieldsById.get(field.id) ?? field; const C = components[shown.type]; const id = `pf-${shown.id}`;
                    return <FieldShell key={shown.id} field={shown} required={required.has(shown.id)} error={errors[shown.id]} id={id}><C field={shown} value={answers[shown.id]} onChange={(v) => setAnswer(shown.id, v)} error={errors[shown.id]} required={required.has(shown.id)} strings={strings} id={id} locale={locale} /></FieldShell>; })}
                </div>
                {captcha.needed && remote?.captcha && p.renderCaptcha && pageIndex === def.pages.length - 1 && (
                  <div className="pf-captcha" key={captcha.epoch}>{p.renderCaptcha({ provider: remote.captcha.provider, siteKey: remote.captcha.siteKey, onToken: captcha.setToken })}</div>
                )}
                {errors.__form && <p className="pf-error pf-error--form" role="alert">{errors.__form}</p>}
                <PageNav index={pageIndex} total={def.pages.length} canBack={pageIndex > 0} isLast={pageIndex === def.pages.length - 1} busy={busy} onBack={onBack} onNext={onNext} progressStyle={resolvedTheme?.progressStyle ?? "bar"} outline={outlineButtons} />
              </>
            )}
            {/* one quiet footer row under the nav: the resume link on the left, the save state on the right */}
            {client && (saveState !== "idle" || (resume && resume.hasDraft)) && <div className="pf-form-foot">
            {client && saveState !== "idle" && <p className="pf-savestate" aria-live="polite">{saveState === "saving" ? strings.saving : saveState === "saved" ? strings.saved : saveState === "offline" ? strings.offline : strings.saveError}</p>}
            {/* §13 resume-by-email: a quiet footer control — live mode with an active server draft only */}
            {client && resume && resume.hasDraft && (
              <div className="pf-resume">
                {!resume.open ? (
                  <button type="button" className="pf-resume-toggle" onClick={() => { resume.setOpen(true); queueMicrotask(() => document.getElementById("pf-resume-email")?.focus()); }}>{strings.resumeSave}</button>
                ) : resume.sentOk ? (
                  <p className="pf-resume-sent" role="status">{strings.resumeSent}</p>
                ) : resume.linkUrl ? (
                  <p className="pf-resume-sent pf-resume-link" role="status">{strings.resumeNoMail} <a href={resume.linkUrl}>{resume.linkUrl}</a></p>
                ) : (
                  <div className={`pf-field pf-resume-row${resume.error ? " pf-field--error" : ""}`}>
                    <label className="pf-label" htmlFor="pf-resume-email">{strings.resumeEmailLabel}</label>
                    <input id="pf-resume-email" className="pf-input" type="email" autoComplete="email" value={resume.email}
                      aria-invalid={resume.error ? true : undefined} aria-describedby={resume.error ? "pf-resume-email-error" : undefined}
                      onChange={(e) => resume.setEmail(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void resume.send(); } }} />
                    {resume.error && <p id="pf-resume-email-error" className="pf-error" role="alert">{resume.error}</p>}
                    <button type="button" className="pf-button pf-button--secondary pf-resume-send" disabled={resume.busy} onClick={() => void resume.send()}>{strings.resumeSend}</button>
                  </div>
                )}
              </div>
            )}
            </div>}
          </>
        )}
        <DisclosureFooter disclosure={disclosure} />
        </form>
        {/* Session-expiry regate (§9): the gate floats over the STILL-MOUNTED form — every
            answer stays in the DOM; verify replays the stashed call. A sibling of the form
            element (never a child): the gate carries its own <form>. */}
        {otp?.overlay && client && p.recipientToken && (
          <div className="pf-form pf-otp--overlay" data-color-scheme={colorScheme}>
            <OtpGate client={client} recipientToken={p.recipientToken} maskedEmail={otp.maskedEmail} strings={strings} modal onVerified={otp.verified} />
          </div>
        )}
        </>
      </PreviewFieldClickContext.Provider>
      </AssistContext.Provider>
      </HandoffContext.Provider>
      </UploadContext.Provider>
    </StringsContext.Provider>
  );
}
