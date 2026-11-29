import { ToolInputError } from "../errors";
import type { CrmWriteLayer } from "../server";
import { decodeFileBase64 as fileBytes } from "../tools/client-record";
import { documentsOn, listModuleOn, listShown, type WriteCaller } from "./kit";
import { catalogue } from "@/common/catalogue";
import { env, features } from "@/config/env";
import { db } from "@/db/client";
import { countByField } from "@/modules/boards/service";
import { listDecisions, recordDecision } from "@/modules/client-record/decisions";
import { addDocument, addDocumentVersion, getDocument, listDocuments, markDocumentSent, setDocumentStatus, updateDocument, versionDownload } from "@/modules/client-record/documents";
import { documentStore } from "@/modules/client-record/store";
import { createCustomField, updateCustomField } from "@/modules/custom-fields/service";
import { DashboardError } from "@/modules/dashboards/errors";
import { createDashboard, deleteDashboard, getDashboard, listDashboardTemplates, listDashboards, setDefaultDashboard, updateDashboard, type Viewer } from "@/modules/dashboards/service";
import { dashboardFiltersSchema, issuesText } from "@/modules/dashboards/spec";
import { dashboardCatalog } from "@/modules/dashboards/templates";
import { resolveFilters, runDashboardWidgets } from "@/modules/dashboards/widgets";
import { OBJECT_KEYS, isObjectKey, objectOn } from "@/modules/data-model/catalog";
import { listFields } from "@/modules/data-model/service";
import { listFavourites, setFavourite } from "@/modules/favourites/service";
import { meetingStats, resolvePeriod, salesFunnel } from "@/modules/funnel/service";
import { LEADS_TO_WORK } from "@/modules/leads/repository";
import { stageLockReason } from "@/modules/leads/stage-roles";
import { moveDocumentsToLibrary } from "@/modules/library/move-documents";
import { pipelineSteps } from "@/modules/milestones/pipeline-steps";
import { listNotificationRules, setNotificationRule } from "@/modules/notifications/rules";
import { feed as notificationFeed, markRead as markNotificationsRead, unreadCount as notificationUnread } from "@/modules/notifications/feed";
import { agentPosts, agentReads, sendAgentFeedback } from "@/modules/outbound-agents/service";
import { pipelinePaperKinds, refusePaperKindTemplate, setPaperKind } from "@/modules/paper/kinds";
import { listPipelinesWithStages } from "@/modules/pipelines/service";
import { listReportRecords, runReport } from "@/modules/reporting/aggregate";
import { outreachToPipeline } from "@/modules/reporting/outreach-pipeline";
import { deleteView, listSavedViews, pinView, saveView } from "@/modules/saved-views/service";
import { listColumnsFor, setListColumns } from "@/modules/settings/list-columns";
import { OPTION_LISTS, changeOptionListItem, isOptionListName, leadStages, milestoneStepList, optionList, setStageConverts, setStageOnBoard, startPipelineAt } from "@/modules/settings/option-lists";
import { OVERVIEW_CARDS, OVERVIEW_CARD_OPTIONS } from "@/modules/settings/overview-cards";
import { overviewLayoutFor, setOverviewLayout } from "@/modules/settings/overview-layout";
import { PAGES, hiddenPages, type SidebarLayout } from "@/modules/settings/pages";
import { changePicklistOption, listPicklists, mergePicklistOption } from "@/modules/settings/picklists";
import { recordLayoutsFor, setRecordLayout } from "@/modules/settings/record-layout";
import { SettingsError, getSettings } from "@/modules/settings/registry";
import { setSidebarLayout, sidebarLayoutFor } from "@/modules/settings/sidebar-layout";
import { applySetup, exportSetup } from "@/modules/setup/service";
import { columnTotals } from "@/modules/totals/service";
import { MCP_INLINE_FILE_MAX_BYTES } from "@codefox/shared/mcp/file-result.ts";

