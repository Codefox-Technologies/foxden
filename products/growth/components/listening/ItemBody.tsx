import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { buttonClass } from "@/packages/brand/react/controls";
import { recordManualAnswerAction } from "@/app/(app)/inbox/actions";
import { Facts } from "@/packages/brand/react/Frame";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Tag } from "@/packages/brand/react/Marks";
import type { InboxItemDetail } from "@/lib/listening/inbox";
import { whoOf } from "@/lib/listening/inbox";
import { INBOX_COPY, MOOD_WORDS, NOT_READ, waitWords, webHref } from "@/lib/listening/inbox-words";
import { noWordsLine } from "@/lib/listening/sources/words";
import { ItemFace, SourceName } from "./ItemFace";
import { MoodChange, NoteForm } from "./ItemControls";
import { ReadAgainButton } from "./ReadAgainButton";
import { ItemThread, type ItemMessage } from "./ItemThread";
import { workspaceBrand } from "@/lib/settings/workspace";
import { ItemAnswers, type AnswerItem } from "./ItemAnswers";
import { ReplyComposer } from "./ReplyComposer";
import type { AnswerData } from "@/lib/listening/replies";
import type { ScreenSuggestion } from "@/lib/listening/suggest";
import { NETWORKS } from "@/lib/social/networks";
import { FENNEC_COPY } from "@/lib/listening/fennec-words";
import { SUPPORT_COPY } from "@/lib/listening/support-words";
import { REPLY_SEND_BACK_MAX } from "@/lib/listening/reply-limits";
import "./inbox.css";
import { FromApp } from "@/packages/brand/react/OtherApp";

export function reachWords(reach: Record<string, number> | null): string | null {
  if (!reach) return null;
  const parts = Object.entries(reach)
    .filter(([, n]) => typeof n === "number")
    .map(([k, n]) => {
      const word = k.replace(/_/g, " ");
      return `${n.toLocaleString("en-GB")} ${n === 1 ? word.replace(/s$/, "") : word}`;
    });
  return parts.length ? parts.join(", ") : null;
}

function threadOf(i: InboxItemDetail, postPicture: string | null): ItemMessage[] {
  const out: ItemMessage[] = [];
  const at = (i.publishedAt ?? i.heardAt).toISOString();
  const company = i.account?.displayName || i.account?.handle || "Your company";
  if (i.kind === "comment" && i.post) out.push({ id: "post", author: company, own: true, at: (i.post.at ?? i.publishedAt ?? i.heardAt).toISOString(), heading: i.post.name, words: i.post.text, picture: postPicture });
  // A reply to a reply: the comment it answers, between the post and this one.
  if (i.parent && i.parent.remote_id !== i.threadRoot && (i.parent.words || i.parent.author_name)) {
    out.push({ id: "parent", author: i.parent.author_name ?? INBOX_COPY.replyingTo, own: false, at, words: i.parent.words ?? "" });
  }
  out.push({ id: i.id, author: i.outlet && !i.author.key ? i.outlet : whoOf({ authorName: i.author.name, authorHandle: i.author.handle, network: i.network, source: i.source }), own: false, at, heading: i.heading, words: i.words ?? (i.deletedAtSource ? INBOX_COPY.deletedAtSource : i.heading ? "" : noWordsLine(i.source, i.wordsUntil, INBOX_COPY.wordsGone)) });
  for (const r of i.replies.filter((r) => r.state === "sent" || r.state === "failed" || r.state === "queued" || r.state === "sending")) {
    // An answer goes on the item's own network (from the account it was on, or one of the company's there).
    const sent = r.state === "sent" && r.sentAt ? { at: r.sentAt.toISOString(), href: webHref(r.remoteUrl), network: NETWORKS[i.network as keyof typeof NETWORKS]?.label ?? i.sourceLabel } : undefined;
    out.push({ id: r.id, author: company, own: true, at: (r.sentAt ?? r.createdAt).toISOString(), words: r.text, status: r.state === "failed" ? "failed" : r.state === "sent" ? "sent" : "sending", error: r.failureDetail ?? undefined, sent });
  }
  for (const n of i.notes) out.push({ id: n.id, author: n.by ?? "Someone", own: false, note: true, at: n.at.toISOString(), words: n.body });
  return out.sort((a, b) => (a.id === "post" ? -1 : b.id === "post" ? 1 : a.at.localeCompare(b.at)));
}

