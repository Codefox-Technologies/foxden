/** What Fennec answers Sechura (`../contracts/fennec-sechura.ts`), beside `./fennec-messages.ts`. */
import type { z } from "zod/v4";
import * as s from "../contracts/fennec-sechura.ts";
import type { SuiteMessage } from "./message.ts";

type Of<S extends z.ZodType> = z.infer<S>;
const from = ["sechura"] as const;

/** Companies by name, for somebody with a place in Fennec. */
export const companySearch: SuiteMessage<Of<typeof s.sechuraCompaniesRequestSchema>, Of<typeof s.sechuraCompaniesResponseSchema>> = {
  name: "company.search", from, perMinute: 120, ask: s.sechuraCompaniesRequestSchema, answer: s.sechuraCompaniesResponseSchema,
};
export const companyRead: SuiteMessage<Of<typeof s.sechuraCompanyRequestSchema>, Of<typeof s.sechuraCompanyResponseSchema>> = {
  name: "company.read", from, perMinute: 120, ask: s.sechuraCompanyRequestSchema, answer: s.sechuraCompanyResponseSchema,
};
export const dealRead: SuiteMessage<Of<typeof s.sechuraDealRequestSchema>, Of<typeof s.sechuraDealResponseSchema>> = {
  name: "deal.read", from, perMinute: 600, ask: s.sechuraDealRequestSchema, answer: s.sechuraDealResponseSchema,
};
