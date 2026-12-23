export const GUIDES: Record<string, string[]> = {
  orders: [
    "Orders carry their lines, credit terms and discount; COD, over-limit or deep discounts wait for credit control.",
    "Confirmed orders push to your ERP; lines short of stock put the order on a stock hold until goods arrive.",
    "Stock levels come from a ledger: goods in add, shipments take away, returns go back, per location.",
    "Purchase orders to suppliers need a manager from £1,000, go out with their PDF and are received line by line.",
    "Customers follow orders, deliveries, invoices and returns in the portal, and request returns there.",
  ],
  desk: [
    "Tickets arrive from the portal, email, phone or chat and get an agent and an SLA by priority.",
    "The clock runs on support hours (P1 round the clock), is met by the first reply the requester can see, and pauses while you wait on them.",
    "VIPs start at High, P1s reach the desk leads at once, breaches escalate, quiet waits nudge then resolve.",
    "Access requests wait for a lead's approval; articles are reviewed before they publish.",
    "Problems gather tickets with one cause and, once fixed, resolve them all and make a post-incident report.",
  ],
  projects: [
    "Projects sit in programmes, with phases, tasks, a Gantt, time against budget and weekly updates.",
    "Resource requests ask for a role; booking someone against one fills it.",
    "People show their capacity and how booked they are; over-booking tells delivery.",
    "The RAID log scores risks and issues across projects; high scores reach the owner and delivery.",
    "Timesheets go to a delivery lead, invoices to finance, and clients see sent invoices in their portal.",
  ],
  recruiting: [
    "New roles go to the people team for approval before they open.",
    "Every application gets a recruiter, an acknowledgement and an answer within two working days.",
    "Interviews tell their interviewer, chase feedback and roll scores up; strong candidates are flagged.",
    "Offers go to the hiring manager and the people team, then out with a letter; the candidate answers in their portal.",
    "Acceptance hires them, fills the role and starts a nine-task onboarding plan timed from the start date.",
  ],
  procurement: [
    "Purchase requests carry a cost centre and a budget check; from £10,000 they need three quotes.",
    "The budget holder approves, then procurement from £5,000 and finance from £25,000 or when over budget.",
    "Approved, a draft order waits; issued with its PDF, the supplier acknowledges it in their portal.",
    "Supplier invoices are matched against the order and the goods received; mismatches become exceptions.",
    "Budgets show what's committed and left; contracts come up for renewal two months before they end.",
  ],
  service: [
    "Assets and agreements plan the next service before it's due.",
    "Jobs go through triage, dispatch and a visit, with an SLA that pauses while you wait on parts or a PO.",
    "Engineers sign off on site; the service report is made and billable time becomes charges.",
    "Customers raise jobs and follow them, their assets and certificates in the portal.",
  ],
  requests: [
    "Purchases, expenses, leave and access requests each have their own form.",
    "Each goes to the approvers its policy names: a manager, finance from a threshold.",
    "Requesters, inside or outside the organisation, raise and follow theirs in the portal.",
  ],
};
