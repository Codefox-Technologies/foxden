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
| `fennec.deal.won` | Fennec | A deal was won: it moved into a won stage from any other. A deal reopened and won again is said again. `value` is the deal's value in minor units (cents) of `currency`, or both null when nobody set one. Never the client's name: read the deal through Fennec's tools. | `dealId`, `companyId` | `value`, `currency` |
| `arctic.meeting.ended` | Arctic | A meeting ended. `notesReady` says whether enhanced notes exist to read. | `meetingId` | `notesReady` |
| `arctic.meeting.booked` | Arctic | Someone booked a meeting through a booking link. `ref` is the opaque reference the link carried (another product's own signed reference), or null. | `meetingId`, `bookingTypeId` | `ref` |
| `arctic.meeting.moved` | Arctic | A meeting booked through a booking link moved to another time (the host moved it in their calendar). `startsAt` is the new start; `ref` is the link's opaque reference, as `arctic.meeting.booked` carried it; `bookingTypeId` the link, or null once deleted. | `meetingId` | `bookingTypeId`, `ref`, `startsAt` |
| `arctic.meeting.cancelled` | Arctic | A meeting booked through a booking link was cancelled: by the guest (their cancel link) or by the host (in Arctic, or deleted from their calendar). `ref` is the link's opaque reference, as `arctic.meeting.booked` carried it; `bookingTypeId` the link, or null once deleted. Never the guest. | `meetingId` | `bookingTypeId`, `ref`, `by` |
| `corsac.document.completed` | Corsac | Every signer has signed: the document is complete. | `documentId` | `recipientCount` |
| `cape.call.ended` | Cape | A customer phone call ended (never an internal one). `transcript` and `notes` say whether either exists yet: Cape writes them after the call, so read the call again before acting on it. | `callId` | `direction`, `startedAt`, `durationSec`, `fennecContactId`, `transcript`, `notes` |
| `cape.call.wrapped` | Cape | A call from a campaign or a list was wrapped up with an outcome: the outcome's key and its category (Cape's own outcome set), and the list row's reference where the list was fed by another product. Never the number or the note. | `callId` | `campaignId`, `leadRef`, `outcome` |
| `cape.call.deleted` | Cape | Cape deleted a call's recording, transcript and summary, or its wrap-up note (its retention, or an erasure): a copy of what was said on it goes too. | `callId` | `reason` |
| `library.version.signed_off` | Vulpes | A version of a page was signed off: put in front of someone outside (added to or published in a room, shared by email or a link pinned to it, recorded as sent another way) or named on screen by a person. `version` is the version's number, `how` the act. | `pageId`, `spaceId` | `version`, `how`, `roomId` |
| `library.room.opened` | Vulpes | Someone outside opened a room: their first open, then at most once a day each. `inviteeId` is the room's own id for them, never their address. | `roomId`, `spaceId` | `inviteeId` |
| `library.share.opened` | Vulpes | A page shared by email or by link was opened outside: the first open, then at most once a day for each share. A link names no person. | `shareId`, `pageId` | `kind`, `version` |
| `library.room.question_asked` | Vulpes | Someone outside asked a question in a room's question box. Read the question through Library's agent tools. | `roomId`, `spaceId`, `questionId` | `inviteeId` |
| `culpeo.conversation.opened` | Culpeo | A customer started a support conversation. `channel` is where they wrote from (`web` for the chat widget, `whatsapp`). Never what they wrote, their name or their address: read the conversation through Culpeo's tools. | `conversationId`, `inboxId` | `channel` |
| `culpeo.conversation.resolved` | Culpeo | A person marked a support conversation resolved. `openedAt` is when the customer started it. A customer who writes again reopens it, so one conversation can be resolved more than once. | `conversationId`, `inboxId` | `channel`, `openedAt` |
| `pampas.response.submitted` | Pampas | A form was answered: a response was submitted, or one held as suspected spam was accepted. Once for each response, never for a test. `formName` is the form's name as its owner wrote it, `submittedAt` when it was answered, and `url` opens the response in Pampas. Never an answer or who answered: read the response through Pampas' agent tools. | `formId`, `responseId` | `formName`, `submittedAt`, `url` |
| `growth.form.signed_up` | Swift | Someone signed up on a Swift form: confirmed at once, or waiting to confirm by email. Never their address or answers: read the contact through Swift's tools. | `signupId`, `formId`, `contactId` | `state` |
| `growth.campaign.sent` | Swift | A Swift campaign finished sending: `handed` is how many messages went to the mail service. | `campaignId` | `handed` |
| `growth.post.published` | Swift | A Swift social post went out: `networks` names the networks it reached. Never its words. | `postId` | `networks` |
| `growth.outreach.replied` | Swift | Someone replied to an email of a Swift outreach sequence: their sequence stopped and the reply waits in Swift's Inbox. Never what they wrote or their address: read the reply through Swift's tools. | `enrolmentId`, `sequenceId`, `contactId` |  |
| `sechura.item.done` | Sechura | An item on a work board was finished: its main status moved into a done one from any other. An item reopened and finished again is said again. Only on boards open to everyone at the company, and never its title: read the item through Sechura's tools. | `itemId`, `boardId` |  |
| `sechura.item.late` | Sechura | An item on a work board passed its due day and is not finished: said once for each due day, within the hour after that day ends where the workspace is. Only on boards open to everyone at the company, and never its title: read the item through Sechura's tools. | `itemId`, `boardId` |  |

Each delivery is a signed POST carrying `x-codefox-event-id`, `x-codefox-event-type` and `x-codefox-signature`. To check one, see [Receive suite events by webhook](/connect/events).
