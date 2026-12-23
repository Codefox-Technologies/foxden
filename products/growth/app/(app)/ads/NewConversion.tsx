import { ConversionEditor } from "@/components/paid/ConversionEditor";
import { conversionChoices } from "@/components/paid/conversion-data";
import { UrlDrawer } from "@/components/shell/UrlDrawer";
import { getDb } from "@/lib/db/client";
import { createConversionAction, makeLinkedInRuleAction } from "./conversions/actions";
import "@/components/paid/paid.css";

export async function NewConversion() {
  const choices = await conversionChoices(getDb());
  return (
    <UrlDrawer title="New conversion" closeHref="/ads">
        <ConversionEditor initial={{ name: "", source: "deal_won", forms: [], valueRule: "deal", fixedValue: "", currency: "", destinations: [] }} forms={choices.forms} accounts={choices.accounts} save={createConversionAction} makeRule={makeLinkedInRuleAction} saveLabel="Save the draft" />
    </UrlDrawer>
  );
}
