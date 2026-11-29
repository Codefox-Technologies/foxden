/**
 * Settings, Links to other products (phase 4, design §7.6), a manager's: one switch per product for the company,
 * off until a manager turns it on. A product's links are live only while Foxden Admin is connected and its address is
 * known too; this says which of the three is missing, by name, never a secret.
 */
import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { adminConnected, env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { suiteProducts, type SuiteProductState } from "@/lib/suite/settings";
import { SettingsCard } from "./SettingsCard";
import { SuiteLinksForm } from "./SuiteForms";

export async function SuiteSettings() {
  const user = await requirePageUser();
  if (user.role !== "admin") return null;
  return <SuiteSettingsPanel connected={adminConnected(env())} products={await suiteProducts(getDb(), viewerOf(user).organisationId)} />;
}

const nameOf = (app: SuiteProductState["app"]) => SUITE_APPS.find((a) => a.id === app)?.name ?? app;

export function SuiteSettingsPanel({ connected, products }: { connected: boolean; products: SuiteProductState[] }) {
  const rows = products.map((p) => ({
    app: p.app,
    name: nameOf(p.app),
    on: p.on,
    status: p.live
      ? `On. A reader sees a record only when ${nameOf(p.app)} says they may.`
      : !connected
        ? "Waiting for Foxden Admin to be connected, which checks what each reader may see."
        : !p.origin
          ? `Waiting for ${nameOf(p.app)} to be connected to Vulpes.`
          : p.on
            ? "On."
            : `Off. Links to ${nameOf(p.app)} show as plain text.`,
  }));
  return (
    <SettingsCard id="settings-suite" title="Links in pages" subtitle="A page can link to a deal, a meeting or a signed document. Each reader sees only the records the other product lets them see." flush>
      <SuiteLinksForm rows={rows} />
    </SettingsCard>
  );
}
