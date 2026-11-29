"use client";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/packages/brand/react/controls";

type Phase = "loading" | "ready" | "stopped" | "not_found" | "error";

// A stop token's shape (lib/recipients/tokens.ts stopToken): `<recipient id>.<base64url HMAC>`. Only the
// shape is checked here, so a mistyped or truncated link says so instead of offering a button; the
// signature is still the server's alone to judge, and its answer stays the same either way (no oracle).
const STOP_TOKEN_SHAPE = /^rcp_[A-Za-z0-9]+\.[A-Za-z0-9_-]{43}$/;

export function StopPage() {
  const [phase, setPhase] = useState<Phase>("loading");
  const [busy, setBusy] = useState(false);
  // The token lives in memory ONLY — never in the URL after mount, never in
  // props, never in the SSR HTML, and (unlike /rights) never in
  // sessionStorage: this is a one-shot page.
  const tokenRef = useRef<string | null>(null);

  useEffect(() => {
    const m = location.pathname.match(/^\/stop\/(.+)$/);
    let tok: string | null = null;
    if (m) {
      try {
        tok = decodeURIComponent(m[1]);
      } catch {
        // malformed %-encoding — same not_found state as no token
      }
    }
    if (tok !== null) history.replaceState(null, "", "/stop"); // tokenless URL immediately
    if (tok !== null && STOP_TOKEN_SHAPE.test(tok)) {
      tokenRef.current = tok;
      setPhase("ready");
    } else {
      setPhase("not_found");
    }
  }, []);

  async function onStop() {
    const tok = tokenRef.current;
    if (!tok || busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/public/recipients/stop", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: tok }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setPhase("stopped");
    } catch {
      setPhase("error");
    } finally {
      setBusy(false);
    }
  }

  if (phase === "loading") return null; // one pre-mount frame
  if (phase === "not_found") {
    return (
      <Card title="This link is no longer valid">
        <p className="text-muted">
          Open the link in your most recent reminder email to stop reminders.
        </p>
      </Card>
    );
  }
  if (phase === "stopped") {
    return (
      <Card title="Reminders stopped">
        <p className="text-muted">You won&apos;t receive further reminders.</p>
      </Card>
    );
  }
  if (phase === "error") {
    return (
      <Card title="Something went wrong">
        <p className="text-muted">
          We couldn&apos;t stop reminders just now. Open the link from your email to try again.
        </p>
      </Card>
    );
  }
  return (
    <Card title="Stop reminders for this form?">
      <p className="text-muted">You&apos;ll no longer get reminder emails about it.</p>
      <div className="mt-4">
        <Button variant="primary" onClick={onStop} loading={busy} loadingLabel="Stopping…">Stop reminders</Button>
      </div>
    </Card>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-md rounded-lg border border-border bg-card p-5 shadow-md sm:p-7">
      <h1 className="font-heading text-xl font-semibold">{title}</h1>
      <div className="mt-2">{children}</div>
    </div>
  );
}
