---
title: Pampas, forms
type: concept
order: 40
who: Everyone
mode: both
---

# Pampas, forms

Pampas is Foxden's form builder. Your team builds a form, publishes it, shares its link (or a QR code, an embed or
personal invitations), and gets every answer back as a list, a summary with charts and a CSV file. Each answer can
also go on by email, to a webhook or into Fennec as a lead.

## Who uses it

- People who can use Pampas build, publish and share forms, and read, export and delete responses. There is no
  sharing per form: everyone who can use Pampas sees and can change every form in the workspace.
- People who can manage Pampas do all of that and also have **Settings**: the Fennec pairing, the
  operator details respondents see, captcha keys, API keys and the activity log. They also get an email, at most once a day, when
  deliveries failed or something else needs a look.
- Respondents are the people outside your company who fill in a form. They need no account. See
  [Fill in a form](/apps/pampas/fill-in-a-form).

## The main ideas

### Form and key

Every form has a name and a key. The key is a short lowercase name that starts with a letter, and
it is the form's public address: `/f/<key>`.

### Working copy and versions

The builder edits a working copy that respondents never see. **Publish** turns the
working copy into a numbered version (v1, v2 and on), and a published version cannot be edited. Each response is
pinned to the version it was answered on, so a later change never rewrites an earlier answer. **History** in
the builder puts an old version back into the working copy.

### Draft, published, closed

A form that was never published is a draft. A published form takes answers until you
close it. A closed form keeps its link, which then says the form is closed.

### Retention

When you publish, you choose how long responses are kept: 30, 90 or 365 days, a number of
days you pick, or indefinitely. Pampas deletes responses older than that by itself.

### Destinations

A destination is where each response goes next: an email to your team, an auto-reply to the
respondent, a webhook, or a lead in Fennec. Each one keeps a delivery log.
With Swift linked, a response can also be a sign-up or a survey answer there.
With Sechura linked, a response can also become a record on a board there.

### Test mode

A form in test mode takes answers that are not counted and are deleted every night. Use it to try a
form before you send the link out.

### The respondent's private link

After submitting, a respondent sees a private link to their own response. With it
they view, download or delete their answers, and edit them when the form allows it.

## Limits to know

- Email is off until it is set up on the server. Until then Pampas sends no invitations, reminders, codes,
  notifications or auto-replies. See [Set up email](/self-host/email).
- People are added in Foxden Admin. Pampas has no page of its own to invite people or change their level. When
  Admin is connected, you manage people there: see [Give people access to the apps](/run-your-company/people).
- AI needs Admin. Drafting a form from a prompt, the AI summary of responses and the AI brief of one response run
  only through the AI set up in Admin. See [Set up AI](/run-your-company/ai).
- The screens are in English. A form's own questions are in whatever language you write them.

## Pages in this section

- [Publish your first form](/apps/pampas/get-started): from a template to a live link and a first test answer.
- [Build a form](/apps/pampas/build-a-form): questions, logic, theme, screens, publishing and versions.
- [Share a form and invite people](/apps/pampas/share-a-form): the link, QR code, embed, password, captcha and
  personal invitations.
- [Read and export responses](/apps/pampas/read-responses): the list, spam review, the summary and the CSV export.
- [Send responses to your team and tools](/apps/pampas/send-responses): email notifications, auto-replies, Fennec
  and webhooks.
- [Set up Pampas for your team](/apps/pampas/set-up-for-your-team): the settings for people who can manage Pampas.
- [Fill in a form](/apps/pampas/fill-in-a-form): for respondents.

To follow one enquiry from a Pampas form through Fennec to a signed agreement, see
[From website enquiry to signed agreement](/apps/across-the-apps/enquiry-to-signed-agreement).
