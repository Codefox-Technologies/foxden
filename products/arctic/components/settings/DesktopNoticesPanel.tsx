"use client";
import { Bell, SlidersHorizontal } from "lucide-react";
import { useSyncExternalStore } from "react";
import { Switch } from "@brand/react/Choice";
import { Button } from "@brand/react/controls";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { askForDesktopPermission, useDesktopNoticePref, useDesktopPermission } from "@brand/react/desktop-notifications";
import { NOTIFICATIONS_MESSAGES as m } from "@brand/react/messages/notifications";
import { getNotificationCommands, subscribeNotificationCommands } from "@brand/react/notification-commands";

/**
 * Settings > Notifications. Which notices reach the bell is chosen in the
 * bell's own settings (the suite's modal, the same in every app), so this page
 * opens that modal rather than drawing the topics a second time. The Desktop
 * switch is here too, as a way in from Settings: it is the same per-browser
 * preference (`useDesktopNoticePref`) the modal's Desktop row writes, so the
 * two can never disagree.
 */
export function DesktopNoticesPanel() {
  const pref = useDesktopNoticePref();
  const permission = useDesktopPermission();
  const blocked = permission === "unsupported" || permission === "denied";
  // The rail's mounted bell, through the palette's registry: it opens the modal on whichever bell is on screen.
  const commands = useSyncExternalStore(subscribeNotificationCommands, getNotificationCommands, () => null);
  return (
    <SettingsGroup
      title="Notifications"
      description="Arctic tells you when a notetaker cannot join one of your meetings, when a meeting is shared with you, and when your notes are ready."
      className="mb-8 last:mb-0"
    >
      <SettingsRow
        icon={<SlidersHorizontal className="h-4 w-4" />}
        label={m.settings}
        hint="Choose which of these reach your bell, at the top of the sidebar."
      >
        <Button variant="secondary" size="sm" disabled={!commands?.openSettings} onClick={() => commands?.openSettings?.()}>
          Open
        </Button>
      </SettingsRow>
      <SettingsRow
        icon={<Bell className="h-4 w-4" />}
        label={m.desktopTitle}
        hint={permission === "unsupported" ? m.desktopUnsupported : permission === "denied" ? m.desktopBlocked : m.desktopHint}
      >
        <Switch
          checked={pref.enabled && permission === "granted"}
          aria-label={m.desktopTitle}
          disabled={blocked}
          onCheckedChange={(on) => {
            if (on && permission === "default") void askForDesktopPermission().then(() => pref.setEnabled(true));
            else pref.setEnabled(on);
          }}
        />
      </SettingsRow>
    </SettingsGroup>
  );
}
