import type { AreaJob } from "@/lib/jobs/area";
import { getDb } from "@/lib/db/client";
import { readThread } from "./follows";
import { runOwnRead } from "./own";
import { runIntake } from "./sources/bought";
import { runAiRead } from "./read";
import { runReplySend } from "./replies";
import { runSourceRead } from "./reading";
import { enqueueRecheckOnBoot, runRecheck } from "./recheck";
import { enqueueRollupOnBoot, runRollup } from "./rollup";
import { enqueueListeningTickOnBoot, runListeningTick } from "./tick";

export const listeningJobs: readonly AreaJob[] = [
  { kind: "listening.tick", run: async (_payload, job) => void (await runListeningTick(getDb(), job.id)), boot: (db) => enqueueListeningTickOnBoot(db) },
  { kind: "listening.read", run: async (payload) => void (await runSourceRead(getDb(), String(payload.source))) },
  { kind: "listening.rollup", run: async (_payload, job) => void (await runRollup(getDb(), job.id)), boot: (db) => enqueueRollupOnBoot(db) },
  { kind: "listening.recheck", run: async (_payload, job) => void (await runRecheck(getDb(), job.id)), boot: (db) => enqueueRecheckOnBoot(db) },
  { kind: "listening.ai", run: async (payload) => void (await runAiRead(getDb(), String(payload.run))) },
  { kind: "listening.intake", run: async (payload) => void (await runIntake(getDb(), payload)) },

  { kind: "listening.thread", run: async (payload) => void (await readThread(getDb(), String(payload.id))) },
  { kind: "listening.own", run: async (payload) => void (await runOwnRead(getDb(), String(payload.accountId))) },
  { kind: "listening.reply", run: async (payload) => void (await runReplySend(getDb(), String(payload.replyId))) },

];
