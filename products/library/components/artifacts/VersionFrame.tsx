"use client";

import { ArtifactFrame } from "./ArtifactFrame";
import { artifactFrameAction, reportFrameAction } from "./actions";

/** One saved version of an artifact, framed for the member reading it. */
export function VersionFrame({ pageId, version, title, guard, reader }: { pageId: string; version: number; title: string; guard: string; reader: Record<string, string> }) {
  return <ArtifactFrame title={title} guard={guard} mint={() => artifactFrameAction(pageId, version)} report={reportFrameAction} reader={reader} drawKey={version} />;
}