/** Settings, Customize's model and the configuration areas, readable by every key like the page. */
export function customizeBindings({ caller, actorUserId, adminOnly, callerRole, me }: WriteCaller) {
  return {
    dataModel: {
      listFields: async (input) => {
        // A switched-off module's record types are not this instance's (partners).
        if (input.object !== undefined && !(isObjectKey(input.object) && objectOn(input.object))) {
          throw new ToolInputError(`“${input.object}” is not a record type: send one of ${OBJECT_KEYS.filter(objectOn).join(", ")}.`);
        }
        return listFields(db, { object: input.object, withUsage: input.withUsage });
      },
      // The board's counts (Corwin): every key's, as the lists are.
      countByField: async ({ status, ...input }) => {
        const stages: readonly string[] = [LEADS_TO_WORK, ...(await leadStages(db)).map((s) => s.key)];
        if (status !== undefined && !stages.includes(status)) {
          throw new ToolInputError(`“${status}” is not a lead stage: send one of ${stages.join(", ")}.`);
        }
        return countByField(db, { ...input, status });
      },
      // The totals under a list's columns (Corwin): every key's, as the lists are.
      columnTotals: async ({ list, columns, query, region, ownerId, status, leadSource, pipeline }) => {
        const calcs = Object.fromEntries(columns.map((c) => [c.column, c.calc]));
        if (list === "deals") {
          const pipelines = await listPipelinesWithStages(db);
          const slug = pipeline ?? pipelines[0]?.slug;
          if (pipeline !== undefined && !pipelines.some((p) => p.slug === pipeline)) {
            throw new ToolInputError(`“${pipeline}” is not a pipeline: send one of ${pipelines.map((p) => p.slug).join(", ")}.`);
          }
          if (status !== undefined && !["open", "won", "lost"].includes(status)) {
            throw new ToolInputError(`“${status}” is not an opportunity status: send open, won or lost.`);
          }
          const filters = { pipelineSlug: slug, ownerId, query, status: status as "open" | "won" | "lost" | undefined };
          return { list, totals: await columnTotals(db, { list, filters }, calcs, { strict: true }) };
        }
        if (list === "leads") {
          const stages: readonly string[] = [LEADS_TO_WORK, ...(await leadStages(db)).map((s) => s.key)];
          if (status !== undefined && !stages.includes(status)) {
            throw new ToolInputError(`“${status}” is not a lead stage: send one of ${stages.join(", ")}.`);
          }
          const filters = { query, region, ownerId, leadSource, status, bucket: !status };
          return { list, totals: await columnTotals(db, { list, filters }, calcs, { strict: true }) };
        }
        const totals =
          list === "contacts"
            ? await columnTotals(db, { list, filters: { query, region, converted: true } }, calcs, { strict: true })
            : await columnTotals(db, { list, filters: { query, region } }, calcs, { strict: true });
        return { list, totals };
      },
    },
    // Every key's, acting as its owner: a member's key builds and copies its own
    // dashboards, and only an admin's publishes one.
    dashboards: dashboardsLayer({ id: actorUserId, role: callerRole }),
    // The lead stages: the read is every key's, the write an admin's, as on the Leads strip.
    leadStages: {
      listLeadStages: async () => (await leadStages(db)).map((s) => ({ ...s, locked: stageLockReason(s.role) })),
      setLeadStage: ({ key, add, label, after, archived, moveTo, pipeline, converts, onBoard }) =>
        adminOnly(() =>
          db.transaction(async (tx) => {
            if (add || label !== undefined || after !== undefined || archived !== undefined) {
              await changeOptionListItem(tx, actorUserId, { list: "lead_stage", key, add, label, after, archived, moveTo });
            }
            if (pipeline) await startPipelineAt(tx, actorUserId, key);
            if (converts !== undefined) await setStageConverts(tx, actorUserId, key, converts);
            if (onBoard !== undefined) await setStageOnBoard(tx, actorUserId, key, onBoard);
            return (await leadStages(tx)).map((s) => ({ ...s, locked: stageLockReason(s.role) }));
          }),
        ),
    },
    // Each pipeline's milestone steps (PROC-08): the read is every key's, the write an admin's, as Edit list… on the Milestones box.
    milestoneSteps: {
      listMilestoneSteps: async ({ pipelineId }) => {
        const all = await listPipelinesWithStages(db, { archived: true });
        const shown = pipelineId ? all.filter((p) => p.id === pipelineId) : all;
        if (pipelineId && shown.length === 0) throw new Error(`No pipeline has the id ${pipelineId}; list_pipelines names them.`);
        return Promise.all(shown.map(async (p) => ({ pipelineId: p.id, pipeline: p.name, steps: await pipelineSteps(db, p.id) })));
      },
      setMilestoneStep: ({ pipelineId, ...change }) =>
        adminOnly(() =>
          db.transaction((tx) => changeOptionListItem(tx, actorUserId, { ...change, list: milestoneStepList(pipelineId) })),
        ),
    },
    // Each pipeline's paper kinds (DEAL-01): the read is every key's, the write an admin's, as Edit list… on the paper panel.
    paperKinds: {
      listPaperKinds: async ({ pipelineId }) => {
        const all = await listPipelinesWithStages(db, { archived: true });
        const shown = pipelineId ? all.filter((p) => p.id === pipelineId) : all;
        if (pipelineId && shown.length === 0) throw new Error(`No pipeline has the id ${pipelineId}; list_pipelines names them.`);
        return Promise.all(shown.map(async (p) => ({ pipelineId: p.id, pipeline: p.name, kinds: await pipelinePaperKinds(db, p.id) })));
      },
      // Corsac is asked about the kind's own template before the transaction opens, never inside it.
      setPaperKind: (input) =>
        adminOnly(async () => {
          await refusePaperKindTemplate(db, input);
          return db.transaction((tx) => setPaperKind(tx, actorUserId, input));
        }),
    },
    // A setup as one file (Day 5): an admin's, like Settings, Workspace.
    setup: {
      exportConfiguration: () => adminOnly(() => exportSetup(db)),
      applyConfiguration: ({ configuration, dryRun }) =>
        adminOnly(() => db.transaction((tx) => applySetup(tx, actorUserId, configuration, { dryRun }))),
    },
    // Who is told what (Day 4 PR 4): the read every key's, the write an admin's, like the bells.
    notificationRules: {
      listNotificationRules: () => listNotificationRules(db),
      setNotificationRule: (change) => adminOnly(() => db.transaction((tx) => setNotificationRule(tx, actorUserId, change))),
      // The caller's own bell (FNC-535), never anybody else's.
      listMyNotifications: async ({ unreadOnly, limit }) => {
        const [rows, unread] = await Promise.all([notificationFeed(db, actorUserId, limit ?? 30, unreadOnly ?? false), notificationUnread(db, actorUserId)]);
        return { unread, notifications: rows };
      },
      markMyNotificationsRead: async ({ ids }) => ({ marked: await markNotificationsRead(db, actorUserId, ids) }),
    },
    // Settings → Picklists (Corwin): the read is every key's, the writes an admin's.
    // The client record's two lists go with the documents module.
    picklists: {
      // The ordered option lists (Anselm) ride the same two tools; the
      // client record's two go with the documents module.
      listPicklists: async ({ list }) => {
        if (list && isOptionListName(list)) {
          listModuleOn(list);
          return [{ list, options: await optionList(db, list) }];
        }
        const lists = await listPicklists(db, list as "lead_source" | "company_size" | undefined);
        if (list) return lists;
        const shown = OPTION_LISTS.filter(listShown);
        return [...lists, ...(await Promise.all(shown.map(async (l) => ({ list: l, options: await optionList(db, l) }))))];
      },
      setPicklistOption: ({ list, value, role, ...change }) =>
        adminOnly(() => {
          listModuleOn(list);
          return db.transaction(async (tx): Promise<unknown> => {
            const { offeredAt, dialerWords, voicemailWords, ...rest } = change;
            if (!isOptionListName(list)) {
              if (role !== undefined) throw new SettingsError(`A ${list} option takes no role.`);
              if (offeredAt !== undefined || dialerWords !== undefined || voicemailWords !== undefined) {
                throw new SettingsError(`A ${list} option takes no stages or words: only a call outcome does.`);
              }
              return changePicklistOption(tx, actorUserId, { list, value, ...rest });
            }
            if (change.tone !== undefined || change.isDefault !== undefined || change.minHeadcount !== undefined) {
              throw new SettingsError(`A ${list} option takes no tone or default, nor a headcount: send add, label, after, archived or, where the list has roles, role.`);
            }
            const { add, label, after, archived } = change;
            return changeOptionListItem(tx, actorUserId, { list, key: value, add, label, after, archived, role, offeredAt, dialerWords, voicemailWords });
          });
        }),
      mergePicklistOption: ({ list, value, into }) =>
        adminOnly(() => db.transaction((tx) => mergePicklistOption(tx, actorUserId, { list, from: value, into }))),
    },
    // The client record: every key's, as the cards are, acting as
    // its owner. The confidential setting is enforced in the service with this
    // role; a file's bytes are written before its transaction, so the two
    // document writes own theirs.
    clientRecord: {
      listDocuments: async (input) => {
        documentsOn();
        return listDocuments(db, caller, input);
      },
      getDocument: async (input) => {
        documentsOn();
        return getDocument(db, caller, input);
      },
      downloadDocument: async ({ versionId }) => {
        documentsOn();
        const file = await versionDownload(db, caller, versionId);
        const url = `${env().APP_ORIGIN.replace(/\/+$/, "")}/api/client-documents/${encodeURIComponent(versionId)}/file`;
        if (!file.storeKey) {
          const bytes = file.bytes ?? Buffer.alloc(0);
          return { fileName: file.fileName, contentType: file.contentType, bytes, size: bytes.length, url };
        }
        const size = (await documentStore.objectSize(file.storeKey)) ?? file.sizeBytes ?? 0;
        const bytes = size <= MCP_INLINE_FILE_MAX_BYTES ? await documentStore.getObject(file.storeKey) : undefined;
        return { fileName: file.fileName, contentType: file.contentType, bytes, size, url };
      },
      addDocument: async ({ fileBase64, ...input }) => {
        documentsOn();
        return addDocument(db, caller, { ...input, bytes: fileBytes(fileBase64) });
      },
      addDocumentVersion: async ({ fileBase64, ...input }) => {
        documentsOn();
        return addDocumentVersion(db, caller, { ...input, bytes: fileBytes(fileBase64) });
      },
      setDocumentStatus: async (input) => {
        documentsOn();
        return db.transaction((tx) => setDocumentStatus(tx, caller, input));
      },
      markDocumentSent: async (input) => {
        documentsOn();
        return db.transaction((tx) => markDocumentSent(tx, caller, input));
      },
      updateDocument: async (input) => {
        documentsOn();
        return db.transaction((tx) => updateDocument(tx, caller, input));
      },
      recordDecision: async (input) => {
        documentsOn();
        return db.transaction((tx) => recordDecision(tx, caller, input));
      },
      listDecisions: async (input) => {
        documentsOn();
        return listDecisions(db, input);
      },
      moveDocumentsToLibrary: () =>
        adminOnly(async () => {
          documentsOn();
          return moveDocumentsToLibrary(db, caller);
        }),
    },
    // Saved views (Corwin): every key's, as its owner; the service
    // refuses a member sharing one with everyone, as the Views menu does.
    savedViews: {
      listSavedViews: ({ list }) => listSavedViews(db, me, list),
      saveView: (input) => db.transaction((tx) => saveView(tx, me, input)),
      deleteView: async ({ viewId }) => {
        await db.transaction((tx) => deleteView(tx, me, viewId));
        return { ok: true };
      },
      pinView: ({ viewId, pinned }) => db.transaction((tx) => pinView(tx, me, viewId, pinned ?? true)),
      // The sidebar's Favourites (Corwin): the key owner's own.
      listFavourites: () => listFavourites(db, me.id),
      setFavourite: (input) => db.transaction((tx) => setFavourite(tx, me, input)),
      // Each list's own columns (Corwin): the key owner's, as the Options menu saves them.
      listColumns: () => listColumnsFor(db, me.id),
      setListColumns: (input) => db.transaction((tx) => setListColumns(tx, me, input)),
    },
    // Settings → Customize's own fields (Corwin): an admin's, like the screen.
    customFields: {
      createCustomField: (input) => adminOnly(() => db.transaction((tx) => createCustomField(tx, actorUserId, input))),
      updateCustomField: (input) => adminOnly(() => db.transaction((tx) => updateCustomField(tx, actorUserId, input))),
    },
    // Every key's: the numbers are team-wide on every page; "me" is this key's owner.
    reports: {
      runReport: ({ query, records }) =>
        records === undefined
          ? runReport(db, query, { userId: actorUserId })
          : listReportRecords(db, query, records, { userId: actorUserId }),
      salesFunnel: async ({ preset, from, to, ...rest }) =>
        salesFunnel(db, { ...rest, ...(await resolvePeriod(db, { preset, from, to })) }),
      meetingStats: async ({ preset, from, to, ...rest }) =>
        meetingStats(db, { ...rest, ...(await resolvePeriod(db, { preset, from, to })) }),
      outreachToPipeline: async ({ preset, from, to, ...rest }) =>
        outreachToPipeline(db, { ...rest, ...(await resolvePeriod(db, { preset, from, to })) }),
    },
    // Every key's, like the lead page's Feedback to the agent: the feedback is
    // posted under this key's owner's name.
    outbound: {
      agentPosts: (input) => agentPosts(db, input),
      agentReads: (input) => agentReads(db, input),
      sendAgentFeedback: ({ leadId, text }) => sendAgentFeedback(db, { leadId, text, actorUserId }),
    },
  } satisfies Partial<CrmWriteLayer>;
}

