import { Coins } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { getSettings } from "@/modules/settings/registry";
import { ActionForm } from "@/components/action-form";
import { Field } from "@/components/ui";
import { SaveRow, SettingsPageHeader, SettingsSection, SettingsStack } from "../components";
import { setCurrenciesAction, setDefaultCurrencyAction } from "./actions";
import { Select } from "@brand/react/controls";

export const dynamic = "force-dynamic";

/**
 * Which currencies this instance bills in.
 *
 * The first knob that is genuinely about the *client running the CRM* rather
 * than about their sales process: Codefox bills in USD and AED, a South African
 * instance bills in ZAR, and until this page existed the answer was a literal in
 * `src/common/money.ts` — i.e. a deploy. Every currency <select> in the product
 * (new opportunity, opportunity edit, lead conversion, sales targets) renders
 * whatever is saved here.
 *
 * The tab is named for what it holds rather than something aspirational like
 * "Workspace" (already taken by the settings root) or "Regional" (Region already
 * means a record's free-text location column). Rename it when a second, unrelated
 * knob lands here.
 */
export default async function CurrenciesPage() {
  await requireAdmin();
  const [settings, t] = await Promise.all([getSettings(db), getTranslations("settings.currencies")]);

  return (
    <div>
      <SettingsPageHeader icon={Coins} title={t("title")} description={t("description")} />

      <SettingsStack>
        {/* The rules sit beside Save, as the note under a form does elsewhere:
            the fields are short, and Save alone at the far end read as lost. */}
        <SettingsSection title={t("listTitle")} description={t("listLine")}>
          <ActionForm action={setCurrenciesAction} className="space-y-4">
            <Field label={t("listLabel")} className="max-w-md">
              <input
                name="currencies"
                required
                // Native validation for the shape, so the only submission that can
                // reach the service's refusal is the interesting one: a list that
                // drops the currency the instance currently defaults to.
                pattern="[A-Za-z]{3}([,\s]+[A-Za-z]{3})*"
                title={t("listPattern")}
                defaultValue={settings.currencies.join(", ")}
                className="fx-input"
              />
            </Field>
            <SaveRow label={t("save")} note={<p>{t("listDescription")}</p>} />
          </ActionForm>
        </SettingsSection>

        <SettingsSection title={t("defaultTitle")} description={t("defaultLine")}>
          <ActionForm action={setDefaultCurrencyAction} className="space-y-4">
            <Field label={t("defaultLabel")} className="max-w-40">
              {/* A <select> over the saved list, so this half can never be the
                  contradictory one — only the list above can. */}
              <Select
                // Remounted when the saved default changes: React resets a
                // form after its action, and a select snaps back to the option
                // it was first drawn with — the old currency, until a reload.
                key={settings.defaultCurrency}
                name="defaultCurrency"
                required
                defaultValue={settings.defaultCurrency}
              >
                {settings.currencies.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            </Field>
            <SaveRow label={t("save")} note={<p>{t("defaultDescription")}</p>} />
          </ActionForm>
        </SettingsSection>
      </SettingsStack>
    </div>
  );
}
