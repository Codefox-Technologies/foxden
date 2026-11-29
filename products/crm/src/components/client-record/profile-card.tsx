import { Lock } from "lucide-react";
import { RecordCard } from "@/components/record/parts";
import { Badge, formatDate } from "@/components/ui";
import type { companyProfile } from "@/modules/client-record/documents";
import { ProfileActions } from "./profile-actions";
import { ProfileText } from "./profile-text";

/**
 * The company's Profile, its first card: one living document of
 * what the client's business is, its latest version drawn through the safe
 * renderer the Copilot uses (every word a text node, links only inside
 * Fennec), with which version it is and who wrote it. Its first window only,
 * the rest on request; and no card at all for a company with no profile, so
 * an instance that never uses one is not shown an empty card on every
 * company (the risk review). A first profile is any document
 * given the profile kind, on the Documents card.
 */
export function ProfileCard({
  companyId,
  profile,
}: {
  companyId: string;
  profile: NonNullable<Awaited<ReturnType<typeof companyProfile>>>;
}) {
  return (
    <RecordCard
      id="profile"
      title="Profile"
      head={<ProfileActions companyId={companyId} documentId={profile.documentId} versionId={profile.versionId} />}
    >
      <>
          <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-5 py-2.5 text-xs text-muted-foreground">
            <span>
              Version {profile.version}, {formatDate(profile.createdAt)}
              {profile.createdByName ? `, ${profile.createdByName}` : ""}
            </span>
            {profile.confidential ? (
              <Badge tone="serious">
                <Lock size={11} aria-hidden />
                Confidential
              </Badge>
            ) : null}
          </div>
          <div className="max-h-[560px] overflow-y-auto overscroll-contain px-5 py-4">
            {profile.text.trim() ? (
              <ProfileText versionId={profile.versionId} first={profile.text} totalChars={profile.totalChars} more={profile.more} />
            ) : (
              <p className="text-sm text-muted-foreground">This version has no text to show: download it to read it.</p>
            )}
          </div>
      </>
    </RecordCard>
  );
}
