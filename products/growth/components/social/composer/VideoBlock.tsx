"use client";

import { useEffect, useRef, useState } from "react";
import { answerOf, refused } from "@/components/shell/answers";
import { Button, Select } from "@/packages/brand/react/controls";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { FileDrop } from "@/packages/brand/react/FileDrop";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { ImageGrid } from "@/packages/brand/react/ImageGrid";
import { SearchInput, Textarea } from "@/packages/brand/react/inputs";
import { Alert, Progress } from "@/packages/brand/react/Notice";
import { Slider } from "@/packages/brand/react/Slider";
import { Switch } from "@/packages/brand/react/Choice";
import { Tag } from "@/packages/brand/react/Marks";
import { toast } from "@/packages/brand/react/Toaster";
import type { NetworkOptions } from "@/lib/db/schema/social";
import { lengthWords, sizeWords } from "@/lib/social/mp4";
import type { NetworkId, RenditionVideo } from "@/lib/social/networks/types";
import { TIKTOK_PRIVACY, WAY_LABELS, YOUTUBE_PRIVACY, type TikTokPrivacy, type YouTubePrivacy } from "@/lib/social/video-limits";
import type { ComposerVideo } from "@/app/(app)/posts/video-shape";

export interface VideoLibrary {
  list: (q: string) => Promise<{ videos?: ComposerVideo[]; open?: Array<{ name: string; bytes: number }>; error?: string }>;
}

/**
 * In the decimal units the networks state theirs in; the server checks it. The drop zone is given no
 * size, which it would say in binary units.
 */
export const VIDEO_MAX_BYTES = 1_000_000_000;

export type VideoUpload = { name: string; sent: number; bytes: number; phase: "uploading" | "checking" } | null;

const MB = (n: number) => Math.round(n / 1e6);

/** `at` is in seconds; the picture is a JPEG, drawn from a video element already showing the file. */
async function frameOf(video: HTMLVideoElement, at: number): Promise<Blob | null> {
  if (Math.abs(video.currentTime - at) > 0.01) {
    await new Promise<void>((done) => {
      const on = () => {
        video.removeEventListener("seeked", on);
        done();
      };
      video.addEventListener("seeked", on);
      video.currentTime = at;
    });
  }
  if (!video.videoWidth || !video.videoHeight) return null;
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.9));
}

/** Its id and address, or why not. */
async function storePicture(blob: Blob, name: string): Promise<{ id: string; src: string } | { error: string }> {
  const form = new FormData();
  form.set("file", new File([blob], name, { type: blob.type || "image/jpeg" }));
  const res = await fetch("/api/images", { method: "POST", body: form });
  const body = (await res.json().catch(() => ({}))) as { id?: string; src?: string; error?: string };
  return res.ok && body.id && body.src ? { id: body.id, src: body.src } : { error: body.error ?? "The cover could not be kept. Try again." };
}

/**
 * Parts already there (the same file chosen again within the day) are not sent again, each part is tried
 * three times before the upload stops, and the last part's answer is the video read for what it is.
 */
export async function sendFile(file: File, on: (u: VideoUpload) => void, stopped: () => boolean): Promise<{ video: ComposerVideo } | { error: string } | { stopped: true }> {
  const opened = await fetch("/api/social/videos/uploads", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: file.name, bytes: file.size, mime: file.type }) });
  const o = (await opened.json().catch(() => ({}))) as { id?: string; parts?: number; partBytes?: number; received?: number[]; error?: string };
  if (!opened.ok || !o.id || !o.parts || !o.partBytes) return { error: o.error ?? "The upload could not start. Try again." };
  const have = new Set(o.received ?? []);
  let sent = [...have].reduce((n, i) => n + Math.min(o.partBytes!, file.size - i * o.partBytes!), 0);
  on({ name: file.name, sent, bytes: file.size, phase: "uploading" });
  for (let n = 0; n < o.parts; n++) {
    if (have.has(n)) continue;
    if (stopped()) {
      await fetch(`/api/social/videos/uploads/${o.id}`, { method: "DELETE" }).catch(() => {});
      return { stopped: true };
    }
    const part = file.slice(n * o.partBytes, (n + 1) * o.partBytes);
    let done = false;
    let last = "";
    for (let tries = 0; tries < 3 && !done; tries++) {
      const res = await fetch(`/api/social/videos/uploads/${o.id}/parts/${n}`, { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: part }).catch(() => null);
      if (res?.ok) done = true;
      else last = ((await res?.json().catch(() => ({}))) as { error?: string } | undefined)?.error ?? "";
    }
    if (!done) return { error: last || "The connection dropped. Choose the same file again to carry on from where it stopped." };
    sent += part.size;
    on({ name: file.name, sent, bytes: file.size, phase: "uploading" });
  }
  on({ name: file.name, sent: file.size, bytes: file.size, phase: "checking" });
  const fin = await fetch(`/api/social/videos/uploads/${o.id}`, { method: "POST" });
  const v = (await fin.json().catch(() => ({}))) as { error?: string; id?: string; name?: string; bytes?: number; durationMs?: number; width?: number; height?: number; alt?: string; coverImageId?: string | null; coverAtMs?: number | null; cover?: string | null; facts?: string; videoCodec?: string | null; faststart?: boolean | null; frameRate?: number | null };
  if (!fin.ok || !v.id) return { error: v.error ?? "The video could not be read. Try again." };
  return { video: { id: v.id, name: v.name ?? file.name, bytes: v.bytes ?? file.size, durationMs: v.durationMs ?? 0, width: v.width ?? 0, height: v.height ?? 0, alt: v.alt ?? "", coverImageId: v.coverImageId ?? null, coverAtMs: v.coverAtMs ?? null, cover: v.cover ?? null, facts: v.facts ?? "", codec: v.videoCodec ?? null, faststart: v.faststart ?? null, frameRate: v.frameRate ?? null } };
}

