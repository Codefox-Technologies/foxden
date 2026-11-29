import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

describe("acquisition integration", () => {
  const runStartedAt = new Date("2026-07-21T12:00:00Z");
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let campaignId: string;
  let runId: string;
  let leaseToken: string;
  let userId: string;
  let brandId: string;
  let pipelineId: string;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    await db.update(schema.acquisitionCampaigns).set({ enabled: false, nextRunAt: null });
    userId = newId("usr");
    brandId = newId("br");
    pipelineId = newId("pip");
    await db.insert(schema.users).values({
      id: userId,
      email: `${userId}@test.local`,
      name: "Acquisition Test Owner",
      role: "admin",
    });
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Test Brand" });
    await db.insert(schema.pipelines).values({
      id: pipelineId,
      brandId,
      slug: pipelineId,
      name: "Test Pipeline",
    });
    const { createCampaign } = await import("@/modules/acquisition/service");
    campaignId = await db.transaction((tx) =>
      createCampaign(
        tx,
        {
          name: "Integration campaign",
          brandId,
          targetPipelineId: pipelineId,
          defaultOwnerId: userId,
          sourceType: "linkedin_jobs",
          sectorKey: "technology_software_digital",
          searchTerms: ["développeur web", "software engineer", "مهندس برمجيات"],
          locations: ["united arab emirates"],
          requiredSignals: ["support"],
          excludedTerms: [],
          painCategories: ["support"],
          recencyHours: 168,
          perQueryLimit: 25,
          cadenceMinutes: 360,
          dailyCap: 10,
          scoreWeights: {
            campaignFit: 30,
            automationPain: 25,
            hiringIntensity: 20,
            recency: 15,
            identityQuality: 10,
          },
          readyThreshold: 70,
          reviewThreshold: 45,
          enabled: true,
          dryRun: true,
        },
        userId,
      ),
    );
    await db
      .update(schema.acquisitionCampaigns)
      .set({ nextRunAt: runStartedAt })
      .where((await import("drizzle-orm")).eq(schema.acquisitionCampaigns.id, campaignId));
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("leases, ingests idempotently, aggregates, scores, and completes", async () => {
    const {
      completeAcquisitionRun,
      ingestObservationBatch,
      leaseDueCampaign,
    } = await import("@/modules/acquisition/runs");
    const { recomputeCampaignProspect } = await import("@/modules/acquisition/service");
    const now = runStartedAt;
    const lease = await db.transaction((tx) =>
      leaseDueCampaign(
        tx,
        { workerId: "integration-worker", contractVersions: [1], sourceTypes: ["linkedin_jobs"] },
        `integration-lease:${campaignId}`,
        now,
      ),
    );
    expect(lease).not.toBeNull();
    expect(lease!.campaign).toMatchObject({
      sectorKey: "technology_software_digital",
      searchTerms: ["développeur web", "software engineer", "مهندس برمجيات"],
    });
    runId = lease!.runId;
    leaseToken = lease!.leaseToken;
    const leaseReplay = await db.transaction((tx) =>
      leaseDueCampaign(
        tx,
        { workerId: "integration-worker", contractVersions: [1], sourceTypes: ["linkedin_jobs"] },
        `integration-lease:${campaignId}`,
        now,
      ),
    );
    expect(leaseReplay).toMatchObject({ runId, leaseToken });
    expect(leaseReplay!.campaign.sectorKey).toBe("technology_software_digital");
    const input = {
      leaseToken,
      contractVersion: 1,
      sequence: 0,
      observations: [
        {
          externalId: `integration-job-${campaignId}`,
          jobUrl: `https://www.linkedin.com/jobs/view/${Date.now()}`,
          jobTitle: "Customer Support Specialist",
          companyName: "Integration Example SARL",
          companyUrl: "https://www.linkedin.com/company/integration-example",
          sourceCompanyId: null,
          location: "Dubai, United Arab Emirates",
          publishedAt: "2026-07-21T08:00:00Z",
          isRemote: false,
          jobType: "fulltime",
          descriptionExcerpt: "Support customers and automate repetitive support workflows.",
          observedAt: "2026-07-21T12:00:00Z",
          metadata: { searchTerm: "software engineer" },
        },
      ],
    };
    const rawBody = JSON.stringify(input);
    const first = await db.transaction((tx) =>
      ingestObservationBatch(tx, runId, `integration:${runId}:0`, rawBody, input, now),
    );
    const replay = await db.transaction((tx) =>
      ingestObservationBatch(tx, runId, `integration:${runId}:0`, rawBody, input, now),
    );
    expect(first).toMatchObject({ replay: false, inserted: 1, duplicate: 0 });
    expect(replay).toMatchObject({ replay: true, inserted: 1, duplicate: 0 });

    const matches = await db
      .select()
      .from(schema.acquisitionCampaignProspects)
      .where(
        (await import("drizzle-orm")).eq(
          schema.acquisitionCampaignProspects.campaignId,
          campaignId,
        ),
      );
    expect(matches).toHaveLength(1);
    await db.transaction((tx) => recomputeCampaignProspect(tx, matches[0]!.id, now));
    const scored = (
      await db
        .select()
        .from(schema.acquisitionCampaignProspects)
        .where(
          (await import("drizzle-orm")).eq(
            schema.acquisitionCampaignProspects.id,
            matches[0]!.id,
          ),
        )
    )[0]!;
    expect(scored.lastScoredAt).not.toBeNull();
    expect(scored.score).toBeGreaterThan(0);

    await db
      .update(schema.acquisitionCampaigns)
      .set({
        dryRun: false,
        sectorKey: "construction_btp",
        searchTerms: ["founding engineer"],
      })
      .where((await import("drizzle-orm")).eq(schema.acquisitionCampaigns.id, campaignId));
    const { acceptProspect } = await import("@/modules/acquisition/lifecycle");
    const accepted = await Promise.all([
      db.transaction((tx) =>
        acceptProspect(tx, { campaignProspectId: scored.id, actorUserId: userId }, now),
      ),
      db.transaction((tx) =>
        acceptProspect(tx, { campaignProspectId: scored.id, actorUserId: userId }, now),
      ),
    ]);
    expect(accepted[0]).toEqual(accepted[1]);
    expect(accepted[0].taskId).not.toBe("");

    await db.transaction((tx) =>
      completeAcquisitionRun(
        tx,
        runId,
        {
          leaseToken,
          status: "succeeded",
          progress: { queryCount: 1, fetchedCount: 1, deliveredCount: 1, failedCount: 0 },
          errorCode: null,
          errorSummary: null,
          retryAfterSeconds: null,
        },
        new Date(now.getTime() + 60_000),
      ),
    );
    await db.transaction((tx) =>
      completeAcquisitionRun(
        tx,
        runId,
        {
          leaseToken,
          status: "succeeded",
          progress: { queryCount: 1, fetchedCount: 1, deliveredCount: 1, failedCount: 0 },
          errorCode: null,
          errorSummary: null,
          retryAfterSeconds: null,
        },
        new Date(now.getTime() + 60_000),
      ),
    );
    await expect(
      db.transaction((tx) =>
        completeAcquisitionRun(
          tx,
          runId,
          {
            leaseToken,
            status: "failed",
            progress: { queryCount: 1, fetchedCount: 1, deliveredCount: 1, failedCount: 1 },
            errorCode: "conflict",
            errorSummary: "conflict",
            retryAfterSeconds: null,
          },
          new Date(now.getTime() + 60_000),
        ),
      ),
    ).rejects.toThrow("completion_conflict");
    const run = (
      await db
        .select()
        .from(schema.acquisitionRuns)
        .where((await import("drizzle-orm")).eq(schema.acquisitionRuns.id, runId))
    )[0]!;
    expect(run.status).toBe("succeeded");
    expect(run.campaignSnapshot.sectorKey).toBe("technology_software_digital");
    expect(run.campaignSnapshot.searchTerms).toEqual([
      "développeur web",
      "software engineer",
      "مهندس برمجيات",
    ]);

    await db
      .update(schema.acquisitionRuns)
      .set({ status: "abandoned", finishedAt: new Date(now.getTime() + 46 * 60_000) })
      .where((await import("drizzle-orm")).eq(schema.acquisitionRuns.id, runId));
    const lateInput = {
      ...input,
      sequence: 1,
      observations: [
        {
          ...input.observations[0]!,
          externalId: `late-job-${campaignId}`,
          jobUrl: `https://www.linkedin.com/jobs/view/late-${Date.now()}`,
        },
      ],
    };
    const lateRawBody = JSON.stringify(lateInput);
    const lateDelivery = await db.transaction((tx) =>
      ingestObservationBatch(
        tx,
        runId,
        `integration:${runId}:1`,
        lateRawBody,
        lateInput,
        new Date(now.getTime() + 46 * 60_000),
      ),
    );
    expect(lateDelivery).toMatchObject({ replay: false, inserted: 1 });
  });

  it("hard-deletes an accepted campaign while preserving its CRM records", async () => {
    const { eq } = await import("drizzle-orm");
    const { deleteCampaignPermanently } = await import("@/modules/acquisition/service");
    await db
      .update(schema.acquisitionRuns)
      .set({ status: "succeeded", finishedAt: new Date() })
      .where(eq(schema.acquisitionRuns.id, runId));

    const acceptedProspect = (
      await db
        .select()
        .from(schema.acquisitionCampaignProspects)
        .where(eq(schema.acquisitionCampaignProspects.campaignId, campaignId))
    )[0]!;
    expect(acceptedProspect.status).toBe("accepted");
    const companyId = acceptedProspect.acceptedCompanyId!;
    const taskId = acceptedProspect.contactFindingTaskId!;
    const acceptanceAudits = await db
      .select()
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.entityId, acceptedProspect.id));
    const acceptanceActivities = await db
      .select()
      .from(schema.activities)
      .where(eq(schema.activities.subjectId, companyId));
    expect(acceptanceAudits.length).toBeGreaterThan(0);
    expect(acceptanceActivities.length).toBeGreaterThan(0);

    await db.transaction((tx) => deleteCampaignPermanently(tx, campaignId, userId));

    expect(
      await db.select().from(schema.companies).where(eq(schema.companies.id, companyId)),
    ).toHaveLength(1);
    expect(await db.select().from(schema.tasks).where(eq(schema.tasks.id, taskId))).toHaveLength(1);
    expect(
      await db
        .select()
        .from(schema.auditEvents)
        .where(eq(schema.auditEvents.entityId, acceptedProspect.id)),
    ).toHaveLength(acceptanceAudits.length);
    expect(
      await db
        .select()
        .from(schema.activities)
        .where(eq(schema.activities.subjectId, companyId)),
    ).toHaveLength(acceptanceActivities.length);
    const deletionAudit = (
      await db
        .select()
        .from(schema.auditEvents)
        .where(eq(schema.auditEvents.entityId, campaignId))
    ).find((event) => event.action === "acquisition.campaign_deleted");
    expect(deletionAudit?.after).toMatchObject({
      retainedCrmRecordIds: {
        companyIds: [companyId],
        contactIds: [],
        taskIds: [taskId],
        dealIds: [],
      },
    });
  });

  it("hard-deletes campaign-owned data while preserving shared acquisition data", async () => {
    const { eq } = await import("drizzle-orm");
    const {
      campaignSnapshot,
      createCampaign,
      deleteCampaignPermanently,
    } = await import("@/modules/acquisition/service");
    const input = (name: string) => ({
      name,
      brandId,
      targetPipelineId: pipelineId,
      defaultOwnerId: userId,
      sourceType: "linkedin_jobs" as const,
      sectorKey: "healthcare" as const,
      searchTerms: ["platform engineer"],
      locations: ["united arab emirates"],
      requiredSignals: [],
      excludedTerms: [],
      painCategories: [],
      recencyHours: 168,
      perQueryLimit: 10,
      cadenceMinutes: 360,
      dailyCap: 10,
      scoreWeights: {
        campaignFit: 30,
        automationPain: 25,
        hiringIntensity: 20,
        recency: 15,
        identityQuality: 10,
      },
      readyThreshold: 70,
      reviewThreshold: 45,
      enabled: true,
      dryRun: true,
    });
    const deleteId = await db.transaction((tx) =>
      createCampaign(tx, input("Delete integration campaign"), userId),
    );
    const survivorId = await db.transaction((tx) =>
      createCampaign(tx, input("Survivor integration campaign"), userId),
    );
    const deleteCampaign = (
      await db
        .select()
        .from(schema.acquisitionCampaigns)
        .where(eq(schema.acquisitionCampaigns.id, deleteId))
    )[0]!;
    const survivorCampaign = (
      await db
        .select()
        .from(schema.acquisitionCampaigns)
        .where(eq(schema.acquisitionCampaigns.id, survivorId))
    )[0]!;
    const deleteRunId = newId("acqrun");
    const survivorRunId = newId("acqrun");
    const leaseTime = new Date("2026-07-22T02:00:00Z");
    await db.insert(schema.acquisitionRuns).values({
      id: deleteRunId,
      campaignId: deleteId,
      campaignSnapshot: campaignSnapshot(deleteCampaign),
      workerId: "delete-test-worker",
      leaseRequestKey: `delete-test:${deleteRunId}`,
      leaseTokenHash: "delete-test-hash",
      leaseExpiresAt: new Date(leaseTime.getTime() + 600_000),
      lastHeartbeatAt: leaseTime,
      startedAt: leaseTime,
    });
    await expect(
      db.transaction((tx) => deleteCampaignPermanently(tx, deleteId, userId)),
    ).rejects.toThrow("campaign_has_active_run");
    await db
      .update(schema.acquisitionRuns)
      .set({
        status: "abandoned",
        startedAt: new Date(Date.now() - 60 * 60_000),
        finishedAt: new Date(),
      })
      .where(eq(schema.acquisitionRuns.id, deleteRunId));
    await expect(
      db.transaction((tx) => deleteCampaignPermanently(tx, deleteId, userId)),
    ).rejects.toThrow("campaign_has_active_run");
    await db
      .update(schema.acquisitionRuns)
      .set({ status: "succeeded", finishedAt: new Date(leaseTime.getTime() + 60_000) })
      .where(eq(schema.acquisitionRuns.id, deleteRunId));
    await db.insert(schema.acquisitionRuns).values({
      id: survivorRunId,
      campaignId: survivorId,
      campaignSnapshot: campaignSnapshot(survivorCampaign),
      status: "succeeded",
      workerId: "delete-test-worker",
      leaseRequestKey: `delete-test:${survivorRunId}`,
      leaseTokenHash: "survivor-test-hash",
      leaseExpiresAt: new Date(leaseTime.getTime() + 600_000),
      lastHeartbeatAt: leaseTime,
      startedAt: leaseTime,
      finishedAt: new Date(leaseTime.getTime() + 60_000),
    });

    const ownObservationId = newId("acqobs");
    const sharedObservationId = newId("acqobs");
    await db.insert(schema.acquisitionSourceObservations).values([
      {
        id: ownObservationId,
        sourceType: "linkedin_jobs",
        externalId: `delete-own-${deleteId}`,
        jobUrl: `https://www.linkedin.com/jobs/view/delete-own-${deleteId}`,
        jobTitle: "Infirmier",
        companyName: "Delete Only SARL",
        normalizedCompanyName: "delete only sarl",
        location: "Dubai, United Arab Emirates",
        contractVersion: 1,
      },
      {
        id: sharedObservationId,
        sourceType: "linkedin_jobs",
        externalId: `delete-shared-${deleteId}`,
        jobUrl: `https://www.linkedin.com/jobs/view/delete-shared-${deleteId}`,
        jobTitle: "Infirmier principal",
        companyName: "Shared Health SARL",
        normalizedCompanyName: "shared health sarl",
        location: "Sharjah, United Arab Emirates",
        contractVersion: 1,
      },
    ]);
    await db.insert(schema.acquisitionRunObservations).values([
      { runId: deleteRunId, observationId: ownObservationId },
      { runId: deleteRunId, observationId: sharedObservationId },
      { runId: survivorRunId, observationId: sharedObservationId },
    ]);

    const ownCompanyId = newId("acqco");
    const sharedCompanyId = newId("acqco");
    await db.insert(schema.acquisitionProspectCompanies).values([
      {
        id: ownCompanyId,
        displayName: "Delete Only SARL",
        normalizedName: "delete only sarl",
        identityKey: `name:delete-only:${deleteId}`,
      },
      {
        id: sharedCompanyId,
        displayName: "Shared Health SARL",
        normalizedName: "shared health sarl",
        identityKey: `name:shared-health:${deleteId}`,
      },
    ]);
    const ownMatchId = newId("acqpr");
    const deleteSharedMatchId = newId("acqpr");
    const survivorSharedMatchId = newId("acqpr");
    await db.insert(schema.acquisitionCampaignProspects).values([
      { id: ownMatchId, campaignId: deleteId, prospectCompanyId: ownCompanyId },
      {
        id: deleteSharedMatchId,
        campaignId: deleteId,
        prospectCompanyId: sharedCompanyId,
      },
      {
        id: survivorSharedMatchId,
        campaignId: survivorId,
        prospectCompanyId: sharedCompanyId,
      },
    ]);
    await db.insert(schema.acquisitionProspectEvidence).values([
      { campaignProspectId: ownMatchId, observationId: ownObservationId },
      { campaignProspectId: deleteSharedMatchId, observationId: sharedObservationId },
      { campaignProspectId: survivorSharedMatchId, observationId: sharedObservationId },
    ]);
    const preservedCrmCompanyId = newId("cmp");
    const preservedContactId = newId("con");
    const preservedTaskId = newId("tsk");
    const preservedStageId = newId("stg");
    const preservedDealId = newId("deal");
    await db.insert(schema.companies).values({
      id: preservedCrmCompanyId,
      name: "Preserved CRM Company",
      normalizedName: `preserved crm company ${deleteId}`,
    });
    await db.insert(schema.contacts).values({
      id: preservedContactId,
      companyId: preservedCrmCompanyId,
      firstName: "Preserved",
      lastName: "Contact",
      email: `${preservedContactId}@test.local`,
      normalizedEmail: `${preservedContactId}@test.local`,
      source: "outbound",
    });
    await db.insert(schema.pipelineStages).values({
      id: preservedStageId,
      pipelineId,
      name: "Preserved Stage",
      slug: `preserved-${deleteId}`,
      position: 0,
    });
    await db.insert(schema.tasks).values({
      id: preservedTaskId,
      title: "Preserved contact-finding task",
      subjectType: "company",
      subjectId: preservedCrmCompanyId,
      createdBy: userId,
    });
    await db.insert(schema.deals).values({
      id: preservedDealId,
      pipelineId,
      stageId: preservedStageId,
      contactId: preservedContactId,
      companyId: preservedCrmCompanyId,
      title: "Preserved converted deal",
    });
    await db
      .update(schema.acquisitionProspectCompanies)
      .set({ companyId: preservedCrmCompanyId })
      .where(eq(schema.acquisitionProspectCompanies.id, ownCompanyId));
    await db
      .update(schema.acquisitionCampaignProspects)
      .set({
        status: "converted",
        acceptedCompanyId: preservedCrmCompanyId,
        contactFindingTaskId: preservedTaskId,
        convertedDealId: preservedDealId,
        acceptedAt: leaseTime,
        convertedAt: leaseTime,
      })
      .where(eq(schema.acquisitionCampaignProspects.id, ownMatchId));
    const pendingJobId = newId("job");
    await db.insert(schema.jobOutbox).values({
      id: pendingJobId,
      kind: "acquisition.score",
      payload: { campaignProspectId: ownMatchId },
      idempotencyKey: `delete-test-job:${ownMatchId}`,
    });

    const summary = await db.transaction((tx) =>
      deleteCampaignPermanently(tx, deleteId, userId),
    );
    expect(summary).toMatchObject({
      campaignId: deleteId,
      runs: 1,
      prospects: 2,
      observations: 1,
      prospectCompanies: 1,
      pendingJobs: 1,
    });
    expect(
      await db
        .select()
        .from(schema.acquisitionCampaigns)
        .where(eq(schema.acquisitionCampaigns.id, deleteId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(schema.acquisitionSourceObservations)
        .where(eq(schema.acquisitionSourceObservations.id, ownObservationId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(schema.acquisitionSourceObservations)
        .where(eq(schema.acquisitionSourceObservations.id, sharedObservationId)),
    ).toHaveLength(1);
    expect(
      await db
        .select()
        .from(schema.acquisitionProspectCompanies)
        .where(eq(schema.acquisitionProspectCompanies.id, ownCompanyId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(schema.acquisitionProspectCompanies)
        .where(eq(schema.acquisitionProspectCompanies.id, sharedCompanyId)),
    ).toHaveLength(1);
    expect(
      await db.select().from(schema.jobOutbox).where(eq(schema.jobOutbox.id, pendingJobId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(schema.acquisitionRuns)
        .where(eq(schema.acquisitionRuns.id, deleteRunId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(schema.acquisitionCampaignProspects)
        .where(eq(schema.acquisitionCampaignProspects.id, ownMatchId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(schema.acquisitionProspectEvidence)
        .where(eq(schema.acquisitionProspectEvidence.campaignProspectId, ownMatchId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(schema.companies)
        .where(eq(schema.companies.id, preservedCrmCompanyId)),
    ).toHaveLength(1);
    expect(
      await db.select().from(schema.contacts).where(eq(schema.contacts.id, preservedContactId)),
    ).toHaveLength(1);
    expect(
      await db.select().from(schema.tasks).where(eq(schema.tasks.id, preservedTaskId)),
    ).toHaveLength(1);
    expect(
      await db.select().from(schema.deals).where(eq(schema.deals.id, preservedDealId)),
    ).toHaveLength(1);
    const audit = await db
      .select()
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.entityId, deleteId));
    const deletionAudit = audit.find(
      (event) => event.action === "acquisition.campaign_deleted",
    );
    expect(deletionAudit?.before).toMatchObject({
      campaignId: deleteId,
      brandId,
      targetPipelineId: pipelineId,
      searchTerms: ["platform engineer"],
    });
    expect(deletionAudit?.after).toMatchObject({
      deleted: true,
      runs: 1,
      prospects: 2,
      retainedCrmRecordIds: {
        companyIds: [preservedCrmCompanyId],
        contactIds: [preservedContactId],
        taskIds: [preservedTaskId],
        dealIds: [preservedDealId],
      },
    });

    await db.transaction((tx) => deleteCampaignPermanently(tx, survivorId, userId));
  });

  it("the nightly cleanup prunes an observation past its source's retention and keeps a fresh one", async () => {
    const { eq, inArray } = await import("drizzle-orm");
    const { cleanupAcquisitionData } = await import("@/modules/acquisition/maintenance");
    const [policy] = await db.select().from(schema.acquisitionSourcePolicies)
      .where(eq(schema.acquisitionSourcePolicies.sourceType, "linkedin_jobs"));
    expect(policy, "0008 seeds a linkedin_jobs policy").toBeTruthy();
    const now = new Date();
    const day = 24 * 60 * 60_000;
    const row = (id: string, lastSeenAt: Date) => ({
      id,
      sourceType: "linkedin_jobs" as const,
      externalId: id,
      jobUrl: `https://www.linkedin.com/jobs/view/${id}`,
      jobTitle: "Support engineer",
      companyName: "Retention Test Co",
      normalizedCompanyName: "retention test co",
      location: "Dubai",
      contractVersion: 1,
      firstSeenAt: lastSeenAt,
      lastSeenAt,
    });
    const stale = newId("aso");
    const fresh = newId("aso");
    await db.insert(schema.acquisitionSourceObservations).values([
      row(stale, new Date(now.getTime() - (policy!.retentionDays + 1) * day)),
      row(fresh, new Date(now.getTime() - day)),
    ]);

    // `o.source_type` is an enum and the policy's is text: without the cast
    // this threw 42883 every night and pruned nothing at all.
    await db.transaction((tx) => cleanupAcquisitionData(tx, now));

    const left = await db.select({ id: schema.acquisitionSourceObservations.id })
      .from(schema.acquisitionSourceObservations)
      .where(inArray(schema.acquisitionSourceObservations.id, [stale, fresh]));
    expect(left.map((r) => r.id)).toEqual([fresh]);
  });
});
