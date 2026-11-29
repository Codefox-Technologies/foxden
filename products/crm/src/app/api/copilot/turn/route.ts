import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v3";
import { db } from "@/db/client";
import { rateLimit } from "@/lib/rate-limit";
import { getAllowedUser } from "@/lib/session";
import type { TurnLine } from "@/modules/copilot/agent";
import { VISITED_MAX, screenPage } from "@/modules/copilot/screen";
import { TURNS_PER_MINUTE, copilotOn } from "@/modules/copilot/service";
import { runCopilotTurn } from "@/modules/copilot/turn";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Production's nginx closes a response that sends nothing for 60 seconds, and
 * one gateway call on the best tier can take about that long: a bare newline
 * this often keeps the line open while the copilot thinks (the panel skips
 * blank lines).
 */
const KEEPALIVE_MS = 15_000;


const page = { path: z.string().startsWith("/").max(300), title: z.string().max(200).default("") };
const bodySchema = z.object({
  threadId: z.string().regex(/^cpt_[A-Za-z0-9]{1,60}$/).optional(),
  message: z.string().trim().min(1, "Write a message first.").max(4_000, "Keep a message under 4,000 characters."),
  screen: z.object(page).nullable().default(null),
  visited: z
    .array(z.object({ ...page, at: z.string().max(40) }))
    .max(VISITED_MAX)
    .default([]),
});

/**
 * POST: one CRM Copilot turn, streamed back as NDJSON, one `TurnLine` a line:
 * the thread, each tool step as it starts and ends, then the answer or the
 * proposal (or an error sentence). Session-authed like every route a page
 * fetches; 404 when the copilot is off, so a switched-off instance answers as
 * if it had none.
 */
export async function POST(req: NextRequest): Promise<Response> {
  const user = await getAllowedUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!(await copilotOn(db))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!rateLimit(`copilot-turn:${user.id}`, TURNS_PER_MINUTE, 60_000)) {
    return NextResponse.json(
      { error: "That is a lot of questions in one minute. Give the copilot a moment, then try again." },
      { status: 429 },
    );
  }
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "That message could not be read." }, { status: 400 });
  }
  const body = parsed.data;
  const screen = body.screen ? screenPage(body.screen.path, body.screen.title) : null;
  const visited = screen ? body.visited.map((v) => ({ ...screenPage(v.path, v.title), at: v.at })) : [];

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      // A panel closed mid-turn cancels the stream; the turn still finishes and
      // is stored, so the reply is there when the chat is opened again.
      const write = (text: string) => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          // The reader has gone.
        }
      };
      const send = (line: TurnLine) => write(`${JSON.stringify(line)}\n`);
      const keepAlive = setInterval(() => write("\n"), KEEPALIVE_MS);
      try {
        await runCopilotTurn(
          { user: { id: user.id, name: user.name, role: user.role }, threadId: body.threadId, message: body.message, screen, visited },
          send,
        );
      } finally {
        clearInterval(keepAlive);
        try {
          controller.close();
        } catch {
          // Already cancelled by the reader.
        }
      }
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store",
      // nginx in front of the app would otherwise hold the steps back until the answer.
      "x-accel-buffering": "no",
    },
  });
}