function MoodBlock({ i }: { i: InboxItemDetail }) {
  const about = i.watchItems.find((w) => w.id === i.moodAbout)?.name ?? i.watchItems[0]?.name ?? null;
  const read = i.mood ? MOOD_WORDS[i.mood] : null;
  return (
    <div className="growth-inbox-mood">
      <span className="growth-inbox-mood-line">
        <Tag size="sm" hue={i.mood === "negative" ? "red" : i.mood === "positive" ? "green" : "grey"}>
          {read ?? NOT_READ}
        </Tag>
        {i.mood && i.mood !== "off_topic" && about ? <span>about {about}</span> : null}
        <span className="growth-inbox-mood-change">
          <MoodChange id={i.id} mood={i.mood} />
        </span>
      </span>
      {i.mood && i.moodBy === "ai" ? (
        <p className="growth-inbox-said">{i.headlineOnly ? INBOX_COPY.headlineOnly : INBOX_COPY.aiCanBeWrong}</p>
      ) : i.mood && i.moodSetBy ? (
        <p className="growth-inbox-said">{INBOX_COPY.setBy(i.moodSetBy)}</p>
      ) : !i.mood ? (
        <p className="growth-inbox-said">{INBOX_COPY.notReadLine}</p>
      ) : null}
      {i.intent ? <p className="growth-inbox-said">The AI read this as “{i.intent}”.</p> : null}
      {i.moodBy === "person" && i.moodAi ? <p className="growth-inbox-said">{INBOX_COPY.aiKept(MOOD_WORDS[i.moodAi as keyof typeof MOOD_WORDS] ?? i.moodAi)}</p> : null}
    </div>
  );
}

/** A suggestion in the box is kept apart. */
function answersOf(answer: AnswerData, inBox: string | null): AnswerItem[] {
  return answer.replies
    .filter((r) => (r.state === "draft" || r.state === "waiting" || r.state === "unknown") && r.id !== inBox)
    .map((r) => ({
      id: r.id,
      state: r.state as AnswerItem["state"],
      text: r.text,
      version: r.version,
      network: r.account?.network ?? "",
      from: r.account ? `${NETWORKS[r.account.network]?.label ?? r.account.network}, ${r.account.handle}` : "",
      askedBy: r.askedBy ? { name: r.askedBy.name, agent: r.askedBy.agent } : null,
      askedAt: r.askedAt?.toISOString() ?? null,
      note: r.askNote,
      sentBack: r.sentBack ? { by: r.sentBack.by, reason: r.sentBack.reason } : null,
      failureDetail: r.failureDetail,
      suggestedByAi: r.suggestedByAi,
    }));
}

