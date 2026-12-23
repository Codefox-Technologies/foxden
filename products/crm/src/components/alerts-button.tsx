"use client";

import { useSearchParams } from "next/navigation";
import { BellOff, BellRing } from "lucide-react";
import { Popup } from "@/components/popup";
import { NewLeadAlertsForm } from "@/components/new-lead-alerts-form";

export type AlertsSetup = {
  mine: boolean;
  team: boolean;
  admin: boolean;
  lead: string;
  title: string;
  sources?: { options: Array<{ value: string; label: string }>; checked: string[] };
  partners?: boolean;
};

/**
 * Your own switch, and for an admin the sources. An alert's "Stop these alerts" lands on
 * `?alerts=new-leads`, which opens this wherever the person is.
 */
export function AlertsButton({ alerts }: { alerts: AlertsSetup }) {
  const asked = useSearchParams().get("alerts") === "new-leads";
  const on = alerts.mine && alerts.team;
  return (
    <Popup
      // Opened afresh when the address asks for it.
      key={asked ? "asked" : "rail"}
      variant="icon"
      className="rail-alerts fx-rail-icon-btn"
      icon={on ? <BellRing size={16} aria-hidden /> : <BellOff size={16} aria-hidden />}
      ariaLabel={alerts.title}
      title={alerts.title}
      defaultOpen={asked}
    >
      <NewLeadAlertsForm mine={alerts.mine} team={alerts.team} admin={alerts.admin} lead={alerts.lead} sources={alerts.sources} partners={alerts.partners} />
    </Popup>
  );
}
