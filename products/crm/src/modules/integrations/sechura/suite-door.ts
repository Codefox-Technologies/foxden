import { answers, type SuiteAnswer } from "@codefox/shared/suite/door.ts";
import * as m from "@codefox/shared/suite/fennec-sechura-messages.ts";
import { db } from "@/db/client";
import { companyForSechura, dealForSechura, findCompaniesForSechura } from "./service";

export const sechuraAnswers: SuiteAnswer[] = [
  answers(m.companySearch, (ask) => findCompaniesForSechura(db, ask)),
  answers(m.companyRead, (ask) => companyForSechura(db, ask)),
  answers(m.dealRead, ({ dealId }) => dealForSechura(db, dealId)),
];
