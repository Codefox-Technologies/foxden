import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { getFormFrame } from "@/lib/forms/admin";
import { CurrentForm } from "@/components/shell/current-form";
import { requirePageUser } from "@/lib/auth/require-page-user";

/**
 * The form's screens share one frame: the rail's group named for the form and
 * the top bar's trail and status. This layout only says which form it is; each
 * page still guards itself and loads what it shows.
 */
export default async function FormLayout({ children, params }: { children: ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requirePageUser();
  const form = await getFormFrame(id);
  if (!form) notFound();
  return (
    <>
      <CurrentForm form={form} />
      {children}
    </>
  );
}
