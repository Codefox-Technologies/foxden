"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastNotice, toastRefusal } from "@/components/settings/saved";
import { Switch } from "@/packages/brand/react/Choice";
import { ColourPicker } from "@/packages/brand/react/ColourPicker";
import { buttonClass, Field, Input, Select } from "@/packages/brand/react/controls";
import { ImageUpload } from "@/packages/brand/react/FileDrop";
import { toast } from "@/packages/brand/react/Toaster";
import { setBrandAction } from "@/app/(app)/settings/company-actions";
import { paperChoice } from "@/lib/render/paper-choice";

/**
 * Blank or unchecked is Library's own, or the company's accent from Foxden Admin (`companyAccent`) while
 * it has one, and the hint says which. Admin's paper (`paperChoice`) saves as unset.
 */
export function BrandForm({ name, orgName, accent, paper, companyAccent = null, companyPaper = null, connected = false }: { name: string | null; orgName: string; accent: string | null; paper: "A4" | "Letter" | null; companyAccent?: string | null; companyPaper?: "A4" | "Letter" | null; connected?: boolean }) {
  const [useAccent, setUseAccent] = useState(accent !== null);
  const paperList = paperChoice({ paper, companyPaper, connected });
  return (
    <ActionForm action={setBrandAction} onError={toastRefusal("Could not save the brand.")} onSuccess={toastNotice} renderMessage={() => null} className="lib-stack">
      <Field label="Name on PDFs" hint={`Blank uses your company's name, ${orgName}${orgName.endsWith(".") ? "" : "."}`}>
        <Input name="name" defaultValue={name ?? ""} maxLength={120} autoComplete="organization" placeholder={orgName} />
      </Field>
      <Switch
        name="useAccent"
        checked={useAccent}
        onCheckedChange={setUseAccent}
        labelPosition="left"
        label="Use our own colour"
        description={`The line under each PDF's head, and its callouts. Off uses ${companyAccent ? "your company's colour, set in Foxden Admin" : "Vulpes' own"}.`}
      />
      {useAccent && <ColourPicker label="Our colour" name="accent" defaultValue={accent ?? companyAccent ?? ""} swatches={[]} native />}
      <Field label="Paper" hint="What a PDF is printed on.">
        <Select name="paper" defaultValue={paperList.selected} search={false}>
          {/* Saved as unset, so the PDFs follow the company's paper if it changes in Foxden Admin. */}
          {paperList.companyLabel && <option value="">{paperList.companyLabel}</option>}
          <option value="A4">A4</option>
          <option value="Letter">US Letter</option>
        </Select>
      </Field>
      <div>
        <button type="submit" className={buttonClass({ variant: "primary" })}>Save</button>
      </div>
    </ActionForm>
  );
}

/** The logo: sent as its bytes to /api/brand/logo (not an action, whose body limit is smaller than a logo may be). */
export function LogoForm({ logoUrl, maxKb }: { logoUrl: string | null; maxKb: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const send = async (init: RequestInit, done: string) => {
    setBusy(true);
    try {
      const res = await fetch("/api/brand/logo", init);
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) return void toast(body.message ?? "The logo was not saved.", { tone: "danger" });
      toast(done, { tone: "success" });
      router.refresh();
    } catch {
      toast("Vulpes could not be reached. Try again in a moment.", { tone: "danger" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <ImageUpload
      value={logoUrl}
      accept="image/png,image/jpeg,image/webp"
      maxSize={maxKb * 1024}
      label={logoUrl ? "Drop a new logo here to replace it" : "Drop your logo here"}
      uploading={busy}
      // A refused file is said once, beside the drop zone (its own alert), not again in a toast.
      onValueChange={(file) => void (file ? send({ method: "POST", body: file, headers: { "content-type": file.type || "application/octet-stream" } }, "Logo saved.") : logoUrl && send({ method: "DELETE" }, "Logo removed."))}
    />
  );
}
