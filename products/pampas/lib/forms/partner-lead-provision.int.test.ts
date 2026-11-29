import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { encryptSecret } from "@/lib/crypto/secretbox";
import { db } from "@/lib/db/client";
import { destinations, forms, formVersions, pairings } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { resetDb } from "@/lib/test/db";
import { PARTNER_LEAD_FORM_KEY, PARTNER_LEAD_MAPPING } from "./partner-lead";
import { provisionPartnerLeadOnBoot } from "./partner-lead-provision";

/**
 * The partner referral form stands up at the worker's start once Pampas is paired with Fennec, so a partner's
 * Upload a lead no longer waits on a script someone runs by hand (soft-launch test).
 */

const formRows = () => db.select().from(forms).where(eq(forms.key, PARTNER_LEAD_FORM_KEY));

beforeEach(async () => {
  await resetDb();
});

describe("the partner referral form at the worker's start", () => {
  it("is not made while Pampas is not paired with Fennec", async () => {
    await provisionPartnerLeadOnBoot();
    expect(await formRows()).toEqual([]);
  });

  it("is made, published, mapped to Fennec and carrying submission_token once paired, and a second start changes nothing", async () => {
    await db.insert(pairings).values({ id: newId("par"), kind: "fennec", baseUrl: "https://crm.example.test", secretEnc: encryptSecret("fennec_secret_0123456789") });
    await provisionPartnerLeadOnBoot();
    await provisionPartnerLeadOnBoot();

    const [form, ...others] = await formRows();
    expect(others).toEqual([]);
    expect(form!.allowedOrigins).toEqual(["https://crm.example.test"]);
    const [live] = await db.select().from(formVersions).where(eq(formVersions.id, form!.publishedVersionId!));
    expect(live!.definition.hiddenFields).toContain("submission_token");
    const hooks = await db.select().from(destinations).where(eq(destinations.formId, form!.id));
    expect(hooks).toHaveLength(1);
    expect(hooks[0]!.config).toEqual({ type: "fennec", mapping: PARTNER_LEAD_MAPPING });
    expect(await db.select().from(formVersions).where(eq(formVersions.formId, form!.id))).toHaveLength(1);
  });
});
