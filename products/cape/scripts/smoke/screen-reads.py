#!/usr/bin/env python3
"""What the admin and team-lead screens load, read from their source (compose-smoke.sh, "first boot").

Prints one path per line: every page under app/admin and app/lead (but one with an id in its path), then every `/api/...` literal those screens fetch
whose route answers GET. A fetch with an id in its path (`/api/admin/numbers/${id}`) needs a row the blank install does
not have and is left out; a query string is dropped. Derived, not listed, so a new screen is read by the smoke without
anyone adding it. Run from products/cape.
"""
import pathlib
import re

screens = [pathlib.Path("app/admin"), pathlib.Path("app/lead")]
sources = [p for d in screens for p in d.rglob("*.ts*") if ".test." not in p.name]

pages = sorted("/" + str(p.parent).removeprefix("app/") for d in screens for p in d.rglob("page.tsx") if "[" not in str(p))
fetched = set()
for source in sources:
    for literal in re.findall(r"""["'`](/api/[^"'`]*)""", source.read_text()):
        path = re.split(r"[?$]", literal)[0]
        if path.endswith("/") or path.startswith("/api/auth/"):
            continue  # an id still to come; or the sign-in machinery (logout signs the smoke out)
        route = pathlib.Path("app" + path) / "route.ts"
        if route.exists() and re.search(r"export (async function|const) GET\b", route.read_text()):
            fetched.add(path)
print("\n".join(pages + sorted(fetched)))
