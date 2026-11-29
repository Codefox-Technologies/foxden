"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { displayTimeZone } from "@/common/time-zone";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Badge, Button, Card, cx, timeAgo } from "@/components/ui";
import { Dialog, DialogContent } from "@brand/react/Dialog";
import { Segmented } from "@brand/react/Filter";
import { GoogleMark, MicrosoftMark } from "@brand/react/icons";
import { dateLocale } from "@/common/date-format";

interface GmailMessage {
  id: string;
  subject: string;
  from: { name?: string | null; email?: string | null };
  receivedAt: string;
  snippet: string;
}
interface CalendarEvent {
  id: string;
  subject: string;
  start: string;
  meetingUrl?: string | null;
  webLink?: string | null;
}
interface Signals {
  inbound90d: number;
  outbound90d: number;
  lastInboundAt: string | null;
  lastOutboundAt: string | null;
  score: number;
  /** The team's `engagement_bands`, as Reports' Engagement tab reads them. */
  bands: { warm: number; hot: number };
}

/** The mailbox providers the panel can draw, in the order it opens on a connected one. */
type Provider = "google" | "microsoft";
const PROVIDERS: Provider[] = ["google", "microsoft"];

/** A provider is never named without its mark (the brand's rule for other companies' logos). */
function ProviderMark({ provider }: { provider: Provider }) {
  return provider === "microsoft" ? <MicrosoftMark size={14} /> : <GoogleMark size={14} />;
}

/**
 * The mail and calendar panel (card key "google") for a deal, a lead, or a
 * contact, from whichever account the viewer connected: Google Workspace, or
 * Microsoft 365 (Outlook), with a switch between the two when both are, so
 * someone with both connected still sees their Outlook. Upcoming meetings,
 * mailbox warmth, and a Gmail import picker that turns a real email into a
 * timeline activity. On a deal it's scoped to the deal's contact; on a lead or
 * contact it's scoped to the whole company (every contact there). Backed by
 * /api/integrations/{google,microsoft}/*, which answer in one shape; renders
 * nothing when both are off or errored. Pass exactly one of dealId / leadId / contactId. Emails and
 * meetings with contacts also sync onto timelines automatically in the
 * background — the import picker remains for anything outside the sync window.
 */
