"use client";
import { RouteError } from "@/packages/brand/react/Notice";

export default function SettingsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError title="This settings screen stopped working" error={error} reset={reset}
    hint="Nothing was lost: settings are kept on the server, so trying again is safe. The menu still opens every other screen."
    links={[{ href: "/admin", label: "Open Settings" }]} />;
}