export function ItemBody({
  item: i,
  titled = true,
  answer = null,
  viewerId = "",
  inDrawer = false,
  fennec,
  suggestion = null,
  postPicture = null,
}: {
  item: InboxItemDetail;
  /** The item's page draws its title in its head. */
  titled?: boolean;
  /** None draws no composer. */
  answer?: AnswerData | null;
  viewerId?: string;
  /** In the drawer the panel's own Release and Send back act on a waiting answer. */
  inDrawer?: boolean;
  /** A note names its contact (`fennecMade`); without it, the item's own record unnamed. */
  fennec?: ReadonlyArray<{ kind: "lead" | "note"; url: string; name: string | null }>;
  suggestion?: { offer: boolean; suggested: ScreenSuggestion | null } | null;
  postPicture?: string | null;
}) {
  const who = whoOf({ authorName: i.author.name, authorHandle: i.author.handle, network: i.network, source: i.source });
  const person = !!i.author.key;
  const reach = reachWords(i.reach);
  const done: string[] = [];
  if (i.status !== "open" && i.doneAt) done.push(`${i.status === "done" ? "Marked done" : "Put aside: not for us"}${i.doneBy ? ` by ${i.doneBy}` : ""}`);
  if (i.idea) done.push(`An idea for the studio${i.idea.by ? `, saved by ${i.idea.by}` : ""}`);
  const made = fennec ?? i.fennec.map((f) => ({ kind: f.kind, url: f.url, name: null }));
  const withSupport = i.support ? webHref(i.support.url) : null;
  const doneValue = done.length || made.length || i.support ? (
    <div>
      {done.map((line) => (
        <div key={line}>{line}</div>
      ))}
      {made.map((f, n) => (
        <div key={`${f.kind}-${n}`}>
          <FromApp app="fennec" href={webHref(f.url)}>{f.kind === "lead" ? FENNEC_COPY.leadFact : FENNEC_COPY.notedFact(f.name)}</FromApp>
        </div>
      ))}
      {i.support ? (
        <div>
          <FromApp app="communications" href={withSupport}>{SUPPORT_COPY.fact}</FromApp>
        </div>
      ) : null}
    </div>
  ) : null;
  const lifted = i.words === null && !i.deletedAtSource;
  const heardLate = !!i.publishedAt && new Date(i.heardAt).getTime() - new Date(i.publishedAt).getTime() > 60 * 60 * 1000;
  const heardSays = heardLate || i.alsoOn.length > 0 || i.credit;
  return (
    <article className="growth-inbox-item">
      <header className="growth-inbox-who">
        <ItemFace who={i.outlet && !person ? i.outlet : who} person={person} hueKey={i.author.key ?? i.id} />
        <div className="growth-inbox-who-text">
          {titled ? <h3 className="growth-inbox-who-title">{i.title}</h3> : <p className="growth-inbox-who-title">{i.outlet && !person ? i.outlet : who}</p>}
          <p className="growth-inbox-who-meta">
            <SourceName source={i.source} network={i.network} label={i.sourceLabel} />
            {webHref(i.author.url) && person ? (
              <Link href={webHref(i.author.url)!} rel="nofollow" target="_blank">
                {i.author.handle ? (i.author.handle.startsWith("@") ? i.author.handle : `@${i.author.handle}`) : who}
              </Link>
            ) : null}
            {i.author.followers !== null ? <span>{INBOX_COPY.followers(i.author.followers)}</span> : null}
            <LocalTime at={i.publishedAt ?? i.heardAt} format="relative" />
          </p>
        </div>
        {webHref(i.url) ? (
          <Link className="growth-inbox-open" href={webHref(i.url)!} rel="nofollow" external>
            {i.kind === "message" ? "Open posting service" : INBOX_COPY.openOn(i.outlet && !person ? i.outlet : i.sourceLabel)}
          </Link>
        ) : null}
      </header>
      {i.kind === "message" ? (
        <p className="growth-inbox-said">Find this conversation in the posting service’s inbox to read it and reply. The sender and message stay there.</p>
      ) : <ItemThread label={INBOX_COPY.thread} messages={threadOf(i, postPicture)} companyLogo={workspaceBrand()?.logoUrl ?? null} />}
      {i.kind !== "message" && !i.author.key && (i.network === "facebook" || i.network === "instagram") ? <p className="growth-inbox-said">{INBOX_COPY.noAuthor}</p> : null}
      {lifted && i.againable ? (
        <p className="growth-inbox-said growth-inbox-again">
          {i.network === "linkedin" ? INBOX_COPY.linkedinWindow : INBOX_COPY.wordsGone} <ReadAgainButton id={i.id} />
        </p>
      ) : null}
      {i.kind !== "message" ? <MoodBlock i={i} /> : null}
      <Facts
        className="growth-inbox-facts"
        items={[
          ...(i.watchItems.length ? [{
            key: "items",
            label: INBOX_COPY.watchItems,
            value: i.watchItems.length ? (
              <span className="growth-inbox-chips">
                {i.watchItems.map((w) => (
                  <Tag key={w.id} size="sm" title={w.terms.length ? `Matched: ${w.terms.join(", ")}` : undefined}>
                    {w.name}
                    {w.terms.length ? <span className="growth-inbox-chip-terms">: {w.terms.join(", ")}</span> : null}
                  </Tag>
                ))}
              </span>
            ) : null,
          }] : []),
          // Heard is drawn only when it adds something: a time well after it was written, another source that also
          // had it, or the news's credit.
          ...(heardSays ? [{
            key: "heard",
            label: INBOX_COPY.heard,
            value: (
              <span>
                <LocalTime at={i.heardAt} format="datetime" />
                {i.alsoOn.length ? `. ${INBOX_COPY.alsoOn(i.alsoOn.join(", "))}` : ""}
                {i.credit ? (
                  <>
                    {". "}
                    <Link href={i.credit.url} external>
                      {i.credit.words}
                    </Link>
                  </>
                ) : null}
              </span>
            ),
          }] : []),
          ...(reach ? [{ key: "reach", label: INBOX_COPY.whatItHad, value: `${i.sourceLabel}: ${reach}` }] : []),
          ...(i.firstAnswerAt && i.inboxAt ? [{
            key: "replyTime",
            label: "Time to first reply",
            value: waitWords(i.firstAnswerAt.getTime() - i.inboxAt.getTime()),
          }] : []),
          ...(i.manualAnswer ? [{
            key: "manualAnswer",
            label: "Answered by hand",
            value: <span>{i.manualAnswer.by ?? "Someone"}, recorded <LocalTime at={i.manualAnswer.at} format="datetime" />. <Link href={i.manualAnswer.url} external rel="noreferrer">View reply</Link></span>,
          }] : []),
          { key: "assigned", label: "Given to", value: i.assignee?.name ?? INBOX_COPY.nobody },
          ...(doneValue ? [{ key: "done", label: INBOX_COPY.done_, value: doneValue }] : []),
        ]}
      />
      {i.inInbox && i.status === "open" && !i.firstAnswerAt && answer?.right === "send" && answer.replies.every((r) => r.state === "draft" || r.state === "failed") ? (
        <ActionForm action={recordManualAnswerAction.bind(null, i.id)} submitChord={false}>
          <Field label="Already replied elsewhere?" hint="Paste the HTTPS link to your reply. This records the time now and marks the item done. Nothing is sent.">
            <Input type="url" name="proof" required maxLength={4096} />
          </Field>
          <SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Recording…">Mark answered by hand</SubmitButton>
        </ActionForm>
      ) : null}
      {answer ? <ItemAnswers answeredByHand={!!i.manualAnswer} answers={answersOf(answer, answer.targets.length ? (suggestion?.suggested?.id ?? null) : null)} decide={answer.waiting?.decide ?? false} inDrawer={inDrawer} blocked={answer.waiting?.blocked ?? null} where={answer.waiting?.where ?? ""} reasonMax={REPLY_SEND_BACK_MAX} /> : null}
      {i.manualAnswer ? <NoteForm id={i.id} /> : answer?.targets.length ? (
        <ReplyComposer key={suggestion?.suggested?.id ?? "own"} itemId={i.id} accounts={answer.targets} right={answer.right} stranger={answer.stranger} prefill={answer.prefill} viewerId={viewerId} {...(suggestion ? { suggest: suggestion } : {})} />
      ) : (
        <>
          <p className="growth-inbox-said">{INBOX_COPY.answerElsewhere(i.sourceLabel)}</p>
          <NoteForm id={i.id} />
        </>
      )}
    </article>
  );
}
