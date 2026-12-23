"use client";
/**
 * The `[[` picker's half for records in other products. Typing `[[fennec:`, `[[arctic:` or `[[corsac:`
 * searches that product as the writer, 250 ms after the last key; choosing one writes
 * `[[fennec:deal/<id>|<title>]]`. Only products whose links are live are offered. A record is never
 * resolved by name, and nothing calls another product inside the write path.
 */
import type { ReactNode } from "react";
import type { PickableRecord, SuiteProductView } from "@/lib/suite/links";
import type { SuiteLinks } from "./SuiteLink";
import styles from "./suite.module.css";
import { SuiteHead } from "@/packages/brand/react/SuiteHead";

const FIND_DEBOUNCE_MS = 250;

export type SuiteChoice =
  | ({ kind: "record"; app: SuiteProductView["app"] } & PickableRecord)
  | { kind: "product"; prefix: string; title: string }
  | { kind: "note"; title: string };

export function recordQuery(query: string, products: readonly SuiteProductView[]): { product: SuiteProductView; q: string } | null {
  const colon = query.indexOf(":");
  if (colon < 1) return null;
  const product = products.find((p) => p.live && p.prefix === query.slice(0, colon).toLowerCase());
  return product ? { product, q: query.slice(colon + 1).trim() } : null;
}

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

export async function recordChoices(store: SuiteLinks, product: SuiteProductView, q: string, signal?: AbortSignal): Promise<SuiteChoice[]> {
  if (!q) return [{ kind: "note", title: `Type a name to search ${product.name}` }];
  if (!(await wait(FIND_DEBOUNCE_MS, signal))) return [];
  const records = await store.source.find(product.prefix, q, signal);
  if (signal?.aborted) return [];
  return records.length ? records.map((r) => ({ kind: "record", app: product.app, ...r })) : [{ kind: "note", title: `Nothing in ${product.name} you can see matches` }];
}

export function choiceRow(choice: SuiteChoice, products: readonly SuiteProductView[]): { title: ReactNode; hint: string } {
  if (choice.kind === "record") {
    return {
      title: (
        <span className={styles.option}>
          <SuiteHead app={choice.app} size={16} className={styles.mark} />
          <span className={styles.optionTitle}>{choice.title}</span>
        </span>
      ),
      hint: choice.detail ?? choice.type,
    };
  }
  if (choice.kind === "product") return { title: choice.title, hint: `${choice.prefix}:` };
  return { title: choice.title, hint: "" };
}
