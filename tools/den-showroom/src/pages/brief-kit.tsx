import { useState } from "react";
import { Drawer } from "@brand/react/Dialog";
import { LinkSentence } from "@brand/react/LinkSentence";
import { NextOutCard } from "@brand/react/NextOut";
import { ReviewPanel, ReviewQueue, type ReviewQueueItem } from "@brand/react/ReviewQueue";
import { toast } from "@brand/react/toast-store";
import { InUse, Page, Section, Specimen } from "../kit";
import { FirstThingQueue, FirstThingStates, SendSentence } from "./home-demos";
import type { PageProps } from "./index";

/**
 * The morning brief: what goes out next, the day said as one sentence of links, and the queue of what waits for a
 * person, with the moment they let each thing go.
 */

// A stand-in photograph: a warehouse aisle drawn as shapes, so the page needs no picture file.
const photo = (hue: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="840" height="480" viewBox="0 0 840 480"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${hue}"/><stop offset="1" stop-color="#1c1a17"/></linearGradient></defs><rect width="840" height="480" fill="url(#g)"/><g fill="#e8742a" opacity=".8"><rect x="60" y="120" width="160" height="14"/><rect x="60" y="210" width="160" height="14"/><rect x="620" y="120" width="160" height="14"/><rect x="620" y="210" width="160" height="14"/></g><g fill="#f4efe6" opacity=".5"><rect x="80" y="140" width="40" height="60"/><rect x="150" y="150" width="50" height="50"/><rect x="640" y="140" width="60" height="60"/></g><rect x="300" y="300" width="240" height="180" fill="#2a2620" opacity=".6"/></svg>`)}`;
const thumb = (hue: string) => <img src={photo(hue)} alt="" />;

const ITEMS: ReviewQueueItem[] = [
  { id: "holiday", title: "Holiday hours", line: "“Our holiday hours, and the last day to order” · The last day to order, and when we are back.", meta: <><span>Email</span><span aria-hidden="true">·</span><span>Mon 7 Dec, 15:00</span><span aria-hidden="true">·</span><span>123 people</span></>, thumb: thumb("#6b7c74") },
  { id: "pricebook", title: "Price book requests", line: "Get the 2027 trade price book: name, work email and company, then the book when it is out.", meta: <><span>Form</span><span aria-hidden="true">·</span><span>Asks to take sign-ups</span></>, thumb: thumb("#8c7a5b") },
  { id: "dock", title: "Bay of the week: the goods-in dock", line: "“Bay of the week: the goods-in dock at Harlow Foods, where pallet racking meets a forklift every four minutes.”", meta: <><span>Post</span><span aria-hidden="true">·</span><span>Thu 10 Dec, 09:00</span></>, thumb: thumb("#3b5a7a") },
];

export function BriefKitPage(_: PageProps) {
  const [items, setItems] = useState(ITEMS);
  const [resolving, setResolving] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [released, setReleased] = useState(false);
  const index = items.findIndex((item) => item.id === open);
  const item = items[index];
  const release = () => {
    if (!item) return;
    setReleased(true);
    setResolving(item.id);
    toast(`Released. ${item.title} goes out at its time.`, { tone: "success", action: { label: "Undo", onClick: () => setItems(ITEMS) } });
  };
  const resolved = (id: string) => {
    const at = items.findIndex((x) => x.id === id);
    const rest = items.filter((x) => x.id !== id);
    setItems(rest);
    setResolving(null);
    setReleased(false);
    setOpen(rest[at]?.id ?? rest[at - 1]?.id ?? (open ? "clear" : null));
  };
  const soon = Date.now() + 39 * 60_000 + 59_000;
  return <Page title="The morning brief" lede="The first screen of a working day: the next thing that goes out with its countdown, the first thing that needs a person, finished where it stands, the day said as one sentence whose parts are links, and the queue of what waits for a person, each row showing the thing itself. Releasing one turns its row green, folds it away and moves to the next.">
    <InUse>
      <Section title="A morning" lede="The head band's sentence beside the next thing out, then the queue. Press a row to review it: R releases, B sends back, J and K move.">
        <Specimen caption="Three things wait" wide>
          <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 420px", gap: 40, alignItems: "center", marginBottom: 32 }}>
            <LinkSentence parts={[{ href: "#waiting", count: items.length, words: items.length === 1 ? "thing waits for you" : "things wait for you" }, ", ", { href: "#week", count: 5, words: "go out this week" }, ", and ", { href: "#results", words: "your list grew by", count: 55, countAt: "end" }, "."]} />
            <NextOutCard title="Bay of the week: the trade counter" at={soon} image={{ src: photo("#5d6b63") }} meta={<><span>Today, 09:00</span><span aria-hidden="true">{"·"}</span><span>Bluesky, Mastodon, LinkedIn</span></>} onClick={() => toast("Opens the post")} />
          </div>
          <ReviewQueue label="Waiting for you" items={items} resolving={resolving} onResolved={resolved} onOpen={(id) => { setReleased(false); setOpen(id); }} />
          <Drawer open={open != null} onClose={() => setOpen(null)} aria-label="Waiting for you">
            <ReviewPanel
              heading="Waiting for you"
              position={item ? { index: index + 1, total: items.length } : undefined}
              progress={(ITEMS.length - items.length) / ITEMS.length}
              clear={open === "clear"}
              itemKey={item?.id}
              onPrevious={index > 0 ? () => setOpen(items[index - 1]!.id) : undefined}
              onNext={index >= 0 && index < items.length - 1 ? () => setOpen(items[index + 1]!.id) : undefined}
              onClose={() => setOpen(null)}
              onRelease={release}
              released={released}
              onSendBack={() => toast("Your agent gets a note and tries again.")}
            >
              {item ? <><h3 style={{ margin: "0 0 8px" }}>{item.title}</h3><p>{item.line}</p></> : null}
            </ReviewPanel>
          </Drawer>
        </Specimen>
      </Section>
    </InUse>
    <Section title="FirstThing" lede="The first thing on a home, finished in place: who, what, a picture to choose between when there is one, one main action and up to two quiet ones. When it is done the next one takes its place, with what just happened and its undo beside the heading.">
      <Specimen caption="Three things, one after the other" wide><FirstThingQueue /></Specimen>
      <FirstThingStates />
    </Section>
    <Section title="NextOutCard" lede="A link or a button. The countdown ticks each second in the browser; give it the server's time as now so the first paint agrees. Without a picture the card is the species' deep.">
      <div className="sr-grid">
        <Specimen caption="With a picture and a meta line">
          <div style={{ maxWidth: 420 }}><NextOutCard title="Open day: three weeks to go" at={Date.now() + 2 * 3_600_000 + 5 * 60_000} image={{ src: photo("#4f6a5d") }} meta="Tomorrow, 12:00" href="#next" /></div>
        </Specimen>
        <Specimen caption="No picture, three days off">
          <div style={{ maxWidth: 420 }}><NextOutCard title="December newsletter" at={Date.now() + 3 * 86_400_000 + 3_600_000} meta="Thursday 17 December, 08:00" onClick={() => {}} /></div>
        </Specimen>
      </div>
    </Section>
    <Section title="LinkSentence" lede="Plain strings between the links, punctuation included. A count sits before its words, or after them with countAt end, and ticks when it goes down. A part can also be an answer: pressing it opens the picker the product gives it, and one still to be answered says so with a dashed line and a mark.">
      <Specimen caption="A send said as one sentence, each answer a press away" wide><SendSentence /></Specimen>
      <Specimen caption="One answer still missing" wide><SendSentence unanswered size="body" /></Specimen>
      <Specimen caption="Nothing waits">
        <LinkSentence parts={["Nothing waits for you, ", { href: "#week", count: 2, words: "go out this week" }, "."]} size="body" />
      </Specimen>
    </Section>
    <Section title="ReviewQueue" lede="Rows show the thing itself. J and K, or the arrows, move between rows; Enter opens one. An empty queue says so.">
      <Specimen caption="A still preview makes the whole card a way into review">
        <ReviewQueue label="Preview cards" items={ITEMS.slice(0, 2).map((item) => ({ ...item, preview: item.thumb }))} />
      </Specimen>
      <div className="sr-grid">
        <Specimen caption="A row resolving">
          <ReviewQueue label="Resolving example" items={ITEMS.slice(0, 2)} resolving="holiday" />
        </Specimen>
        <Specimen caption="Empty">
          <ReviewQueue label="Waiting for you" items={[]} />
        </Specimen>
      </div>
    </Section>
    <Section title="ReviewPanel" lede="Drawn inside the library's Drawer. Released turns the button green with a burst; clear is the empty queue's moment.">
      <div className="sr-grid">
        <Specimen caption="Released">
          <div style={{ display: "flex", height: 320, border: "1px solid var(--fx-line)" }}>
            <ReviewPanel heading="Waiting for you" position={{ index: 2, total: 6 }} progress={1 / 7} onClose={() => {}} onRelease={() => {}} released onSendBack={() => {}} keys={false}>
              <p>Price book requests</p>
            </ReviewPanel>
          </div>
        </Specimen>
        <Specimen caption="All clear">
          <div style={{ display: "flex", height: 320, border: "1px solid var(--fx-line)" }}>
            <ReviewPanel heading="Waiting for you" clear onClose={() => {}} />
          </div>
        </Specimen>
      </div>
    </Section>
  </Page>;
}
