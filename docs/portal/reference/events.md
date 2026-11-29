---
title: Events
type: reference
generated: packages/shared/src/contracts/suite-events.ts
order: 50
---

# Events

This page is generated from the code. To change it, change the code it is read from.

The events Foxden can send to a webhook you subscribe in Foxden Admin. Each event carries the ids of the records it is about, never their content: read the record through the app or its agent tools. **Record ids** are the keys of its `subject`, and **Facts** the keys of its `data`.

| Event | App | When | Record ids | Facts |
| --- | --- | --- | --- | --- |
| `fennec.lead.created` | Fennec | A lead was created (any route: form, import, MCP, meeting). | `leadId` | `source` |
| `fennec.deal.stage_changed` | Fennec | A deal moved to another pipeline stage. | `dealId`, `pipelineId` | `fromStageId`, `toStageId` |
| `arctic.meeting.ended` | Arctic | A meeting ended. `notesReady` says whether enhanced notes exist to read. | `meetingId` | `notesReady` |
| `corsac.document.completed` | Corsac | Every signer has signed: the document is complete. | `documentId` | `recipientCount` |
| `cape.call.ended` | Cape | A customer phone call ended (never an internal one). `transcript` and `notes` say whether either exists yet: Cape writes them after the call, so read the call again before acting on it. | `callId` | `direction`, `startedAt`, `durationSec`, `fennecContactId`, `transcript`, `notes` |
| `cape.call.deleted` | Cape | Cape deleted a call's recording, transcript and summary, or its wrap-up note (its retention, or an erasure): a copy of what was said on it goes too. | `callId` | `reason` |
| `library.version.signed_off` | Vulpes | A version of a page was signed off: put in front of someone outside (added to or published in a room, shared by email or a link pinned to it, recorded as sent another way) or named on screen by a person. `version` is the version's number, `how` the act. | `pageId`, `spaceId` | `version`, `how`, `roomId` |
| `library.room.opened` | Vulpes | Someone outside opened a room: their first open, then at most once a day each. `inviteeId` is the room's own id for them, never their address. | `roomId`, `spaceId` | `inviteeId` |
| `library.share.opened` | Vulpes | A page shared by email or by link was opened outside: the first open, then at most once a day for each share. A link names no person. | `shareId`, `pageId` | `kind`, `version` |
| `library.room.question_asked` | Vulpes | Someone outside asked a question in a room's question box. Read the question through Library's agent tools. | `roomId`, `spaceId`, `questionId` | `inviteeId` |

Each delivery is a signed POST carrying `x-codefox-event-id`, `x-codefox-event-type`, `x-codefox-signature` and `x-codefox-timestamp`. To check one, see [Receive suite events by webhook](/connect/events).
