"use client";
export interface LocalDraft { resumeToken: string; answers: Record<string, unknown>; currentPageId: string; updatedAt: string }
const key = (formKey: string) => `pampas:draft:${formKey}`;
// `keep=0` in embed mode (a form framed on another site): the draft lives in this page's memory only, never in localStorage,
// so a company's site that frames the form keeps its privacy sentence exact. Set once, before the form mounts.
let memoryOnly = false;
const memory = new Map<string, LocalDraft>();
export function setDraftMemoryOnly(on: boolean): void { memoryOnly = on; }
export function readLocal(formKey: string): LocalDraft | null { if (memoryOnly) return memory.get(formKey) ?? null; try { const raw = globalThis.localStorage?.getItem(key(formKey)); return raw ? (JSON.parse(raw) as LocalDraft) : null; } catch { return null; } }
export function writeLocal(formKey: string, d: LocalDraft): void { if (memoryOnly) { memory.set(formKey, d); return; } try { globalThis.localStorage?.setItem(key(formKey), JSON.stringify(d)); } catch { /* partitioned storage: resume-by-email covers this in Plan 6 */ } }
export function clearLocal(formKey: string): void { if (memoryOnly) { memory.delete(formKey); return; } try { globalThis.localStorage?.removeItem(key(formKey)); } catch { /* ignore */ } }

// §9 respondent session (recipient mode): sessionStorage-scoped — dies with the tab, like
// the password proof. Read/written only from effects and handlers (SSR-safe).
const SESSION_KEY = "pampas:rss";
export function readSession(): string | null { try { return globalThis.sessionStorage?.getItem(SESSION_KEY) ?? null; } catch { return null; } }
export function writeSession(token: string): void { try { globalThis.sessionStorage?.setItem(SESSION_KEY, token); } catch { /* partitioned storage — the session still lives in memory for this mount */ } }
export function clearStoredSession(): void { try { globalThis.sessionStorage?.removeItem(SESSION_KEY); } catch { /* ignore */ } }
