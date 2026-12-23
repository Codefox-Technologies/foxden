"use client";

import { attempt } from "@/lib/ui/attempt";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button, Input } from "@/packages/brand/react/controls";
import { toast } from "@/packages/brand/react/toast-store";
import { createDashboardAction } from "@/app/(work)/dashboards/actions";
import { Plus } from "lucide-react";
import { ICON_SM } from "@/components/ui/icons";

export function NewDashboardForm({ canShare }: { canShare: boolean }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const [pending, start] = useTransition();
  return (
    <form
      className="db-card db-new" aria-label="New dashboard"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await attempt(createDashboardAction({ name, visibility: shared ? "workspace" : "personal" }));
          if (r.error || !r.data) { toast(r.error ?? "That didn't work.", { tone: "danger" }); return; }
          router.push(`/dashboards/${r.data.id}`);
        });
      }}
    >
      <span className="db-new-title"><Plus {...ICON_SM} aria-hidden />New dashboard</span>
      <Input id="new-dashboard-name" aria-label="Dashboard name" placeholder="Name it" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} required />
      {canShare && (
        <label className="db-check"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> Share with the workspace</label>
      )}
      <Button type="submit" variant="primary" size="sm" disabled={pending || !name.trim()}>Create dashboard</Button>
    </form>
  );
}
