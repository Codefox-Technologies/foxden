import { KeyRound, Plus } from "lucide-react";
import { notFound } from "next/navigation";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { suiteConnectionsUrl } from "@codefox/shared/mcp/connect.ts";
import { Popup } from "@/components/popup";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { LINKEDIN_CAPTURE } from "@/modules/integrations/linkedin-capture";
import { listApiKeys } from "@/modules/mcp-keys/service";
import { SettingsPageHeader, SettingsSection, SettingsStack } from "../components";
import { McpKeysTable, NewMcpKey } from "./mcp-keys-client";
import { SETTINGS_HEADS } from "../heads";

export const dynamic = "force-dynamic";

export default async function McpAccessPage() {
  const user = await requireUser();
  if (!LINKEDIN_CAPTURE) notFound();
  // These keys are for the browser extension only. Connecting an assistant is
  // the suite's one page in Admin; with no Admin origin there is nothing to link.
  const adminOrigin = originFor("management", process.env);
  const keys = await listApiKeys(db, user.id);

  return (
    <div>
      <SettingsPageHeader
        icon={KeyRound}
        title={SETTINGS_HEADS.mcp.title}
        description={SETTINGS_HEADS.mcp.description}
      />

      <SettingsStack>
        <SettingsSection
          title="Your keys"
          description={
            adminOrigin ? (
              <>
                Personal keys for the Fennec browser extension. Each acts as you. To connect an assistant, use{" "}
                <a className="underline" href={suiteConnectionsUrl(adminOrigin)}>Connections in Foxden Admin</a>.
              </>
            ) : (
              "Personal keys for the Fennec browser extension. Each acts as you."
            )
          }
          flush
          actions={
            <Popup variant="primary" icon={<Plus className="size-3.5" aria-hidden />} label="New key" title="New key" description="Name it after the client it is for. The key is shown once.">
              <NewMcpKey />
            </Popup>
          }
        >
          <McpKeysTable keys={keys} />
        </SettingsSection>
      </SettingsStack>
    </div>
  );
}
