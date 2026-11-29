"use client";
import { createContext, useContext, type ReactNode } from "react";
import type { Strings } from "@codefoxai/pampas-core";
// App-level default for the API origin: `useForm`'s `baseUrl` option wins over this when
// both exist; the provider only fills the gap for hosts that mount many forms.
export const PampasBaseUrlContext = createContext<string | null>(null);
export function PampasProvider({ baseUrl, children }: { baseUrl: string; children: ReactNode }) {
  return <PampasBaseUrlContext.Provider value={baseUrl}>{children}</PampasBaseUrlContext.Provider>;
}
export const StringsContext = createContext<Strings | null>(null);
export function useStrings(): Strings { const s = useContext(StringsContext); if (!s) throw new Error("Strings context missing"); return s; }
export const PreviewFieldClickContext = createContext<((fieldId: string) => void) | null>(null);
export function usePreviewFieldClick() { return useContext(PreviewFieldClickContext); }
// Upload capability rides context, not FieldProps: `null` = preview mode — the widget renders
// with its buttons, chosen files show as inert rows, and nothing commits or hits the network (§6).
// `report` (optional) is the widget telling the form how many of a field's rows are still
// uploading or failed — the form refuses Next / Submit while any are, rather than dropping them.
export interface UploadHandle {
  upload(fieldId: string, file: File, onProgress: (sentBytes: number, totalBytes: number) => void): Promise<{ fileId: string; name: string; size: number }>;
  /** Releases a committed file on the server so it stops counting toward the field's max files. Rejects with ApiError. */
  remove?(fileId: string): Promise<void>;
  report?(fieldId: string, unsettled: number): void;
}
export const UploadContext = createContext<UploadHandle | null>(null);
export function useUpload() { return useContext(UploadContext); }
// AI text help (grammar fix) rides context like Upload: `null` = unavailable
// (preview mode, no provider on the instance, or the form opted out) — the field
// simply renders no assist button. A non-null handle round-trips one answer's
// text through the host's /assist route and resolves the corrected text.
export interface AssistHandle { fix(text: string, fieldType: string): Promise<string> }
export const AssistContext = createContext<AssistHandle | null>(null);
export function useAssist() { return useContext(AssistContext); }
// "Sign on my phone" rides context like Upload: `null` = the host has no draft to
// hand off from (preview), or the instance cannot offer it (no TLS) — the signature
// field simply renders no phone link.
export interface HandoffHandle {
  mint(fieldId: string): Promise<{ id: string; url: string; expiresAt: string; qrSvg: string }>;
  status(handoffId: string): Promise<{ state: "pending" | "captured" | "consumed" | "discarded"; pngBase64?: string }>;
  decide(handoffId: string, decision: "accept" | "discard"): Promise<void>;
}
export const HandoffContext = createContext<HandoffHandle | null>(null);
export function useHandoff() { return useContext(HandoffContext); }
