import NextLink from "next/link";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Chip } from "@/packages/brand/react/controls";
import type { Voice } from "@/lib/studio/voice";
import { STUDIO_COPY } from "@/lib/studio/words";
import "./studio.css";

export interface VoiceSummary {
  version: number;
  tone: string;
  useWords: string[];
  avoidWords: string[];
  signOff: string;
  createdAt: Date;
  examples?: string[];
  hashtags?: string[];
}

export function voiceSummary(v: Voice | null): VoiceSummary | null {
  return v ? { version: v.version, tone: v.tone, useWords: v.useWords, avoidWords: v.avoidWords, signOff: v.signOff, createdAt: v.createdAt, examples: v.examples.map((e) => e.label || "Untitled"), hashtags: v.hashtags } : null;
}

export function VoiceCard({
  voice,
  edit,
  headingLevel = 2,
  foot = true,
  fromSite,
}: {
  voice: VoiceSummary | null;
  edit?: { href: string; label: string };
  headingLevel?: 2 | 3;
  /** Off where the page says its version and use already. */
  foot?: boolean;
  /** With no voice yet: where a manager reads it from their website (given only while AI can propose one). */
  fromSite?: { href: string; label: string };
}) {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  const editLink = edit ? (
    <Link asChild>
      <NextLink href={edit.href}>{edit.label}</NextLink>
    </Link>
  ) : null;
  return (
    <section className="growth-voice" aria-labelledby="growth-voice-title">
      <div className="growth-voice-head">
        <Heading className="growth-voice-title" id="growth-voice-title">
          Your brand voice
        </Heading>
        {editLink}
      </div>
      {voice ? (
        <>
          {voice.tone ? <p className="growth-voice-tone">{voice.tone}</p> : null}
          {voice.useWords.length ? (
            <div className="growth-voice-part">
              <span className="growth-voice-label">Words we use</span>
              <span className="growth-voice-words">
                {voice.useWords.map((w) => (
                  <Chip key={w} size="sm" tone="accent">
                    {w}
                  </Chip>
                ))}
              </span>
            </div>
          ) : null}
          {voice.avoidWords.length ? (
            <div className="growth-voice-part">
              <span className="growth-voice-label">Words we avoid</span>
              <span className="growth-voice-words">
                {voice.avoidWords.map((w) => (
                  <Chip key={w} size="sm" tone="quiet" className="growth-voice-avoid">
                    {w}
                  </Chip>
                ))}
              </span>
            </div>
          ) : null}
          {voice.hashtags?.length ? (
            <div className="growth-voice-part">
              <span className="growth-voice-label">Hashtags we use</span>
              <span className="growth-voice-words">
                {voice.hashtags.map((w) => (
                  <Chip key={w} size="sm" tone="neutral">
                    {w}
                  </Chip>
                ))}
              </span>
            </div>
          ) : null}
          {voice.signOff ? (
            <div className="growth-voice-part">
              <span className="growth-voice-label">Sign-off</span>
              <p className="growth-voice-sign">{voice.signOff}</p>
            </div>
          ) : null}
          {voice.examples?.length ? (
            <div className="growth-voice-part">
              <span className="growth-voice-label">Examples</span>
              <p className="growth-voice-sign">{voice.examples.join(", ")}</p>
            </div>
          ) : null}
          {foot ? (
            <p className="growth-voice-foot">
              Version {voice.version}, saved <LocalTime at={voice.createdAt} format="relative" />
            </p>
          ) : null}
        </>
      ) : (
        <>
          <p className="growth-voice-foot">{STUDIO_COPY.noVoice}</p>
          {fromSite ? (
            <Link asChild>
              <NextLink href={fromSite.href}>{fromSite.label}</NextLink>
            </Link>
          ) : null}
        </>
      )}
    </section>
  );
}
