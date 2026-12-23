/**
 * Only advice: nothing here changes the number of bots. `BOT_COST` is the one place these planning numbers
 * live; the install floors are `tools/foxden/manifests/recall.yaml`'s, and a test checks the two agree. GB is
 * 10^9 bytes, as `os.totalmem()` counts.
 */
export const BOT_COST = {
  perBot: {
    /** One headful Chromium in a live meeting, 1.72 to 1.80 GiB on a production box. [MEASURED] */
    ramGb: 1.8,
    /** The browser: about one core. [MEASURED] */
    browserCpu: 1.0,
    /** The meeting's share of the `stt` service. [ESTIMATE] */
    sttCpu: 0.25,
  },
  /** Everything that is not a bot. */
  base: {
    ramGb: {
      /** Parakeet TDT 0.6B v3, int8, loaded. */
      stt: 1.7,
      /** Next.js server. [ESTIMATE] */
      app: 0.4,
      /** Postgres 17, default shared_buffers. [ESTIMATE] */
      db: 0.2,
      /** caddy + updater. [MEASURED] */
      edge: 0.02,
      /** Ubuntu userland + dockerd. [ESTIMATE] */
      os: 0.5,
    },
    /** App, database and OS at idle. [ESTIMATE] */
    cpu: 0.3,
  },
} as const;

export type BotCost = typeof BOT_COST;

export interface HostResources {
  /** Fractional when a cgroup quota says so. */
  cpus: number;
  /** GB of 10^9 bytes. */
  memoryGb: number;
}

export interface BotRecommendation {
  /** 0 when not even one fits. */
  bots: number;
  /** CPU wins a tie. */
  limitedBy: "cpu" | "memory";
  byCpu: number;
  byMemory: number;
  reason: string;
}

const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
const fmt = (n: number) => String(Math.round(n * 10) / 10);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function fit(have: number, base: number, each: number): number {
  if (!Number.isFinite(have) || have <= base) return 0;
  // The epsilon keeps 1.7 - 0.3 = 1.3999999… from rounding a whole bot away.
  return Math.floor((have - base) / each + 1e-9);
}

export function recommendBots(host: HostResources, cost: BotCost = BOT_COST): BotRecommendation {
  const baseRam = sum(cost.base.ramGb);
  const perBotCpu = cost.perBot.browserCpu + cost.perBot.sttCpu;
  const byCpu = fit(host.cpus, cost.base.cpu, perBotCpu);
  const byMemory = fit(host.memoryGb, baseRam, cost.perBot.ramGb);
  const limitedBy = byMemory < byCpu ? "memory" : "cpu";
  const bots = Math.min(byCpu, byMemory);

  let reason: string;
  if (limitedBy === "memory") {
    reason =
      bots === 0
        ? `This server has ${fmt(host.memoryGb)} GB of memory. Arctic needs about ${fmt(baseRam)} GB ` +
          `before its first bot and ${fmt(cost.perBot.ramGb)} GB for each one, so not even one bot fits.`
        : `${fmt(host.memoryGb)} GB of memory, less about ${fmt(baseRam)} GB for Arctic itself, leaves room ` +
          `for ${plural(bots, "bot")} at ${fmt(cost.perBot.ramGb)} GB each; the CPU would allow ${byCpu}.`;
  } else {
    reason =
      bots === 0
        ? `This server has ${plural(Number(fmt(host.cpus)), "CPU core")}. Arctic needs about ${fmt(cost.base.cpu)} ` +
          `of a core for itself and ${fmt(perBotCpu)} for each bot, so not even one bot fits.`
        : `${plural(Number(fmt(host.cpus)), "CPU core")}, less about ${fmt(cost.base.cpu)} for Arctic itself, ` +
          `leaves room for ${plural(bots, "bot")} at ${fmt(perBotCpu)} cores each; memory would allow ${byMemory}.`;
  }
  return { bots, limitedBy, byCpu, byMemory, reason };
}

export interface CapacityAdvice {
  recommendedBots: number;
  configuredBots: number;
  limitedBy: "cpu" | "memory";
  summary: string;
  /** Null when the fleet matches the box. */
  advice: string | null;
  /** `warning` when the fleet is set above what the box can carry. */
  tone: "success" | "warning";
  reason: string;
  basis: string;
}

export const CAPACITY_BASIS =
  "Estimated from this server's CPU and memory with nothing else on it busy. Each meeting starts only when the " +
  "server has the memory and CPU free at that moment, so other products sharing it are counted as they run. " +
  "It is a suggestion only: the fleet size is the number of bot-service replicas in the compose file.";

export function capacityAdvice(rec: BotRecommendation, configuredBots: number): CapacityAdvice {
  const limit = rec.limitedBy === "cpu" ? "CPU" : "memory";
  const n = rec.bots;
  const m = configuredBots;
  const summary =
    n === 0
      ? `This server is too small for even one bot (limited by ${limit}). Currently set to ${m}.`
      : `With nothing else busy, this server could run about ${plural(n, "bot")} at once (limited by ${limit}). Currently set to ${m}.`;

  let advice: string | null = null;
  if (m > n) {
    advice =
      n === 0
        ? "Move Arctic to a larger server: meetings on this one are likely to lag, drop audio or fail."
        : `The fleet is set higher than this server can carry: with more than ${plural(n, "meeting")} live ` +
          "at once, bots may lag, drop audio or fail. Run fewer bot-service replicas " +
          "(docker-compose.two-bot.yml runs two, docker-compose.single-bot.yml one) or move to a larger server.";
  } else if (m < n) {
    advice =
      "There is room for more: each extra bot-service replica adds one concurrent meeting. " +
      "The shipped stack runs four, and docker-compose.fleet-8.yml runs eight.";
  }

  return {
    recommendedBots: n,
    configuredBots: m,
    limitedBy: rec.limitedBy,
    summary,
    advice,
    tone: m > n ? "warning" : "success",
    reason: rec.reason,
    basis: CAPACITY_BASIS,
  };
}
