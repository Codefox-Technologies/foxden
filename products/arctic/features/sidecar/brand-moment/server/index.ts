import "server-only";
import { NextResponse } from "next/server";
import { getSessionCtx, type SessionCtx } from "@/lib/auth";
import { getMeeting, getMeetingAccessById } from "@/lib/db";
import { botServiceUrls } from "@/lib/bot/fleet";
import { holdPresentation, presentInCall } from "@/lib/bot";
import { isActive } from "@/lib/types";
import {
  BRAND_MOMENT_TEMPLATE_VERSION,
  MAX_SOURCE_IMAGE_BYTES,
  composeBrandMoment,
  normalizeAccent,
} from "./compose";
import {
  beginBrandMoment,
  brandMomentInputHash,
  completeBrandMoment,
  discardBrandMoment,
  failBrandMoment,
  getBrandMoment,
  getBrandMomentMedia,
  newAssetId,
  recordBrandMomentPresented,
  toBrandMomentView,
} from "./store";
import type { BrandMomentSource } from "../types";

/**
 * The brand moment's server facade.
 *
 * Two authority levels, exactly as Sidecar's own route draws them: anyone who
 * can see the meeting may READ the state (so a colleague opening the console
 * is not shown an empty box), and only the meeting's owner or an admin may
 * compose, present, or discard. Everything below reaches Arctic's own
 * visibility predicate BEFORE touching feature-owned state, so a cross-org or
 * private meeting id stays opaque rather than becoming a probe.
 *
 * The one thing this file exists to be careful about is the difference between
 * its two mutations. `compose` is internal: it spends CPU and writes a row.
 * `present` is CLIENT-VISIBLE — participants in a live call see the result —
 * and that is a different kind of act, so it is a separate action, behind a
 * separate confirmation in the UI, with its own audit trail and its own honest
 * failure reporting. They are deliberately not one button with a flag.
 */

export type BrandMomentRouteContext = { params: Promise<{ id: string }> };

/**
 * Big enough for an 8 MB logo carried as base64 (~1.34x), and no bigger. The
 * console's other route caps at 16 KB because it carries sentences; this one
 * carries an image, and saying so explicitly is better than sharing a limit
 * that would have to be loosened for everything.
 */
const MAX_COMPOSE_REQUEST_BYTES = Math.ceil(MAX_SOURCE_IMAGE_BYTES * 1.4);

function json(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    // A private artifact and a private status. Never a shared cache's business.
    headers: { "Cache-Control": "private, no-store" },
  });
}
const notFound = () => json({ error: "Not found" }, 404);

/**
 * The canonical Arctic card, fetched from a bot-service instance.
 *
 * Deliberately NOT a copy in this app. The card is a scripted render of the
 * brand package (bot-service/scripts/render-tile-cards.mjs), it is the crossfade
 * partner of the live tile, and it is the first/last frame every shipped clip
 * was generated against — so a second copy here would be a second truth that
 * drifts the moment either side is regenerated, and a drifted endpoint pops at
 * every handoff. Asking the service that will actually SHOW the clip for the
 * frame it will land on keeps exactly one source.
 *
 * Cached for the process: it ships inside an image and cannot change under us
 * without a redeploy, which restarts this process too.
 */
let cachedCard: { bytes: Buffer; from: string } | null = null;
async function canonicalCard(preferredOrigin?: string | null): Promise<Buffer | null> {
  if (cachedCard) return cachedCard.bytes;
  const fleet = botServiceUrls();
  // The meeting's own instance first — it is the one that will play the clip —
  // then any configured instance, since every replica ships the same image.
  const candidates = [
    ...(preferredOrigin && fleet.includes(preferredOrigin) ? [preferredOrigin] : []),
    ...fleet,
  ];
  for (const base of candidates) {
    try {
      const res = await fetch(`${base}/__cfx-beat/arctic-card.png`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) continue;
      const bytes = Buffer.from(await res.arrayBuffer());
      // A PNG, or we did not get what we asked for.
      if (bytes.length < 8 || bytes[0] !== 0x89 || bytes[1] !== 0x50) continue;
      cachedCard = { bytes, from: base };
      return bytes;
    } catch {
      // Unreachable instance — try the next. All of them failing is a real
      // answer ("we cannot compose right now"), not an exception.
    }
  }
  return null;
}

interface ComposeCommand {
  type: "compose";
  logo: Buffer;
  source: BrandMomentSource;
}
type Command = ComposeCommand | { type: "present" } | { type: "discard" };

