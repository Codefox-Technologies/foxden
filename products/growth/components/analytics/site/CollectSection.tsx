import { CodeBlock } from "@/packages/brand/react/CodeBlock";
import { CopyRow } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/components/settings/Section";
import { ReadOnlyNote } from "@/packages/brand/react/Notice";
import type { trackedSites } from "@/lib/db/schema/revenue";
import { COLLECT_AUTO } from "@/lib/analytics/site-collect";
import { COLLECT_WORDS } from "@/lib/analytics/words";
import { saveCollectAction } from "../actions";
import { CollectSwitch, FileEndings } from "./CollectForms";

type Row = typeof trackedSites.$inferSelect;

export function CollectSection({ site, manager }: { site: Row; manager: boolean }) {
  const save = saveCollectAction.bind(null, site.id);
  const readOnly = !manager || site.archivedAt !== null;
  const switches = [
    { name: "events", checked: site.collectEvents, ...COLLECT_WORDS.switches.events },
    ...COLLECT_AUTO.map((k) => ({ name: k, checked: site.collectAuto.includes(k), ...COLLECT_WORDS.switches[k] })),
    { name: "engagement", checked: site.collectEngagement, ...COLLECT_WORDS.switches.engagement },
  ];
  return (
    <>
      <SettingsSection id="collect" title={COLLECT_WORDS.title} description={COLLECT_WORDS.line}>
        <div className="growth-stack">
          {readOnly && site.archivedAt === null ? <ReadOnlyNote>A person who can manage this site changes what its script collects.</ReadOnlyNote> : null}
          {switches.map((s) => (
            <CollectSwitch key={s.name} name={s.name} label={s.label} description={s.line} checked={s.checked} save={save} readOnly={readOnly} />
          ))}
          {site.collectAuto.includes("download") ? <FileEndings label={COLLECT_WORDS.endings} value={site.fileEndings} save={save} readOnly={readOnly} /> : null}
        </div>
      </SettingsSection>
      {site.collectEvents ? (
        <SettingsSection id="send-actions" title={COLLECT_WORDS.sendTitle} description={COLLECT_WORDS.sendLine}>
          <div className="growth-stack">
            <CopyRow label="Mark a button or link" hint="Add the attribute to anything a visitor presses; each data-signup-event-<key> is a property." value={COLLECT_WORDS.attribute} />
            <CopyRow label="Before your own code calls it" hint="Put this line before any call, so a call made before the script has loaded waits for it." value={COLLECT_WORDS.stub} />
            <CodeBlock label="A call from your own code" language="JavaScript" code={COLLECT_WORDS.call} />
            <p className="growth-muted">{COLLECT_WORDS.rules}</p>
          </div>
        </SettingsSection>
      ) : null}
    </>
  );
}
