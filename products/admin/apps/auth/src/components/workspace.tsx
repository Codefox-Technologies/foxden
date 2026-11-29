import type { ComponentProps, ReactNode } from "react";
import { Card } from "@brand/react/controls";
import { HeadBand, SettingsRow } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";
import { CardHeader, CardBody } from "@brand/react/Card";
import { Icon, type IconName } from "@brand/react/icons";

/** The Admin frame composes the canonical head, with page data as slots. */
export function AdminPageHeader({ children, product, composition, ...props }: ComponentProps<typeof PageHeader> & { product?: string; composition?: "overview" | "collection" | "record" | "workspace" }) {
  return <HeadBand data-product={product} composition={composition ?? (props.size === "overview" ? "overview" : "collection")} maxWidth="var(--admin-body-max)" className="admin-page-head"><PageHeader {...props} />{children}</HeadBand>;
}

/**
 * A page's heading. An area's own page gives a title and one line; a page opened from it (the full log of calls, a
 * product's AI limits) also gives `back`, the way to its area, since there are no tab strips to lead there.
 */
export function WorkspaceHeader({ title, description, section, actions, children, product, state, back }: { title: ReactNode; description: string; section?: string; actions?: ReactNode; children?: ReactNode; product?: string; state?: ReactNode; back?: { href: string; label: string } }) {
  return <AdminPageHeader product={product} composition={product || back ? "record" : undefined} state={state} title={title} description={description} size={section === "Home" ? "overview" : "default"} actions={actions} back={back}>{children}</AdminPageHeader>;
}

/** A row that leads to another page of Admin. Never to a product: what is a product's own stays in the product. */
export function SettingLink({ href, icon, title, description, trailing }: { href: string; icon: IconName; title: string; description?: string; trailing?: ReactNode }) {
  return <SettingsRow href={href} icon={<Icon name={icon} />} label={title} hint={description}>{trailing}</SettingsRow>;
}

export function WorkspacePanel({ id, title, description, children, action }: { id?: string; title: string; description?: string; children: ReactNode; action?: ReactNode }) {
  return <Card id={id}><CardHeader title={title} subtitle={description} actions={action} ruled /><CardBody>{children}</CardBody></Card>;
}