/**
 * Parse the request into the closed action vocabulary, or null.
 *
 * The browser names an ACTION and supplies material; it never names a template,
 * a provider, a prompt, a bot, a URL, a path, or a card. Everything the encoder
 * is told beyond these three values is server-owned.
 */
export function parseBrandMomentRequest(raw: unknown): Command | null {
  if (!raw || typeof raw !== "object") return null;
  const body = raw as Record<string, unknown>;
  if (body.action === "present") return { type: "present" };
  if (body.action === "discard") return { type: "discard" };
  if (body.action !== "compose") return null;

  const label = typeof body.label === "string" ? body.label.trim() : "";
  if (!label || label.length > 120) return null;
  const accent = typeof body.accent === "string" ? normalizeAccent(body.accent) : null;
  if (!accent) return null;
  const domain =
    typeof body.domain === "string" && body.domain.trim()
      ? body.domain.trim().toLowerCase().slice(0, 253)
      : undefined;
  // A bare base64 payload, or a data: URL with a base64 body — the two shapes a
  // browser file read produces. The declared media type in a data: URL is a
  // CLAIM and is discarded: validateSourceImage reads the bytes.
  const raw64 = typeof body.logo === "string" ? body.logo : "";
  const base64 = raw64.startsWith("data:") ? raw64.slice(raw64.indexOf(",") + 1) : raw64;
  if (!base64 || !/^[A-Za-z0-9+/=\s]+$/.test(base64)) return null;
  const logo = Buffer.from(base64, "base64");
  if (logo.length === 0 || logo.length > MAX_SOURCE_IMAGE_BYTES) return null;

  return {
    type: "compose",
    logo,
    source: { label, ...(domain ? { domain } : {}), origin: "manual", accent },
  };
}

/** Anyone who can see the meeting can read the console's brand-moment state. */
export async function getBrandMomentRoute(_req: Request, { params }: BrandMomentRouteContext, caller?: SessionCtx) {
  const ctx = caller ?? (await getSessionCtx());
  if (!ctx) return json({ error: "Unauthorized" }, 401);
  const { id } = await params;
  const access = await getMeetingAccessById(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!access) return notFound();
  const meeting = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  const record = await getBrandMoment(id, ctx.orgId);
  return json({
    brandMoment: toBrandMomentView(record, {
      held: Boolean(meeting?.botId && isActive(meeting.status)),
      // The browser is TOLD whether it may operate, because it cannot work it
      // out: the client session carries a user id but no role, so an admin who
      // does not own the meeting would be wrongly locked out of a control the
      // server would happily accept from them.
      canOperate: access.createdBy === ctx.userId || ctx.role === "admin",
    }),
  });
}

