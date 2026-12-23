import { Switch } from "@brand/react/Choice";
import type { SuiteReadRequester } from "@codefox/shared/contracts/suite-graph.ts";
import { ActionForm } from "@/components/action-form";
import { AppLabel } from "@/components/app-mark";
import { When } from "@/components/ui";
import { productName } from "@/lib/workspace-products";
import { setStandingReadAction } from "./actions";

const WHAT_IT_ALLOWS: Partial<Record<SuiteReadRequester, string>> = {
  growth: "Swift's routines may read your calls, meetings and pages while you are away, as you, to draft emails for you. They never send anything.",
};

const allows = (requester: SuiteReadRequester) =>
  WHAT_IT_ALLOWS[requester] ?? `${productName(requester)}'s routines may read what you can open while you are away, as you.`;

/** Only the person sees or changes these. */
export function StandingReads({ rows }: { rows: ReadonlyArray<{ requester: SuiteReadRequester; since: Date | null }> }) {
  if (rows.length === 0) return null;
  return (
    <section className="mt-6" aria-label="Reads while you are away">
      <h2 className="text-sm font-semibold text-fg">While you are away</h2>
      <p className="mt-1 text-xs text-muted-fg">Routines run with nobody at the screen. They read as you only while you allow it here, and each read is in your Activity.</p>
      <ul className="mt-2 divide-y divide-line">
        {rows.map((row) => (
          <li key={row.requester} className="py-3">
            <AppLabel appId={row.requester} className="text-sm" />
            {/* Keyed by its state, so the switch is drawn afresh as saved. */}
            <ActionForm key={row.since?.toISOString() ?? "off"} action={setStandingReadAction} submitLabel="Save" size="sm">
              <input type="hidden" name="requester" value={row.requester} />
              <div className="mt-2 grid gap-2">
                <Switch name="on" defaultChecked={row.since !== null} label="Read as me while I am away" description={allows(row.requester)} />
                <p className="fx-hint">{row.since ? <>On since <When value={row.since} />.</> : "Off."}</p>
              </div>
            </ActionForm>
          </li>
        ))}
      </ul>
    </section>
  );
}
