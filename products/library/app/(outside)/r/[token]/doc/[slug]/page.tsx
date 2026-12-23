import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { email as mailConfig } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { roomPath } from "@/lib/outsiders/session";
import { itemBySlug, itemView, liveItems, updatedSince } from "@/lib/rooms/deliver";
import { ownerOf, sourceSpaceIds } from "@/lib/rooms/rooms";
import { myQuestions } from "@/lib/rooms/visits/questions";
import { LockedItem, ReferenceItem, ReferenceUnavailable, RoomItemBody, RoomItemHead } from "@/components/rooms/RoomItemView";
import { askReference, recordRefusal } from "@/lib/rooms/references/deliver";
import { referenceKind } from "@/lib/rooms/references/stream";
import { gateView } from "@/lib/rooms/gate/engine";
import { gateOptionsFor } from "@/lib/rooms/visitor";
import { ShutPrompt } from "@/components/rooms/gate/visitor/ShutPrompt";
import { RoomTracker } from "@/components/rooms/RoomTracker";
import { AskForm } from "@/components/rooms/AskForm";
import { docSectionsOf } from "@/lib/rooms/visits/parts";
import { PreviewEnded, VisitorMessage, VisitorShell } from "@/components/rooms/VisitorShell";
import styles from "@/components/rooms/visitor.module.css";
import { VerifyStep } from "@/components/shares/OutsideSteps";
import { EmptyState } from "@/packages/brand/react/feedback";
import { ChevronIcon } from "@/components/icons";
import { roomCheckCodeAction, roomFrameAction, roomReportFrameAction, roomRequestCodeAction } from "../../actions";
import { loadChrome, loadVisit, loadDoor } from "../../load";
import { customHome } from "@/lib/rooms/custom";
import { INLINE_TYPES } from "@/lib/files/types";
import { DownloadIcon } from "@/components/icons";
import { downloadHref } from "@/components/rooms/RoomItemView";
import custom from "@/components/rooms/custom/custom.module.css";

/**
 * One item of a room, through the delivery boundary. While its gate is shut only its locked cut, or its
 * title and summary, is sent, so the body never reaches the browser. A reference asks its source at every
 * view and again for its bytes; a refusal shows one neutral line. Anything that is not a live item here is
 * a 404.
 */
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ token: string; slug: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { token, slug } = await params;
  const v = await loadVisit(token);
  if (v.step !== "open") return { title: "A room" };
  const item = await itemBySlug(getDb(), v.room, slug);
  return { title: item ? `${item.title} · ${v.room.name}` : v.room.name };
}

