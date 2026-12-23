/**
 * What Release does, for each kind of ask: the one sentence drawn beside it, the same in the review drawer and on the
 * area's page. Release is one press, so these words say what a confirmation would have asked. Client-safe: this file
 * imports nothing.
 */

const n = (v: number) => v.toLocaleString("en-GB");

export const NAMES_TO_LINKEDIN = "Also their first and last names to LinkedIn, in plain text";
const and = (xs: readonly string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

export const RELEASE_SAYS = {
  blogChange: "Readers see it at once, on every page of the blog.",
  blogPost: (address: string, later: boolean) =>
    later
      ? `Exactly this version goes live at ${address} at the time it asks for, after its checks pass again then, whatever the draft holds by then.`
      : `Exactly this version goes live at once at ${address}, as it was asked for, whatever the draft holds now.`,
  pageVersion: (address: string) => `Exactly this version goes live at once at ${address}, as it was asked for, whatever the draft holds now.`,
  guideChange: "Visitors read and get it at once, wherever the guide is offered.",
  guideOn: (hasFile: boolean) => (hasFile ? "It takes requests at once, wherever it is offered: people who give their address get its file." : "It takes requests once it has a file, wherever it is offered."),
  siteChange: (popupOn: boolean) => (popupOn ? "Your website opens the pop-up at once, as its rules say." : "Your website shows it at once."),
  siteOn: "The pages of your website that carry its line show its forms and guides at once.",
  formChange: "Visitors read it at once, on the form's page and every page that shows it.",
  linkOn: "It sends people on at once, to where it goes.",
  campaign: (reach: string, later: boolean) => (later ? `${reach} It is checked again at its time; you can cancel it until then.` : `${reach} It starts going in a moment. Mail that goes cannot be called back.`),
  post: (where: string, goes: string) => `This goes to ${where} ${goes}. Once people have seen a post it cannot be called back: deleting it later on the network does not undo what was read, shared or copied.`,
  journey: (j: { cohort: number | null; positions: { move: number; stay: number } | null; changes: number; effects: readonly string[]; languages?: readonly string[]; move?: boolean }) => {
    const parts: string[] = [];
    if (j.cohort !== null) parts.push(`${j.cohort === 1 ? "1 person enters" : `${n(j.cohort)} people enter`} at once.`);
    if (j.positions && j.positions.move + j.positions.stay > 0)
      parts.push(j.move === false ? "Everyone in it finishes on the version they started: the change reaches only people who enter from now on." : `${j.positions.move} can move to the new path where they stand; ${j.positions.stay} finish as they started.`);
    if (j.changes) parts.push(`${j.changes === 1 ? "1 change" : `${j.changes} changes`} go live.`);
    if (!parts.length) parts.push("People enter as its trigger says, one at a time.");
    if (j.effects.length) parts.push(`Beyond email: ${j.effects.map((e) => e.charAt(0).toLowerCase() + e.slice(1)).join("; ")}.`);
    parts.push(...(j.languages ?? []));
    return `${parts.join(" ")} Mail that goes cannot be called back.`;
  },
  journeyHeld: "They start at the first step now, without counting against today's limit. Its emails go to them as they reach each one.",
  archiveEntry: (address: string) => `Exactly this copy shows at once at ${address}, for anyone with the address.`,
  formOn: "It takes sign-ups at once: on its page, its embed and every page that shows it.",
  trackingRules: "The rules change at once, for every site's visitors.",
  /**
   * Counting runs only where a site on On your site lists the address: `uncounted` names the addresses none lists,
   * `none` says that is every one of them.
   */
  trackedSite: (startsCounting: boolean, uncounted: readonly string[] = [], none = false) =>
    !startsCounting
      ? "It changes at once for the site's visitors."
      : !uncounted.length
        ? "Counting starts at once on the site's addresses."
        : none
          ? `Nothing is counted until a site on On your site lists its addresses: none lists ${and(uncounted)} yet.`
          : `Counting starts at once on the addresses a site on On your site lists; not yet on ${and(uncounted)}.`,
  audience: (people: number, companies: boolean, destinations: readonly string[], names = false) =>
    `This sends ${n(people)} people's ${companies ? "company names and domains" : "hashed email addresses"} to ${and(destinations)} now, then every day as people come to match or leave.${names ? ` ${NAMES_TO_LINKEDIN}.` : ""} A platform keeps what it matched by its own rules.`,
  heldPeople: (destinations: readonly string[]) => `They go at the next sync: their hashed addresses to ${and(destinations)}. A platform keeps what it matched by its own rules.`,
  adsQuestion: "Every form that asks about ads, and the preferences page, show these words from now. A yes already given keeps the words it was given to.",
  conversion: (what: "start" | "release_changes" | "resume" | "past_events", source: string, destinations: readonly string[], past = 0) =>
    what === "past_events"
      ? `This sends ${n(past)} past ${past === 1 ? "event" : "events"} to ${and(destinations)} now, each where its platform still takes it. A platform keeps what it was told.`
      : `From now on, ${source.charAt(0).toLowerCase()}${source.slice(1)} ${what === "resume" ? "are sent again" : "are sent"} to ${and(destinations)}, for people who clicked their ads or may be sent by address. A platform keeps what it was told.`,
} as const;
