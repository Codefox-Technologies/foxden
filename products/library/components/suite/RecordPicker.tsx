"use client";
/**
 * The `[[` picker's suite half (design §7.6, question 3): linking a record in Fennec, Arctic or Corsac by id.
 *
 * - Typing `[[fennec:`, `[[arctic:` or `[[corsac:` (or choosing "Link a record in Fennec…", which types it) searches
 *   that product with the writer's own find, 250 ms after the last key: companies, contacts and deals, meetings, or
 *   Corsac documents. Choosing one writes `[[fennec:deal/<id>|<title>]]`.
 * - Only products whose links are live are offered; elsewhere `[[fennec:` is text, as before.
 * - A record is never resolved by name, and nothing calls another product inside the write path: the picker runs
 *   before anything is written, as the writer.
 */
import type { ReactNode } from "react";
import type { PickableRecord, SuiteProductView } from "@/lib/suite/links";
import type { SuiteLinks } from "./SuiteLink";
import styles from "./suite.module.css";

/** How long the picker waits after the last key before asking a product. */
export const FIND_DEBOUNCE_MS = 250;

export type SuiteChoice =
  | ({ kind: "record"; app: SuiteProductView["app"] } & PickableRecord)
  | { kind: "product"; prefix: string; title: string }
  | { kind: "note"; title: string };

/** The product a `[[` query searches, and what to search it for, when the query starts with a live product's prefix. */
export function recordQuery(query: string, products: readonly SuiteProductView[]): { product: SuiteProductView; q: string } | null {
  const colon = query.indexOf(":");
  if (colon < 1) return null;
  const product = products.find((p) => p.live && p.prefix === query.slice(0, colon).toLowerCase());
  return product ? { product, q: query.slice(colon + 1).trim() } : null;
}

/** "Link a record in Fennec…" for each live product the query could still be starting to name (all of them when it is empty). */
export function productChoices(query: string, products: readonly SuiteProductView[]): SuiteChoice[] {
  const q = query.trim().toLowerCase();
  return products
    .filter((p) => p.live && (!q || p.prefix.startsWith(q) || p.name.toLowerCase().startsWith(q) || "link a record".startsWith(q)))
    .map((p) => ({ kind: "product", prefix: p.prefix, title: `Link a record in ${p.name}…` }));
}

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(!signal?.aborted), ms);
    signal?.addEventListener("abort", () => (clearTimeout(timer), resolve(false)), { once: true });
  });

/** What the picker lists in a product: its records, or a line saying what to do or that nothing matched. */
export async function recordChoices(store: SuiteLinks, product: SuiteProductView, q: string, signal?: AbortSignal): Promise<SuiteChoice[]> {
  if (!q) return [{ kind: "note", title: `Type a name to search ${product.name}` }];
  if (!(await wait(FIND_DEBOUNCE_MS, signal))) return [];
  const records = await store.source.find(product.prefix, q, signal);
  if (signal?.aborted) return [];
  return records.length ? records.map((r) => ({ kind: "record", app: product.app, ...r })) : [{ kind: "note", title: `Nothing in ${product.name} you can see matches` }];
}

/** One row of the picker: what it shows, and its line on the right. */
export function choiceRow(choice: SuiteChoice, products: readonly SuiteProductView[]): { title: ReactNode; hint: string } {
  if (choice.kind === "record") {
    const mark = products.find((p) => p.app === choice.app)?.mark ?? "";
    return {
      title: (
        <span className={styles.option}>
          <span className={styles.mark} data-mark={mark} aria-hidden="true" />
          <span className={styles.optionTitle}>{choice.title}</span>
        </span>
      ),
      hint: choice.detail ?? choice.type,
    };
  }
  if (choice.kind === "product") return { title: choice.title, hint: `${choice.prefix}:` };
  return { title: choice.title, hint: "" };
}
