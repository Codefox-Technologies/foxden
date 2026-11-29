// Reference data copied from the v9 lab, seeded.

export const ST = [['Qualified', 12, 325000, 5, 'blue'], ['Scoping / Audit', 3, 105000, 10, 'teal'], ['POC', 2, 108000, 15, 'orange'], ['Proposal & Commercials', 3, 194500, 20, 'pink'], ['Negotiation / Decision', 2, 168000, 30, 'green']] as const;

export const SHORT = ['Qualified', 'Scoping', 'POC', 'Proposal', 'Negotiation'] as const;

export const FUN = [['New', 22, 6], ['Rung / reached out', 14, 3], ['Contacted', 11, 5], ['Discovery booked', 5, 3], ['Discovery sat', 2, 1], ['Converted', 1, 1]] as const;

export const DATED = [
  ['Verde Mobility', 67000, '2026-10-11', 2], ['Vltava Labs', 29000, '2026-10-12', 1], ['Kestrel Health', 28000, '2026-10-16', 0],
  ['Cedar Learning', 38500, '2026-10-22', 3], ['Levant Logistics', 64000, '2026-10-23', 3], ['Sandline Properties', 36000, '2026-10-27', 0],
  ['Northgate Insurance', 92000, '2026-11-02', 3], ['Lumen Studio', 22000, '2026-11-07', 1], ['Marea Hospitality', 48000, '2026-11-13', 4],
  ['Tidewater Agritech', 54000, '2026-11-18', 1], ['Crescent Pay', 120000, '2026-11-24', 4], ['Oasis Dental Group', 41000, '2026-11-29', 2],
  ['Monsoon Travel', 17000, '2026-11-30', 0],
] as const;

export const DAILY = { '2026-09-01': 4, '2026-09-02': 3, '2026-09-03': 2, '2026-09-04': 1, '2026-09-05': 2, '2026-09-06': 1, '2026-09-07': 7, '2026-09-08': 1, '2026-09-09': 3, '2026-09-10': 1, '2026-09-11': 4, '2026-09-12': 2, '2026-09-14': 2, '2026-09-17': 3, '2026-09-18': 2, '2026-09-19': 2, '2026-09-20': 2, '2026-09-21': 5, '2026-09-22': 1, '2026-09-23': 2, '2026-09-25': 3, '2026-09-26': 8, '2026-09-27': 3, '2026-09-28': 1, '2026-09-29': 2, '2026-09-30': 3, '2026-10-01': 3, '2026-10-02': 1, '2026-10-03': 6, '2026-10-04': 2, '2026-10-05': 5, '2026-10-06': 2, '2026-10-07': 5, '2026-10-08': 3, '2026-10-09': 2, '2026-10-10': 4, '2026-10-11': 2, '2026-10-12': 2, '2026-10-13': 7, '2026-10-14': 12, '2026-10-15': 6 } as const;

export const NPS = [2, 1, 1, 4, 4, 7, 9, 13, 36, 32, 23] as const;

export const OVERALL = { 1: 3, 2: 6, 3: 22, 4: 67, 5: 34 } as const;

export const ROLE = { Operations: 45, Marketing: 24, Product: 23, Engineering: 20, Leadership: 20 } as const;

export const FEATURES = { 'Scheduled reports': 114, 'Shared dashboards': 108, 'CSV exports': 89, 'Alerts': 75, 'Integrations': 63, 'API access': 48 } as const;

export const TEAM = { 3: 9, 4: 13, 5: 14, 6: 8, 7: 11, 8: 7, 9: 5, 10: 6, 11: 6, 12: 5, 13: 1, 14: 4, 15: 5, 16: 1, 17: 5, 18: 2, 19: 4, 20: 2, 21: 2, 22: 3, 23: 2, 24: 1, 25: 1, 26: 4, 28: 1, 30: 1, 31: 2, 32: 2, 33: 1, 35: 1, 36: 2, 37: 1 } as const;

export const SINCE = { '2023-02': 3, '2023-03': 2, '2023-04': 1, '2023-05': 2, '2023-06': 1, '2023-07': 2, '2023-08': 1, '2023-09': 2, '2023-11': 3, '2023-12': 2, '2024-01': 3, '2024-02': 3, '2024-03': 2, '2024-04': 4, '2024-05': 1, '2024-06': 1, '2024-07': 3, '2024-08': 3, '2024-09': 2, '2024-10': 5, '2024-11': 2, '2024-12': 3, '2025-01': 4, '2025-02': 3, '2025-03': 3, '2025-04': 6, '2025-05': 2, '2025-06': 3, '2025-07': 2, '2025-08': 8, '2025-09': 4, '2025-10': 5, '2025-11': 5, '2025-12': 8, '2026-01': 1, '2026-02': 3, '2026-03': 5, '2026-04': 1, '2026-05': 5, '2026-06': 4, '2026-07': 4, '2026-08': 5 } as const;

export const COLS = [['very_unhappy', 'Very unhappy'], ['unhappy', 'Unhappy'], ['neutral', 'Neutral'], ['happy', 'Happy'], ['very_happy', 'Very happy']] as const;

export const MATRIX = [
  ['Onboarding', { very_unhappy: 9, unhappy: 34, neutral: 35, happy: 39, very_happy: 15 }],
  ['Reliability', { very_unhappy: 0, unhappy: 14, neutral: 34, happy: 49, very_happy: 35 }],
  ['Speed', { very_unhappy: 3, unhappy: 19, neutral: 41, happy: 41, very_happy: 28 }],
  ['Support', { very_unhappy: 9, unhappy: 21, neutral: 51, happy: 37, very_happy: 14 }],
  ['Pricing', { very_unhappy: 23, unhappy: 41, neutral: 43, happy: 25, very_happy: 0 }],
] as const;

export const RANKS = { 'AI summaries': [82, 19, 10, 21], 'Mobile app': [13, 44, 43, 32], 'Single sign-on': [24, 30, 36, 42], 'Finer permissions': [13, 39, 43, 37] } as const;

export const DRAFTS_AT = [['About your team', 7], ['Your experience', 14], ['What comes next', 6], ['Staying in touch', 2]] as const;

export const SUBMITTED = 132 as const;

export const ONE_CHANGE = [
  ['Nothing major; the reliability since spring has been excellent.', 13], ['Honestly very little. Maybe a dark mode for the late shifts.', 12],
  ['CSV exports should keep the column order we set in the table.', 10], ['Pricing jumped at renewal without warning. A heads-up a quarter earlier would have helped.', 9],
  ['An API endpoint for the annotations would let us automate the last manual step.', 9], ['Let us schedule a report to a Slack channel rather than only to email.', 8],
  ['Keep doing what you are doing. The weekly report is the first thing I open on Monday.', 7], ['The dashboard filters reset every time I switch tabs, which is a small but constant annoyance.', 7],
  ['A mobile view for checking numbers on the train would be lovely.', 7], ['Single sign-on is the one thing our IT team keeps asking about.', 6],
  ['More integrations, especially with our ticketing tool.', 6], ['Support replies took three days during our renewal, which made the whole team nervous.', 4],
  ['Alerts fire too often and the team has started ignoring them.', 3], ['Reports time out on our larger accounts, so we export to spreadsheets and lose the point of the dashboards.', 3],
  ['Onboarding new teammates is slow because permissions have to be set one by one.', 1],
] as const;
