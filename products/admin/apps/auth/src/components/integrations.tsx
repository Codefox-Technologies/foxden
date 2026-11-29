import { SettingsRow } from "@brand/react/Frame";
import { Chip } from "@brand/react/controls";
import { CodeText } from "@brand/react/CodeBlock";
import { Icon } from "@brand/react/icons";
import type { ReactNode } from "react";
import { AppMark } from "@/components/app-mark";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { integrationHint, type IntegrationState, type IntegrationView, type Integration, type Suggestion } from "@/lib/integrations";
import { productName } from "@/lib/workspace-products";

const STATE: Record<IntegrationState, { label: string; tone: "success" | "warning" | "neutral" }> = {
  working: { label: "Working", tone: "success" },
  step: { label: "One step left", tone: "warning" },
  off: { label: "Not wired", tone: "warning" },
  down: { label: "Not answering", tone: "warning" },
  unknown: { label: "Cannot check", tone: "neutral" },
};

function Pair({ apps }: { apps: readonly [Integration["apps"][0], Integration["apps"][1]] }) {
  return (
    <span className="inline-flex items-center gap-1 text-muted-fg" aria-hidden="true">
      <AppMark appId={apps[0]} className="size-6" />
      <Icon name="arrow-right" size={12} />
      <AppMark appId={apps[1]} className="size-6" />
    </span>
  );
}

/** The integrations between installed products, each with what it does, whether it works and the one fix if not. */
export function IntegrationList({ items, label, acts = false, restart }: {
  items: readonly IntegrationView[];
  label: string;
  /** The page has a button that connects the products, so a row does not also say the command that would. */
  acts?: boolean;
  /** The page's own restart for a product, where it offers one: a row whose product is not answering carries it. */
  restart?: (app: AppId) => ReactNode;
}) {
  return (
    <ul aria-label={label}>
      {items.map((item) => {
        const state = STATE[item.state];
        const said = integrationHint(item, productName);
        const next = acts && said?.includes("foxden") ? null : said;
        const action = item.state === "down" && item.silent ? restart?.(item.silent) : null;
        return (
          <li key={item.id}>
            <SettingsRow
              icon={<Pair apps={item.apps} />}
              // The state sits beside the title, as on Setup, so a phone keeps the width for the words.
              label={<>{`${item.title}: ${productName(item.apps[0])} and ${productName(item.apps[1])}`} <Chip tone={state.tone}>{state.label}</Chip></>}
              // The restart sits under the words, as on To finish, so a phone keeps the row's width for them.
              hint={<>{item.does}{next && <> <CodeText text={next} /></>}{action && <span className="mt-2 block">{action}</span>}</>}
            />
          </li>
        );
      })}
    </ul>
  );
}

const names = (apps: readonly AppId[]) => {
  const list = apps.map(productName);
  return list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}` : (list[0] ?? "");
};

/** What adding one more product would give the ones installed. */
export function SuggestedList({ items }: { items: readonly Suggestion[] }) {
  return (
    <ul aria-label="Products that work with yours">
      {items.map(({ missing, integrations }) => (
        <li key={missing}>
          <SettingsRow
            icon={<AppMark appId={missing} className="size-7" />}
            label={`Add ${productName(missing)}`}
            hint={`${integrations.map((i) => `${i.title}, with ${names(i.partners)}`).join(". ")}.`}
          />
        </li>
      ))}
    </ul>
  );
}
