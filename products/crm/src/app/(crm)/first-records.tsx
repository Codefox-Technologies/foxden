import { FileSpreadsheet, Mail, UserRoundPlus } from "lucide-react";
import { Card } from "@brand/react/controls";
import { CardHeader } from "@brand/react/Card";
import { SettingsRow } from "@brand/react/Frame";
import { features } from "@/config/env";
import type { PageKey } from "@/modules/settings/pages";
import { recordWords } from "@/lib/record-words";

export async function FirstRecords({ hidden }: { hidden: ReadonlySet<PageKey> }) {
  const w = await recordWords();
  const mailbox = features.google() || features.microsoftConnect();
  return (
    <Card>
      <CardHeader title="Start with the people you sell to" subtitle="These cards count what you put in. Any one of these is enough to begin." ruled />
      <ul aria-label="Ways to begin">
        {!hidden.has("leads") && <li><SettingsRow href="/import?type=leads" icon={<FileSpreadsheet size={18} />} label="Bring in a list" hint={w("Leads from a spreadsheet, saved as CSV. Companies, contacts and opportunities come in the same way.")} /></li>}
        {!hidden.has("leads") && <li><SettingsRow href="/leads?new=1" icon={<UserRoundPlus size={18} />} label={w("Add a lead")} hint="One person or company you want to talk to." /></li>}
        {mailbox && <li><SettingsRow href="/settings/integrations" icon={<Mail size={18} />} label="Connect your mailbox and calendar" hint="Mail and meetings with the people you add then show on their page." /></li>}
      </ul>
    </Card>
  );
}
