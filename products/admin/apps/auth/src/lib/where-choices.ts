import { countryChoices } from "@codefox/shared/format/countries.ts";
import type { WhereChoices } from "@/components/where-fields";

/** The countries and time zones the forms offer, made on the server so that both sides draw the same words. */
export const whereChoices = (): WhereChoices => ({ countries: countryChoices(), zones: ["UTC", ...Intl.supportedValuesOf("timeZone")] });
