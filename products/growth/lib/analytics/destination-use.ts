import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { resultsReportRecipients, resultsReports, trackedSites } from "@/lib/db/schema";
import type { DestinationUser } from "@/lib/destinations/users";

/** Removing the channel takes it off the mail, so nothing refuses the removal. */
export const reportsDestinationUse: DestinationUser = {
  usedBy: async (dbx, destinationIds) => {
    if (!destinationIds.length) return [];
    const rows = await dbx
      .select({ destinationId: resultsReportRecipients.destinationId, id: resultsReports.id, name: resultsReports.name })
      .from(resultsReportRecipients)
      .innerJoin(resultsReports, eq(resultsReports.id, resultsReportRecipients.reportId))
      .where(and(inArray(resultsReportRecipients.destinationId, [...destinationIds]), isNull(resultsReportRecipients.removedAt), ne(resultsReports.state, "archived")));
    return rows.map((r) => ({ destinationId: r.destinationId!, label: `Results mail: ${r.name}`, href: `/results/reports/mails/${r.id}` }));
  },
  removeRefusal: async () => null,
};

/** Removing the channel leaves the alert telling the managers only. */
export const websiteAlertsDestinationUse: DestinationUser = {
  usedBy: async (dbx, destinationIds) => {
    if (!destinationIds.length) return [];
    const rows = await dbx
      .select({ id: trackedSites.id, name: trackedSites.name, dest: sql<string>`${trackedSites.spikeAlert} ->> 'destinationId'` })
      .from(trackedSites)
      .where(and(isNull(trackedSites.archivedAt), sql`${trackedSites.spikeAlert} ->> 'destinationId' IN ${[...destinationIds]}`));
    return rows.map((r) => ({ destinationId: r.dest, label: `Traffic alert: ${r.name}`, href: `/settings/tracking/${r.id}#traffic-alert` }));
  },
  removeRefusal: async () => null,
};
