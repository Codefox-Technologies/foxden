"use client";

import NextLink from "next/link";
import { answerOf, refused, useHeld } from "@/components/shell/answers";
import { Link } from "@/packages/brand/react/Link";

import { useEffect, useMemo, useRef, useState, useTransition, type DragEvent, type ReactNode, type SyntheticEvent } from "react";
import { campaignTagOf, hasTaggableLink, tagPostText } from "@/lib/revenue/post-tags";
import { useRouter } from "next/navigation";
import { Button, Card, Select } from "@/packages/brand/react/controls";
import { Switch } from "@/packages/brand/react/Choice";
import { FileDrop } from "@/packages/brand/react/FileDrop";
import { LinkPreview } from "@/packages/brand/react/LinkPreview";
import { Face } from "@/packages/brand/react/Marks";
import { Tabs } from "@/packages/brand/react/Tabs";
import { DatePicker, TimeInput } from "@/packages/brand/react/DateField";
import { ToggleGroup } from "@/packages/brand/react/Toggle";
import { Drawer, DrawerHeader, useConfirm } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { SyncState } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { Alert, Progress } from "@/packages/brand/react/Notice";
import { errorMessage, toast, toastError } from "@/packages/brand/react/Toaster";
import { ImageLibrary, uploadPicture, type LibraryImage } from "@/components/email-editor/Palette";
import { ItemThumb } from "@/components/calendar/ItemThumb";
import { NetworkMark } from "@/components/moments/NetworkMarks";
import { StateMark } from "@/components/moments/StateMark";
import { EditorFoot, EditorHead } from "@/components/shell/EditorChrome";
import { AccountFace } from "@/components/social/AccountFace";
import { cardSrc } from "@/components/social/PostPreview";
import { PreviewTabs } from "@/components/social/PreviewTabs";
import { NETWORKS } from "@/lib/social/networks";
import type { NetworkId } from "@/lib/social/networks/types";
import { cannotPostThere, type ServiceId } from "@/lib/social/services";
import { videoGap } from "@/lib/social/video-limits";
import { BY_HAND, handParts, POST_LIMITS as POST_FIELD_LIMITS } from "@/lib/social/words";
import { HEAD } from "@/lib/brand/head";
import { renderTarget, type DraftForRender } from "@/lib/social/render";
import { SERIES_DAYS } from "@/lib/social/series";
import { suggestWhen } from "@/lib/social/suggest-time";
import { PostPictures } from "@/components/social/composer/PostPictures";
import { ShortenLink, ShortenWords, type ShortInfo } from "@/components/social/composer/ShortenLink";
import { bestHour, type Sample } from "@/lib/social/best-hours";
import { nextFreeTimes } from "@/lib/social/free-times";
import type { PostingTime, SocialAccountKind } from "@/lib/db/schema/social";
import type { DraftPostState, FitState, PostForm, ProposedPost, SaveAnswer } from "./actions";
import { Proposal } from "@/packages/brand/react/Proposal";
import { MachineLine } from "@/packages/brand/react/MachineLine";
import { PracticeAiLine } from "@/components/ai/PracticeAiInEditors";
import { StudioPress } from "@/components/studio/press/StudioPress";
import { MaterialPicker, type PickTab } from "@/components/studio/press/MaterialPicker";
import { isGrowth, isMaterial, isQuote, POST_LIMITS, type PressSource } from "@/components/studio/press/sources";
import { useAttempt } from "@/components/studio/attempt";
import { sightAdmin } from "@/components/studio/sighting";
import type { PickItem } from "@/app/(app)/studio/actions";
import { MakePicture } from "@/components/studio/MakePicture";
import type { EmailEditorProps } from "@/components/email-editor/EmailEditor";
import { aiAlt, aiPictureAdvice, type PictureShape } from "@/lib/studio/words";
import type { NetworkOptions } from "@/lib/db/schema/social";
import { XReplyWho } from "@/components/social/composer/XReplyWho";
import { MentionFind } from "@/components/social/composer/MentionFind";
import { sendFile, TikTokWho, VideoCard, VideoOptions, VideoPicker, VIDEO_CHOICE_NETWORKS, type VideoLibrary, type VideoUpload } from "@/components/social/composer/VideoBlock";
import type { ComposerVideo } from "./video-shape";
import { DocumentCard, sendDocument, type ComposerDocument } from "@/components/social/composer/DocumentBlock";
import { DOCUMENT_REFUSE } from "@/lib/social/document-limits";
import { useLeaveGuard } from "@/components/shell/useLeaveGuard";

/** A post carries pictures, one video or one PDF, never a mix. */
const MIX_REFUSED = DOCUMENT_REFUSE.alone;

/** The first part included. */
const POST_PARTS = POST_FIELD_LIMITS.parts;

export interface ComposerAccount {
  id: string;
  network: NetworkId;
  networkLabel: string;
  kind: SocialAccountKind;
  handle: string;
  displayName: string;
  whose: "company" | "mine" | "someone";
  canPost: boolean;
  words: string;
  sentence: string | null;
  limits: Record<string, unknown>;
  practice: boolean;
  /** Added after the words of a post to it unless the post leaves it out. */
  signature?: string | null;
  /** Why it cannot post a first comment, when a refusal said so. */
  cannotComment?: string | null;
  /** The posting service it goes through, and its board or subreddit. */
  service?: ServiceId | null;
  place?: string | null;
  /** `manual` when it is posted to by hand only. */
  route?: string;
}

/** A new post has no id. */
export interface ComposerPost {
  id: string | null;
  version: number;
  whose: "company" | "me";
  name: string;
  text: string;
  versions: Partial<Record<NetworkId, { text: string }>>;
  link: { url: string; title: string; description: string; card_image: string | null; fetch: "ok" | "failed"; short?: boolean } | null;
  media: Array<{ imageId: string; alt: string; width: number; height: number; type: string; name: string | null }>;
  /** The parts after the first, in order; empty or absent: one post. */
  thread?: Array<{ text: string; media: ComposerPost["media"] }>;
  accountIds: string[];
  publishAt: string | null;
  /** The planned day and time on this device's clock ("YYYY-MM-DDTHH:MM"). */
  plannedWall?: string | null;
  series: { name: string; weekday: number | null } | null;
  /** The accounts it leaves the signature off. */
  signatureOff?: string[];
  /** One text and a version per network (an empty one: none there). */
  firstComment?: { text: string; versions?: Partial<Record<NetworkId, { text: string }>> } | null;
  /** For the networks that take one. */
  title?: string;
  /** The accounts it goes to by hand. */
  byHand?: string[];
  video?: ComposerVideo | null;
  /** Its one PDF, which LinkedIn shows as a document: never beside pictures or a video. */
  document?: ComposerDocument | null;
  networkOptions?: NetworkOptions;
}

export interface ComposerStudio {
  /** Foxden Admin's suite inbox: the browser lets Admin see it before a draft reads material as the person. */
  inbox?: string;
  tabs: PickTab[];
  from?: PressSource | null;
  draft: (input: Parameters<typeof import("./actions").draftPostAction>[0]) => Promise<DraftPostState>;
  discard: (id: string) => Promise<{ error?: string }>;
  restore: (id: string) => Promise<{ error?: string }>;
  pick: (tab: PickTab, q: string) => Promise<{ items: PickItem[]; unavailable: string[] }>;
}

export interface ComposerPlan {
  items: Array<{ key: string; kind: string; title: string; at: string; picture: string | null; line: string | null; subject: string | null }>;
  recent: { company: string[]; own: string[] };
}

export interface ComposerQueue {
  schedules: Record<string, { zone: string; times: PostingTime[] }>;
  taken: Record<string, string[]>;
  samples: Record<string, Sample[]>;
}

const listed = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? ""));
function titleWords(titled: { network: NetworkId; networkLabel: string }[]): string {
  const need = titled.filter((a) => NETWORKS[a.network].limits.title?.required);
  const may = titled.filter((a) => !NETWORKS[a.network].limits.title?.required);
  const verb = (n: number, one: string, many: string) => (n > 1 ? many : one);
  if (!need.length) return `${listed(may.map((a) => a.networkLabel))} ${verb(may.length, "takes", "take")} a title.`;
  const needs = `${listed(need.map((a) => a.networkLabel))} ${verb(need.length, "needs", "need")} a title`;
  return may.length ? `${needs}; ${listed(may.map((a) => a.networkLabel))} ${verb(may.length, "takes", "take")} one too.` : `${needs}.`;
}

/** Two a day over the five weeks it shows is plenty. */
const FREE_AHEAD = 80;
/** Past this many accounts "Post as" is grouped by how each connects. */
const PICKER_WALL = 8;
/** The groups' order: direct, through the service, by hand. */
const THROUGH_SERVICE = "Through your posting service";
const WAY_ORDER = (way: string) => (way === "Direct" ? 0 : way === "You post by hand" ? 2 : 1);

const two = (n: number) => String(n).padStart(2, "0");
/** A wall time "YYYY-MM-DDTHH:MM" on this device's clock, from an instant. */
function wallOf(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}
const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
const mondayOf = (day: string) => addDays(day, -((new Date(`${day}T12:00:00`).getDay() + 6) % 7));
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DOWL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const dayShort = (day: string) => {
  const d = new Date(`${day}T12:00:00`);
  return `${DOW[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}`;
};
const dayLong = (day: string) => {
  const d = new Date(`${day}T12:00:00`);
  return `${DOWL[d.getDay()]} ${d.getDate()} ${MONL[d.getMonth()]}`;
};
const listWords = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
/** What a picture dropped on the card may be (the library's own list, `/api/images`). */
const PICTURE_TYPES = "image/png,image/jpeg,image/gif,image/webp";
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};
const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/**
 * What each network gets is worked out here by the same renderer a release freezes. Saving and the way out stay
 * two steps: what goes is what is saved.
 */
