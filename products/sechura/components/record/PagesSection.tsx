"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { placeName } from "@codefox/shared/apps/places.ts";
import type { Id } from "@/lib/core/types";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { ICON_SM } from "@/components/ui/icons";
import { Combobox, type ComboboxOption } from "@/packages/brand/react/Combobox";
import { Alert } from "@/packages/brand/react/Notice";
import { toast } from "@/packages/brand/react/Toaster";
import { AppRecord } from "@/packages/brand/react/OtherApp";

/**
 * Library is asked as the person looking each time the card opens, and may answer only that there is a page.
 * Nothing of a page is kept in Sechura but its reference. Draws nothing on a server with no Library, or for a
 * reader who can neither see a page nor add one.
 */
type Why = "no_answer" | "not_confirmed";
type PageRow =
  | { ref: string; title: string; preview: string; url: string; at: string }
  | { ref: string; hidden: true }
  | { ref: string; unanswered: Why };
type Loaded = { linked: false } | { linked: true; canEdit: boolean; pages: PageRow[] };

const LIBRARY = placeName("library", "Documents");
/** Foxden sees the browser through the bell, which asks every half minute: one more look after it has. */
const LOOK_AGAIN_MS = 5000;

const WORDS: Record<Why, string> = {
  no_answer: `${LIBRARY} did not answer. Nothing is lost: try again in a moment.`,
  not_confirmed: `Pages are shown only while Foxden can see it is you at the screen. Sign in through Foxden again, then try again.`,
};

export function PagesSection({ recordId }: { recordId: Id }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [findWhy, setFindWhy] = useState<Why | null>(null);
  const [tick, setTick] = useState(0);
  const lookedAgain = useRef(false);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  const base = `/api/records/${recordId}/pages`;

  useEffect(() => {
    let live = true;
    void fetch(base).then(async (res) => {
      const j = (await res.json().catch(() => null)) as Loaded | null;
      if (!live) return;
      setFailed(!res.ok || !j);
      if (res.ok && j) setData(j);
    }).catch(() => live && setFailed(true));
    return () => { live = false; };
  }, [base, tick]);

  const pages = useMemo(() => (data?.linked ? data.pages : []), [data]);
  const why: Why | null = pages.some((p) => "unanswered" in p && p.unanswered === "not_confirmed") ? "not_confirmed"
    : pages.some((p) => "unanswered" in p) ? "no_answer" : findWhy;
  useEffect(() => {
    if (why !== "not_confirmed" || lookedAgain.current) return;
    lookedAgain.current = true;
    const timer = setTimeout(refresh, LOOK_AGAIN_MS);
    return () => clearTimeout(timer);
  }, [why, refresh]);

  const loadOptions = useCallback(async (query: string, signal: AbortSignal): Promise<ComboboxOption[]> => {
    const res = await fetch(`${base}/find?q=${encodeURIComponent(query)}`, { signal });
    const j = (await res.json().catch(() => null)) as { pages?: Array<{ ref: string; title: string; detail: string | null }>; unanswered?: Why } | null;
    if (!res.ok || !j) throw new Error("find failed");
    setFindWhy(j.unanswered ?? null);
    // Thrown so the list says it could not load and offers its own retry.
    if (j.unanswered) throw new Error(j.unanswered);
    const linked = new Set(pages.map((p) => p.ref));
    return (j.pages ?? []).map((p) => ({ value: p.ref, label: p.title, ...(p.detail ? { detail: p.detail } : {}), disabled: linked.has(p.ref) }));
  }, [base, pages]);

  async function change(method: "POST" | "DELETE", ref: string) {
    setBusy(true);
    const res = await fetch(base, { method, headers: { "content-type": "application/json" }, body: JSON.stringify({ ref }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      const msg = await res?.json().then((j: { error?: { message?: string } }) => j.error?.message).catch(() => undefined);
      return void toast(msg ?? "That didn't work. Try again.", { tone: "danger" });
    }
    refresh();
  }

  if (!data) return failed ? <section className="sx-rec-section" aria-label="Pages" data-slot="pages"><LoadFailed what="Pages" onRetry={refresh} /></section> : null;
  if (!data.linked || (!data.pages.length && !data.canEdit)) return null;
  const remove = (ref: string, name: string) => data.canEdit && (
    <button type="button" className="fx-btn fx-btn-ghost fx-btn-icon fx-btn-sm" aria-label={`Remove ${name} from this record`} disabled={busy} onClick={() => void change("DELETE", ref)}>
      <X {...ICON_SM} aria-hidden />
    </button>
  );
  return (
    <section className="sx-rec-section" aria-label="Pages" data-slot="pages">
      <h3 className="sx-rec-h">Pages</h3>
      <div className="sx-docs">
        {data.pages.length > 0 && (
          <ul className="sx-docs-list">
            {data.pages.map((p) => (
              <li key={p.ref} className="sx-doc sx-page">
                {"title" in p ? (
                  <AppRecord app="library" place={false} name={p.title} href={p.url} detail={<span className="sx-page-preview">{p.preview || "Nothing written yet."}</span>} action={remove(p.ref, p.title)} />
                ) : (
                  <AppRecord app="library" place={false} name={"hidden" in p ? "A page that is not shown here" : "A page"}
                    detail={"hidden" in p ? `It is not shared with you, or ${LIBRARY} keeps it to itself.` : "Not loaded."} action={remove(p.ref, "this page")} />
                )}
              </li>
            ))}
          </ul>
        )}
        {why && (
          <Alert tone="warning" size="sm" action={<button type="button" className="fx-btn fx-btn-sm" onClick={() => { setFindWhy(null); refresh(); }}>Try again</button>}>
            {WORDS[why]}
          </Alert>
        )}
        {data.canEdit && (
          <Combobox label={`Add a page from ${LIBRARY}`} value="" onValueChange={(ref) => { if (ref) void change("POST", ref); }} loadOptions={loadOptions}
            placeholder="Search pages by title" emptyText="No page you can read has that title." clearable={false} disabled={busy} />
        )}
      </div>
    </section>
  );
}