export function GooglePanel({
  dealId,
  leadId,
  contactId,
}: {
  dealId?: string;
  leadId?: string;
  contactId?: string;
}) {
  const t = useTranslations("google");
  const tm = useTranslations("microsoft");
  const locale = useLocale();
  const router = useRouter();
  const subjectQ = dealId
    ? `dealId=${dealId}`
    : leadId
      ? `leadId=${leadId}`
      : `contactId=${contactId}`;
  const subjectBody = dealId ? { dealId } : leadId ? { leadId } : { contactId };
  const [state, setState] = useState<"loading" | "off" | "not_connected" | "ready">("loading");
  // The connected providers, the one the panel reads, or (not connected) the ones it can offer.
  const [connected, setConnected] = useState<Provider[]>([]);
  const [provider, setProvider] = useState<Provider>("google");
  const [offered, setOffered] = useState<Provider[]>([]);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [signals, setSignals] = useState<Signals | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const statuses = await Promise.all(
          PROVIDERS.map(async (p) => {
            const res = await fetch(`/api/integrations/${p}/status`);
            const body = res.ok ? ((await res.json()) as { enabled: boolean; connected: boolean }) : null;
            return { p, enabled: Boolean(body?.enabled), connected: Boolean(body?.connected) };
          }),
        );
        if (cancelled) return;
        const enabled = statuses.filter((s) => s.enabled);
        if (enabled.length === 0) return setState("off");
        const live = enabled.filter((s) => s.connected).map((s) => s.p);
        if (live.length === 0) {
          setOffered(enabled.map((s) => s.p));
          return setState("not_connected");
        }
        setConnected(live);
        setProvider(live[0]!);
      } catch {
        if (!cancelled) setState("off");
      }
    })();
    return () => { cancelled = true; };
  }, [subjectQ]);

  // The chosen provider's meetings and warmth, read again when the switch moves.
  useEffect(() => {
    if (!connected.includes(provider)) return;
    let cancelled = false;
    (async () => {
      try {
        const [evRes, sigRes] = await Promise.all([
          fetch(`/api/integrations/${provider}/events?${subjectQ}`),
          fetch(`/api/integrations/${provider}/signals?${subjectQ}`),
        ]);
        if (cancelled) return;
        if (evRes.status === 409 || sigRes.status === 409) {
          // Its grant lapsed: the other connected provider, if any, takes over.
          const rest = connected.filter((p) => p !== provider);
          if (rest.length > 0) {
            setConnected(rest);
            setProvider(rest[0]!);
            return;
          }
          setOffered([provider]);
          return setState("not_connected");
        }
        setEvents(evRes.ok ? ((await evRes.json()) as { items: CalendarEvent[] }).items : []);
        setSignals(sigRes.ok ? ((await sigRes.json()) as { signals: Signals | null }).signals : null);
        setState("ready");
      } catch {
        if (!cancelled) setState("off");
      }
    })();
    return () => { cancelled = true; };
  }, [connected, provider, subjectQ]);

  if (state === "off" || state === "loading") return null;
  // What the card is about: the connected provider, or every one it offers.
  const shown = state === "not_connected" ? offered : [provider];
  const nameOf = (p: Provider) => (p === "microsoft" ? tm("title") : t("title"));

  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          {shown.length > 1 || connected.length > 1 ? (
            tm("panelTitle")
          ) : (
            <>
              <ProviderMark provider={shown[0]!} />
              {nameOf(shown[0]!)}
            </>
          )}
        </h3>
        {signals ? (
          <Badge tone={signals.score >= signals.bands.hot ? "good" : signals.score >= signals.bands.warm ? "warning" : "serious"}>
            {t("mailboxWarmth")} {signals.score}
          </Badge>
        ) : null}
      </div>
      {state === "ready" && connected.length > 1 ? (
        <Segmented
          className="mb-3"
          size="sm"
          label={tm("panelTitle")}
          value={provider}
          onValueChange={(next) => setProvider(next as Provider)}
          options={connected.map((p) => ({ value: p, label: nameOf(p), icon: <ProviderMark provider={p} /> }))}
        />
      ) : null}

      {state === "not_connected" ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {offered.length > 1 ? tm("connectEitherFirst") : offered[0] === "microsoft" ? tm("connectFirst") : t("connectFirst")}
          </p>
          <div className="flex flex-wrap gap-2">
            {offered.map((p) => (
              <Button
                key={p}
                variant={p === offered[0] ? "primary" : "secondary"}
                size="sm"
                onClick={() => (window.location.href = `/api/integrations/${p}/connect`)}
              >
                <ProviderMark provider={p} />
                {p === "microsoft" ? tm("connect") : t("connect")}
              </Button>
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {signals ? (
            <div className="space-y-1 text-xs text-muted-foreground">
              <div>
                {t("inbound", { count: signals.inbound90d })} ·{" "}
                {t("outbound", { count: signals.outbound90d })}
              </div>
              {signals.lastInboundAt ? (
                <div>{t("lastInbound", { ago: timeAgo(signals.lastInboundAt, locale) })}</div>
              ) : null}
            </div>
          ) : null}

          <div>
            <div className="mb-1.5 text-xs font-medium text-foreground">
              {t("upcomingMeetings")}
            </div>
            {events.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("noMeetings")}</p>
            ) : (
              <ul className="space-y-1.5">
                {events.map((event) => (
                  <li key={event.id} className="text-xs">
                    <a
                      href={event.meetingUrl ?? event.webLink ?? "#"}
                      target="_blank"
                      rel="noreferrer"
                      className="font-medium text-foreground hover:text-accent-700"
                    >
                      {event.subject}
                    </a>
                    <span className="text-muted-foreground">
                      {" · "}
                      {new Date(event.start).toLocaleString(dateLocale(), {
                        weekday: "short",
                        day: "numeric",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                        hourCycle: "h23",
                        // The one date in the app still rendered in whatever
                        // zone the reader's laptop is set to — a rep abroad saw
                        // a meeting at a different hour from the one the
                        // timeline beside it showed.
                        timeZone: displayTimeZone(),
                      })}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <Button variant="secondary" size="sm" onClick={() => setPickerOpen(true)}>
            {provider === "microsoft" ? tm("importFromOutlook") : t("importFromGmail")}
          </Button>
        </div>
      )}

      {pickerOpen ? (
        <GmailPicker
          provider={provider}
          subjectQ={subjectQ}
          subjectBody={subjectBody}
          onClose={() => { setPickerOpen(false); router.refresh(); }}
        />
      ) : null}
    </Card>
  );
}

function GmailPicker({
  provider,
  subjectQ,
  subjectBody,
  onClose,
}: {
  provider: Provider;
  subjectQ: string;
  subjectBody: { dealId?: string; leadId?: string };
  onClose: () => void;
}) {
  const t = useTranslations("google");
  const tm = useTranslations("microsoft");
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const [messages, setMessages] = useState<GmailMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [imported, setImported] = useState<Set<string>>(new Set());
  // A failed load or a failed import used to be indistinguishable from a slow
  // one: the row simply never ticked, so the rep clicked again. Say so instead.
  const [failed, setFailed] = useState(false);
  const [pending, startTransition] = useTransition();

  const load = useCallback(
    (q: string, skip: number, append: boolean) => {
      startTransition(async () => {
        const res = await fetch(
          `/api/integrations/${provider}/messages?${subjectQ}&q=${encodeURIComponent(q)}&skip=${skip}`,
        );
        if (!res.ok) {
          setFailed(true);
          return;
        }
        setFailed(false);
        const page = (await res.json()) as { items: GmailMessage[]; hasMore: boolean };
        setMessages((prev) => (append ? [...prev, ...page.items] : page.items));
        setHasMore(page.hasMore);
      });
    },
    [provider, subjectQ],
  );

  useEffect(() => load("", 0, false), [load]);

  const importMessage = (id: string) =>
    startTransition(async () => {
      const res = await fetch(`/api/integrations/${provider}/import`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...subjectBody, messageId: id }),
      });
      if (!res.ok) {
        setFailed(true);
        return;
      }
      setFailed(false);
      setImported((prev) => new Set(prev).add(id));
    });

  return (
    <Dialog open onClose={onClose}>
<DialogContent size="md" className="fx-dialog-flush">
        <div className="border-b border-border p-3">
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && load(query, 0, false)}
            placeholder={t("searchPlaceholder")}
            className="fx-input w-full"
          />
        </div>
        {failed ? (
          <p role="alert" className="border-b border-border bg-danger-50 px-3 py-2 text-xs font-medium text-danger-700">
            {provider === "microsoft" ? tm("failed") : t("failed")}
          </p>
        ) : null}
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {messages.length === 0 ? (
            <p className="p-4 text-center text-xs text-muted-foreground">
              {pending ? "…" : t("noMessages")}
            </p>
          ) : (
            <ul className="space-y-1">
              {messages.map((message) => (
                <li
                  key={message.id}
                  className="flex items-start gap-2 rounded-lg px-2 py-2 hover:bg-secondary"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-foreground">
                      {message.subject}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {message.from.name || message.from.email} ·{" "}
                      {timeAgo(message.receivedAt, locale)}
                    </div>
                    <div className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                      {message.snippet}
                    </div>
                  </div>
                  <button
                    onClick={() => importMessage(message.id)}
                    disabled={pending || imported.has(message.id)}
                    className={cx(
                      "fx-press shrink-0 rounded-md px-2 py-1 text-xs font-medium",
                      imported.has(message.id)
                        ? "text-accent-700"
                        : "bg-primary text-primary-foreground hover:opacity-90",
                    )}
                  >
                    {imported.has(message.id) ? t("imported") : t("import")}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {hasMore ? (
            <button
              onClick={() => load(query, messages.length, true)}
              disabled={pending}
              className="fx-press mt-2 w-full rounded-lg border border-border py-1.5 text-xs text-muted-foreground hover:bg-secondary"
            >
              {t("loadMore")}
            </button>
          ) : null}
        </div>
    </DialogContent>
</Dialog>
  );
}
