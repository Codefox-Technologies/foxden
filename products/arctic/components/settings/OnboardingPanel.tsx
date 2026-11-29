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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/" className={buttonClass({ variant: "secondary", size: "sm" })}>Open workspace</Link>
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
            <p className="mt-2 text-sm text-muted">Use a disposable meeting and test speech. Tell participants that the assistant records the meeting. Review who can see it before starting.</p>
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
        <Card title="Make it useful for your team" subtitle="These choices can wait until after the first transcript.">
          <div className="space-y-5 p-4 text-sm">
            <div><h2 className="font-medium text-foreground">Invite your team</h2>
              <p className="mb-2 mt-1 text-muted">{facts.membershipUrl ? "Membership is managed in your existing directory. Arctic keeps its workspace roles and sharing controls." : "Invite colleagues from Workspace settings, then share the invitation link. Arctic does not email the invitation automatically."}</p>
              {facts.namedAdmin && (facts.membershipUrl
                ? <a href={facts.membershipUrl} className={buttonClass({ size: "sm" })}>Open your directory</a>
                : <Link href="/settings/workspace" className={buttonClass({ size: "sm" })}>Manage your team</Link>)}
            </div>
            <div><h2 className="font-medium text-foreground">Calendar · optional</h2>
              <p className="mb-2 mt-1 text-muted">{facts.calendarConnected ? "Your calendar is connected. Review automatic joining and sharing in Calendar settings." : "Paste a meeting link to start. Connect a calendar later, then choose which meetings the assistant joins and who can see them."}</p>
              <Link href="/settings/calendar" className={buttonClass({ size: "sm" })}>Calendar settings</Link>
            </div>
            <div><h2 className="font-medium text-foreground">Assistant account · only if needed</h2>
              <p className="mb-2 mt-1 text-muted">Try guest access first. If the meeting requires a signed-in assistant, use the existing connection flow. Calendar permission does not sign the assistant into a meeting.</p>
              <Link href="/connect" className={buttonClass({ size: "sm" })}>Connect an assistant account</Link>
            </div>
            <div><h2 className="font-medium text-foreground">AI summaries · optional</h2>
              <p className="mb-2 mt-1 text-muted">{facts.ai === "admin" ? "Codefox Admin controls AI models, keys and limits. This is a configuration check; the first summary still needs testing." : "AI summaries are not configured: connect Arctic to Codefox Admin to turn them on. You can still verify meeting capture and transcription."}</p>
              {facts.aiUrl && <a href={facts.aiUrl} className={buttonClass({ size: "sm" })}>AI in Codefox Admin</a>}
            </div>
          </div>
        </Card>
        <p className="text-sm leading-relaxed text-muted">For an assisted installation, review these checks with your Codefox contact, then have the customer's Owner sign in and repeat the test. Backup recovery and updates need a separate server acceptance check.</p>
      </>}
      {meetingOpen && <NewMeetingDialog authConfigured={facts?.namedAdmin ?? false} orgLabel={orgLabel}
        onClose={() => setMeetingOpen(false)} onCreated={(meeting) => router.push(`/?meeting=${encodeURIComponent(meeting.id)}`)} />}
    </div>
  );
}
