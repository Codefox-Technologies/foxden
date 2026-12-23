---
title: foxden command line
type: reference
generated: tools/foxden/src/surface.ts
order: 5
---

# foxden command line

This page is generated from the code. To change it, change the code it is read from.

`foxden` on its own is the place to start: it installs Foxden, or shows how your server is doing and what you can do. `foxden help <command>` says more about one command, and `foxden help options` lists what every command takes.

An app is a plain word after the command: `foxden logs customers`. From another computer, name the server once with `foxden server add`, or for one command with `--server`. For scripts and assistants every command takes `--json`.

## Your apps

| Command | What it is for | Second words |
| --- | --- | --- |
| `foxden install [app]` | Install Foxden, or add an app |  |
| `foxden status [app]` | Is everything running, backed up and up to date? |  |
| `foxden update [app]` | Get the newest version of everything |  |
| `foxden backup` | Back up now, see the last ones, or put one back | `now`, `list`, `check`, `restore`, `offsite` |
| `foxden settings [app]` | The address, email and every other setting | `domain`, `email`, `set`, `get`, `unset`, `list`, `edit`, `import`, `about`, `sync`, `remote` |
| `foxden logs [app]` | What an app is saying, and its errors |  |
| `foxden restart [app]` | Start an app again |  |

## Your server, and help

| Command | What it is for | Second words |
| --- | --- | --- |
| `foxden admin` | Admin's address, and the link that signs the owner in |  |
| `foxden server` | Which server this works on: add one, switch, rent one | `list`, `add`, `use`, `forget`, `rent`, `delete` |
| `foxden assistant` | Let Claude or another assistant use your apps | `add`, `status`, `remove` |
| `foxden support` | One file that says what is wrong, to send for help |  |

## Words from before

These still work, so a script that uses them needs no change.

| Before | Now |
| --- | --- |
| `foxden init` | `foxden install` |
| `foxden list` | `foxden install --list` |
| `foxden env` | `foxden install --answers` |
| `foxden checkup` | `foxden status` |
| `foxden doctor` | `foxden status --full` |
| `foxden restore` | `foxden backup restore` |
| `foxden config` | `foxden settings` |
| `foxden suite` | `foxden settings` |
| `foxden link` | `foxden settings sync` |
| `foxden services` | `foxden settings` |
| `foxden domain` | `foxden settings domain` |
| `foxden email` | `foxden settings email` |
| `foxden console` | `foxden settings remote` |
| `foxden db` | `foxden update --database` |
| `foxden self-update` | `foxden update foxden` |
| `foxden support-bundle` | `foxden support` |
| `foxden connect` | `foxden server add` |
| `foxden use` | `foxden server use` |
| `foxden disconnect` | `foxden server forget` |
| `foxden cloud` | `foxden server rent` |
| `foxden mcp` | `foxden assistant` |
