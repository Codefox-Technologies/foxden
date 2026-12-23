"use client";
import { useEffect, useSyncExternalStore } from "react";
import Link from "next/link";
import { Switch } from "@brand/react/Choice";
import { Alert } from "@brand/react/Notice";
import { Button } from "@brand/react/controls";
import { loadSecretVault, useSecretVault } from "@/lib/secret/client";
import { preloadSecretModel, secretCaptureSupported } from "@/lib/secret/capture";

const never = () => () => {};

/** Assumed so until the page has loaded. */
export const useSecretCaptureSupported = () => useSyncExternalStore(never, secretCaptureSupported, () => true);

export const useSecretVaultOpen = () => useSecretVault().phase === "open";

export function SecretCapturePane({ mic, onMicChange }: { mic: boolean; onMicChange: (on: boolean) => void }) {
  const supported = useSecretCaptureSupported();
  const { phase } = useSecretVault();
  const open = phase === "open";

  // The dialog can open where nothing has asked the server about the vault yet.
  useEffect(() => {
    if (phase === "unknown") loadSecretVault().catch(() => {});
  }, [phase]);
  // Fetched while the person reads, so Start does not wait for it.
  useEffect(() => {
    if (open && supported) preloadSecretModel();
  }, [open, supported]);

  if (!supported) {
    return (
      <Alert size="sm" tone="warning" live="off">
        This needs Chrome or Edge on a computer. Open this page there, or send the notetaker instead.
      </Alert>
    );
  }
  return (
    <>
      <p className="text-sm leading-relaxed text-muted">
        No bot joins. Open the meeting in another tab, then choose that tab and leave &ldquo;Also share tab audio&rdquo; on. The words are written
        down on this computer and locked with your passkey before they are saved, so only you can read them. There are no AI notes or sharing.
      </p>
      {phase === "unknown" ? null : !open && (
        <Alert
          className="mt-4"
          size="sm"
          tone="warning"
          live="off"
          action={
            <Button asChild size="sm" variant="secondary">
              <Link href="/encrypted">{phase === "none" ? "Set up" : "Unlock"}</Link>
            </Button>
          }
        >
          {phase === "none" ? "Set up encrypted meetings first. It takes a passkey." : "Unlock your encrypted meetings first."}
        </Alert>
      )}
      <Switch
        className="mt-4"
        checked={mic}
        onChange={(e) => onMicChange(e.target.checked)}
        label="Include my microphone"
        description="Muting yourself in the meeting does not mute you here. Headphones work best."
      />
      <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
        Nobody in the meeting sees a notetaker, so tell them you are transcribing. The speech model downloads once from Hugging Face, and nothing is sent
        back. Keep this tab open until you stop.
      </p>
    </>
  );
}
