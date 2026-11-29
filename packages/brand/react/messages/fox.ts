/** The words of the fox's hidden run and its tricks: LocaleProvider's
 * messages.fox. A function receives what it must place in the sentence, so a
 * translation can reorder or pluralise it. The run's code ("fox") is keys to
 * type, not a word, and stays as it is. */
export interface FoxMessages {
  /** The run's dialog: its title, its description and the controls its surface announces. */
  title: string;
  description: string;
  controls: string;
  /** The ready card: the space bar starts, the arrows jump and duck, and the rules. */
  toRun: string;
  jumpHint: string;
  duckHint: string;
  rules: string;
  /** The ready card's best score, given it. */
  bestReadiness: (best: number) => string;
  /** The paused card. */
  paused: string;
  toCarryOn: string;
  /** The end card: the score's word, a new best, or the best to beat, given it. */
  readiness: string;
  newBest: string;
  bestAfter: (best: number) => string;
  toShipAgain: string;
  /** What the end card says aloud: the cause, the score and the best. */
  runOver: (cause: string, score: number, best: number) => string;
  /** A phase's number of the last one, and the run's last stage. */
  phaseOf: (phase: number, last: number) => string;
  handedOver: string;
  /** How far the run got: a phase, given its number, the last number and its name, or the end. */
  reachedPhase: (phase: number, last: number, name: string) => string;
  reachedLive: string;
  /** Protocol's five phases, then what it was all for, in order. */
  phases: readonly string[];
  /** What ended the run, by hazard. */
  causes: { bug: string; swarm: string; lock: string; page: string };
  /** What rises over the fox when a Probe is picked up and when it takes a hit. */
  probeOn: string;
  caughtByProbe: string;
  /** The canvas's score labels, drawn in capitals. */
  hudReadiness: string;
  hudBest: string;
  hudNewBest: string;
  /** The streak beside its tick and count, given the count and whether it is at its cap. */
  streak: (count: number, max: boolean) => string;
  /** The tricks' names, by trick id (boop, tug, shake, carry, fling, flip, lullaby, seek). */
  trickNames: Record<string, string>;
  /** The tag for a newly found trick, given its name, how many are found and how many there are. */
  trickFound: (name: string, found: number, total: number) => string;
  /** The tag for the last trick, the one hint at the run, given the total and the code to type. */
  allTricks: (total: number, code: string) => string;
  /** Help's score line, given how many are found and how many there are. */
  trickScore: (found: number, total: number) => string;
  /** The palette's empty line, once ever, for a search that is the run's code. */
  paletteHint: (code: string) => string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const FOX_MESSAGES: FoxMessages = {
  title: 'Ship it',
  description: 'Take it from intake to production. Mind the bugs.',
  controls: 'Space or up arrow to jump, hold to leap. Down arrow to duck. P to pause.',
  toRun: 'to run',
  jumpHint: 'jump, hold to leap.',
  duckHint: 'duck the 3am page.',
  rules: 'Passing checks build a streak. A Probe takes one hit for you.',
  bestReadiness: best => `Best readiness ${best}`,
  paused: 'Paused',
  toCarryOn: 'to carry on',
  readiness: 'Readiness',
  newBest: ', a new best.',
  bestAfter: best => `. Best ${best}.`,
  toShipAgain: 'to ship again',
  runOver: (cause, score, best) => `${cause} Readiness ${score}. Best ${best}.`,
  phaseOf: (phase, last) => `Phase ${phase} of ${last}`,
  handedOver: 'Handed over',
  reachedPhase: (phase, last, name) => `Reached phase ${phase} of ${last}: ${name}.`,
  reachedLive: 'You got it live, and handed it over.',
  phases: ['Intake & Context Lock', 'Audit & Triage', 'Production Blueprint', 'Hardening Sprints', 'Launch & Ops Readiness', 'Live, and you own it'],
  causes: {
    bug: 'A bug made it to production.',
    swarm: 'Too many bugs, all at once.',
    lock: 'Locked in. Should have owned it.',
    page: 'Paged at 3am.',
  },
  probeOn: 'Probe on',
  caughtByProbe: 'Caught by Probe',
  hudReadiness: 'READINESS',
  hudBest: 'BEST',
  hudNewBest: 'NEW BEST',
  streak: (count, max) => `✓ ×${count}${max ? ' max' : ''}`,
  trickNames: { boop: 'Boop', tug: 'Tail tug', shake: 'Shake', carry: 'Carry', fling: 'Fling', flip: 'Backflip', lullaby: 'Lullaby', seek: 'Found you' },
  trickFound: (name, found, total) => `${name}, ${found} of ${total}`,
  allTricks: (total, code) => `All ${total} tricks. Good fox. Now type "${code}".`,
  trickScore: (found, total) => `Fox tricks: ${found} of ${total}`,
  paletteHint: code => `Nothing matches “${code}”. Try typing it outside a box.`,
};
