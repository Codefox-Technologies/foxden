---
title: Make a change and open a pull request
type: task
order: 25
who: Developer
mode: both
---

# Make a change and open a pull request

This page takes you from an idea to a pull request that the checks have passed, and explains what happens to it
after that.

## Before you start

- Your machine builds and tests the app you want to change. See
  [Set up a development machine](/contribute/development-setup).
- For a bug, look for an existing issue first, or open one with the repository's **Bug** form. It asks which app,
  your version (the output of `foxden version`, or the build shown in the app's settings) and what happened. Use
  invented data only.
- A security problem never goes in an issue or a pull request. Follow the repository's security policy instead; the
  issue forms link to it.

## Make the change

1. Fork the repository and clone your fork.
2. Bring your fork's `main` up to date (on GitHub, **Sync fork**), then create a branch from it:

   ```bash
   git fetch origin
   git switch -c fix-library-export origin/main
   ```

3. Install the app you will change and the shared code, for example for Vulpes:

   ```bash
   scripts/bootstrap.sh library
   ```

4. Make the change in the smallest place that does the job. Keep to the patterns around it:
   - Shared behaviour lives once in `packages/shared`: sign-in, access, files, jobs, email, security headers. Use it
     rather than writing a second copy in an app. See [Repository layout](/contribute/repository-tour).
   - Screens are built from the components in `packages/brand` (its `llms.txt` lists them). A component the library
     lacks is added to the library, not written into one app.
   - Words on screen about levels and sharing come from `packages/shared/src/access/copy.ts`.
   - An app's agent tools are listed in its `mcp-contract.json`. Once a tool ships, it is never removed or renamed,
     and none of its parameters is removed or made required, so that assistants built on it keep working. A new need
     is a new tool or a new optional parameter; run the app's tests with `UPDATE_MCP_CONTRACT=1` to record it in
     `mcp-contract.json`.
   - A change to a database adds a migration in the app's migrations folder.
5. Add or change tests that prove the change.
6. Run the checks for what you changed:

   ```bash
   scripts/verify.sh
   ```

   It runs the typecheck and unit tests of every app your branch touches. A change to `packages/shared` reaches
   every app that uses it. When you changed a database query, also run that app's database tests (see
   [Set up a development machine](/contribute/development-setup)).
7. If you changed a page of this site, run its check in `docs/portal`:

   ```bash
   npm run check
   ```

## Open the pull request

1. Push your branch to your fork.
2. Open a pull request against `main`. Say what the change does and why, how you tested it, and, for a change to a
   screen, what it looks like.
3. List any new file your change adds (see the next section).

The pull request's checks start by themselves. For each app in `scripts/_products.sh`, they install it with
`scripts/bootstrap.sh` and run `scripts/verify.sh` on Ubuntu, on GitHub's own runners with a read-only token and no
secrets. One check, `checks`, is green when every app is.

When a check is red, open its log, fix the cause, and push again. The checks run again on each push.

## After the checks pass

The public repository is published from Foxden's source repository: every few hours on weekdays, an export copies
the source's `main` into it. A pull request is not merged in the public repository itself. A maintainer reviews it
and brings it into the source repository with a command that applies your change on a branch there, with you as the
commit's author under your GitHub noreply address (`<id>+<login>@users.noreply.github.com`), never the address on
your commits. Everyone else who authored or co-authored a commit in your pull request is credited the same way when
their GitHub account is known: a `Co-authored-by` line with a GitHub noreply address names it. It is checked again there before it lands, and the next export publishes it and credits you on its
commit.

A few files in the public copy are not exactly what the source holds: the export takes working dates out of code
comments and rewrites a few other words, mostly in comments. A pull request
that changes one of those files cannot be applied as it is; the maintainer makes the change in the source by hand.
Files the public copy does not carry (`.foxden-export.json`, `.foxden-source.json`) cannot be changed by a pull
request.

### New files need a rule

The export publishes only files it has a rule for: a file is either included, or excluded with a reason (for example,
because it might name a client or an internal host). A file your pull request adds is included when the maintainer
brings it in. If a new file should not be public, say so in the description.

## Licence

Foxden is licensed under the Apache License, Version 2.0 (the `LICENSE` file at the top of the repository). Under
that licence, a contribution you submit for inclusion is licensed under the same terms, unless you say otherwise.

## Related

- [Repository layout](/contribute/repository-tour)
- [Write a docs page](/contribute/write-docs)
