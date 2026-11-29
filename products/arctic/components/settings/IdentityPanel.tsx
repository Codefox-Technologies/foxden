"use client";
import { BrandingPanel } from "./BrandingPanel";
import { NotetakerIdentityPanel } from "./NotetakerIdentity";

/**
 * Everything about how this install presents itself, in one page: the
 * workspace's own name and logo, then the notetaker's name and face. The
 * accounts it signs in with live on /connect.
 *
 * `lib/org-brand.ts` argues these are two audiences — what an outsider sees in
 * a call, versus what the org's own people see in the app — and it is right
 * about that. It was wrong about the conclusion. "Change our logo" and "change
 * the bot's picture" are one errand to the person doing them, and splitting
 * them across two pages meant setting up a new install involved bouncing
 * between them, with each page showing half a brand.
 *
 * The audience distinction still lives in the copy, which is where it belongs:
 * each card says who sees the thing it changes.
 *
 * Order is outside-in: the workspace first (the thing with a name), then the
 * notetaker that acts on its behalf.
 */
export function IdentityPanel() {
  return (
    <>
      <BrandingPanel />
      <NotetakerIdentityPanel />
    </>
  );
}