/** A fresh upload gets its first second's frame as its cover. */
export function VideoPicker({ open, onClose, onPick, library }: { open: boolean; onClose: () => void; onPick: (v: ComposerVideo, file?: File) => void; library: VideoLibrary }) {
  const [q, setQ] = useState("");
  const [videos, setVideos] = useState<ComposerVideo[] | null>(null);
  const [unfinished, setUnfinished] = useState<Array<{ name: string; bytes: number }>>([]);
  const [upload, setUpload] = useState<VideoUpload>(null);
  const [error, setError] = useState<string | null>(null);
  const stop = useRef(false);
  const lib = useRef(library);
  lib.current = library;
  useEffect(() => {
    if (!open) return;
    let live = true;
    const t = setTimeout(() => {
      void answerOf(lib.current.list(q)).then((a) => {
        if (!live) return;
        if (a.error) setError(a.error);
        setVideos(a.videos ?? []);
        setUnfinished(a.open ?? []);
      });
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [open, q]);

  const take = async (file: File) => {
    setError(null);
    stop.current = false;
    const out = await answerOf(sendFile(file, setUpload, () => stop.current));
    setUpload(null);
    if ("stopped" in out) return;
    if ("error" in out) {
      setError(refused(out));
      return;
    }
    onPick(out.video, file);
  };

  return (
    <Drawer open={open} onClose={onClose} size="sm">
      <DrawerHeader title="Add a video" subtitle="One video a post, in place of pictures." />
      <div className="growth-stack">
        {upload ? (
          <div className="growth-stack-tight">
            {upload.phase === "uploading" ? (
              <Progress label={`Uploading ${upload.name}, ${MB(upload.sent)} of ${MB(upload.bytes)} MB`} value={upload.sent} max={upload.bytes} />
            ) : (
              <Progress label="Checking the video" indeterminate />
            )}
            {upload.phase === "uploading" ? (
              <span>
                <Button type="button" size="sm" variant="ghost" onClick={() => (stop.current = true)}>
                  Stop
                </Button>
              </span>
            ) : null}
          </div>
        ) : (
          <FileDrop accept="video/mp4,.mp4" label={`Drop an MP4 here, or choose one (up to ${sizeWords(VIDEO_MAX_BYTES)})`} chooseLabel="Choose a video" onFiles={(files) => files[0] && void take(files[0])} />
        )}
        {unfinished.length && !upload ? (
          <Alert tone="info" size="sm" title="Carry on uploading">
            {unfinished.map((u) => `${u.name} (${sizeWords(u.bytes)})`).join(", ")} did not finish: choose the same file again to carry on from where it stopped.
          </Alert>
        ) : null}
        {error ? (
          <Alert tone="warning" size="sm">
            {error}
          </Alert>
        ) : null}
        <SearchInput aria-label="Find a video" placeholder="Find a video by name" value={q} onValueChange={setQ} />
        {videos === null ? (
          <Progress label="Reading the library" indeterminate size="sm" />
        ) : videos.length ? (
          <ImageGrid
            label="Your videos"
            images={videos.map((v) => ({ id: v.id, src: v.cover ?? BLANK, label: v.name, detail: `${lengthWords(v.durationMs)}, ${sizeWords(v.bytes)}` }))}
            onPick={(img) => {
              const v = videos.find((x) => x.id === img.id);
              if (v) onPick(v);
            }}
          />
        ) : (
          <p className="growth-muted">{q ? "No video has that in its name." : "No videos yet: upload one above."}</p>
        )}
      </div>
    </Drawer>
  );
}

/** One plain pixel, for a video with no cover yet. */
const BLANK = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/**
 * The cover and alt text are the library video's own: they change every post that carries it, so they go
 * with a Save, never on their own. It never plays by itself.
 */
export function VideoCard({ video, file, onChange, onRemove, onUploadCover }: {
  video: ComposerVideo;
  /** The file just uploaded, played from this device while its first cover is made. */
  file?: File | null;
  /** From what the video is when the change lands: a frame is kept after a wait. */
  onChange: (change: (v: ComposerVideo) => ComposerVideo) => void;
  onRemove: () => void;
  onUploadCover: () => void;
}) {
  const el = useRef<HTMLVideoElement>(null);
  const [src, setSrc] = useState<string>(`/api/social/videos/${video.id}/file`);
  const [at, setAt] = useState((video.coverAtMs ?? 1000) / 1000);
  const [busy, setBusy] = useState(false);
  const seconds = Math.max(0.1, video.durationMs / 1000);
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const keepFrame = async (time: number, quiet = false) => {
    const v = el.current;
    if (!v) return;
    setBusy(true);
    try {
      const blob = await frameOf(v, time);
      if (!blob) {
        if (!quiet) toast("This browser cannot draw a frame of this video: upload a cover instead.", { tone: "danger" });
        return;
      }
      const kept = await answerOf(storePicture(blob, `${video.name || "video"}-cover.jpg`));
      if ("error" in kept) {
        if (!quiet) toast(kept.error, { tone: "danger" });
        return;
      }
      onChange((v) => ({ ...v, coverImageId: kept.id, coverAtMs: Math.round(time * 1000), cover: kept.src }));
      if (!quiet) toast(`The cover is the frame at ${lengthWords(time * 1000)}. Save to keep it.`, { tone: "success" });
    } finally {
      setBusy(false);
    }
  };

  // Its frame at one second (or its middle, for a shorter video), once.
  const firstCover = useRef(false);
  const onReady = () => {
    if (firstCover.current || video.coverImageId) return;
    firstCover.current = true;
    void keepFrame(Math.min(1, seconds / 2), true);
  };

  return (
    <div className="growth-cmp-block growth-cmp-video">
      <div className="growth-cmp-video-frame" data-shape={video.width < video.height ? "upright" : "wide"}>
        <video ref={el} src={src} poster={video.cover ?? undefined} muted playsInline preload="auto" onLoadedData={onReady} aria-label={`The video, ${video.name}`} />
      </div>
      <div className="growth-cmp-video-side">
        <span className="growth-stack-tight">
          <b>{video.name}</b>
          <span className="growth-muted">{video.facts}</span>
        </span>
        <Slider
          label="Cover"
          min={0}
          max={seconds}
          step={0.1}
          value={at}
          format={(s) => lengthWords(s * 1000)}
          onValueChange={(s) => {
            setAt(s);
            if (el.current) el.current.currentTime = s;
          }}
        />
        <span className="growth-actions">
          <Button type="button" size="sm" variant="secondary" loading={busy} onClick={() => void keepFrame(at)}>
            {busy ? "Keeping the frame…" : "Use this frame"}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onUploadCover}>
            <Icon name="upload" /> Upload a cover
          </Button>
        </span>
        <span className="growth-muted">{video.cover ? (video.coverAtMs !== null ? `Cover: the frame at ${lengthWords(video.coverAtMs)}.` : "Cover: a picture you chose.") : "No cover yet: each network chooses its own frame."}</span>
        <Field label="Alt text" hint="What the video shows, for people who cannot see it. X, Threads, Bluesky, Mastodon, Pinterest and Discord take it; the others do not.">
          <Textarea value={video.alt} onValueChange={(alt) => onChange((v) => ({ ...v, alt }))} rows={2} autoGrow maxRows={6} maxLength={1000} />
        </Field>
        <span>
          <Button type="button" size="sm" variant="ghost" onClick={onRemove}>
            <Icon name="trash" /> Remove the video
          </Button>
        </span>
      </div>
    </div>
  );
}

export const VIDEO_CHOICE_NETWORKS: readonly NetworkId[] = ["instagram", "facebook", "youtube"];

/** Who sees it on TikTok is `TikTokWho`, video or not. */
export function VideoOptions({ network, label, rendered, options, onChange }: { network: NetworkId; label: string; rendered: RenditionVideo | null | undefined; options: NetworkOptions; onChange: (next: NetworkOptions) => void }) {
  if (network === "instagram") {
    const as = rendered?.way === "story" ? "story" : "reel";
    return (
      <div className="growth-stack-tight growth-cmp-video-ways">
        <Segmented label={`How it goes on ${label}`} size="sm" value={as} onValueChange={(v) => onChange({ ...options, instagram: { ...options.instagram, as: v as "reel" | "story" } })} options={(["reel", "story"] as const).map((w) => ({ value: w, label: WAY_LABELS[w] }))} />
        {as === "reel" ? <Switch label="Also show it in the feed" checked={options.instagram?.in_feed !== false} onCheckedChange={(on) => onChange({ ...options, instagram: { ...options.instagram, in_feed: on } })} /> : null}
      </div>
    );
  }
  if (network === "facebook") {
    const as = rendered?.way ?? "post";
    return (
      <div className="growth-stack-tight growth-cmp-video-ways">
        <Segmented label={`How it goes on ${label}`} size="sm" value={as} onValueChange={(v) => onChange({ ...options, facebook: { as: v as "post" | "reel" | "story" } })} options={(["post", "reel", "story"] as const).map((w) => ({ value: w, label: WAY_LABELS[w] }))} />
      </div>
    );
  }
  if (network === "youtube") {
    const privacy = (options.youtube?.privacy ?? "public") as YouTubePrivacy;
    const words: Record<YouTubePrivacy, string> = { public: "Public", unlisted: "Unlisted", private: "Private" };
    return (
      <div className="growth-stack-tight growth-cmp-video-ways">
        <Segmented label={`Who can see it on ${label}`} size="sm" value={privacy} onValueChange={(v) => onChange({ ...options, youtube: { privacy: v as YouTubePrivacy } })} options={YOUTUBE_PRIVACY.map((p) => ({ value: p, label: words[p] }))} />
      </div>
    );
  }
  return null;
}

/**
 * Nothing is chosen until the person chooses, as TikTok's Content Sharing Guidelines ask ("no default
 * value"); the post is stopped for TikTok until then. Not drawn for a line posted by hand: the person
 * chooses in TikTok.
 */
export function TikTokWho({ label, options, onChange }: { label: string; options: NetworkOptions; onChange: (next: NetworkOptions) => void }) {
  const words: Record<TikTokPrivacy, string> = { everyone: "Everyone", friends: "Friends", followers: "Followers", only_me: "Only me" };
  const chosen = options.tiktok?.privacy ?? "";
  return (
    <Field label={`Who can see it on ${label}`} hint={chosen ? undefined : "Nothing is chosen for you: TikTok asks that you choose."}>
      <Select value={chosen} search={false} onChange={(e) => onChange({ ...options, tiktok: e.currentTarget.value ? { privacy: e.currentTarget.value as TikTokPrivacy } : {} })}>
        <option value="" disabled>
          Choose who can see it
        </option>
        {(Object.keys(TIKTOK_PRIVACY) as TikTokPrivacy[]).map((p) => (
          <option key={p} value={p}>
            {words[p]}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** Played signed in, never a public address. */
export const videoFileSrc = (videoId: string) => `/api/social/videos/${videoId}/file`;

/** Whoever releases a post sees what goes: Growth's own file, with its cover as the rendition names it. */
export function VideoPreview({ video, cover, wayLabel, src }: { video: RenditionVideo; cover: string | null; wayLabel: string | null; /** Where its bytes are read, on a page with no sign-in. */ src?: string }) {
  return (
    <figure className="growth-post-preview-video" data-shape={video.width < video.height ? "upright" : "wide"} data-way={video.way}>
      {/* With no cover, the first frame is read (the file's head only) so the frame is not blank. */}
      <video src={src ?? videoFileSrc(video.videoId)} poster={cover ?? undefined} controls playsInline preload={cover ? "none" : "metadata"} aria-label={video.alt ? `The video: ${video.alt}` : "The video"} />
      <figcaption className="growth-post-preview-video-tags">
        <Tag size="sm" icon={<Icon name="video" size={12} />}>
          {wayLabel ? `${wayLabel}, ${lengthWords(video.durationMs)}` : lengthWords(video.durationMs)}
        </Tag>
      </figcaption>
    </figure>
  );
}
