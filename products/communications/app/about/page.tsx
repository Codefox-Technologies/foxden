import { originFor } from "@codefox/shared/apps/registry.ts";
import { suiteConnectionsUrl } from "@codefox/shared/mcp/connect.ts";
import { AboutLanding } from "@/components/about/AboutLanding";
import { AboutShell } from "@/components/about/AboutShell";
import { connectorEnabled } from "@/lib/connectors";
import { organisationName } from "@/lib/org";

/* The product's own landing page. It is public on purpose: it explains Culpeo
   to somebody who has not signed in, which is exactly who could not reach it
   while it rendered inside `WorkspaceGate`.

   It wears the shell either way now — `AboutShell` asks for the workspace and
   treats a 401 as an answer rather than a redirect — and the content below is
   server-rendered, so it answers 200 with no session and reads with no
   JavaScript.

   `force-dynamic` for the same reason /login is: ORG_NAME is read from the
   environment at request time, so it must not be baked into a build. */
export const dynamic = "force-dynamic";

export const metadata = {
  title: "About",
  description:
    "Culpeo Agent is self-hosted customer chat: a chat on your site and one shared inbox, with replies the agent drafts and your team sends.",
};

export default function About() {
  const admin = originFor("management", process.env);
  return (
    <AboutShell>
      <AboutLanding orgName={organisationName()} connectionsUrl={admin ? suiteConnectionsUrl(admin) : null} whatsapp={connectorEnabled("whatsapp")} />
    </AboutShell>
  );
}
