"use client";
import { Alert } from "@brand/react/Notice";
import { useAppConfig } from "./config";

/**
 * With Codefox Admin connected, the suite's server settings are shown in one place: Admin's Workspace setup
 * (product owner). This page keeps what is Arctic's own to run; the note says
 * where the rest is. Draws nothing on an Arctic running alone.
 */
export function SetupPointer() {
  const cfg = useAppConfig();
  if (!cfg?.adminSetupUrl) return null;
  return (
    <Alert tone="info" size="sm" title="Codefox Admin shows the whole server&rsquo;s setup">
      Sign-in, email, AI and the links between products are set up once for every product on this server. Codefox
      Admin lists what is set up and what is missing.{" "}
      <a href={cfg.adminSetupUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">
        Open Server setup
      </a>
    </Alert>
  );
}
