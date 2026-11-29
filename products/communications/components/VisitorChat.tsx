"use client";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { MessageSquare, Check, X, SquarePen } from "lucide-react";
import type { EmbedAppearance, VisitorConversation } from "@/lib/client/types";
import { api, ApiError, errorMessage, write } from "@/lib/client/api";
import { useEmbedLink, type EmbedAsk } from "@/lib/client/embed";
import { useHistory, usePoll } from "@/lib/client/poll";
import { safeSession } from "@/packages/brand/react/storage";
import { launcherOf } from "@/lib/embed/protocol";
import { MessageHistory } from "./MessageHistory";
import { MessageComposer } from "./MessageComposer";
import { CodefoxByline, ProductLockup } from "@/packages/brand/react/Lockup";
import { HumanCheck } from "./HumanCheck";
import { VisitorEmailUpdates } from "./VisitorEmailUpdates";
import { ErrorNotice } from "./ErrorNotice";

const EMBEDDED_HEADER = { "X-Communications-Embedded": "1" };
const PROBE_BACKOFF_MS = [500, 1000, 2000];
type Carrier = "unknown" | "cookie" | "token";

export function VisitorChat({
  slug,
  appearance,
  embedded = false,
  allowedOrigins = [],
  instanceOrigin = "",
  captchaSiteKey = null,
  emailUpdates = false,
  linkExpired = false,
}: {
  slug: string;
  appearance: EmbedAppearance;
  embedded?: boolean;
  allowedOrigins?: string[];
  instanceOrigin?: string;
  captchaSiteKey?: string | null;
  emailUpdates?: boolean;
  linkExpired?: boolean;
}) {
  const launcher = useMemo(() => launcherOf(appearance), [appearance]);
  const link = useEmbedLink({ embedded, allowedOrigins, instanceOrigin, launcher });
  const [refresh, setRefresh] = useState(0);
  const [introduce, setIntroduce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState("");
  const [addressError, setAddressError] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaReset, setCaptchaReset] = useState(0);
  const [carrier, setCarrier] = useState<Carrier>(embedded ? "unknown" : "cookie");
  const contextKey = `communications:visitor-context:${slug}`;
  const [sessionId, setSessionId] = useState<string | null>(() =>
    typeof window === "undefined" ? null : safeSession.get(contextKey),
  );
  const [sessionError, setSessionError] = useState<unknown>();
  const headers: Record<string, string> = {
    ...(embedded ? EMBEDDED_HEADER : {}),
    ...(embedded && link.token ? { Authorization: `Bearer ${link.token}` } : {}),
    ...(sessionId ? { "X-Communications-Visitor": sessionId } : {}),
  };
  // The probe chooses the carrier on the first open, and only an answered probe chooses: a pair that fails is tried
  // again after each backoff and, still failing, leaves the carrier undecided behind the unavailable state, whose
  // Try again (refresh) runs it once more. A token the page handed up rides along as a bearer either way (it grants
  // only what the page already held); sessions are minted as tokens only where a probe has shown cookies do not work.
  useEffect(() => {
    if (!embedded || carrier !== "unknown" || link.opened === 0) return;
    let cancelled = false;
    setSessionError(undefined);
    (async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          await write("/visitor/probe", {}, "POST", EMBEDDED_HEADER);
          const probe = await api<{ cookies: boolean }>("/visitor/probe", { headers: EMBEDDED_HEADER });
          if (!cancelled) setCarrier(probe.cookies ? "cookie" : "token");
          return;
        } catch (error) {
          if (cancelled) return;
          if (attempt === PROBE_BACKOFF_MS.length) return setSessionError(error);
          await new Promise((resolve) => setTimeout(resolve, PROBE_BACKOFF_MS[attempt]));
          if (cancelled) return;
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [embedded, carrier, link.opened, refresh]);
  const ready = !embedded || (carrier !== "unknown" && link.opened > 0);
  const path = `/visitor/conversation?inbox=${encodeURIComponent(slug)}`;
  // Once opened, the conversation stays loaded while the panel is closed (older pages, scroll position); only the
  // interval changes, 2 s open and 30 s closed. The unread poll below keeps the badge while closed.
  // `null`: this browser holds no visitor credential yet (the route answers that rather than a 401, so a first
  // visit logs no error); the intro form shows, as it does for a credential the server no longer accepts.
  const result = usePoll<VisitorConversation | null>(
    introduce || !ready ? null : path,
    refresh,
    headers,
    embedded && !link.open ? 30000 : 2000,
    false, // No Toaster here: the frame draws its own lines (VisitorConversationBody's notice).
  );
  // Only for a known session: a visitor who opened the panel and closed it without starting has nothing to count.
  const unread = usePoll<{ count: number }>(
    embedded && ready && !link.open && sessionId ? `/visitor/unread?inbox=${encodeURIComponent(slug)}` : null,
    refresh,
    headers,
    30000,
    false,
  );
  const { send, setToken } = link;
  useEffect(() => {
    if (unread.data) send({ type: "unread", count: unread.data.count });
  }, [unread.data, send]);
  useEffect(() => {
    if (!sessionId && result.data) {
      safeSession.set(contextKey, result.data.sessionId);
      setSessionId(result.data.sessionId);
    }
  }, [sessionId, result.data, contextKey]);
  // Seen: the newest reply shown while the panel is open, acknowledged once the page is known to be this session's
  // (so the guard header is set). The ref advances only when the request succeeds; a failure retries on the next poll.
  const seen = useRef<string | null>(null);
  const seenInFlight = useRef(false);
  useEffect(() => {
    // The hosted page has no open or closed state, so a reply counts as seen there while the tab is in front. Seen
    // is also what holds back the reply email, so a visitor reading along is not mailed what they just read.
    const showing = embedded ? link.open : document.visibilityState === "visible";
    if (!showing || !result.data || !sessionId || result.data.sessionId !== sessionId) return;
    const newest = [...result.data.messages].reverse().find((m) => m.kind === "outgoing");
    if (!newest || seen.current === newest.id || seenInFlight.current) return;
    seenInFlight.current = true;
    void write("/visitor/seen?inbox=" + encodeURIComponent(slug), { upTo: newest.id }, "POST", headers)
      .then(() => {
        seen.current = newest.id;
        link.send({ type: "unread", count: 0 });
      })
      .catch(() => undefined)
      .finally(() => {
        seenInFlight.current = false;
      });
    // headers is rebuilt each render; the refs guard the request count.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedded, link.open, result.data, sessionId, slug]);
  const contextError = sessionError ?? result.error;
  const needsSession =
    result.data === null ||
    (contextError instanceof ApiError &&
      contextError.code === "visitor_session_required");
  const changed =
    contextError instanceof ApiError &&
    contextError.code === "visitor_session_changed";
  // A rejected fallback token is dropped on both sides.
  useEffect(() => {
    if (embedded && carrier === "token" && needsSession && link.token) {
      setToken(null);
      send({ type: "session" });
    }
  }, [embedded, carrier, needsSession, link.token, setToken, send]);
  // Another frame of this page (the launcher and an inline chat share the tab's sessionStorage for the app origin)
  // restarted the session: this frame's guard still names the old id, so its poll 409s. The stored id is the page's
  // own, so adopt it and refresh instead of offering a reconnect. A different tab has its own sessionStorage, where
  // the stored id either matches or is absent, and keeps the reconnect flow.
  useEffect(() => {
    if (!changed || !sessionId) return;
    const stored = safeSession.get(contextKey);
    if (!stored || stored === sessionId) return;
    setSessionId(stored);
    setSessionError(undefined);
    setRefresh((n) => n + 1);
  }, [changed, sessionId, contextKey]);
  const key = sessionId ? `communications:visitor:${slug}:${sessionId}` : null;
  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setAddressError(false);
    const form = new FormData(event.currentTarget);
    try {
      // A held token rides along so a reconnect reuses the session it names, the way the cookie does; the session
      // route reads no guard header, so the stored id (which may be what went stale) is not sent.
      const response = await write<{ reused: boolean; sessionId: string; expiresAt: string; token?: string }>(
        "/visitor/session",
        {
          inboxSlug: slug,
          name: form.get("name"),
          ...(form.get("email") ? { email: form.get("email") } : {}),
          ...(carrier === "token" ? { carrier: "token" } : {}),
          ...(captchaToken ? { captchaToken } : {}),
        },
        "POST",
        embedded ? { ...EMBEDDED_HEADER, ...(link.token ? { Authorization: `Bearer ${link.token}` } : {}) } : {},
      );
      const nextKey = `communications:visitor:${slug}:${response.sessionId}`;
      if (key && nextKey !== key) {
        const original = JSON.parse(
          safeSession.get(key) ?? '{"body":""}',
        );
        // Explicit reconnection copies text, never the old session's retry intent.
        if (original.body)
          safeSession.set(
            nextKey,
            JSON.stringify({ body: original.body }),
          );
      }
      if (carrier === "token" && response.token) {
        link.setToken(response.token);
        link.send({ type: "session", token: response.token, sessionId: response.sessionId, expiresAt: response.expiresAt });
      }
      safeSession.set(contextKey, response.sessionId);
      setSessionId(response.sessionId);
      setSessionError(undefined);
      setIntroduce(false);
      focusComposer.current = true;
      setRefresh((n) => n + 1);
    } catch (error) {
      setError(errorMessage(error));
      // Only a bad inbox slug is actually an addressing problem; validation, rate-limit, and network failures are not.
      setAddressError(error instanceof ApiError && error.code === "resource_not_found");
      // The token was spent on this attempt whatever the outcome; the check starts over for the next one.
      if (captchaSiteKey) setCaptchaReset((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }
  const frameStyle = { "--cw-accent": appearance.accent, "--cw-ink": appearance.ink } as CSSProperties;
  const copy = appearance.copy;
  const frameRef = useRef<HTMLElement>(null);
  const focusComposer = useRef(false);
  // The restart button unmounts with the old thread; once the new (empty) conversation renders, land focus in its
  // composer rather than losing it to the document.
  useEffect(() => {
    if (!focusComposer.current || !result.data || result.data.sessionId !== sessionId) return;
    focusComposer.current = false;
    frameRef.current?.querySelector("textarea")?.focus();
  }, [result.data, sessionId]);
  // A fresh session for the same contact: the server keeps the old conversation for staff, the frame drops the old
  // session's draft, stores the new id (and token, where the page carries it) exactly as the session flow does, and
  // reloads — the poll then reads the new session, whose conversation does not exist yet, so the thread shows empty.
  async function restart() {
    if (restarting) return;
    setRestarting(true);
    try {
      const response = await write<{ sessionId: string; expiresAt: string; token?: string }>(
        `/visitor/session/restart?inbox=${encodeURIComponent(slug)}`,
        {},
        "POST",
        headers,
      );
      if (key) safeSession.remove(key);
      if (carrier === "token" && response.token) {
        link.setToken(response.token);
        link.send({ type: "session", token: response.token, sessionId: response.sessionId, expiresAt: response.expiresAt });
      }
      safeSession.set(contextKey, response.sessionId);
      setSessionId(response.sessionId);
      setSessionError(undefined);
      focusComposer.current = true;
      setRefresh((n) => n + 1);
    } catch (error) {
      setSessionError(error);
    } finally {
      setRestarting(false);
    }
  }
  const canRestart = !restarting && !introduce && !changed && !needsSession && !!result.data && result.data.sessionId === sessionId && result.data.messages.length > 0;
  return (
    <main ref={frameRef} className={`visitor-page${embedded ? " visitor-embedded" : ""}`} style={frameStyle}>
      <div className="visitor-frame">
        <header className="visitor-head">
          {appearance.markImage ? (
            <img className="visitor-mark" src={appearance.markImage} alt="" />
          ) : (
            <div className="visitor-icon">
              <MessageSquare aria-hidden="true" />
            </div>
          )}
          <div>
            <h1>{appearance.title}</h1>
            <p>{appearance.greeting}</p>
          </div>
          {canRestart && (
            <button
              type="button"
              className="fx-btn fx-btn-ghost visitor-restart"
              aria-label={copy.newConversationLabel}
              title={copy.newConversationLabel}
              onClick={restart}
            >
              <SquarePen size={20} />
            </button>
          )}
          {embedded && (
            <button
              type="button"
              className="fx-btn fx-btn-ghost visitor-close"
              aria-label={copy.closeLabel}
              onClick={() => link.send({ type: "close" })}
            >
              <X size={20} />
            </button>
          )}
        </header>
        {introduce || needsSession ? (
          <section className="visitor-intro">
            <h2>{appearance.introHeading}</h2>
            <p>{appearance.introBody}</p>
            {linkExpired && <p role="status">{copy.emailExpiredLine}</p>}
            {sessionId && <p>{copy.draftCopiedBody}</p>}
            <form className="entry-form" onSubmit={start}>
              <label>
                {copy.nameLabel}
                <input
                  className="fx-input"
                  name="name"
                  autoComplete="name"
                  maxLength={200}
                  required
                />
              </label>
              {appearance.emailField !== "hidden" && (
                <label>
                  {copy.emailLabel}{" "}
                  {appearance.emailField === "optional" && (
                    <span className="muted">{copy.optionalLabel}</span>
                  )}
                  <input
                    className="fx-input"
                    name="email"
                    type="email"
                    autoComplete="email"
                    maxLength={320}
                    required={appearance.emailField === "required"}
                  />
                  {emailUpdates && <span className="muted visitor-email-hint">{copy.emailIntroHint}</span>}
                </label>
              )}
              {captchaSiteKey && (
                <HumanCheck siteKey={captchaSiteKey} resetKey={captchaReset} onToken={setCaptchaToken} />
              )}
              {error && (
                <p role="alert" className="error">
                  {error} {addressError && copy.addressLine}
                </p>
              )}
              <button className="fx-btn fx-btn-primary" disabled={busy || (!!captchaSiteKey && !captchaToken)}>
                {busy ? copy.connectingLabel : appearance.startLabel}
              </button>
            </form>
          </section>
        ) : result.data && key && sessionId === result.data.sessionId ? (
          <VisitorConversationBody
            key={sessionId}
            data={result.data}
            path={path}
            draftKey={key}
            slug={slug}
            headers={headers}
            appearance={appearance}
            prefill={link.ask}
            onPrefillApplied={link.clearAsk}
            refresh={() => {
              setSessionError(undefined);
              setRefresh((n) => n + 1);
            }}
            disabled={changed || needsSession || restarting}
            error={contextError}
            reconnect={() => setIntroduce(true)}
            sessionChanged={setSessionError}
          />
        ) : (
          <section className="visitor-intro">
            {contextError && !needsSession ? (
              <>
                <h2>
                  {changed ? copy.reconnectHeading : copy.unavailableHeading}
                </h2>
                <p>{errorMessage(contextError)}</p>
                <button
                  className="fx-btn"
                  onClick={() =>
                    changed ? setIntroduce(true) : setRefresh((n) => n + 1)
                  }
                >
                  {changed ? copy.reconnectLabel : copy.retryLabel}
                </button>
              </>
            ) : (
              <p role="status">{copy.connectingLine}</p>
            )}
          </section>
        )}
        <footer className="visitor-footer">
          <ProductLockup app="communications" height={12} ground="light" />
          <CodefoxByline ground="light" className="byline" />
        </footer>
      </div>
    </main>
  );
}
function VisitorConversationBody({
  data,
  path,
  draftKey,
  slug,
  headers,
  appearance,
  prefill,
  onPrefillApplied,
  refresh,
  disabled,
  error,
  reconnect,
  sessionChanged,
}: {
  data: VisitorConversation;
  path: string;
  draftKey: string;
  slug: string;
  headers: Record<string, string>;
  appearance: EmbedAppearance;
  prefill: EmbedAsk | null;
  onPrefillApplied: () => void;
  refresh: () => void;
  disabled: boolean;
  error: unknown;
  reconnect: () => void;
  sessionChanged: (error: unknown) => void;
}) {
  const copy = appearance.copy;
  const history = useHistory(path, data, headers, copy.olderFailedLine);
  const avatar = appearance.markImage ? <img src={appearance.markImage} alt="" /> : <MessageSquare size={14} />;
  return (
    <div className="visitor-conversation">
      <div className="visitor-status" role="status">
        {data.status === "resolved" ? (
          <span className="visitor-resolved">
            <Check size={15} /> {appearance.resolvedLine}
          </span>
        ) : data.agentWorking ? (
          <span className="visitor-working">{appearance.workingLine}</span>
        ) : data.messages.length ? (
          appearance.waitingLine
        ) : (
          copy.emptyLine
        )}
      </div>
      {!!error && (
        <ErrorNotice
          retryLabel={disabled ? copy.reconnectLabel : copy.refreshLabel}
          onRetry={disabled ? reconnect : refresh}
          after={disabled ? <p>{copy.reconnectLine}</p> : undefined}
        >
          {errorMessage(error)} {copy.draftSavedLine}
        </ErrorNotice>
      )}
      <MessageHistory
        {...history}
        older={history.cursor}
        visitor
        olderLabel={copy.olderLabel}
        olderLoadingLabel={copy.olderLoadingLabel}
        aiLabel={copy.agentReplyLabel}
        attachmentUrl={(id) => `/api/visitor/attachments/${id}?inbox=${encodeURIComponent(slug)}`}
        attachmentHeaders={headers}
        avatar={avatar}
        typing={data.agentWorking && data.status !== "resolved"}
        empty={
          <div className="visitor-empty">
            <span className="visitor-empty-mark" aria-hidden="true">
              {avatar}
            </span>
            <p className="visitor-empty-title">{appearance.title}</p>
            <p>{appearance.greeting}</p>
          </div>
        }
      />
      <VisitorEmailUpdates
        email={data.email}
        slug={slug}
        headers={headers}
        appearance={appearance}
        hasMessages={data.messages.length > 0}
        onSaved={refresh}
      />
      <MessageComposer
        key={draftKey}
        draftKey={draftKey}
        audience="visitor"
        prefill={prefill}
        onPrefillApplied={onPrefillApplied}
        copy={{ label: copy.messageLabel, placeholder: copy.messagePlaceholder, footer: copy.footerLine, sending: copy.sendingLabel, send: copy.sendLabel, retry: copy.retryMessageLabel, failedSuffix: copy.sendFailedSuffix }}
        disabled={disabled}
        send={async (intent) => {
          try {
            await write(
              `/visitor/messages?inbox=${encodeURIComponent(slug)}`,
              {
                body: intent.body,
                requestId: intent.requestId,
                ...(intent.attachments ? { attachments: intent.attachments } : {}),
              },
              "POST",
              headers,
            );
          } catch (error) {
            if (
              error instanceof ApiError &&
              ["visitor_session_changed", "visitor_session_required"].includes(
                error.code,
              )
            )
              sessionChanged(error);
            throw error;
          }
          refresh();
        }}
      />
    </div>
  );
}