export default async function RoomItemPage({ params, searchParams }: Params) {
  const { token, slug } = await params;
  const query = (await searchParams) ?? {};
  const asked = query.asked;
  const sheet = query.sheet === "1";
  const v = await loadVisit(token);
  const base = roomPath(token);
  if (v.step === "gone" && v.ended) return <PreviewEnded />;
  if (v.step === "gone" || v.step === "join") notFound();
  if (v.step === "closed") return <VisitorMessage door={await loadDoor(token, v.room, v.organisation)} title="This room has closed" hint={`Ask the person at ${v.organisation} who sent it to you if you still need what was in it.`} />;
  if (v.step === "verify")
    return v.mail ? (
      <VisitorMessage door={await loadDoor(token, v.room, v.organisation)} title="Check it is you" hint="This room asks for a code sent to your email each time you visit.">
        <VerifyStep bound={v.masked} request={roomRequestCodeAction.bind(null, token)} check={roomCheckCodeAction.bind(null, token, `${base}/doc/${slug}`)} />
      </VisitorMessage>
    ) : (
      <VisitorMessage door={await loadDoor(token, v.room, v.organisation)} title="This cannot be opened right now" hint="It asks for a code by email, which cannot be sent at the moment. Ask the person who sent it." />
    );
  const db = getDb();
  const item = await itemBySlug(db, v.room, slug);
  const { look, contact, fields } = await loadChrome(v);
  if (!item) notFound();
  const gate = item.gated ? await gateView(db, v.room, v.invitee.id, gateOptionsFor(v)) : null;
  const view = await itemView(db, v.room, v.reader, item, await sourceSpaceIds(db, v.room), gate ?? undefined);
  // A preview asks no other product for a reference, and records nothing of what it would say (0044).
  const source = view.state === "reference" && !v.preview ? await askReference(db, v, view.reference) : null;
  if (source && !source.ok) await recordRefusal(db, { organisationId: v.room.organisationId, roomId: v.room.id, inviteeId: v.invitee.id, itemId: item.id }, source.code);
  const live = await liveItems(db, v.room);
  const order = live.filter((i) => !i.isHome && !i.withdrawnAt);
  const homeItem = live.find((i) => i.isHome && !i.withdrawnAt);
  const homeGate = homeItem?.gated ? (gate ?? (await gateView(db, v.room, v.invitee.id, gateOptionsFor(v)))) : undefined;
  const inCustom = !!homeItem && homeItem.id !== item.id && !!customHome(await itemView(db, v.room, v.reader, homeItem, await sourceSpaceIds(db, v.room), homeGate));
  const at = order.findIndex((i) => i.id === item.id);
  const prev = at > 0 ? order[at - 1] : null;
  const next = at >= 0 && at < order.length - 1 ? order[at + 1] : null;
  const updated = (await updatedSince(db, [item.id], v.invitee.lastSeenAt)).has(item.id);
  const shut = item.gated && (view.state === "locked" || (view.state === "open" && view.cut === "locked"));
  const steps = !!gate?.steps.length;
  const waiting = shut && gate?.current?.state.state === "waiting" && view.state === "locked";
  const wide = (view.state === "open" && view.page.kind !== "doc") || view.state === "reference";
  const owner = await ownerOf(db, v.room);
  const mine = v.preview ? [] : await myQuestions(db, v.room, v.invitee.id, item.id);
  const prompt = shut ? <ShutPrompt token={token} at={`${base}/doc/${item.slug}`} gate={gate} item={item} who={{ room: v.room, invitee: v.invitee, visit: v.visit, preview: v.preview }} contact={contact} sheet={sheet} /> : null;
  const ask = view.state !== "withdrawn" && <AskForm token={token} item={item.id} asked={typeof asked === "string" ? asked : null} contact={contact} to={owner?.name ?? null} mail={mailConfig() !== null} questions={mine} preview={!!v.preview} />;
  const pager = (prev || next) && (
    <nav className={styles.pager} aria-label="More in this room">
      {prev && (
        <Link className={styles.pagerLink} href={`${base}/doc/${prev.slug}`}>
          <span className={styles.pagerLabel}>Previous</span>
          <span className={styles.pagerTitle}>{prev.title}</span>
        </Link>
      )}
      {next && (
        <Link className={`${styles.pagerLink} ${styles.pagerNext}`} href={`${base}/doc/${next.slug}`}>
          <span className={styles.pagerLabel}>Next</span>
          <span className={styles.pagerTitle}>{next.title}</span>
        </Link>
      )}
    </nav>
  );
  const tracker = !v.preview && !waiting && <RoomTracker token={token} item={item.id} sections={view.state === "open" && view.page.kind === "doc" ? docSectionsOf(view.version.markdown ?? "") : undefined} />;
  const frame = { mint: roomFrameAction.bind(null, token, item.id), report: roomReportFrameAction.bind(null, token) };
  if (inCustom && view.state === "open") {
    const blob = view.version.blob;
    const canDownload = item.downloads && view.page.kind === "file" && !!blob;
    const shown = view.page.kind === "artifact" || (!!blob && (blob.contentType === "application/pdf" || (INLINE_TYPES.has(blob.contentType) && /^(image|video)\//.test(blob.contentType))));
    const place = [updated ? "Updated" : null, at >= 0 && order.length > 1 ? `${at + 1} of ${order.length}` : null].filter(Boolean).join(" · ") || null;
    const download = canDownload && (
      <a className={custom.bandAction} href={downloadHref(token, view)} download>
        <DownloadIcon />
        <span>Download</span>
      </a>
    );
    const shell = { token, organisation: v.organisation, roomName: v.room.name, look, contact, print: item.print, preview: v.preview, custom: "item" as const, place, itemTitle: item.title, action: download };
    if (shown)
      return (
        <VisitorShell {...shell} flush>
          {tracker}
          <article className={custom.docStage} aria-label={item.title}>
            {prompt && <div className={custom.column}>{prompt}</div>}
            <RoomItemBody token={token} view={view} fields={fields} frame={frame} fill />
          </article>
          <div className={custom.column}>
            {ask}
            {pager}
          </div>
        </VisitorShell>
      );
    return (
      <VisitorShell {...shell}>
        {tracker}
        <article className={styles.article} aria-label={item.title}>
          {(item.summary || view.cut === "locked") && <p className={custom.itemLede}>{view.cut === "locked" ? "A shorter version, until this opens." : item.summary}</p>}
          {prompt}
          <RoomItemBody token={token} view={view} fields={fields} frame={frame} />
          {view.page.kind === "file" && canDownload && (
            <div className={styles.actions}>
              <a className={styles.primary} href={downloadHref(token, view)} download>
                <DownloadIcon />
                <span>Download</span>
              </a>
            </div>
          )}
        </article>
        {ask}
        {pager}
      </VisitorShell>
    );
  }
  return (
    <VisitorShell token={token} organisation={v.organisation} roomName={v.room.name} look={look} contact={contact} print={item.print} wide={wide} preview={v.preview} custom={inCustom ? "item" : null} place={inCustom && at >= 0 && order.length > 1 ? `${at + 1} of ${order.length}` : null}>
      {tracker}
      {!inCustom && (
        <Link className={styles.back} href={`${base}/`}>
          <ChevronIcon size={16} />
          <span>{v.room.name}</span>
          <span className="fx-sr-only">: back to the room</span>
        </Link>
      )}
      <article className={styles.article} aria-label={item.title}>
        {view.state === "open" ? (
          <>
            <RoomItemHead token={token} view={view} updated={updated} />
            {prompt}
            <div className={wide ? styles.breakout : undefined}>
              <RoomItemBody token={token} view={view} fields={fields} frame={frame} />
            </div>
          </>
        ) : view.state === "reference" ? (
          v.preview ? (
            <ReferenceUnavailable title={item.title} contact={null} preview={`${v.preview.as ?? "A visitor"} opens this from the product that keeps it; a preview does not ask it.`} />
          ) : source?.ok ? (
            <ReferenceItem token={token} item={item} reference={view.reference} kind={referenceKind(view.reference.sha256)} />
          ) : (
            <ReferenceUnavailable title={item.title} contact={contact} />
          )
        ) : view.state === "locked" ? (
          <>
            <LockedItem title={item.title} summary={item.summary} contact={contact} later={!steps} />
            {prompt}
          </>
        ) : view.state === "not-ready" ? (
          <EmptyState moment="waiting" title="Not ready yet" hint="This is still being checked before it can be shown. Try again in a few minutes." />
        ) : (
          <EmptyState moment="empty" title="This has been withdrawn" hint={`The people at ${v.organisation} have taken it back.${contact ? ` Write to ${contact} if you still need it.` : ""}`} />
        )}
      </article>
      {ask}
      {pager}
    </VisitorShell>
  );
}
