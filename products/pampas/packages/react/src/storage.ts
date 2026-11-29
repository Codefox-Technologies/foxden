"use client";
export interface LocalDraft { resumeToken: string; answers: Record<string, unknown>; currentPageId: string; updatedAt: string }
const key = (formKey: string) => `pampas:draft:${formKey}`;
export function readLocal(formKey: string): LocalDraft | null { try { const raw = globalThis.localStorage?.getItem(key(formKey)); return raw ? (JSON.parse(raw) as LocalDraft) : null; } catch { return null; } }
export function writeLocal(formKey: string, d: LocalDraft): void { try { globalThis.localStorage?.setItem(key(formKey), JSON.stringify(d)); } catch { /* partitioned storage — resume-by-email covers this in Plan 6 */ } }
export function clearLocal(formKey: string): void { try { globalThis.localStorage?.removeItem(key(formKey)); } catch { /* ignore */ } }

// §9 respondent session (recipient mode): sessionStorage-scoped — dies with the tab, like
// the password proof. Read/written only from effects and handlers (SSR-safe).
const SESSION_KEY = "pampas:rss";
export function readSession(): string | null { try { return globalThis.sessionStorage?.getItem(SESSION_KEY) ?? null; } catch { return null; } }
export function writeSession(token: string): void { try { globalThis.sessionStorage?.setItem(SESSION_KEY, token); } catch { /* partitioned storage — the session still lives in memory for this mount */ } }
export function clearStoredSession(): void { try { globalThis.sessionStorage?.removeItem(SESSION_KEY); } catch { /* ignore */ } }
