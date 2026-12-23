"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, IconButton } from "@brand/react/controls";
import { Dock } from "@brand/react/Dock";
import { Icon } from "@brand/react/icons";
import { useTheme } from "@brand/react/use-theme";
import type { SuiteLink } from "@codefox/shared/apps/registry.ts";
import { themeConfig } from "@/lib/theme";

/**
 * `fallback` is the product a profile was opened from: somebody with no level in Admin goes back to it, not to
 * the console that would refuse them.
 */
export function AuthChrome({ dock, fallback }: { dock?: readonly SuiteLink[]; fallback?: string } = {}) {
  const router = useRouter();
  const { resolved: live, setPref } = useTheme(themeConfig);
  // The server cannot know the resolved theme: draw the dark control until mounted, so hydration matches.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const resolved = mounted ? live : "dark";
  const goBack = () => {
    const here = window.location.origin;
    if (window.history.length > 1 && document.referrer.startsWith(here)) router.back();
    else if (fallback) window.location.assign(fallback);
    else router.push("/");
  };
  const next = resolved === "dark" ? "light" : "dark";
  return (
    <>
      <header className="auth-bar">
        <Button type="button" variant="secondary" className="auth-back" leading={<Icon name="arrow-left" size={16} />} onClick={goBack}>
          Back
        </Button>
        <IconButton
          type="button"
          variant="secondary"
          className="auth-theme"
          aria-label={`Switch to ${next} theme`}
          title={`Switch to ${next} theme`}
          onClick={() => setPref(next)}
        >
          <Icon name={resolved === "dark" ? "sun" : "moon"} size={16} />
        </IconButton>
      </header>
      <Dock app="management" links={dock} />
    </>
  );
}
