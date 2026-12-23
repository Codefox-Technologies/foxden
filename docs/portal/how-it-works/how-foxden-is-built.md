---
title: How Foxden is built
type: concept
order: 80
who: Everyone
mode: both
keywords: AI-written, coding agents, Claude Code, code review
---

# How Foxden is built

This page explains who writes Foxden's code, what checks it before it reaches a server, and how a release reaches
yours, so you can judge the code by how it is made and checked.

Most of Foxden's code is written with coding agents, Claude Code among them, under the direction of a small team of
engineers at Codefox. The engineers decide what gets built, review each change and land it. Every change lands in
Codefox's development repository as a pull request, and nothing is pushed to its `main` directly, administrators
included.

Codefox runs its own company on Foxden every day: its sales, meetings, agreements, forms, support and calls, with its
agents working in it. Codefox's servers update with the same `foxden update` command and the same updater as yours.

## Every app has one suite

Each app's suite is its typecheck, its unit tests, its database tests against a real Postgres with the app's
migrations applied, and a production build.

- **Before a deploy.** A deploy to Codefox's servers rolls only code the app's suite has passed. It runs the suite
  on the commit it ships, unless a passing run already covers the same code, waits for the result, and stops on red.
- **On a public pull request.** Every pull request to the public repository installs every app and runs its
  typecheck and unit tests, on GitHub's own runners, with a read-only token and no secrets.

## Agent tools are a contract

Each app commits the list of its agent tools and their parameters (`mcp-contract.json`), changed in
the same change as the tools. A tool's parameter is never removed or made required, and a tool that goes answers with
what to use instead, so an assistant built on it keeps working after an update. A new need is a new tool or a new
optional parameter. The [Agent tools](/reference/agent-tools/) reference is generated from the same files.

## Releases are signed

A release is built from the public copy of the repository, the same files you can read. Each release of the `foxden`
command line carries a `SHA256SUMS` file with a keyless Sigstore signature, whose certificate names the release
workflow and the `main` branch it ran from.

- The installer stops unless the binary matches its checksum. When `cosign` is installed, it also checks the
  signature against that identity, and stops when the signature fails or is missing.
- `foxden self-update` checks both, and refuses a release it cannot verify unless you pass `--allow-unsigned`.
- Before the release workflow finishes, it downloads what it published and verifies it the way the installer does.

## Updates roll back

One updater on each server updates every app there, one at a time. Before it applies a build, it takes a snapshot of the app's database. It
then starts the new build and waits for the app to report the new version as healthy. When it does not, the updater
restores the database from the snapshot and starts the previous build again. See
[Update and restart the apps](/self-host/update).

The updater has its own end-to-end test, against a real Docker and Postgres: a build that never reports healthy, and
a migration that commits a table and then fails, must both end with the previous build running and the database as it
was.

## The public repository

The [public repository](https://github.com/Codefox-Technologies/foxden) is an export of Codefox's development
repository, which also holds what is Codefox's alone: its sales material, its own servers' settings and a product it
keeps private. About once a week, a person at Codefox starts the export, which publishes the development repository's
`main` as one commit that credits the people whose changes it carries. Before it publishes, it checks the copy:

- **Every file has a rule.** A file is included, or kept private with a written reason, and a file with no rule is
  never published. A new file with no rule stops the export; a test with no rule stays private.
- **A deny list.** Names, numbers and addresses that stay private (clients, people, internal hosts, commercial terms)
  stop the export when one appears that nobody has reviewed.
- **A secret scan.** A pinned scanner reads the whole copy, and a credential-shaped value that is not a known test
  value stops the export.

## What a contributor sees

The deploy checks, the release signing and the export run in the development repository, so their runs show there,
not in the public one. What you work with is in the public copy: the apps and their tests, the tool contracts, the
updater and its tests, and the installer. `scripts/verify.sh` runs the typecheck and unit tests for your change on
your own machine.

Your pull request runs the public checks. A maintainer reviews it and brings it into the development repository
as a commit you author, where it lands like every other change, and the next export publishes it and credits you.
See
[Make a change and open a pull request](/contribute/make-a-change).

## Related

- [Security and trust](/how-it-works/trust)
- [Set up a development machine](/contribute/development-setup)
- [Repository layout](/contribute/repository-tour)
