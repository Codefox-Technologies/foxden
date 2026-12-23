/** The loading skeleton draws these too (`head-skeleton.tsx`), so the line wraps at the same word in both. */
export const SETTINGS_HEADS = {
  targets: {
    title: "Sales targets",
    description:
      "What the team and each rep are aiming at: revenue per period, and calls a day and a week. The dashboard's attainment tiles and the AI narrative read the revenue ones; the Overview shows the calling ones.",
  },
  jobs: {
    title: "Background work",
    description: "What Fennec is doing by itself: email, automation and syncs. Open one to see why it failed, and try it again.",
  },
  updates: {
    title: "Updates",
    description: "Which version this install runs, whether a newer one is published, and how to update it.",
  },
  catalogue: {
    title: "Catalogue",
    description:
      "What the company sells, and what it charges for it. A product is priced once per price list, so the same item can carry a different price for each department or market.",
  },
} as const;
