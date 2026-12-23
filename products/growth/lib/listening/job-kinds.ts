/** A leaf file: it imports nothing, so the kinds' union never makes an import cycle. */
export const LISTENING_JOB_KINDS = ["listening.tick", "listening.read", "listening.own", "listening.thread", "listening.intake", "listening.ai", "listening.reply", "listening.recheck", "listening.rollup"] as const;
export type ListeningChainKind = "listening.tick" | "listening.recheck" | "listening.rollup";
