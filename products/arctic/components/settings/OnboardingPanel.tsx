"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { Button, Card, Chip, buttonClass } from "@brand/react/controls";
import { SkeletonCard } from "@brand/react/Skeleton";
import { NewMeetingDialog } from "@/components/NewMeetingDialog";
import { useBrand } from "@/components/Providers";
import { orgLabelFrom } from "@/lib/utils";
import { canTestMeeting, setupChecks, type SetupFacts } from "@/lib/onboarding-core";
import { withBasePath } from "@codefox/shared/http/base-path";

export function OnboardingPanel() {
  const router = useRouter();
  const brand = useBrand();
  const { data: session } = useSession();
  const orgLabel = orgLabelFrom(session?.user?.email, session?.user?.orgId, brand.orgName);
  const [facts, setFacts] = useState<SetupFacts | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [meetingOpen, setMeetingOpen] = useState(false);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/settings/onboarding", { cache: "no-store", signal });
      if (!res.ok) throw new Error(res.status === 403 ? "Only a person who can manage Arctic can check workspace setup." : "Could not check setup. Try again.");
      const data = await res.json() as SetupFacts;
      if (!signal?.aborted) setFacts(data);
    } catch (err) {
      if (!signal?.aborted) {
        setFacts(null);
        setError(err instanceof Error ? err.message : "Could not check setup. Try again.");
      }
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Link href="/" className={buttonClass({ variant: "secondary", size: "sm" })}>Open Arctic</Link>
        <Button size="sm" disabled={busy} onClick={() => void refresh()}>{busy ? "Checking…" : "Check again"}</Button>
      </div>
      <p className="sr-only" role="status">{busy ? "Checking workspace setup" : "Setup check finished"}</p>
      {error && <p role="alert" className="text-sm text-foreground">{error}</p>}
      {!facts && busy && <SkeletonCard lines={4} />}
      {facts && <>
        <Card title="Before your first meeting">
          <ol className="divide-y divide-border">
            {setupChecks(facts).map((check) => (
              <li key={check.id} className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-medium text-foreground">{check.title}</h2>
                  <Chip tone={check.state === "ready" ? "success" : check.state === "action" ? "warning" : "neutral"}>
                    {check.state === "ready" ? "Checked" : check.state === "action" ? "Needs attention" : "Next step"}
                  </Chip>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-muted">{check.detail}</p>
              </li>
            ))}
          </ol>
          <div className="border-t border-border p-4">
            {facts.firstMeetingId
              ? <Link className={buttonClass({ variant: "primary" })} href={`/?meeting=${encodeURIComponent(facts.firstMeetingId)}`}>Review your transcript</Link>
              : <Button variant="primary" disabled={busy || !canTestMeeting(facts)} onClick={() => setMeetingOpen(true)}>Start a test meeting</Button>}
            {!facts.firstMeetingId && <p className="mt-2 text-sm text-muted">Use a disposable meeting and test speech. Tell participants that the assistant records the meeting. Review who can see it before starting.</p>}
          </div>
        </Card>
        {!facts.namedAdmin && <Card title="Set up personal sign-in">
          <div className="space-y-3 p-4 text-sm leading-relaxed text-muted">
            <p>Whoever runs your server can connect this installation to your organization&apos;s Codefox Admin, or configure its own sign-in provider. Sign in with the manager email supplied during installation: that account can manage Arctic. The first visitor does not automatically get that level.</p>
            <p>Identity settings are applied to the server environment, and the app restarted. A sign-in provider cannot be added from Settings.</p>
            <p>After configuration, sign in with that account and return here. Your team members will go straight to their workspace.</p>
            <a href={withBasePath("/onboarding")} className={buttonClass({ size: "sm" })}>Reload after configuration</a>
          </div>
        </Card>}
      </>}
      {meetingOpen && <NewMeetingDialog authConfigured={facts?.namedAdmin ?? false} orgLabel={orgLabel}
        onClose={() => setMeetingOpen(false)} onCreated={(meeting) => router.push(`/?meeting=${encodeURIComponent(meeting.id)}`)} />}
    </div>
  );
}
