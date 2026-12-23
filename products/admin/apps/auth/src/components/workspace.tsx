import type { ComponentProps, ReactNode } from "react";
import { HeadBand } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";

export function AdminPageHeader({ children, product, composition, ...props }: ComponentProps<typeof PageHeader> & { product?: string; composition?: "overview" | "collection" | "record" | "workspace" }) {
  return <HeadBand data-product={product} composition={composition ?? (props.size === "overview" ? "overview" : "collection")} maxWidth="var(--admin-body-max)" className="admin-page-head"><PageHeader {...props} />{children}</HeadBand>;
}

export function WorkspaceHeader({ title, description, section, actions, children, product, state, back }: { title: ReactNode; description: string; section?: string; actions?: ReactNode; children?: ReactNode; product?: string; state?: ReactNode; back?: { href: string; label: string } }) {
  return <AdminPageHeader product={product} composition={product || back ? "record" : undefined} state={state} title={title} description={description} size={section === "Home" ? "overview" : "default"} actions={actions} back={back}>{children}</AdminPageHeader>;
}
