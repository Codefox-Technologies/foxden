# Third-party material in the Foxden CLI

The CLI's own code is Apache-2.0 ([LICENSE](LICENSE)). The `foxden` binary is built with `bun build --compile`, so
it carries the Bun runtime and the packages below inside it. Each keeps its own licence.
[THIRD_PARTY_REVIEW.md](../../THIRD_PARTY_REVIEW.md) at the root of the repository covers the whole suite.

## The runtime

Bun (https://bun.sh) is MIT. It embeds JavaScriptCore from WebKit (LGPL-2.1 and BSD licences); Bun's own licence
page, https://bun.sh/docs/project/licensing, lists everything it carries and where their source is.

## What it downloads

When `foxden init` installs Docker on a server, it comes from Docker's own apt repository (download.docker.com),
under its own licence. `foxden cloud` downloads Terraform 1.16.5 from HashiCorp on first use, under the Business
Source License 1.1, and runs it on your own computer.

## Packages

Every package the binary carries, with the licence its own `package.json` declares (from `bun.lock`, 8
packages on 18 Nov 2026). Packages used only to build and test the CLI are not listed.

| Package | Version | Licence |
|---|---|---|
| `@clack/core` | 1.4.3 | MIT |
| `@clack/prompts` | 1.7.0 | MIT |
| `fast-string-truncated-width` | 3.0.3 | MIT |
| `fast-string-width` | 3.0.2 | MIT |
| `fast-wrap-ansi` | 0.2.2 | MIT |
| `sisteransi` | 1.0.5 | MIT |
| `yaml` | 2.9.1 | ISC |
| `zod` | 4.6.7 | MIT |
