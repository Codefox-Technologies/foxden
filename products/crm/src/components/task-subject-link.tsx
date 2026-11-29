import Link from "next/link";
import { Avatar } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { CompanyMark } from "./company-mark";
import type { ReactNode } from "react";
import { features } from "@/config/env";
import type { TaskWithRefs } from "@/modules/tasks/service";

/**
 * The record a task hangs off, as a link. Two lists render this — /tasks and My
 * Week — and they had drifted: the tasks list handled all four subject kinds,
 * My Week only deal and contact, so a partner or company task there showed an
 * em dash even though listOpenTasks returns the name. One definition, so they
 * cannot drift again.
 *
 * A company task carries its id in `subjectId` rather than its own column,
 * which is why that branch also tests `subjectType`.
 */
export function TaskSubjectLink({
  task,
  fallback,
  className = "hover:text-accent-600",
  children,
}: {
  task: Pick<
    TaskWithRefs,
    | "dealId"
    | "dealTitle"
    | "partnerId"
    | "partnerName"
    | "contactId"
    | "contactName"
    | "contactAvatarUrl"
    | "companyLogoUrl"
    | "subjectType"
    | "subjectId"
    | "companyName"
    | "callNumber"
  >;
  fallback: ReactNode;
  className?: string;
  /** Optional link text, such as the task title when the surrounding group names the record. */
  children?: ReactNode;
}) {
  if (task.dealId)
    return (
      <Link href={`/deals/${task.dealId}`} className={className}>
        {children ?? task.dealTitle ?? "deal"}
      </Link>
    );
  // Tasks are core and partners is optional, so a task filed against a partner
  // outlives the module being switched off. Falling through to the contact (or
  // the caller's fallback) beats a link the proxy 404s.
  if (task.partnerId && features.module("partners"))
    return (
      <Link href={`/partners/${task.partnerId}`} className={className}>
        {children ?? task.partnerName ?? "partner"}
      </Link>
    );
  if (task.contactId)
    return (
      <Link href={`/contacts/${task.contactId}`} className={`inline-flex max-w-full items-center gap-1.5 align-middle ${className}`}>
        {!children && <Avatar name={task.contactName ?? "contact"} image={task.contactAvatarUrl} hue={personHue(task.contactId)} person={task.contactId} size="xs" />}
        <span className="min-w-0 truncate">{children ?? task.contactName ?? "contact"}</span>
      </Link>
    );
  // A missed-call rescue task is the one task with no record behind it — that
  // is the whole point of it (play C1): somebody we have never met rang, so
  // there is no contact, no deal and no company to link to, and this component
  // used to fall straight through to "No subject" on the only task that most
  // needs a way in. The calls list is where the number, the recording and the
  // transcript are, so that is where it goes.
  if (task.callNumber)
    return (
      <Link
        // The Reports page names its own filters `callQ` / `callDir` / `callRange`
        // — `q` and `direction` are ignored, so a link built from those words
        // lands on an unfiltered month of every call and the rep has to search
        // for the number the link already knew. `month` rather than the default
        // because a caller chased a week later is still the point.
        href={`/reports?tab=calls&callDir=inbound&callRange=month&callQ=${encodeURIComponent(task.callNumber)}`}
        className={className}
      >
        {children ?? task.callNumber}
      </Link>
    );
  if (task.subjectType === "company" && task.subjectId)
    return (
      <Link href={`/companies/${task.subjectId}`} className={`inline-flex max-w-full items-center gap-1.5 align-middle ${className}`}>
        {!children && <CompanyMark name={task.companyName ?? "company"} image={task.companyLogoUrl} size="xs" />}
        <span className="min-w-0 truncate">{children ?? task.companyName ?? "company"}</span>
      </Link>
    );
  return <>{children ?? fallback}</>;
}