/** A sidebar layout with the pages it names and the ones the workspace keeps off, as get_sidebar_layout answers. */
async function sidebarView(layout: SidebarLayout) {
  const settings = await getSettings(db);
  // Each page by the name its sidebar item shows, in the workspace's words ("Enquiries", not "Leads").
  const nav = catalogue("nav", settings);
  return {
    layout,
    pages: PAGES.map(({ key }) => ({ key, name: nav(key) })),
    workspaceOff: [...hiddenPages(settings.pagesOff, features.enabledModules())],
  };
}

/**
 * The dashboards binding: the service as the key's owner, every write in one
 * transaction with its audit row. `get_dashboard`'s data is the page's own
 * widget runner, under one deadline for the whole call.
 */
function dashboardsLayer(viewer: Viewer): NonNullable<CrmWriteLayer["dashboards"]> {
  return {
    listDashboards: async () => ({ dashboards: await listDashboards(db, viewer), catalog: await dashboardCatalog(db) }),
    listDashboardTemplates: () => listDashboardTemplates(db, viewer),
    getDashboard: async ({ dashboardId, withData, widgetIds, filters }) => {
      const dashboard = await getDashboard(db, dashboardId, viewer);
      let override = {};
      if (filters !== undefined) {
        const parsed = dashboardFiltersSchema.safeParse(filters);
        if (!parsed.success) throw new DashboardError(issuesText(parsed.error, "filters"));
        override = parsed.data;
      }
      const widgets = widgetIds ? dashboard.widgets.filter((w) => w.id && widgetIds.includes(w.id)) : dashboard.widgets;
      if (!withData) return { ...dashboard, widgets };
      const now = new Date();
      const { fiscalYearStartMonth } = await getSettings(db);
      const resolved = resolveFilters({ ...dashboard.filters, ...override }, { userId: viewer.id, now, fiscalYearStartMonth });
      const run = await runDashboardWidgets(widgets, { db, userId: viewer.id, resolved, now, cache: new Map() });
      return {
        ...dashboard,
        period: resolved.window,
        ...(resolved.previous ? { previousPeriod: resolved.previous } : {}),
        widgets: run.map(({ widget, hints, data }) => ({ ...widget, hints, data })),
      };
    },
    createDashboard: (input) => db.transaction((tx) => createDashboard(tx, viewer, input)),
    updateDashboard: ({ dashboardId, ...input }) =>
      db.transaction((tx) => updateDashboard(tx, viewer, dashboardId, input)),
    deleteDashboard: async ({ dashboardId }) => {
      await db.transaction((tx) => deleteDashboard(tx, viewer, dashboardId));
      return { ok: true };
    },
    setDefaultDashboard: (input) => db.transaction((tx) => setDefaultDashboard(tx, viewer, input)),
    getOverviewLayout: async () => ({ ...(await overviewLayoutFor(db, viewer.id)), cards: OVERVIEW_CARDS, cardOptions: OVERVIEW_CARD_OPTIONS }),
    setOverviewLayout: async (input) => ({
      ...(await db.transaction((tx) => setOverviewLayout(tx, viewer, input))),
      cards: OVERVIEW_CARDS,
    }),
    getSidebarLayout: async () => sidebarView(await sidebarLayoutFor(db, viewer.id)),
    setSidebarLayout: async (input) => sidebarView(await db.transaction((tx) => setSidebarLayout(tx, viewer, input))),
    setRecordLayout: (input) => db.transaction((tx) => setRecordLayout(tx, viewer, input)),
    recordLayouts: () => recordLayoutsFor(db, viewer.id),
  };
}
