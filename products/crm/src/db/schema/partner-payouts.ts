import { bigint, date, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { deals } from "./crm";
import { partners } from "./partners";

/**
 * The authoritative record of what has been paid to a partner. A clawback is a NEGATIVE row: net paid is
 * SUM(amount_centimes) per partner, grouped by currency, never summed across. Both FKs are RESTRICT;
 * currency is copied from the deal at entry time.
 */
export const partnerPayouts = pgTable(
  "partner_payouts",
  {
    id: text("id").primaryKey(),
    partnerId: text("partner_id")
      .notNull()
      .references(() => partners.id, { onDelete: "restrict" }),
    dealId: text("deal_id")
      .notNull()
      .references(() => deals.id, { onDelete: "restrict" }),
    // Minor units. Negative for a clawback.
    amountCentimes: bigint("amount_centimes", { mode: "bigint" }).notNull(),
    currency: text("currency").notNull(),
    // Value date. For a clawback, the date it was applied.
    paidOn: date("paid_on").notNull(),
    reference: text("reference"),
    notes: text("notes"),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("partner_payouts_partner_idx").on(t.partnerId),
    index("partner_payouts_deal_idx").on(t.dealId),
  ],
);
