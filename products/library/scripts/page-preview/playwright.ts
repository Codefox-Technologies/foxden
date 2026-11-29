/**
 * Playwright, for the scripts that look at a page in three browser engines (page-preview.ts, seal-probe.ts). It is
 * not one of the Library's dependencies, so it is found where the caller says one is installed, and only the part of
 * it these scripts use is described here.
 */
import path from "node:path";
import { pathToFileURL } from "node:url";

export interface PwPage {
  on(event: "console", heard: (m: { type(): string; text(): string }) => void): void;
  on(event: "pageerror", heard: (e: Error) => void): void;
  on(event: "response", heard: (r: { status(): number; url(): string }) => void): void;
  goto(url: string): Promise<unknown>;
  waitForSelector(selector: string, options: { timeout: number }): Promise<unknown>;
  waitForLoadState(state: "networkidle", options: { timeout: number }): Promise<void>;
  waitForTimeout(ms: number): Promise<void>;
  getAttribute(selector: string, name: string): Promise<string | null>;
  screenshot(options: { path: string }): Promise<unknown>;
  /** A script run in every document of the page before its own, frames included. */
  addInitScript(script: string): Promise<void>;
  evaluate<T>(expression: string): Promise<T>;
  url(): string;
}
export interface PwContext {
  newPage(): Promise<PwPage>;
  pages(): PwPage[];
  close(): Promise<void>;
}
interface PwEngine {
  launch(): Promise<{ newContext(options?: object): Promise<PwContext>; close(): Promise<void> }>;
}
export type Engine = "chromium" | "firefox" | "webkit";
export type Playwright = Record<Engine, PwEngine> & { devices: Record<string, object> };

export async function playwright(dir: string | undefined): Promise<Playwright> {
  // A name the type checker does not follow: the package is not installed here.
  const from = dir ? pathToFileURL(path.join(path.resolve(dir), "index.mjs")).href : "playwright";
  try {
    return (await import(from)) as Playwright;
  } catch {
    throw new Error("This needs Playwright, which is not one of the Library's dependencies. Say where one is installed with its three browsers: --playwright <the playwright package's folder>, or PLAYWRIGHT_PATH.");
  }
}
