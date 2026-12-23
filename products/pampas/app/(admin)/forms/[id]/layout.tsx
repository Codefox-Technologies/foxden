import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { getFormFrame } from "@/lib/forms/admin";
import { CurrentForm } from "@/components/shell/current-form";
import { requirePageUser } from "@/lib/auth/require-page-user";

/** Each page still guards itself. */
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
