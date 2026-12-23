import Link from "next/link";
import { Avatar } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { CompanyMark } from "./company-mark";
import type { ReactNode } from "react";
import { features } from "@/config/env";
import type { TaskWithRefs } from "@/modules/tasks/service";

/**
 * A company task carries its id in `subjectId` rather than its own column, which is why that branch also
 * tests `subjectType`.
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
  children?: ReactNode;
}) {
  if (task.dealId)
    return (
      <Link href={`/deals/${task.dealId}`} className={className}>
        {children ?? task.dealTitle ?? "deal"}
      </Link>
    );
  // Partners is optional, so a task filed against a partner outlives the module being switched off: fall
  // through rather than link to a page the proxy 404s.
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
  // A missed-call rescue task has no record behind it, so it goes to the calls list, where the number and
  // the recording are.
  if (task.callNumber)
    return (
      <Link
        // The Reports page names its filters `callQ` / `callDir` / `callRange`: `q` and `direction` are ignored.
        // `month` rather than the default, since a caller may be chased a week later.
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
