---
title: Keep your audience
type: task
order: 60
who: Can use
mode: both
keywords: contacts, subscribers, list, import, segment, lead scoring, unsubscribe
---

# Keep your audience

This page lets you keep the people Swift mails: contacts, imports, topics, segments, the do-not-mail list and scores.
They are under **People** in the rail.

## Contacts and topics

A **contact** is a person Swift may mail. A **topic** is what they agreed to hear about, such as a newsletter: a contact
is mailed on a topic only while subscribed as the topic's rule allows, and never while on the do-not-mail list. A
contact's page says why they would not be mailed, with their consent history, their score and one timeline of what they
did, what earned them points and what brought them.

A subscribe never undoes a person's own unsubscribe. Each contact can change their own topics on their preferences
page, linked from every email.

When Swift is linked to Fennec, Fennec's contacts are mirrored here and managed in Fennec; being mirrored subscribes
nobody. See [Keep contacts and companies](/apps/fennec/contacts-and-companies) on Fennec's side.

## Import a list

**Add a contact** adds one person. For a list:

1. Open **People** › **Contacts** and select **Import**.
2. Drop your CSV files, or Mailchimp's audience export zip.
3. Answer **Where did this list come from?** and confirm its people agreed to hear from you.
4. Map each column (**Imports as**), choose the topic to **Subscribe them to**, and select **Start the import**.

The import's page counts the rows read, added, updated, unchanged and skipped. **Problems file** holds the rows it could
not take. An import subscribes nobody who left.

## Work with many contacts

Filter **Contacts**, tick the ones you want, and add a tag, put them on a topic or archive them together. A filter can
be saved as a segment. Exporting contacts and erasing one for good are for a person who can manage Swift.

## Segments

A **segment** is a group chosen by rules: fields, tags, topics, activity, scores, and with Fennec linked its stages.
Preview counts it before you save. A segment follows its rules as people change, or is frozen as it stands; an
archived segment can be restored. Emails, journeys and ad audiences take segments.

## Do not mail

**Do not mail** holds every address that is never mailed from now on, on any topic. A contact with it stays a contact.
An address lands there when its person unsubscribed from everything or said no to an outreach email, when it bounced for good, when someone marked a
message as spam, or when a person added it by hand (**Add an address**). With Fennec linked, each of these stops mail in
Fennec too, and Fennec's own does the same here. Taking an address off the list is a manager's, and opens the person to outreach again.

## Scores

A person who can manage Swift opens **Scores** and selects **Set up scoring**, which starts from a set of rules you can
change. **Scores** then says who is warming up, from what they do: each person's score is the sum of the points their
activity earned under the rules a manager publishes, fading with age. On **Scores**, set the points for each activity
(opening and clicking an email, signing up, asking for a guide, viewing your website, answering a survey, replying to
outreach), the thresholds a score can cross, interest groups and the fading. A person can ask not to be scored.
**Contacts** sorts by score. A draft changes nothing; publishing makes it the next version, and an agent's publish waits
for a person.

A score crossing a threshold can start a journey or end a **Wait until** step. With Fennec linked, each person's
marketing score is kept in Fennec too.

## With an agent

The `growth-people` toolset reaches contacts, imports, segments, topics, scoring and the Fennec link. An agent can
import a list (`import_contacts`, which needs where the list came from and that its people agreed), build and preview
a segment (`preview_segment`), and read a score (`get_contact_score`).

## Troubleshooting

### Imported people are not mailed

An import subscribes only the topics you chose, and nobody who unsubscribed or is on the do-not-mail list. Each
contact's page says why they would not be mailed.

### Contacts cannot be edited

With Fennec linked, contacts are managed in Fennec. Change them there; Swift reads the change.
