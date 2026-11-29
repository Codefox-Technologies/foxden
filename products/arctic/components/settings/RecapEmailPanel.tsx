"use client";
import { useEffect, useState } from "react";
import { Mail } from "lucide-react";
import { Chip } from "@brand/react/controls";
import { Switch } from "@brand/react/Choice";
import { SkeletonCard } from "@brand/react/Skeleton";
import { toast } from "@brand/react/Toaster";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { useAppConfig } from "./config";

interface RecapState {
  available: boolean;
  reason?: "no_transport" | "no_database";
  enabled: boolean;
  invitees: boolean;
}

const SUBTITLE = "A short recap by email once the notes of a meeting you own are ready. You decide who gets it; the people you invite have no setting of their own.";

const UNAVAILABLE: Record<NonNullable<RecapState["reason"]>, string> = {
  no_transport:
    "This install cannot send email yet. Whoever runs the server can connect a mail provider in Server setup.",
  no_database: "Recap emails need the install's database, and this one runs without it.",
};

/**
 * The owner's recap switches (lib/recap-email.ts), both off until the owner
 * turns them on; when the install cannot send mail the switch is
 * replaced by the reason, rather than offered and then silently ignored.
 *
 * Mail is the server's to set up. With Codefox Admin connected the reason
 * points to Admin's Workspace setup, as `SetupPointer` does, instead of
 * naming keys; an Arctic running alone keeps the key names.
 */
export function RecapEmailPanel() {
  const cfg = useAppConfig();
  const [state, setState] = useState<RecapState | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/settings/recap-email", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then(setState)
      .catch(() => setState(null))
      .finally(() => setLoaded(true));
  }, []);

  if (!loaded) return <SkeletonCard lines={1} />;

  if (!state?.available) {
    return (
      <SettingsGroup title="Recap email" description={SUBTITLE} className="mb-8 last:mb-0">
        <SettingsRow
          icon={<Mail className="h-4 w-4" />}
          label="Email me a recap of meetings I own"
          hint={
            state?.reason === "no_transport" && cfg?.adminSetupUrl ? (
              <>
                This install cannot send email yet. Whoever runs the server can connect a mail provider in Server
                setup, once for every product on this server.{" "}
                <a href={cfg.adminSetupUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                  Open Server setup
                </a>
              </>
            ) : state?.reason ? (
              UNAVAILABLE[state.reason]
            ) : (
              "Couldn't load this setting. Reload to try again."
            )
          }
        >
          <Chip tone="warning">Unavailable</Chip>
        </SettingsRow>
      </SettingsGroup>
    );
  }

  const on = state.enabled;
  const toggle = async (key: "enabled" | "invitees") => {
    const next = !state[key];
    setState({ ...state, [key]: next });
    setBusy(true);
    try {
      const r = await fetch("/api/settings/recap-email", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [key]: next }),
      });
      if (!r.ok) throw new Error(String(r.status));
    } catch {
      setState((s) => (s && s[key] === next ? { ...s, [key]: !next } : s));
      toast("Couldn't save your recap setting. Try again.", { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsGroup title="Recap email" description={SUBTITLE} className="mb-8 last:mb-0">
      <SettingsRow
        icon={<Mail className="h-4 w-4" />}
        label="Email me a recap of meetings I own"
        hint="The TL;DR, decisions and action items, with a link back to the meeting. One email per meeting."
      >
        <Switch
          checked={on}
          aria-label="Email me a recap of meetings I own"
          onCheckedChange={() => void toggle("enabled")}
          disabled={busy}
        />
      </SettingsRow>
      <SettingsRow
        icon={<Mail className="h-4 w-4" />}
        label="Also email it to the people I invite from this workspace"
        hint="Off by default. Only invitees who are members of this workspace, did not decline and can open the meeting; never anyone outside it. A private meeting's recap goes to you alone."
      >
        <Switch
          checked={state.invitees}
          aria-label="Also email it to the people I invite from this workspace"
          onCheckedChange={() => void toggle("invitees")}
          disabled={busy}
        />
      </SettingsRow>
    </SettingsGroup>
  );
}
