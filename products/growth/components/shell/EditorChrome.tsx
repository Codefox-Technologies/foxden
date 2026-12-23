"use client";

import type { ReactNode } from "react";
import { TopBar } from "@/packages/brand/react/Frame";
import { usePageFrame } from "./page-frame";

/** The shell folds the rail on an editor's address (`isEditor` in `./rail.ts`). Layout only. */

export interface EditorHeadProps {
  name: ReactNode;
  /**
   * In place of the address's own trail, where the address cannot name them; a phone's back arrow takes
   * the last step.
   */
  trail?: ReadonlyArray<{ label: ReactNode; href?: string }>;
  state?: ReactNode;
  figures?: ReactNode;
  saved?: ReactNode;
  actions?: ReactNode;
  /**
   * The name as an `h1` for assistive technology. False only where the editor draws a visible `h1` of its
   * own (the composer).
   */
  heading?: boolean;
}

export function EditorHead({ name, trail, state, figures, saved, actions, heading = true }: EditorHeadProps) {
  const { crumbs } = usePageFrame();
  const last = (
    <span className="growth-editor-head-name">
      <span>{name}</span>
      {state}
      {figures != null ? <span className="growth-editor-head-figures">{figures}</span> : null}
    </span>
  );
  return (
    <>
      {heading ? <h1 className="fx-sr-only">{name}</h1> : null}
      <TopBar className="growth-editor-head" crumbs={[...(trail ?? crumbs.slice(0, -1)), { label: last }]} sync={saved} actions={actions} />
    </>
  );
}

export interface EditorFootProps {
  summary?: ReactNode;
  /** The secondary buttons, then the primary last. */
  children: ReactNode;
}

export function EditorFoot({ summary, children }: EditorFootProps) {
  return (
    <footer className="growth-editor-foot">
      <div className="growth-editor-foot-summary">{summary}</div>
      <div className="growth-actions">{children}</div>
    </footer>
  );
}
