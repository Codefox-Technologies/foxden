"use client";

import { useState } from "react";
import { ImageUpload } from "@brand/react/FileDrop";

/**
 * The company logo in the Brand form: the library's image picker, plus the one thing a plain form cannot say by
 * itself. An empty file input means "keep the logo there is", so pressing Remove on a saved logo posts
 * `removeLogo` beside it. Mounted with the saved logo's address as its key, so a save starts it afresh.
 */
export function BrandLogoField({ current, maxSize }: { current: string | null; maxSize: number }) {
  const [removed, setRemoved] = useState(false);
  return <>
    <ImageUpload name="logo" label="Drop or paste your logo here" accept="image/png,image/jpeg,image/webp" maxSize={maxSize} defaultValue={current} onValueChange={(file) => setRemoved(file === null)} />
    {current && removed && <input type="hidden" name="removeLogo" value="on" />}
  </>;
}
