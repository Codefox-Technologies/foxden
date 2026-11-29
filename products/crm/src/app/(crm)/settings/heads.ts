/**
 * The words of the settings screens' headings that are written in the page
 * rather than in the message catalogue. The screen prints them and its loading
 * skeleton draws them in outline (`head-skeleton.tsx`), so the line wraps at
 * the same word in both and the first card does not move (Corwin).
 */
export const SETTINGS_HEADS = {
  mcp: {
    title: "API keys",
    description: "Personal keys for the Fennec browser extension. Each sees exactly what you see, and every change is recorded against your name.",
  },
  targets: {
    title: "Sales targets",
    description:
      "What the team and each rep are aiming at: revenue per period, and calls a day and a week. The dashboard's attainment tiles and the AI narrative read the revenue ones; the Overview shows the calling ones.",
  },
  jobs: {
    title: "Job queue",
    description: "Durable outbox jobs: background email, automation, webhooks and SLA scans. Open a job to read its payload and last error.",
  },
  updates: {
    title: "Updates",
    description: "Which version this install runs, whether a newer one is published, and how to update it.",
  },
  companyMatching: {
    title: "Company matching",
    description:
      "Tune how duplicate detection decides two company names are the same company, and record the manual answers for the cases it gets wrong.",
  },
  catalogue: {
    title: "Catalogue",
    description:
      "What the company sells, and what it charges for it. A product is priced once per price list, so the same item can carry a different price for each department or market.",
  },
  catalogueImport: {
    title: "Import products",
    description:
      "Load a product list from a spreadsheet. Save it as CSV first; a header row, then one product per row. A price column lands on the price list you choose.",
  },
  picklists: {
    title: "Picklists",
    /** In the instance's word for a lead (`renameLead`). */
    description: "The options behind the Lead source and Company size dropdowns: what each is called, its colour, its order and the default.",
  },
  options: {
    title: "Options",
    description: (partners: boolean) =>
      `What this workspace's dropdowns offer${partners ? ", and what a partner sees" : ""}. Takes effect immediately, no deploy.`,
  },
} as const;
