import type { ReactNode } from "react";
import { Avatar } from "@/packages/brand/react/Avatar";
import { ArtifactIcon, ChevronIcon, DocIcon, ImageIcon, LockIcon, PdfIcon, PlayIcon } from "@/components/icons";
import type { FrontItemData, FrontItemKind } from "@/lib/rooms/front-data";
import type { RoomLook } from "@/lib/rooms/look";
import styles from "../visitor.module.css";

/**
 * Drawn by both the visitor's page and the owner's editor, so the two cannot drift. No hooks and no data
 * access; the editor passes its controls through the slots.
 */

function frontIcon(kind: FrontItemKind | null, locked: boolean, size = 18) {
  if (locked) return <LockIcon size={size} />;
  switch (kind) {
    case "interactive":
      return <ArtifactIcon size={size} />;
    case "pdf":
    case "document":
      return <PdfIcon size={size} />;
    case "image":
      return <ImageIcon size={size} />;
    case "deck":
    case "video":
      return <PlayIcon size={size} />;
    default:
      return <DocIcon size={size} />;
  }
}

export function FrontBrand({ look, organisation, roomName, logoSrc }: { look: Pick<RoomLook, "name">; organisation: string; roomName: ReactNode | null; logoSrc: { src: string; external: boolean } | null }) {
  const company = look.name ?? organisation;
  return (
    <>
      {/* The company's name stands beside its logo, so the picture itself says nothing twice. */}
      {logoSrc && <img className={styles.logo} src={logoSrc.src} alt="" referrerPolicy={logoSrc.external ? "no-referrer" : undefined} />}
      <span className={styles.brandText}>
        <span className={roomName ? styles.org : styles.orgAlone}>{company}</span>
        {roomName && <span className={styles.roomName}>{roomName}</span>}
      </span>
    </>
  );
}

export function FrontGreeting({ preparedFor, title }: { preparedFor: string | null; title: ReactNode }) {
  return (
    <section className={styles.greeting} aria-labelledby="room-title">
      {preparedFor && <p className={styles.eyebrow}>Prepared for {preparedFor}</p>}
      <h1 id="room-title" className={styles.title}>
        {title}
      </h1>
    </section>
  );
}

export function FrontSender({ name, organisation, note, plain = false }: { name: string; organisation: string; note: ReactNode; plain?: boolean }) {
  return (
    <section className={note && !plain ? styles.sender : styles.senderPlain} aria-label={`From ${name}`}>
      {note}
      <div className={styles.senderBy}>
        <Avatar name={name} size="md" />
        <div>
          <p className={styles.senderName}>{name}</p>
          <p className={styles.senderOrg}>{organisation}</p>
        </div>
      </div>
    </section>
  );
}

export function FrontNote({ children }: { children: ReactNode }) {
  return <p className={styles.senderNote}>{children}</p>;
}

export function FrontListHead({ home, total, fresh = 0 }: { home: boolean; total: number; fresh?: number }) {
  return (
    <div className={styles.listHead}>
      <h2 id="room-items" className={styles.eyebrow}>
        {home ? "Also in this room" : "In this room"}
      </h2>
      <p className={styles.listCount}>
        {total === 1 ? "1 document" : `${total} documents`}
        {fresh > 0 && `, ${fresh} new or updated since your last visit`}
      </p>
    </div>
  );
}

export function FrontSectionHead({ id, heading, count, children }: { id?: string; heading: string; count: number; children?: ReactNode }) {
  return (
    <h3 id={id} className={styles.sectionHead}>
      {children ?? heading}
      <span className={styles.sectionCount}>{count === 1 ? "1 document" : `${count} documents`}</span>
    </h3>
  );
}

export function FrontItem({ item, mark, trailing }: { item: FrontItemData; mark?: ReactNode; trailing?: ReactNode }) {
  return (
    <>
      <span className={styles.itemIcon} aria-hidden="true">
        {frontIcon(item.kind, item.locked)}
      </span>
      <span className={styles.itemText}>
        <span className={styles.itemTop}>
          <span className={styles.itemTitle}>{item.title}</span>
          {item.change && <span className={styles.badge}>{item.change}</span>}
        </span>
        {item.about && <span className={styles.itemAbout}>{item.about}</span>}
        <span className={styles.itemMeta}>
          {item.kindWord && <span className={styles.tag}>{item.kindWord}</span>}
          {item.shutWords ? <span className={styles.tagShut}>{item.shutWords}</span> : item.later && <span className={styles.tag}>Opens later</span>}
          {item.notReady && <span className={styles.tag}>Not ready yet</span>}
          {mark}
        </span>
      </span>
      {trailing === undefined ? (
        <span className={styles.itemGo} aria-hidden="true">
          <ChevronIcon size={16} />
        </span>
      ) : (
        trailing
      )}
    </>
  );
}

/** What made the page, under every page a visitor sees: the product and who makes it, naming no room and no organisation. */
export function FrontCredit() {
  return (
    <>
      Vulpes Library,{" "}
      <a href="https://codefox.ai" target="_blank" rel="noopener">
        by Codefox
      </a>
      .
    </>
  );
}
