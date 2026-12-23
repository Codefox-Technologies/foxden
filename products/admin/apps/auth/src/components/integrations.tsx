import { SettingsRow } from "@brand/react/Frame";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { Chip } from "@brand/react/controls";
import { CodeText } from "@brand/react/CodeBlock";
import { AppAction, AppsJoined } from "@brand/react/OtherApp";
import { SuiteHead } from "@brand/react/SuiteHead";
import type { ReactNode } from "react";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { PairRow } from "@/components/just-connected";
import { integrationHint, type ConnectedPair, type IntegrationState, type whatOthersAdd } from "@/lib/integrations";
import { placeOfApp } from "@/modules/today/gather";

const LIST = new Intl.ListFormat("en-GB", { style: "long", type: "conjunction" });

const STATE: Record<IntegrationState, { label: string; tone: "success" | "warning" | "neutral" }> = {
  working: { label: "Working", tone: "success" },
  step: { label: "One step left", tone: "warning" },
  off: { label: "Not connected", tone: "warning" },
  down: { label: "Not answering", tone: "warning" },
  unknown: { label: "Cannot check", tone: "neutral" },
};

export function ConnectedPairs({ pairs, label, acts = false, restart, files = [] }: {
  pairs: readonly ConnectedPair[];
  label: string;
  /** The page has a button that connects the apps, so a row does not also say the command. */
  acts?: boolean;
  restart?: (app: AppId) => ReactNode;
  files?: readonly AppId[];
}) {
  const working = pairs.filter((pair) => pair.state === "working").map((pair) => pair.id);
  return (
    <ul aria-label={label} className="admin-pairs">
      {pairs.map((pair) => {
        const state = STATE[pair.state];
        const item = pair.items.find((one) => one.state === pair.state)!;
        const said = integrationHint(item, placeOfApp);
        const next = acts && said.includes("foxden") ? null : said;
        const at = pair.state === "step" ? item.stepAt : pair.state === "working" ? pair.items.find((one) => one.tryNow)?.tryNow : undefined;
        const origin = at && originFor(at.app, process.env);
        const action = pair.state === "down" && item.silent ? restart?.(item.silent)
          : at && origin ? <AppAction app={at.app} size="sm" href={`${origin}${at.path}`}>{at.label}</AppAction>
          : null;
        return (
          <PairRow key={pair.id} pair={pair.id} working={working}>
            <SettingsRow
              icon={<AppsJoined apps={pair.apps} joined={pair.state === "working" || pair.state === "step"} />}
              label={<>{placeOfApp(pair.apps[0])} and {placeOfApp(pair.apps[1])} <Chip tone={state.tone}>{state.label}</Chip> <Chip tone="success" className="admin-just-joined">Just connected</Chip></>}
              hint={<>
                {pair.items.map((one) => <span key={one.id} className="block">{one.does}</span>)}
                {next && <span className="mt-1 block"><CodeText text={next} /></span>}
                {action && <span className="mt-2 block">{action}</span>}
              </>}
            />
          </PairRow>
        );
      })}
      {files.length > 0 && <li>
        <SettingsRow icon={<SuiteHead app="library" tile size={28} />} label="Files" hint={`Files from ${LIST.format(files.map(placeOfApp))} are kept in Documents, and backed up with them.`} />
      </li>}
    </ul>
  );
}

export function OtherApps({ apps }: { apps: ReturnType<typeof whatOthersAdd> }) {
  return (
    <ul aria-label="Apps you could add">
      {apps.map(({ app, adds }) => (
        <li key={app}>
          <SettingsRow
            icon={<SuiteHead app={app} tile size={24} />}
            label={placeOfApp(app)}
            hint={adds.map((one) => <span key={one.id} className="block">With {placeOfApp(one.with)}: {one.does}</span>)}
          />
        </li>
      ))}
    </ul>
  );
}