export function Composer({
  post,
  accounts,
  images: initialImages,
  canBeOwn,
  save,
  remove,
  duplicate,
  series: seriesOptions = [],
  faces = { company: null, me: null },
  plan = { items: [], recent: { company: [], own: [] } },
  queue = { schedules: {}, taken: {}, samples: {} },
  shortening,
  notices,
  headActions,
  tagging,
  children,
  studio,
  fit,
  pictures,
  videos,
}: {
  post: ComposerPost;
  accounts: ComposerAccount[];
  images: LibraryImage[];
  canBeOwn: boolean;
  save: (form: PostForm) => Promise<SaveAnswer>;
  remove?: (id: string) => Promise<{ error?: string }>;
  duplicate?: (id: string, whose?: "company" | "me") => Promise<{ error?: string; id?: string }>;
  series?: Array<{ name: string; weekday: number | null }>;
  faces?: { company: string | null; me: string | null };
  plan?: ComposerPlan;
  queue?: ComposerQueue;
  /** A saved post only. */
  shortening?: { short: ShortInfo | null; longCount: number; shorten: (id: string, input: { version: number }) => Promise<{ error?: string; notice?: string }>; shortenWords: (id: string, version: number) => Promise<{ error?: string; notice?: string }>; unshorten: (id: string, version: number) => Promise<{ error?: string; notice?: string }> };
  notices?: ReactNode;
  headActions?: ReactNode;
  tagging?: { hosts: string[]; campaigns: string[] };
  children?: ReactNode;
  studio?: ComposerStudio;
  fit?: (input: { text: string; link: string; network: string; goal: "fit" | "version"; limits?: Record<string, unknown> }) => Promise<FitState>;
  /** `say` ends a made picture's alt text "Made with AI.". */
  pictures?: { make: NonNullable<EmailEditorProps["makeImage"]>; say: boolean };
  videos?: VideoLibrary;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const held = useHeld(pending);
  const [whose, setWhose] = useState<"company" | "me">(post.whose);
  const [name, setName] = useState(post.name);
  const [text, setText] = useState(post.text);
  const [versions, setVersions] = useState<Record<string, string>>(Object.fromEntries(Object.entries(post.versions).map(([k, v]) => [k, v?.text ?? ""])));
  const [link, setLink] = useState(post.link?.url ?? "");
  const [linkOpen, setLinkOpen] = useState(!!post.link);
  const [card, setCard] = useState({ title: post.link?.title ?? "", description: post.link?.description ?? "", image: post.link?.card_image ?? null });
  const [media, setMedia] = useState(post.media);
  // The parts after the first (the card above is part 1), each with a key of its own while it is moved.
  const partKey = useRef(0);
  const [parts, setParts] = useState(() => (post.thread ?? []).map((x) => ({ key: partKey.current++, text: x.text, media: x.media })));
  const [threadPreview, setThreadPreview] = useState(false);
  const setPart = (i: number, change: Partial<(typeof parts)[number]>) => setParts((list) => list.map((x, n) => (n === i ? { ...x, ...change } : x)));
  const movePart = (from: number, to: number) =>
    setParts((list) => {
      const next = [...list];
      const [it] = next.splice(from, 1);
      next.splice(to, 0, it!);
      return next;
    });
  // Pictures or a video, never both. The file just uploaded from this device gives its first cover.
  const [video, setVideo] = useState<ComposerVideo | null>(post.video ?? null);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [options, setOptions] = useState<NetworkOptions>(post.networkOptions ?? {});
  const [pickingVideo, setPickingVideo] = useState(false);
  // Its title is LinkedIn's network option.
  const [pdf, setPdf] = useState<ComposerDocument | null>(post.document ?? null);
  const pdfInput = useRef<HTMLInputElement>(null);
  const [pickingCover, setPickingCover] = useState(false);
  const [ticked, setTicked] = useState<string[]>(post.accountIds);
  const [signatureOff, setSignatureOff] = useState<string[]>(post.signatureOff ?? []);
  const [title, setTitle] = useState(post.title ?? "");
  const [byHand, setByHand] = useState<string[]>(post.byHand ?? []);
  const [comment, setComment] = useState(post.firstComment?.text ?? "");
  const [commentVersions, setCommentVersions] = useState<Record<string, string>>(Object.fromEntries(Object.entries(post.firstComment?.versions ?? {}).map(([k, v]) => [k, v?.text ?? ""])));
  const [commentOpen, setCommentOpen] = useState(!!post.firstComment);
  // Where a found name goes in: the box that had the caret last, and the caret there; the shared text's end at
  // first.
  const caret = useRef<{ box: string; start: number; end: number } | null>(null);
  const track = (box: string) => (e: SyntheticEvent<HTMLTextAreaElement>) => {
    caret.current = { box, start: e.currentTarget.selectionStart, end: e.currentTarget.selectionEnd };
  };
  const boxText = (box: string) => (box === "text" ? text : box === "comment" ? comment : box.startsWith("comment:") ? (commentVersions[box.slice(8)] ?? "") : (versions[box] ?? ""));
  const insertName = (words: string) => {
    const at = caret.current ?? { box: "text", start: text.length, end: text.length };
    const was = boxText(at.box);
    const before = was.slice(0, at.start);
    const glued = before && !/\s$/.test(before) ? " " : "";
    const next = `${before}${glued}${words}${was.slice(at.end)}`;
    if (at.box === "text") setText(next);
    else if (at.box === "comment") setComment(next);
    else if (at.box.startsWith("comment:")) setCommentVersions((all) => ({ ...all, [at.box.slice(8)]: next }));
    else setVersions((all) => ({ ...all, [at.box]: next }));
    caret.current = { box: at.box, start: at.start + glued.length + words.length, end: at.start + glued.length + words.length };
  };
  const [when, setWhen] = useState("");
  const [zone, setZone] = useState("");
  const [seriesName, setSeriesName] = useState(post.series?.name ?? "");
  const known = seriesOptions.find((s) => s.name.toLowerCase() === seriesName.trim().toLowerCase());
  const [seriesDay, setSeriesDay] = useState<string>(post.series?.weekday ? SERIES_DAYS[post.series.weekday - 1]! : "none");
  const [images, setImages] = useState(initialImages);
  const [picking, setPicking] = useState(false);
  /** An index into the parts after the first, or null for part 1. */
  const [pickingPart, setPickingPart] = useState<number | null>(null);
  const [today, setToday] = useState<string | null>(null);
  // The tags are written into the text before it is saved. One network: the shared text; several: each network's
  // own version.
  const addTags = (postId: string, t: { hosts: string[]; campaigns: string[] }) => {
    const tagOf = campaignTagOf(seriesName) ?? campaignTagOf(name);
    const campaign = t.campaigns.find((c) => c === tagOf) ?? tagOf;
    const networks = [...new Set(accounts.filter((a) => ticked.includes(a.id)).map((a) => a.network))];
    const of = (network: string) => ({ hosts: t.hosts, network, campaign, postId });
    if (networks.length <= 1) {
      const network = networks[0] ?? "social";
      setText((x) => tagPostText(x, of(network)));
      setLink((x) => (x.trim() ? tagPostText(x.trim(), of(network)) : x));
      setVersions((all) => Object.fromEntries(Object.entries(all).map(([k, v]) => [k, tagPostText(v, of(k))])));
    } else {
      setVersions((all) => ({ ...all, ...Object.fromEntries(networks.map((n) => [n, tagPostText(all[n] || text, of(n))])) }));
    }
    toast("Tags added to the links to your site. Check them, then save.", { tone: "success" });
  };
  const [week, setWeek] = useState<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState<VideoUpload>(null);
  const [studioOpen, setStudioOpen] = useState(!!studio?.from);
  const [cardOpen, setCardOpen] = useState(false);
  const [brief, setBrief] = useState("");
  const [picked, setPicked] = useState<PressSource[]>(studio?.from ? [studio.from] : []);
  const [picking2, setPicking2] = useState(false);
  const [pressing, setPressing] = useState(false);
  const heldPress = useHeld(pressing);
  const [pressError, setPressError] = useState<string | null>(null);
  const [proposal, setProposal] = useState<ProposedPost | null>(null);
  const [studioDraftId, setStudioDraftId] = useState<string | null>(null);
  const { attempt, renew, answered } = useAttempt();
  // Each press is a new ask: a helper keeps nothing.
  const [fits, setFits] = useState<Record<string, { text: string; count: number; limit: number; before: string } | { busy: true } | { error: string }>>({});
  useEffect(() => {
    setWhen(post.plannedWall ?? wallOf(post.publishAt));
    setZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    setToday(wallOf(new Date().toISOString()).slice(0, 10));
  }, [post.publishAt, post.plannedWall]);
  // Choosing a series already known brings its day.
  useEffect(() => {
    if (known) setSeriesDay(known.weekday ? SERIES_DAYS[known.weekday - 1]! : "none");
  }, [known]);

  const voice = accounts.filter((a) => (whose === "company" ? a.whose === "company" : a.whose === "mine"));
  const chosen = voice.filter((a) => ticked.includes(a.id));
  const chosenKey = chosen.map((a) => a.id).join(",");
  const draft: DraftForRender = useMemo(
    () => ({
      text,
      versions: Object.fromEntries(Object.entries(versions).map(([k, v]) => [k, { text: v }])),
      link: link.trim() ? (post.link && post.link.url === link.trim() ? { url: link.trim(), title: card.title, description: card.description, image: card.image, fetch: post.link.fetch, short: !!post.link.short } : { url: link.trim(), title: "", description: "", image: null, fetch: "failed" }) : null,
      media: media.map((m) => ({ imageId: m.imageId, alt: m.alt, width: m.width, height: m.height, type: m.type })),
      thread: parts.map((x) => ({ text: x.text, images: x.media.map((m) => ({ imageId: m.imageId, alt: m.alt, width: m.width, height: m.height, type: m.type })) })),
      langs: ["en"],
      firstComment: comment.trim() || Object.keys(commentVersions).length ? { text: comment, versions: Object.fromEntries(Object.entries(commentVersions).map(([k, v]) => [k, { text: v }])) } : null,
      title,
      document: pdf,
      video: video ? { id: video.id, bytes: video.bytes, durationMs: video.durationMs, width: video.width, height: video.height, alt: video.alt, coverImageId: video.coverImageId, coverAtMs: video.coverAtMs, codec: video.codec, faststart: video.faststart, frameRate: video.frameRate } : null,
      options,
    }),
    [text, versions, link, card, media, parts, post.link, comment, commentVersions, title, video, pdf, options],
  );
  // While a proposal waits, the previews show what it would make, each with its own count, until Use it.
  const proposed: DraftForRender | null = proposal
    ? { ...draft, text: proposal.text, versions: Object.fromEntries(Object.entries(proposal.versions).map(([k, v]) => [k, { text: v }])), link: proposal.link ? { url: proposal.link, title: "", description: "", image: null, fetch: "ok" } : draft.link }
    : null;
  // A line posted by hand sends nothing, so its service's gaps and its connection do not stop it. A line its
  // service cannot post to today, or a video its route cannot carry, goes by hand by itself.
  const gap = (a: ComposerAccount) => (a.route === "service" ? cannotPostThere({ service: a.service ?? null, network: a.network }) : null) ?? (video && !byHand.includes(a.id) ? videoGap({ network: a.network, route: a.route, service: a.route === "service" ? (a.service ?? null) : null }, a.networkLabel, HEAD.place) : null);
  const hand = (a: ComposerAccount) => a.route === "manual" || byHand.includes(a.id) || !!gap(a);
  // Null while the post has no time.
  const dueWords = when.length >= 16 ? `${when.slice(11, 16)} on ${new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${when.slice(0, 10)}T12:00:00Z`))}` : null;
  const partsOf = (a: ComposerAccount) => handParts(a.network, { title: !!NETWORKS[a.network].limits.title && !!title.trim(), place: !!a.place, link: !!link.trim(), pictures: media.length > 0, document: !!pdf });
  const renderAll = (d: DraftForRender) => chosen.map((a) => {
    const out = renderTarget(d, { network: a.network, handle: a.handle, limits: a.limits, signature: signatureOff.includes(a.id) ? null : (a.signature ?? null), cannotComment: hand(a) ? null : (a.cannotComment ?? null), service: hand(a) ? null : (a.service ?? null), place: a.place ?? null, route: hand(a) ? "manual" : (a.route ?? null) });
    return { account: a, ...out, findings: hand(a) ? out.findings.filter((f) => f.code !== "place_missing") : out.findings };
  });
  // The card shows the person's own words, never a studio proposal, until Use it.
  const rendered = renderAll(draft);
  const proposedRendered = proposed ? renderAll(proposed) : [];
  const titled = chosen.filter((a) => NETWORKS[a.network].limits.title && !(a.network === "tiktok" && !media.length));
  const titleMax = titled.length ? Math.min(...titled.map((a) => NETWORKS[a.network].limits.title!.max)) : 0;
  // "Write the post first" and "choose an account" are said only once there is something to say them about. What a
  // save refuses is the server's.
  const blank = !text.trim() && !media.length && !video && !pdf && !link.trim() && !title.trim() && !parts.length;
  const said = (f: { code: string }) => !(blank && f.code === "empty");
  const stops = [...(chosen.length || blank ? [] : ["Choose at least one account to post to."]), ...chosen.filter((a) => !a.canPost && !hand(a)).map((a) => `${a.networkLabel}, ${a.handle}: ${a.sentence ?? a.words}`), ...rendered.flatMap((r) => r.findings.filter((f) => f.severity === "stop" && said(f)).map((f) => (f.words.startsWith(r.account.networkLabel) ? f.words : `${r.account.networkLabel}: ${f.words}`)))];
  // Lines posted by hand are notes, never stops: the post schedules as any other.
  const handNotes = chosen.filter(hand).map((a) => BY_HAND.note(a.networkLabel, a.handle));
  // The network always leads: a company's Facebook Page and its LinkedIn page share a name.
  const pickName = (a: ComposerAccount) => (voice.filter((v) => v.network === a.network).length > 1 ? `${a.networkLabel}, ${a.handle}` : a.networkLabel);
  const wayOf = (a: ComposerAccount) => (a.route === "manual" ? "You post by hand" : a.service ? THROUGH_SERVICE : "Direct");
  const pickerGroups =
    voice.length > PICKER_WALL
      ? [...voice.reduce((m, a) => m.set(wayOf(a), [...(m.get(wayOf(a)) ?? []), a]), new Map<string, ComposerAccount[]>())].sort(([x], [y]) => WAY_ORDER(x) - WAY_ORDER(y))
      : null;
  // An account that cannot post says why once under its group, so its tile keeps the network's name whole.
  const picker = (list: readonly ComposerAccount[], label: string) => (
    <>
    <ToggleGroup
      type="multiple"
      size="sm"
      label={label}
      className="growth-cmp-accounts"
      value={ticked.filter((id) => list.some((a) => a.id === id))}
      onValueChange={(next) => setTicked([...ticked.filter((id) => !list.some((a) => a.id === id)), ...next])}
      items={list.map((a) => ({
        value: a.id,
        label: pickName(a),
        icon: <AccountFace network={a.network} networkName={a.networkLabel} name={a.displayName || a.handle} whose={a.whose} logo={logoOf(a)} />,
        disabled: !a.canPost && !ticked.includes(a.id),
      }))}
    />
    {list.some((a) => !a.canPost) ? (
      <p className="growth-cmp-cannot">
        {list
          .filter((a) => !a.canPost)
          .map((a) => `${pickName(a)}: ${a.words.charAt(0).toLowerCase()}${a.words.slice(1)}.`)
          .join(" ")}{" "}
        <Link asChild>
          <NextLink href="/social/accounts">Social accounts</NextLink>
        </Link>
      </p>
    ) : null}
    </>
  );
  const allMedia = [...media, ...parts.flatMap((x) => x.media)];
  const srcOf = (imageId: string) => (video?.coverImageId === imageId && video.cover ? video.cover : null) ?? images.find((i) => i.id === imageId)?.src ?? (allMedia.find((m) => m.imageId === imageId)?.name ? `/api/public/images/${allMedia.find((m) => m.imageId === imageId)!.name}` : null);
  const maxPictures = chosen.length ? Math.min(...chosen.map((a) => NETWORKS[a.network].limits.images.max)) : 20;
  const nets = new Set(chosen.map((a) => a.network));
  const shapes: PictureShape[] = ["square", ...(["linkedin", "facebook", "bluesky", "mastodon"].some((n) => nets.has(n as never)) ? (["card"] as const) : []), ...(nets.has("instagram" as never) ? (["portrait"] as const) : [])];
  const addPicture = (image: LibraryImage, to: number | null = null) => {
    const add = (list: ComposerPost["media"]): ComposerPost["media"] => (list.some((m) => m.imageId === image.id) ? list : [...list, { imageId: image.id, alt: image.madeByAi && image.description ? aiAlt(image.description, pictures?.say ?? false) : "", width: image.width, height: image.height, type: "image/jpeg", name: null }]);
    if (to !== null) setPart(to, { media: add(parts[to]?.media ?? []) });
    else setMedia(add);
  };
  // Never a stop.
  const aiAdvice = aiPictureAdvice(allMedia.map((m) => ({ madeByAi: images.find((i) => i.id === m.imageId)?.madeByAi, alt: m.alt })));
  const logoOf = (a: Pick<ComposerAccount, "whose">) => (a.whose === "company" ? faces.company : faces.me);

  const form = (): PostForm => ({
    ...(post.id ? { id: post.id, version: post.version } : { whose }),
    name,
    text,
    versions,
    link,
    card: post.link && post.link.url === link.trim() ? { title: card.title, description: card.description, ...(card.image ? {} : { image: null }) } : null,
    media: media.map((m) => ({ image_id: m.imageId, alt: m.alt })),
    thread: parts.map((x) => ({ text: x.text, media: x.media.map((m) => ({ image_id: m.imageId, alt: m.alt })) })),
    accountIds: chosen.map((a) => a.id),
    publishAt: when ? new Date(when).toISOString() : "",
    series: seriesName.trim(),
    ...(seriesName.trim() ? { seriesDay } : {}),
    signatureOff: signatureOff.filter((id) => chosen.some((a) => a.id === id)),
    firstComment: comment,
    firstCommentVersions: commentVersions,
    title,
    byHand: byHand.filter((id) => chosen.some((a) => a.id === id)),
    ...(studioDraftId ? { studioDraftId } : {}),
    video: video?.id ?? null,
    document: pdf?.id ?? null,
    ...(video ? { videoAlt: video.alt, videoCover: video.coverImageId ? { imageId: video.coverImageId, atMs: video.coverAtMs } : null } : {}),
    networkOptions: options,
  });

  // One ask, its own attempt id; Admin sees the browser first when material is read.
  const press = async (againOf?: string) => {
    if (!studio) return;
    if (!chosen.length) {
      setPressError("Choose where it goes first, so the studio writes for those networks.");
      return;
    }
    setPressing(true);
    setPressError(null);
    try {
      if (studio.inbox && picked.some(isMaterial)) await sightAdmin(studio.inbox);
      const answer = await studio.draft({
        brief,
        materialIds: picked.filter(isMaterial).map((p) => p.id),
        sourceId: picked.find(isGrowth)?.id ?? null,
        testimonialId: picked.find(isQuote)?.id ?? null,
        accountIds: chosen.map((a) => a.id),
        postId: post.id,
        currentWords: text,
        againOf: againOf ?? null,
        timeZone: zone || undefined,
        attempt,
      });
      answered(answer);
      if (answer.error) setPressError(refused(answer));
      else if (answer.draft) setProposal(answer.draft);
    } catch (err) {
      setPressError(refused({ error: errorMessage(err) }));
    } finally {
      setPressing(false);
    }
  };
  const askFit = async (account: ComposerAccount, goal: "fit" | "version") => {
    if (!fit) return;
    const network = account.network;
    const before = versions[network] ?? text;
    setFits((all) => ({ ...all, [network]: { busy: true } }));
    try {
      const answer = await fit({ text: before, link: link.trim(), network, goal, limits: account.limits });
      setFits((all) => ({ ...all, [network]: answer.error || answer.text === undefined ? { error: answer.error ?? "Nothing could be suggested just now. Try again in a minute." } : { text: answer.text, count: answer.count ?? 0, limit: answer.limit ?? 0, before } }));
    } catch (err) {
      setFits((all) => ({ ...all, [network]: { error: errorMessage(err) } }));
    }
  };
  const dropFit = (network: string) => setFits((all) => Object.fromEntries(Object.entries(all).filter(([k]) => k !== network)));

  const useProposal = () => {
    if (!proposal) return;
    const before = { text, versions, link, linkOpen, studioDraftId };
    setText(proposal.text);
    setVersions(Object.fromEntries(chosen.filter((a) => proposal.versions[a.network] !== undefined).map((a) => [a.network, proposal.versions[a.network]!])));
    if (proposal.link) {
      setLink(proposal.link);
      setLinkOpen(true);
    }
    setStudioDraftId(proposal.id);
    setProposal(null);
    renew();
    toast("The studio's words are in the post, not saved yet.", {
      tone: "success",
      action: {
        label: "Undo",
        onClick: () => {
          setText(before.text);
          setVersions(before.versions);
          setLink(before.link);
          setLinkOpen(before.linkOpen);
          setStudioDraftId(before.studioDraftId);
        },
      },
    });
  };
  const discardProposal = async () => {
    if (!proposal || !studio) return;
    const id = proposal.id;
    const done = await answerOf(studio.discard(id));
    if (done.error) {
      toast(done.error, { tone: "danger" });
      return;
    }
    const kept = proposal;
    setProposal(null);
    renew();
    toast("Draft discarded.", {
      action: {
        label: "Undo",
        onClick: async () => {
          const back = await answerOf(studio.restore(id));
          if (back.error) toast(back.error, { tone: "danger" });
          else setProposal(kept);
        },
      },
    });
  };

  // What goes out is what is saved: while the page holds changes not saved, the way out waits for Save.
  const outward = (f: PostForm) => JSON.stringify([f.text, f.versions, f.link.trim(), f.card ?? null, f.media, f.thread ?? [], f.accountIds, f.signatureOff ?? [], f.firstComment ?? "", f.firstCommentVersions ?? {}, f.title ?? "", f.byHand ?? [], f.video ?? null, f.document ?? null, f.videoAlt ?? "", f.videoCover ?? null, f.networkOptions ?? {}]);
  const everything = (f: PostForm) => JSON.stringify([outward(f), f.name, f.publishAt, f.series, f.seriesDay ?? null]);
  const [saved, setSaved] = useState<{ out: string; all: string } | null>(null);
  useEffect(() => {
    const f = form();
    setSaved({ out: outward(f), all: everything(f) });
  }, [post.version, zone]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = saved !== null && outward(form()) !== saved.out;
  const unsaved = !post.id || (saved !== null && everything(form()) !== saved.all);
  // Asks only once something was written: a new post nobody has touched is left without a question.
  useLeaveGuard(saved !== null && everything(form()) !== saved.all, "post");

  const onSave = () =>
    start(async () => {
      const answer = await answerOf(save(form()));
      if (answer.error) {
        toast(answer.error, { tone: "danger" });
        return;
      }
      toast(answer.notice ?? "Saved.", { tone: "success" });
      if (!post.id && answer.id) router.push(`/posts/${answer.id}`);
      else router.refresh();
    });

  // On this device's clock.
  const day = when.slice(0, 10);
  const time = when.slice(11, 16);
  const setDay = (d: string) => setWhen(d ? `${d}T${time || "09:00"}` : "");
  const setTime = (t: string) => setWhen(day ? `${day}T${t}` : "");
  const planned = useMemo(() => plan.items.map((i) => ({ ...i, wall: wallOf(i.at) })).filter((i) => !post.id || i.key !== `post:${post.id}`), [plan.items, post.id]);
  // Every ticked account has times, and the time is free on all of them. On this device's clock.
  const freeTimes = useMemo(() => {
    if (!today || !chosen.length || !chosen.every((a) => queue.schedules[a.id]?.times.length)) return [];
    const free = nextFreeTimes({ schedules: chosen.map((a) => ({ accountId: a.id, label: a.networkLabel, ...queue.schedules[a.id]! })), taken: queue.taken, from: new Date(), count: FREE_AHEAD });
    return "times" in free ? free.times.map((t) => wallOf(t.toISOString())) : [];
  }, [today, chosenKey, queue]); // eslint-disable-line react-hooks/exhaustive-deps
  const chosenLabels = listWords([...new Set(chosen.map((a) => a.networkLabel))]);
  const suggestion = useMemo(() => {
    if (!today) return null;
    const times = (whose === "me" ? plan.recent.own : plan.recent.company).map((at) => wallOf(at).slice(11, 16));
    const busy = new Set(planned.map((i) => i.wall.slice(0, 10)));
    const last = planned.length ? addDays(mondayOf(today), 34) : addDays(today, 14);
    const days: string[] = [];
    for (let d = addDays(today, 1); d <= last; d = addDays(d, 1)) days.push(d);
    const first = freeTimes[0];
    const bestHours = chosen.map((a) => {
      const b = bestHour(queue.samples[a.id] ?? [], zone || "UTC", a);
      return { label: a.networkLabel, hour: "hour" in b ? b.hour : null, line: "line" in b ? b.line : null };
    });
    return suggestWhen({ postingTime: first ? { day: first.slice(0, 10), time: first.slice(11, 16), labels: chosen.map((a) => a.networkLabel) } : null, bestHours, times, busy, days, who: whose === "me" ? "you" : "company" });
  }, [today, whose, plan.recent, planned, freeTimes, chosenKey, queue.samples, zone]); // eslint-disable-line react-hooks/exhaustive-deps
  const shownWeek = week ?? mondayOf(day || suggestion?.day || today || new Date().toISOString().slice(0, 10));
  const firstWeek = today ? mondayOf(today) : shownWeek;
  const lastWeek = addDays(firstWeek, 28);
  const isSuggested = !!suggestion && day === suggestion.day && time === suggestion.time;

  const summary = !chosen.length
    ? "Choose where it goes"
    : !day && freeTimes[0]
      ? `Next free posting time: ${dayShort(freeTimes[0].slice(0, 10))}, ${freeTimes[0].slice(11, 16)} to ${chosenLabels}`
      : `${day ? `${dayShort(day)}, ${time}` : "Not planned yet"} to ${chosenLabels}`;

  const cur = rendered.find((r) => r.account.id === shown) ?? rendered[0] ?? null;
  const curNet = cur?.account.network ?? null;
  const many = new Set(chosen.map((a) => a.network)).size > 1;
  const own = !!curNet && versions[curNet] !== undefined;
  const box = own && curNet ? curNet : "text";
  const words = own && curNet ? versions[curNet]! : text;
  const setWords = (v: string) => (own && curNet ? setVersions((all) => ({ ...all, [curNet]: v })) : setText(v));
  const ownComment = !!curNet && commentVersions[curNet] !== undefined;
  const commentBox = ownComment && curNet ? `comment:${curNet}` : "comment";
  const commentWords = ownComment && curNet ? commentVersions[curNet]! : comment;
  const setCommentWords = (v: string) => (ownComment && curNet ? setCommentVersions((all) => ({ ...all, [curNet]: v })) : setComment(v));
  const length = cur?.length ?? null;
  const over = !!length && length.used > length.max;
  const near = !!length && !over && length.used >= length.max * 0.9;
  const commentLength = cur?.commentLength ?? null;
  const commentNear = !!commentLength && commentLength.used >= commentLength.max * 0.9;
  const fitNow = curNet ? fits[curNet] : undefined;
  const faceOf = cur?.account ?? voice[0] ?? null;
  const faceName = (faceOf ? faceOf.displayName || faceOf.handle : whose === "company" ? "The company" : "You").replace(/^@/, "");
  const faceKind = whose === "company" ? "company" : "person";
  const curTitled = !!cur && titled.some((a) => a.id === cur.account.id);
  const signature = cur?.account.signature ?? null;
  const addDocument = async (file: File) => {
    if (media.length || video) return toast(MIX_REFUSED, { tone: "danger" });
    setUploading({ name: file.name, sent: 0, bytes: file.size, phase: "checking" });
    try {
      const out = await answerOf(sendDocument(file));
      if ("error" in out) toast(out.error, { tone: "danger" });
      else {
        setPdf(out.document);
        // The file's name is the title until the person gives one.
        if (!options.linkedin?.document_title) setOptions((o) => ({ ...o, linkedin: { ...o.linkedin, document_title: out.document.name } }));
      }
    } finally {
      setUploading(null);
    }
  };
  // Pictures or one video, never both.
  const dropFiles = async (files: File[]) => {
    setDragging(false);
    const file = files[0];
    if (!file) return;
    if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) return void addDocument(file);
    if (pdf) return toast(MIX_REFUSED, { tone: "danger" });
    if (file.type.startsWith("video/") || /\.mp4$/i.test(file.name)) {
      if (!videos) return;
      if (media.length) return toast("A post carries pictures or one video: remove the pictures to add a video.", { tone: "danger" });
      const out = await answerOf(sendFile(file, setUploading, () => false));
      setUploading(null);
      if ("error" in out) toast(out.error, { tone: "danger" });
      else if ("video" in out) {
        setVideo(out.video);
        setVideoFile(file);
      }
      return;
    }
    if (video) return toast("A post carries pictures or one video: remove the video to add pictures.", { tone: "danger" });
    if (media.length >= maxPictures) return toast(`This post takes at most ${maxPictures} pictures.`, { tone: "danger" });
    setUploading({ name: file.name, sent: 0, bytes: file.size, phase: "checking" });
    try {
      const image = await uploadPicture(file);
      if ("error" in image) toast(image.error, { tone: "danger" });
      else {
        setImages((list) => [image, ...list]);
        addPicture(image);
      }
    } catch (err) {
      toastError("The picture could not be uploaded", err);
    } finally {
      setUploading(null);
    }
  };
  const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes("Files");

  const versionSwitch = cur ? (
    <span className="growth-cmp-version">
      <Switch
        size="sm"
        label={`Own version for ${cur.account.networkLabel}`}
        checked={own}
        onChange={(e) => {
          const on = e.currentTarget.checked;
          setVersions((all) => (on ? { ...all, [cur.account.network]: text } : Object.fromEntries(Object.entries(all).filter(([k]) => k !== cur.account.network))));
        }}
      />
      {fit && !own && !over && text.trim() && !fitNow ? (
        <Button type="button" size="sm" variant="ghost" aria-label={`Write a version for ${cur.account.networkLabel}`} title={`Write a version for ${cur.account.networkLabel} with the studio`} onClick={() => void askFit(cur.account, "version")}>
          <Icon name="sparkles" size={14} /> Draft one
        </Button>
      ) : null}
    </span>
  ) : null;
  return (
    <div className="growth-cmp">
      <EditorHead
        name={post.id ? post.name : "New post"}
        state={post.id ? <StateMark state="draft" /> : undefined}
        saved={unsaved ? <span className="growth-muted growth-cmp-unsaved">{post.id ? "Changes not saved" : "Not saved yet"}</span> : <SyncState tone="saved">Saved</SyncState>}
        actions={post.id ? headActions : undefined}
      />
      <div className="growth-cmp-body">
        {post.id || canBeOwn ? (
          <div className="growth-cmp-top">
            {post.id ? (
              <span className="growth-muted">{whose === "company" ? "Posted as the company" : "Posted as you: only you publish it"}</span>
            ) : (
              <Segmented
                label="Posted as"
                size="sm"
                value={whose}
                onValueChange={(v) => {
                  setWhose(v as "company" | "me");
                  setTicked([]);
                }}
                options={[
                  { value: "company", label: "The company" },
                  { value: "me", label: "You" },
                ]}
              />
            )}
          </div>
        ) : null}
        {notices}
        <section className="growth-cmp-where" aria-labelledby="growth-cmp-accounts">
          <h2 className="fx-sr-only" id="growth-cmp-accounts">
            Post as
          </h2>
          {voice.length === 0 ? (
            <p className="growth-muted">{whose === "company" ? "The company has no account connected yet: connect one on Settings, Social accounts." : "You have no account of your own connected: connect one on Settings, Social accounts."}</p>
          ) : pickerGroups ? (
            pickerGroups.map(([way, list]) => (
              <div key={way} className="growth-cmp-account-group">
                <span className="growth-cmp-account-group-name">{way}</span>
                {picker(list, `Accounts, ${way.toLowerCase()}`)}
              </div>
            ))
          ) : (
            picker(voice, "Accounts")
          )}
        </section>
        <section className="growth-cmp-post" aria-label="The post">
          {rendered.length > 1 || many ? (
            <Tabs
              label="Write it as each network shows it"
              variant="pills"
              size="sm"
              value={cur?.account.id ?? null}
              onValueChange={setShown}
              items={rendered.map((r) => ({ value: r.account.id, label: pickName(r.account), icon: <NetworkMark channel={r.account.network} size="sm" named={r.account.networkLabel} /> }))}
              // Past four accounts the tabs take the line: the version switch goes under them, never over a tab.
              aside={many && cur && rendered.length <= 4 ? versionSwitch : undefined}
            />
          ) : null}
          {many && cur && rendered.length > 4 ? <div className="growth-cmp-version-row">{versionSwitch}</div> : null}
          <Card
            className="growth-cmp-card"
            data-network={curNet ?? undefined}
            data-dragging={dragging || undefined}
            onDragEnter={(e) => hasFiles(e) && setDragging(true)}
            onDragOver={(e) => {
              if (!hasFiles(e)) return;
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
            }}
            onDrop={(e) => {
              if (e.defaultPrevented || !hasFiles(e)) return;
              e.preventDefault();
              void dropFiles([...e.dataTransfer.files]);
            }}
          >
            <div className="growth-cmp-card-head">
              <Face name={faceName} kind={faceKind} logo={logoOf({ whose: whose === "company" ? "company" : "mine" })} />
              <span className="growth-cmp-card-who">
                <span className="growth-cmp-card-name">{faceOf ? faceOf.displayName || faceOf.handle : faceName}</span>
                {cur ? (
                  <span className="growth-cmp-card-handle">
                    {cur.account.handle}
                    {cur.account.practice ? ", practice account" : ""}
                  </span>
                ) : null}
              </span>
              {cur ? <NetworkMark channel={cur.account.network} size="md" named={cur.account.networkLabel} /> : null}
            </div>
            {curTitled || (title.trim() && !titled.length) ? (
              <Input
                className="growth-cmp-card-title"
                aria-label="Title"
                placeholder={titled.length ? `Title (${titleWords(titled).replace(/\.$/, "")})` : "Title"}
                title={titled.length ? `${titleWords(titled)} At most ${titleMax.toLocaleString("en-GB")} characters.` : "None of the chosen networks takes a title: it is kept for when one does."}
                value={title}
                onValueChange={setTitle}
                maxLength={300}
              />
            ) : null}
            <Textarea
              aria-label={own && cur ? `What it says on ${cur.account.networkLabel}, its own version` : "What it says"}
              placeholder="What do you want to say?"
              value={words}
              onValueChange={setWords}
              onSelect={track(box)}
              onFocus={track(box)}
              rows={words.trim() ? 1 : 2}
              autoGrow
              className="growth-cmp-text"
            />
            {signature ? (
              <div className="growth-cmp-card-signature">
                {signatureOff.includes(cur!.account.id) ? null : <span className="growth-post-preview-signature">{signature}</span>}
                <Button type="button" size="xs" variant="ghost" onClick={() => setSignatureOff((off) => (off.includes(cur!.account.id) ? off.filter((x) => x !== cur!.account.id) : [...off, cur!.account.id]))}>
                  {signatureOff.includes(cur!.account.id) ? "Add the signature again" : "Leave out the signature"}
                </Button>
              </div>
            ) : null}
            {media.length || dragging || uploading ? (
              <div className="growth-cmp-media">
                {media.length ? <PostPictures pictures={media} srcOf={srcOf} onChange={setMedia} onCropped={(from, image) => {
                      setImages((list) => [image, ...list]);
                      setMedia((list) => list.map((m) => (m.imageId === from ? { ...m, imageId: image.id, width: image.width, height: image.height, type: image.mime, name: image.src.split("/").pop() ?? null } : m)));
                    }} /> : null}
                {uploading ? (
                  uploading.phase === "uploading" ? (
                    <Progress label={`Uploading ${uploading.name}`} value={uploading.sent} max={uploading.bytes} size="sm" />
                  ) : (
                    <Progress label={`Adding ${uploading.name}`} indeterminate size="sm" />
                  )
                ) : dragging ? (
                  <FileDrop accept={`${PICTURE_TYPES}${videos ? ",video/mp4,.mp4" : ""},application/pdf,.pdf`} label={videos ? "Drop a picture, a video or a PDF" : "Drop a picture or a PDF"} chooseLabel="Choose a file" onFiles={(files) => void dropFiles(files)} />
                ) : null}
              </div>
            ) : null}
            {video && videos ? (
              <VideoCard
                video={video}
                file={videoFile}
                onChange={(change) => setVideo((v) => (v ? change(v) : v))}
                onRemove={() => {
                  setVideo(null);
                  setVideoFile(null);
                }}
                onUploadCover={() => setPickingCover(true)}
              />
            ) : null}
            {pdf ? (
              <DocumentCard
                document={pdf}
                title={options.linkedin?.document_title ?? ""}
                linkedin={chosen.some((a) => a.network === "linkedin")}
                onTitle={(t) => setOptions((o) => ({ ...o, linkedin: { ...o.linkedin, document_title: t } }))}
                onRemove={() => setPdf(null)}
              />
            ) : null}
            {linkOpen ? (
              <div className="growth-cmp-card-link">
                <Input type="url" inputMode="url" aria-label="Link" size="sm" value={link} onValueChange={setLink} placeholder="https://" spellCheck={false} leading={<Icon name="link" size={14} />} />
                {post.id && shortening ? <ShortenLink postId={post.id} version={post.version} short={post.link && post.link.url === link.trim() ? shortening.short : null} canShorten={!!post.link && post.link.url === link.trim() && !post.link.short} saved={!unsaved} shorten={shortening.shorten} unshorten={shortening.unshorten} /> : null}
                {post.link && post.link.url === link.trim() ? (
                  post.link.fetch === "failed" ? (
                    <p className="growth-muted">The page could not be read, so there is no card. The link still goes in the post.</p>
                  ) : (
                    <>
                      {cur?.rendition.card ? <LinkPreview title={cur.rendition.card.title || cur.rendition.card.url} description={cur.rendition.card.description || undefined} image={cardSrc(cur.rendition.card.image)} host={hostOf(cur.rendition.card.url)} /> : null}
                      <span>
                        <Button type="button" size="xs" variant="ghost" aria-expanded={cardOpen} onClick={() => setCardOpen((o) => !o)}>
                          {cardOpen ? "Done with the card" : "Change the card"}
                        </Button>
                      </span>
                      {cardOpen ? (
                        <div className="growth-cmp-card-edit">
                          <Field label="Card title">
                            <Input value={card.title} onValueChange={(v) => setCard((c) => ({ ...c, title: v }))} maxLength={300} />
                          </Field>
                          <Field label="Card description">
                            <Textarea value={card.description} onValueChange={(v) => setCard((c) => ({ ...c, description: v }))} rows={2} maxLength={1000} />
                          </Field>
                          {card.image ? (
                            <span>
                              <Button type="button" size="sm" variant="ghost" onClick={() => setCard((c) => ({ ...c, image: null }))}>
                                <Icon name="x" /> Remove the card&apos;s picture
                              </Button>
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </>
                  )
                ) : null}
              </div>
            ) : null}
            <div className="growth-cmp-tools">
              {/* The way to add another kind is not drawn while one is in. */}
              {!video && !pdf && media.length < maxPictures ? (
                <Button type="button" size="sm" variant="ghost" aria-label={media.length ? `Add a picture (${media.length} of ${maxPictures})` : "Add a picture"} title="Add a picture" onClick={() => {
                    setPickingPart(null);
                    setPicking(true);
                  }}>
                  <Icon name="image" /> <span className="growth-cmp-tool-label">Picture</span>
                </Button>
              ) : null}
              {!media.length && !video ? (
                <>
                  <Button type="button" size="sm" variant="ghost" aria-label={pdf ? "Another PDF" : "Add a PDF"} title={pdf ? "Another PDF" : "Add a PDF for LinkedIn"} onClick={() => pdfInput.current?.click()}>
                    <Icon name="file-text" /> <span className="growth-cmp-tool-label">PDF</span>
                  </Button>
                  <input
                    ref={pdfInput}
                    type="file"
                    accept="application/pdf,.pdf"
                    hidden
                    onChange={(e) => {
                      const f = e.currentTarget.files?.[0];
                      e.currentTarget.value = "";
                      if (f) void addDocument(f);
                    }}
                  />
                </>
              ) : null}
              {videos && !media.length && !pdf ? (
                <Button type="button" size="sm" variant="ghost" aria-label={video ? "Another video" : "Add a video"} title={video ? "Another video" : "Add a video"} onClick={() => setPickingVideo(true)}>
                  <Icon name="video" /> <span className="growth-cmp-tool-label">Video</span>
                </Button>
              ) : null}
              <Button type="button" size="sm" variant="ghost" aria-label={link.trim() ? "Link" : "Add a link"} title={link.trim() ? "Link" : "Add a link"} aria-pressed={linkOpen} onClick={() => setLinkOpen((o) => !o)}>
                <Icon name="link" /> <span className="growth-cmp-tool-label">Link</span>
              </Button>
              {post.id && shortening ? <ShortenWords postId={post.id} version={post.version} saved={!unsaved} count={shortening.longCount} run={shortening.shortenWords} /> : null}
              {tagging && post.id && [text, link, ...Object.values(versions)].some((t) => hasTaggableLink(t, tagging.hosts)) ? (
                <Button type="button" size="sm" variant="ghost" onClick={() => addTags(post.id!, tagging)}>
                  <Icon name="tag" /> Add tags
                </Button>
              ) : null}
              {studio ? (
                <Button type="button" size="sm" variant="ghost" aria-expanded={studioOpen} aria-controls="growth-cmp-press" onClick={() => setStudioOpen((o) => !o)}>
                  <Icon name="sparkles" /> <span className="growth-cmp-tool-label">Draft with the studio</span>
                </Button>
              ) : null}
              <span className="growth-cmp-tools-end">
                {cur && length && (over || near) ? (
                  <span className="growth-cmp-count" data-tone={over ? "over" : "near"} title={NETWORKS[cur.account.network].limits.text.count === "graphemes" ? "Counted as Bluesky counts" : NETWORKS[cur.account.network].limits.text.count === "mastodon" ? "An address counts as 23" : NETWORKS[cur.account.network].limits.text.count === "x" ? "Counted as X counts: an address is 23, an emoji or a Chinese, Japanese or Korean character 2" : undefined}>
                    {over ? `${(length.used - length.max).toLocaleString("en-GB")} over` : `${(length.max - length.used).toLocaleString("en-GB")} left`}
                  </span>
                ) : null}
                {over && cur && fit && !proposal && !(fitNow && "text" in fitNow) ? (
                  <Button type="button" size="sm" variant="ghost" onClick={() => void askFit(cur.account, "fit")} loading={!!fitNow && "busy" in fitNow} leading={<Icon name="sparkles" size={14} />}>
                    {fitNow && "busy" in fitNow ? "Shortening…" : "Shorten it"}
                  </Button>
                ) : null}
              </span>
            </div>
          </Card>
          {/\B@\w/.test(words) ? <p className="growth-cmp-line">@names go as plain text: they do not notify anyone.</p> : null}
          {cur && hand(cur.account) ? (
            <p className="growth-cmp-line" title={gap(cur.account) ?? (cur.account.route === "manual" ? BY_HAND.why.manual : BY_HAND.why.chosen)}>
              <Icon name="user" size={14} /> {BY_HAND.yourself(cur.account.networkLabel, dueWords, partsOf(cur.account), whose === "me" ? "mine" : "company")}
            </p>
          ) : null}
          {cur && (cur.findings.filter(said).length || (aiAdvice && cur.account.network === "mastodon")) ? (
            <ul className="growth-composer-findings" aria-label={`What ${cur.account.networkLabel} says`}>
              {cur.findings.filter(said).map((f) => (
                <li key={f.code + f.words} data-severity={f.severity}>
                  <Icon name={f.severity === "stop" ? "alert" : "info"} /> {f.words}
                </li>
              ))}
              {aiAdvice && cur.account.network === "mastodon" ? (
                <li data-severity="advice">
                  <Icon name="info" /> {aiAdvice}
                </li>
              ) : null}
            </ul>
          ) : null}
          {cur && fitNow && !proposal ? (
            "error" in fitNow ? (
              <Alert tone="warning" size="sm">
                {fitNow.error}
              </Alert>
            ) : !("text" in fitNow) ? (
              <span className="growth-muted">Asking the studio…</span>
            ) : (
              <Proposal
                label="From the studio"
                meta={`${fitNow.count.toLocaleString("en-GB")} / ${fitNow.limit.toLocaleString("en-GB")}`}
                diff={{ before: fitNow.before, after: fitNow.text }}
                onUse={() => {
                  const network = cur.account.network;
                  const prior = versions[network];
                  setVersions((all) => ({ ...all, [network]: fitNow.text }));
                  dropFit(network);
                  toast(`${cur.account.networkLabel} has its own version now. Save to keep it.`, {
                    tone: "success",
                    action: { label: "Undo", onClick: () => setVersions((all) => (prior === undefined ? Object.fromEntries(Object.entries(all).filter(([k]) => k !== network)) : { ...all, [network]: prior })) },
                  });
                }}
                onKeep={() => dropFit(cur.account.network)}
              />
            )
          ) : null}
          {cur && video && VIDEO_CHOICE_NETWORKS.includes(cur.account.network) && cur.rendition.video ? <VideoOptions network={cur.account.network} label={cur.account.networkLabel} rendered={cur.rendition.video} options={options} onChange={setOptions} /> : null}
          {cur && (cur.account.network === "bluesky" || cur.account.network === "mastodon") && !hand(cur.account) && !cur.account.practice ? <MentionFind key={cur.account.id} accountId={cur.account.id} label={cur.account.networkLabel} onPick={insertName} /> : null}
          {cur && cur.account.network === "x" ? <XReplyWho label={cur.account.networkLabel} options={options} onChange={setOptions} /> : null}
          {cur && cur.account.network === "tiktok" && !hand(cur.account) ? <TikTokWho label={cur.account.networkLabel} options={options} onChange={setOptions} /> : null}
          {/* A person switches any line to by hand, and back only where its route can post there today. */}
          {cur && cur.account.route !== "manual" && !gap(cur.account) ? (
            <span className="growth-cmp-hand">
              <Button type="button" size="sm" variant="ghost" aria-pressed={byHand.includes(cur.account.id)} onClick={() => setByHand((list) => (list.includes(cur.account.id) ? list.filter((x) => x !== cur.account.id) : [...list, cur.account.id]))}>
                <Icon name="user" /> {byHand.includes(cur.account.id) ? "Have it posted for me" : "I'll post it myself"}
              </Button>
            </span>
          ) : null}
          {parts.map((part, i) => {
            const n = i + 2;
            const all = parts.length + 1;
            // Counted as the shown network counts this part, where that network gets it as a thread (`measure`).
            const used = cur?.rendition.parts ? (cur.lengths[i + 1] ?? null) : null;
            const max = cur?.length.max ?? null;
            const partOver = used !== null && max !== null && used > max;
            return (
              <div key={part.key} className="growth-cmp-reply" aria-label={`Part ${n} of ${all}`}>
                <Face name={faceName} kind={faceKind} logo={logoOf({ whose: whose === "company" ? "company" : "mine" })} size="row" />
                <div className="growth-cmp-reply-body">
                  <span className="growth-cmp-account-group-name">
                    Part {n} of {all}
                  </span>
                  <Textarea aria-label={`Part ${n} of ${all}`} placeholder="What this part says" value={part.text} onValueChange={(v) => setPart(i, { text: v })} rows={1} autoGrow maxRows={12} size="sm" />
                  {part.media.length ? <PostPictures pictures={part.media} srcOf={srcOf} onChange={(next) => setPart(i, { media: next })} /> : null}
                  <div className="growth-cmp-tools">
                    {part.media.length < maxPictures ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={`Add a picture to part ${n}`}
                        title="Add a picture"
                        onClick={() => {
                          setPickingPart(i);
                          setPicking(true);
                        }}
                      >
                        <Icon name="image" /> <span className="growth-cmp-tool-label">Picture</span>
                      </Button>
                    ) : null}
                    <Button type="button" size="sm" variant="ghost" aria-label={`Move part ${n} up`} title="Move up" disabled={i === 0} onClick={() => movePart(i, i - 1)}>
                      <Icon name="arrow-up" />
                    </Button>
                    <Button type="button" size="sm" variant="ghost" aria-label={`Move part ${n} down`} title="Move down" disabled={i === parts.length - 1} onClick={() => movePart(i, i + 1)}>
                      <Icon name="arrow-down" />
                    </Button>
                    <Button type="button" size="sm" variant="ghost" aria-label={`Remove part ${n}`} title="Remove this part" onClick={() => setParts((list) => list.filter((_, x) => x !== i))}>
                      <Icon name="trash" />
                    </Button>
                    <span className="growth-cmp-tools-end">
                      {used !== null && max !== null ? (
                        <span className="growth-cmp-count" data-tone={partOver ? "over" : used >= max * 0.9 ? "near" : undefined} title={`Counted as ${cur!.account.networkLabel} counts`}>
                          {partOver ? `${(used - max).toLocaleString("en-GB")} over` : `${used.toLocaleString("en-GB")} / ${max.toLocaleString("en-GB")}`}
                        </span>
                      ) : null}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
          <span className="growth-cmp-hand">
            {parts.length + 1 < POST_PARTS ? (
              <Button type="button" size="sm" variant="ghost" onClick={() => setParts((list) => [...list, { key: partKey.current++, text: "", media: [] }])}>
                <Icon name="plus" /> {parts.length ? "Add a part" : "Add a part: make it a thread"}
              </Button>
            ) : null}
            {parts.length && rendered.length ? (
              <Button type="button" size="sm" variant="ghost" aria-pressed={threadPreview} onClick={() => setThreadPreview((o) => !o)}>
                <Icon name="eye" /> {threadPreview ? "Hide the preview" : "Preview the whole thread"}
              </Button>
            ) : null}
          </span>
          {parts.length && threadPreview && rendered.length ? (
            <PreviewTabs
              previews={rendered.map((r) => ({ accountId: r.account.id, network: r.account.network, networkLabel: r.account.networkLabel, handle: r.account.handle, displayName: r.account.displayName, practice: r.account.practice, whose: r.account.whose, rendition: r.rendition, went: false }))}
              pictures={Object.fromEntries(allMedia.map((m) => [m.imageId, srcOf(m.imageId)]))}
              logos={faces}
            />
          ) : null}
          <div className="growth-cmp-reply">
            <Face name={faceName} kind={faceKind} logo={logoOf({ whose: whose === "company" ? "company" : "mine" })} size="row" />
            <div className="growth-cmp-reply-body">
              <Textarea
                aria-label={ownComment && cur ? `First comment on ${cur.account.networkLabel}` : "First comment"}
                placeholder={ownComment && cur ? `No first comment on ${cur.account.networkLabel}` : "Add a first comment"}
                value={commentWords}
                onValueChange={setCommentWords}
                onSelect={track(commentBox)}
                onFocus={track(commentBox)}
                rows={1}
                autoGrow
                maxRows={10}
                size="sm"
              />
              {commentNear && commentLength ? (
                <span className="growth-cmp-count" data-tone={commentLength.used > commentLength.max ? "over" : "near"}>
                  {commentLength.used > commentLength.max ? `${(commentLength.used - commentLength.max).toLocaleString("en-GB")} over` : `${(commentLength.max - commentLength.used).toLocaleString("en-GB")} left`}
                </span>
              ) : null}
              {many && cur && (comment.trim() || ownComment) ? (
                <Switch
                  size="sm"
                  label={`Own first comment for ${cur.account.networkLabel}`}
                  checked={ownComment}
                  onChange={(e) => {
                    const on = e.currentTarget.checked;
                    const network = cur.account.network;
                    setCommentVersions((all) => (on ? { ...all, [network]: comment } : Object.fromEntries(Object.entries(all).filter(([k]) => k !== network))));
                  }}
                />
              ) : null}
            </div>
          </div>
          {studio && studioOpen ? (
            <StudioPress
              id="growth-cmp-press"
              value={brief}
              onValue={(v) => {
                setBrief(v);
                renew();
              }}
              placeholder={text.trim() ? "Your words above are read too" : "A teaser for the series, friendly and short"}
              picked={picked}
              onAdd={() => setPicking2(true)}
              onRemove={(id) => {
                setPicked((list) => list.filter((x) => x.id !== id));
                renew();
              }}
              onPress={() => void press()}
              busy={pressing}
              error={pressError}
            >
              {proposal ? (
                <div className="growth-press-proposal">
                  <div className="growth-press-proposal-top">
                    <h3 className="growth-press-proposal-name">{proposal.name}</h3>
                    <div className="growth-press-actions">
                      <Button type="button" size="sm" variant="primary" {...heldPress("use", useProposal)}>
                        Use it
                      </Button>
                      <Button type="button" size="sm" variant="ghost" loadingLabel="Drafting…" {...heldPress("again", () => void press(proposal.id))}>
                        Draft again
                      </Button>
                      <Button type="button" size="sm" variant="ghost" {...heldPress("discard", () => void discardProposal())}>
                        Discard
                      </Button>
                    </div>
                  </div>
                  <p className="growth-press-line">Nothing in the post changes until you use it.</p>
                  {proposedRendered.length ? (
                    <PreviewTabs
                      previews={proposedRendered.map((r) => ({ accountId: r.account.id, network: r.account.network, networkLabel: r.account.networkLabel, handle: r.account.handle, displayName: r.account.displayName, practice: r.account.practice, whose: r.account.whose, rendition: r.rendition, went: false }))}
                      pictures={Object.fromEntries(media.map((m) => [m.imageId, srcOf(m.imageId)]))}
                      logos={faces}
                    />
                  ) : null}
                  {proposal.notes.map((n) => (
                    <Alert key={n} tone="info" size="sm">
                      {n}
                    </Alert>
                  ))}
                  {proposal.sources.length || proposal.read ? (
                    <div className="growth-stack-tight">
                      <span className="growth-press-from-label">What it read</span>
                      <ul className="growth-press-read">
                        {proposal.sources.map((t) => (
                          <li key={t}>{t}</li>
                        ))}
                        {proposal.read ? <li>{proposal.read.replace(/^read /, "").replace(/^./, (c) => c.toUpperCase())}</li> : null}
                      </ul>
                    </div>
                  ) : null}
                  {proposal.pictureIdea ? (
                    <div className="growth-press-idea">
                      <span className="growth-press-idea-words">
                        <span className="growth-press-idea-label">Picture idea</span>
                        <span>{proposal.pictureIdea.description}</span>
                      </span>
                      {pictures ? (
                        <MakePicture
                          make={pictures.make}
                          label="Make it"
                          goes="post"
                          shapes={shapes}
                          seed={{ description: proposal.pictureIdea.description, shape: proposal.pictureIdea.shape as PictureShape }}
                          onMade={(image) => {
                            setImages((list) => [image, ...list]);
                            addPicture(image);
                          }}
                        />
                      ) : null}
                    </div>
                  ) : null}
                  <MachineLine by="Drafted by the studio for you">{[proposal.read, proposal.cost].filter(Boolean).join(", ") || null}</MachineLine>
                  <PracticeAiLine />
                </div>
              ) : undefined}
            </StudioPress>
          ) : null}
        </section>
        <section className="growth-cmp-when" aria-labelledby="growth-cmp-when">
          <div className="growth-cmp-when-head">
            <h2 className="growth-cmp-label" id="growth-cmp-when">
              When
            </h2>
            <div className="growth-cmp-when-words">
              {isSuggested ? <span className="growth-cmp-sugg">Suggested</span> : null}
              <b>{day ? `${dayLong(day)}, ${time}` : "Not planned yet"}</b>
            </div>
          </div>
          {suggestion && !isSuggested ? (
            <div className="growth-cmp-suggest">
              {suggestion.basis === "posting_time" ? (
                <span>
                  <b>
                    Next free posting time: {dayShort(suggestion.day)}, {suggestion.time}
                  </b>{" "}
                  ({chosenLabels}).
                </span>
              ) : (
                <span>
                  <b>
                    Suggested: {dayShort(suggestion.day)}, {suggestion.time}.
                  </b>{" "}
                  {suggestion.why}
                </span>
              )}
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  setWhen(`${suggestion.day}T${suggestion.time}`);
                  setWeek(null);
                }}
              >
                Use it
              </Button>
            </div>
          ) : null}
          <div className="growth-cmp-when-fields">
            <DatePicker label="Day" value={day} onValueChange={(d) => { setDay(d); setWeek(null); }} size="sm" />
            <TimeInput label="Time" value={time} onValueChange={setTime} step={5} size="sm" disabled={!day} />
            {day ? (
              <Button type="button" size="sm" variant="ghost" onClick={() => setWhen("")}>
                Clear
              </Button>
            ) : (
              <span className="growth-cmp-when-note growth-cmp-time-why">Choose a day, then its time.</span>
            )}
          </div>
          <div className="growth-cmp-week">
            <Button type="button" size="sm" variant="ghost" className="fx-btn-icon" aria-label="The week before" disabled={shownWeek <= firstWeek} onClick={() => setWeek(addDays(shownWeek, -7))}>
              <Icon name="chevron-left" />
            </Button>
            <div className="growth-cmp-week-days">
              {Array.from({ length: 7 }, (_, i) => addDays(shownWeek, i)).map((d) => {
                const its = planned.filter((p) => p.wall.slice(0, 10) === d).sort((a, b) => a.wall.localeCompare(b.wall));
                const ticks = freeTimes.filter((f) => f.slice(0, 10) === d && f !== when).map((f) => f.slice(11, 16));
                const on = d === day;
                const past = today !== null && d < today;
                return (
                  <button key={d} type="button" className="growth-cmp-wday" data-on={on || undefined} disabled={past} aria-pressed={on} aria-label={`${dayLong(d)}${its.length ? `, ${its.length} going out` : ", nothing going out"}${ticks.length ? `, free posting times ${listWords(ticks)}` : ""}`} onClick={() => setDay(d)}>
                    <span className="growth-cmp-wday-d">
                      <span>{DOW[new Date(`${d}T12:00:00`).getDay()]}</span>
                      <b>{Number(d.slice(8))}</b>
                    </span>
                    <span className="growth-cmp-wday-items">
                      {on ? (
                        <span className="growth-cmp-wday-it" data-mine="">
                          <ItemThumb kind="post" picture={media[0] ? srcOf(media[0].imageId) : null} icon="text" />
                          <span>{time}</span>
                        </span>
                      ) : null}
                      {its.slice(0, on ? 1 : 2).map((p) => (
                        <span key={p.key} className="growth-cmp-wday-it">
                          <ItemThumb kind={p.kind} picture={p.picture} subject={p.subject} icon={p.kind === "post" ? "text" : undefined} />
                          <span>{p.wall.slice(11, 16)}</span>
                        </span>
                      ))}
                      {ticks.slice(0, 2).map((t) => (
                        <span key={t} className="growth-cmp-wday-tick">
                          {t} <span className="growth-cmp-wday-free-word">free</span>
                        </span>
                      ))}
                      {!its.length && !on && !past && !ticks.length ? <span className="growth-cmp-wday-free">Free</span> : null}
                    </span>
                  </button>
                );
              })}
            </div>
            <Button type="button" size="sm" variant="ghost" className="fx-btn-icon" aria-label="The week after" disabled={shownWeek >= lastWeek} onClick={() => setWeek(addDays(shownWeek, 7))}>
              <Icon name="chevron-right" />
            </Button>
          </div>
          {zone ? <p className="growth-cmp-when-note">On your clock ({zone}). A draft&apos;s time only places it on the calendar: nothing goes until it is published or scheduled.</p> : null}
        </section>
        <div className="growth-cmp-details">
          <Field label="Series">
            <Input value={seriesName} onValueChange={setSeriesName} list="growth-series-names" maxLength={80} placeholder="None" />
          </Field>
          <datalist id="growth-series-names">
            {seriesOptions.map((s) => (
              <option key={s.name} value={s.name} />
            ))}
          </datalist>
          {seriesName.trim() ? (
            <Field label="Goes out on">
              <Select value={seriesDay} onChange={(e) => setSeriesDay(e.currentTarget.value)} search={false}>
                <option value="none">No set day</option>
                {SERIES_DAYS.map((d, i) => (
                  <option key={d} value={d}>
                    {DAY_NAMES[i]}s
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <Field label="Name">
            <Input value={name} onValueChange={setName} maxLength={120} />
          </Field>
        </div>
      </div>
      {stops.length || handNotes.length ? (
        <div className="growth-cmp-stops">
          <Alert tone={stops.length ? "warning" : "info"} title="Before it goes" size="sm">
            {stops.length ? (
              <ul className="growth-composer-stops">
                {stops.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            ) : null}
            {handNotes.length ? (
              <ul className="growth-composer-stops" aria-label="Posted by hand">
                {handNotes.map((n) => (
                  <li key={n}>
                    <Icon name="user" /> {n}
                  </li>
                ))}
              </ul>
            ) : null}
          </Alert>
        </div>
      ) : null}
      <EditorFoot
        summary={
          <>
            <Icon name="calendar" /> {summary}
          </>
        }
      >
        {post.id && remove ? (
          <Button
            variant="ghost"
            {...held("delete", async () => {
              if (!(await confirm({ title: "Delete this draft?", message: "It is gone for good. Nothing of it went out.", confirmLabel: "Delete" }))) return;
              start(async () => {
                const done = await answerOf(remove(post.id!));
                if (done.error) return void toast(done.error, { tone: "danger" });
                toast("Draft deleted.", { tone: "success" });
                router.push("/posts");
              });
            })}
            leading={<Icon name="trash" />}
          >
            <span className="growth-cmp-foot-label">Delete</span>
          </Button>
        ) : null}
        {post.id && duplicate ? (
          <Button
            variant="ghost"
            {...held("duplicate", () =>
              start(async () => {
                const done = await answerOf(duplicate(post.id!));
                if (done.error) return void toast(done.error, { tone: "danger" });
                toast("Duplicated. This is the copy.", { tone: "success" });
                if (done.id) router.push(`/posts/${done.id}`);
              })
            )}
            leading={<Icon name="copy" />}
          >
            <span className="growth-cmp-foot-label">Duplicate</span>
          </Button>
        ) : null}
        <Button variant={!post.id || unsaved ? "primary" : "secondary"} loadingLabel="Saving…" {...held("save", onSave)}>
          {post.id ? "Save" : "Save the draft"}
        </Button>
        {children ? dirty ? <span className="growth-muted growth-cmp-save-first">Save first: what goes is what is saved.</span> : children : null}
      </EditorFoot>
      {studio ? (
        <MaterialPicker
          open={picking2}
          onClose={() => setPicking2(false)}
          tabs={studio.tabs}
          picked={picked}
          limits={POST_LIMITS}
          pick={studio.pick}
          onAdd={(s) => {
            setPicked((list) => (list.some((x) => x.id === s.id) ? list : [...list, s]));
            renew();
          }}
        />
      ) : null}
      <Drawer open={picking} onClose={() => setPicking(false)} size="sm">
        <DrawerHeader title={pickingPart !== null ? `Add a picture to part ${pickingPart + 2}` : "Add a picture"} subtitle={pickingPart === null && media.length ? `${media.length} of ${maxPictures} in the post` : undefined} />
        <ImageLibrary
          className="growth-sheet-body growth-picture-drawer"
          images={images}
          inUse={pickingPart !== null ? (parts[pickingPart]?.media ?? []).map((m) => m.imageId) : media.map((m) => m.imageId)}
          target={pickingPart !== null ? `A picture goes at the end of part ${pickingPart + 2}'s pictures.` : "A picture goes at the end of the post's pictures."}
          onUploaded={(image) => setImages((list) => [image, ...list])}
          onPick={(image) => {
            addPicture(image, pickingPart);
            setPicking(false);
          }}
          actions={
            pictures ? (
              <MakePicture
                make={pictures.make}
                goes="post"
                shapes={shapes}
                onMade={(image) => {
                  setImages((list) => [image, ...list]);
                  addPicture(image, pickingPart);
                  setPicking(false);
                }}
              />
            ) : undefined
          }
        />
      </Drawer>
      {videos ? (
        <VideoPicker
          open={pickingVideo}
          onClose={() => setPickingVideo(false)}
          library={videos}
          onPick={(v, file) => {
            setVideo(v);
            setVideoFile(file ?? null);
            setPickingVideo(false);
          }}
        />
      ) : null}
      {videos && video ? (
        <Drawer open={pickingCover} onClose={() => setPickingCover(false)} size="sm">
          <DrawerHeader title="Upload a cover" subtitle="A picture shown before the video plays, where the network takes one." />
          <ImageLibrary
            className="growth-sheet-body growth-picture-drawer"
            images={images}
            target="The picture becomes the video's cover."
            onUploaded={(image) => setImages((list) => [image, ...list])}
            onPick={(image) => {
              setPickingCover(false);
              // Kept with the post's Save, as the frame is.
              setVideo((v) => (v ? { ...v, coverImageId: image.id, coverAtMs: null, cover: image.src } : v));
            }}
          />
        </Drawer>
      ) : null}
    </div>
  );
}
