"use client";
/**
 * A page's links into Fennec, Arctic and Corsac, drawn in the browser (design §7.6; lib/suite/links.ts decides each
 * one on the server, for this reader, so nothing here reads the link form). The editor draws them through a node
 * view on the existing `pageLink` node (components/editor/behaviour.ts) and the reading view through `PageBody`; the
 * markdown and the schema never change.
 *
 * - `suiteSourceFor(pageId)`: the page's two routes, `/api/suite/links` and `/api/suite/find`.
 * - `SuiteLinks`: what the page's links were last answered as, plus a record just picked in the `[[` picker (shown
 *   at once, until the next answer), with a subscription for every drawn link. It asks again only when the set of
 *   links changes; it is the page view's, and gone with it.
 * - `paintSuiteLink(host, link, view, …)`: one link's DOM. A record the reader may see is a chip (its product's two
 *   letters and its own title) whose click opens its card; a no, or no answer, is the author's text, plain; links
 *   not live are an ordinary link to the record's page; a name typed by hand stays the page link it was, and an
 *   editor sees "Choose the record" beside it. Until the answer comes, a link is drawn as it always was.
 */
import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import { pageLinkText } from "@/lib/editor/extensions";
import type { PickableRecord, SuiteLinksAnswer, SuiteLinkView, SuiteProductView } from "@/lib/suite/links";
import { toastError } from "@/packages/brand/react/toast-store";
import styles from "./suite.module.css";

export type RecordView = Extract<SuiteLinkView, { show: "record" }>;

export interface SuiteSource {
  /** How each of these link targets is drawn for this reader; null when the answer did not come. */
  see(targets: readonly string[]): Promise<SuiteLinksAnswer | null>;
  /** The writer's records in one product (by its prefix) matching `q`, as the links the picker writes. */
  find(prefix: string, q: string, signal?: AbortSignal): Promise<PickableRecord[]>;
}

/** The page's own routes. */
export function suiteSourceFor(pageId: string): SuiteSource {
  return {
    async see(targets) {
      const res = await fetch("/api/suite/links", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ page: pageId, targets }) }).catch(() => null);
      return res?.ok ? ((await res.json().catch(() => null)) as SuiteLinksAnswer | null) : null;
    },
    async find(prefix, q, signal) {
      try {
        const res = await fetch(`/api/suite/find?in=${encodeURIComponent(prefix)}&q=${encodeURIComponent(q)}`, { signal });
        if (!res.ok) throw Object.assign(new Error(""), { status: res.status });
        return ((await res.json()) as { records?: PickableRecord[] }).records ?? [];
      } catch (error) {
        // Typed for, so said (else it reads as "nothing matches"); one toast rewritten in place, not one per key.
        if (!signal?.aborted) toastError("Could not search the suite", error, { id: "lib-suite-find" });
        return [];
      }
    },
  };
}

/** Only links with a prefix can name anything in the suite; a page link in the linking page's own space has none. */
export const mayNameRecord = (target: string): boolean => target.includes(":");

export class SuiteLinks {
  private answer: SuiteLinksAnswer | null = null;
  private picked = new Map<string, SuiteLinkView>();
  private listeners = new Set<() => void>();
  private asked: string | null = null;
  private latest = 0;

  constructor(public source: SuiteSource) {}

  get products(): SuiteProductView[] {
    return this.answer?.products ?? [];
  }

  view(target: string): SuiteLinkView | undefined {
    return this.answer?.links[target] ?? this.picked.get(target);
  }

  /** Asks how these targets are drawn, unless the same set was the last asked. The newest answer wins. */
  async refresh(targets: readonly string[]): Promise<void> {
    const key = [...new Set(targets)].sort().join("\n");
    if (key === this.asked) return;
    this.asked = key;
    const mine = ++this.latest;
    const answer = await this.source.see(key ? key.split("\n") : []);
    if (mine !== this.latest) return;
    if (!answer) {
      this.asked = null;
      return;
    }
    this.answer = answer;
    this.emit();
  }

  /** A record the writer just picked, shown as its chip until the next answer says otherwise. */
  pick(target: string, record: PickableRecord, app: RecordView["app"]): void {
    this.picked.set(target, { show: "record", app, type: record.type, title: record.title, detail: record.detail, url: record.url, ...(record.state ? { state: record.state } : {}) });
    this.emit();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}

/** The registry's name and two letters for a product, by app id. */
export function productOf(app: string): { name: string; mark: string } {
  const found = SUITE_APPS.find((a) => a.id === app);
  return { name: found?.name ?? app, mark: found?.mark ?? "" };
}

export function markElement(app: string): HTMLSpanElement {
  const mark = document.createElement("span");
  mark.className = styles.mark!;
  mark.setAttribute("aria-hidden", "true");
  mark.dataset.mark = productOf(app).mark;
  return mark;
}

export interface PaintOptions {
  /** A chip's click: open its card, anchored to the chip. */
  onCard: (chip: HTMLElement, view: RecordView) => void;
  /** Given (an editor, with the product's links live), a name typed by hand offers "Choose the record". */
  onChoose?: () => void;
}

const BASE_CLASS = "lib-page-link";

/**
 * Draws one `[[link]]` (the schema's `span[data-page-link]`, `host`) as its suite view says. Drawing the same view
 * again changes nothing, so a chip whose card is open keeps its place.
 */
export function paintSuiteLink(host: HTMLElement, link: { target: string; label: string | null }, view: SuiteLinkView | undefined, opts: PaintOptions): void {
  const shown = pageLinkText(link.target, link.label);
  const signature = JSON.stringify([shown, view ?? null, Boolean(opts.onChoose)]);
  if (host.dataset.suitePainted === signature) return;
  host.dataset.suitePainted = signature;
  host.replaceChildren();
  delete host.dataset.suite;
  host.className = BASE_CLASS;
  if (!view) {
    host.textContent = shown;
    return;
  }
  host.dataset.suite = view.show;
  if (view.show === "record") {
    const { name } = productOf(view.app);
    const chip = document.createElement("a");
    chip.href = view.url;
    chip.className = styles.chip!;
    chip.dataset.suiteChip = "";
    chip.setAttribute("aria-haspopup", "dialog");
    chip.setAttribute("aria-expanded", "false");
    chip.setAttribute("aria-label", `${view.title}, in ${name}`);
    const title = document.createElement("span");
    title.textContent = view.title;
    chip.append(markElement(view.app), title);
    // A plain click opens the card; Cmd, Ctrl, Shift or the middle button open the record itself, as any link does.
    chip.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      opts.onCard(chip, view);
    });
    host.className = "";
    host.append(chip);
  } else if (view.show === "link") {
    const out = document.createElement("a");
    out.href = view.href;
    out.className = styles.out!;
    out.textContent = shown;
    host.className = "";
    host.append(out);
  } else if (view.show === "text") {
    host.className = styles.text!;
    host.textContent = shown;
  } else {
    host.textContent = shown;
    if (opts.onChoose) {
      const choose = document.createElement("button");
      choose.type = "button";
      choose.className = `fx-btn fx-btn-ghost fx-btn-xs ${styles.choose}`;
      choose.textContent = "Choose the record";
      choose.setAttribute("aria-label", `Choose the record ${shown} names in ${productOf(view.app).name}`);
      choose.addEventListener("mousedown", (event) => event.preventDefault());
      choose.addEventListener("click", (event) => {
        event.preventDefault();
        opts.onChoose?.();
      });
      host.append(choose);
    }
  }
}
