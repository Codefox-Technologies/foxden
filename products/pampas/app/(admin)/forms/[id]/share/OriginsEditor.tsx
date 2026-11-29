"use client";

import { useState, useTransition } from "react";
import { Button } from "@/packages/brand/react/controls";
import { ListEditor } from "@/packages/brand/react/ListEditor";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";
import { normalizeEmbedOrigin } from "./origin";

type SaveOrigins = (origins: string[]) => Promise<{ error?: string }>;

export { normalizeOrigin } from "./origin";

/** The library's ListEditor (promoted from this screen) over the form's allowed origins, and the save. */
export function OriginsEditor({
  initialOrigins,
  allowHttp,
  saveOrigins,
}: {
  initialOrigins: string[];
  allowHttp: boolean;
  saveOrigins: SaveOrigins;
}) {
  const [origins, setOrigins] = useState(initialOrigins);
  const [pending, startTransition] = useTransition();
  const entries = origins.map((origin) => origin.trim()).filter(Boolean);
  const invalid = entries.some((origin) => !normalizeEmbedOrigin(origin, allowHttp));

  function save() {
    startTransition(async () => {
      try {
        const result = await saveOrigins(entries.map((origin) => normalizeEmbedOrigin(origin, allowHttp)!));
        if (result.error) toastError("Allowed origins not saved", result.error);
        else toast("Allowed origins saved", { tone: "success" });
      } catch (err) {
        if (isRedirect(err)) throw err;
        toastError("Allowed origins not saved", err);
      }
    });
  }

  return (
    <div className="grid justify-items-start gap-4 px-4 py-3">
      <ListEditor
        className="w-full"
        label="Allowed origins"
        addLabel="Add origin"
        placeholder="https://example.com"
        max={20}
        value={origins}
        onValueChange={setOrigins}
        validate={(value) => value.trim() === "" || normalizeEmbedOrigin(value, allowHttp)
          ? null
          : "Enter an origin like https://example.com, without a path. Plain http works only for http://localhost and http://127.0.0.1."}
      />
      <Button type="button" variant="primary" disabled={invalid} loading={pending} loadingLabel="Saving…" onClick={save}>
        Save origins
      </Button>
    </div>
  );
}