export async function postBrandMomentRoute(req: Request, { params }: BrandMomentRouteContext, caller?: SessionCtx) {
  const ctx = caller ?? (await getSessionCtx());
  if (!ctx) return json({ error: "Unauthorized" }, 401);
  const { id } = await params;
  const access = await getMeetingAccessById(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!access) return notFound();
  // Reading is for the room; spending CPU and putting something in front of a
  // client is for whoever owns the meeting.
  const canOperate = access.createdBy === ctx.userId || ctx.role === "admin";
  if (!canOperate) {
    return json({ error: "Only the meeting owner or a manager can run the brand moment" }, 403);
  }

  const length = Number(req.headers.get("content-length") ?? 0);
  if (Number.isFinite(length) && length > MAX_COMPOSE_REQUEST_BYTES) {
    return json({ error: "That image is too large" }, 413);
  }
  let raw: unknown;
  try {
    const body = await req.text();
    if (body.length > MAX_COMPOSE_REQUEST_BYTES) {
      return json({ error: "That image is too large" }, 413);
    }
    raw = JSON.parse(body);
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  const command = parseBrandMomentRequest(raw);
  if (!command) return json({ error: "Invalid brand moment request" }, 400);

  const meeting = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  const live = Boolean(meeting?.botId && isActive(meeting.status));
  const view = async () =>
    toBrandMomentView(await getBrandMoment(id, ctx.orgId), { held: live, canOperate });

  if (command.type === "discard") {
    await discardBrandMoment(id, ctx.orgId);
    return json({ brandMoment: await view() });
  }

  if (command.type === "compose") {
    const inputHash = brandMomentInputHash({
      meetingId: id,
      logo: command.logo,
      accent: command.source.accent,
      label: command.source.label,
      templateVersion: BRAND_MOMENT_TEMPLATE_VERSION,
    });
    const existing = await getBrandMoment(id, ctx.orgId);
    // Identical inputs are the same artifact. A double press, a retry after a
    // dropped response, or a reload mid-compose all land here and cost nothing.
    if (existing?.inputHash === inputHash && existing.status === "ready") {
      return json({ brandMoment: await view() });
    }
    const card = await canonicalCard(meeting?.botOrigin);
    if (!card) {
      return json(
        { error: "No bot instance is reachable, so the brand card can't be read." },
        503,
      );
    }
    // One render per meeting: whoever loses the claim is told, not queued.
    if (!(await beginBrandMoment(id, ctx.orgId, command.source, inputHash))) {
      return json({ error: "A brand moment is already rendering for this meeting." }, 409);
    }

    // Detached ON PURPOSE. The plan's rule is that nothing in the meeting path
    // ever waits on generation — not this request, not the transcript webhook,
    // not the Sidecar observer. The row is the handoff; the panel polls it.
    void (async () => {
      const result = await composeBrandMoment({
        card,
        logo: command.logo,
        accent: command.source.accent,
      }).catch(() => ({ ok: false as const, code: "encode_failed" as const }));
      if (!result.ok) {
        await failBrandMoment(id, ctx.orgId, result.code).catch(() => {});
        return;
      }
      const assetId = newAssetId();
      const stored = await completeBrandMoment(id, ctx.orgId, {
        assetId,
        media: result.bytes,
        durationMs: result.media.durationMs,
        width: result.media.width,
        height: result.media.height,
        codec: result.media.codec,
        templateVersion: result.templateVersion,
      }).catch(() => false);
      // Hand it to the bot NOW, while nobody is waiting, so that pressing
      // Present later is a play and not a download. Best-effort: a bot that
      // isn't there yet simply gets it at present time instead.
      if (stored && meeting?.botId && live) {
        await holdPresentation(meeting.botId, result.bytes, meeting.botOrigin).catch(() => {});
      }
    })();

    return json({ brandMoment: await view() }, 202);
  }

  const record = await getBrandMoment(id, ctx.orgId);
  if (!record || record.status !== "ready" || !record.assetId) {
    return json({ error: "There's no finished brand moment to present." }, 409);
  }
  if (!meeting?.botId || !live) {
    return json({ error: "The bot isn't in the call, so there's nothing to present on." }, 409);
  }
  const media = await getBrandMomentMedia(id, ctx.orgId, record.assetId);
  if (!media) return json({ error: "That brand moment is no longer available." }, 409);

  // Upload first, every time. It is cheap when the bot already holds the clip
  // (the service replaces the same id in place) and it is what makes the flow
  // survive a bot restart, a replica change, or a TTL that expired while the
  // operator was deciding.
  const held = await holdPresentation(meeting.botId, media.bytes, meeting.botOrigin);
  if (!held.ok || !held.assetId) {
    return json({ error: held.note, state: held.state }, 409);
  }
  const played = await presentInCall(meeting.botId, held.assetId, meeting.botOrigin);
  if (!played.ok) {
    return json({ error: played.note, state: played.state }, played.state === "cooling_down" ? 429 : 409);
  }
  await recordBrandMomentPresented(id, ctx.orgId);
  return json({ brandMoment: await view(), note: played.note });
}

/**
 * Stream the composed clip back to the operator's browser for PREVIEW.
 *
 * Authenticated and tenant-scoped like everything else here: the asset id is a
 * handle, not a capability, and it is resolved against this session's org and
 * this meeting before a byte moves. Served from the app rather than from the
 * bot-service so that previewing never depends on a live call, and so that the
 * unauthenticated capability-URL lane on the bot-service stays reserved for the
 * one consumer that cannot authenticate — the meeting page's <video>.
 */
export async function getBrandMomentPreviewRoute(
  req: Request,
  { params }: BrandMomentRouteContext,
  caller?: SessionCtx,
) {
  const ctx = caller ?? (await getSessionCtx());
  if (!ctx) return json({ error: "Unauthorized" }, 401);
  const { id } = await params;
  const access = await getMeetingAccessById(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!access) return notFound();
  const assetId = new URL(req.url).searchParams.get("asset") ?? "";
  if (!/^[a-f0-9]{32}$/.test(assetId)) return notFound();
  const media = await getBrandMomentMedia(id, ctx.orgId, assetId);
  if (!media) return notFound();
  return new NextResponse(new Uint8Array(media.bytes), {
    status: 200,
    headers: {
      "Content-Type": "video/webm",
      "Content-Length": String(media.bytes.length),
      "Cache-Control": "private, no-store",
      // It is a video, and nothing else. Belt and braces against a browser
      // deciding otherwise about bytes a client supplied part of.
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
    },
  });
}
