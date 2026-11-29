"use client";

import { useSearchParams } from "next/navigation";
import { BellOff, BellRing } from "lucide-react";
import { Popup } from "@/components/popup";
import { NewLeadAlertsForm } from "@/components/new-lead-alerts-form";

export type AlertsSetup = {
  mine: boolean;
  team: boolean;
  admin: boolean;
  /** The instance's word for a lead, lower case. */
  lead: string;
  title: string;
  sources?: { options: Array<{ value: string; label: string }>; checked: string[] };
  partners?: boolean;
};

/**
 * The new-lead alerts at the sidebar's foot (Corwin: Settings
 * holds the model and the process only; it was a Settings form): your own
 * switch, and for an admin the sources, with a pointer to the bells that hold
 * the team's rules. An alert's "Stop these alerts" lands on
 * `?alerts=new-leads`, which opens it wherever the person is.
 */
export function AlertsButton({ alerts }: { alerts: AlertsSetup }) {
  const asked = useSearchParams().get("alerts") === "new-leads";
  const on = alerts.mine && alerts.team;
  return (
    <Popup
      // Opened afresh when the address asks for it, as a link from Settings does.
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
