---
title: Upload files and find what you need
type: task
order: 40
who: Can use
mode: both
---

# Upload files and find what you need

This page shows you how to keep files in Vulpes, where documents from other Foxden apps appear, and how to find
any page again by search or by asking a question.

## Before you start

- To upload, you need **Can edit** or **Can manage** in the space.
- Ask, search by meaning and drafting with AI need Vulpes connected to Foxden Admin with AI set up there. Without it,
  search by words works and the Ask box is not shown.

## Upload a file

1. Open the space.
2. Select **More**, then **Upload a file**. In an empty space, the **Upload a file** button is on the page. In a
   folder, select **Upload**.
3. Choose the file. Vulpes shows "Uploaded" with its name, and the file becomes a page of its own.

A file page shows a preview where Vulpes can draw one: PDFs page by page, images, SVG, video, audio, HTML in a
sandboxed frame, and Markdown, CSV, JSON and other text. Anything else shows a card with **Download**, and for a
document such as a Word file, the words Vulpes read from it under **What it says**.

## Upload a new version of a file

1. Open the file's page.
2. Select **Upload a new copy**.
3. Choose the file. Vulpes shows "Uploaded as version" and the number.

Every version stays listed under **Versions** on the page, with who uploaded it, when, and what its scan found.

## What the scan chips mean

Vulpes reads the text of every file it can and checks it for anything shaped like a password or a key.

| Chip | What it means |
|---|---|
| **Scanned** | Vulpes read it and found nothing to hold back. |
| **Waiting to be scanned** | The check is still running, usually for a second or two. |
| **No text to search** | A picture or a video. Search does not find what is in it, but it can be shared like any file. |
| **Holds a credential** | Something shaped like a credential was found. |
| **Not scanned: over 10 MB**, **Not scanned: no text layer** and the like | Vulpes could not read its text, for the reason the chip names. A scanned PDF has no text layer. |
| **Released by a manager** | It was held back, and someone who can manage Vulpes let it go, with a reason. |

A file that holds a credential or was not scanned is held back: it cannot be shared, put in a room or exported, and
no agent can read it, until someone who can manage Vulpes releases it: on the file's page, they select **Release**
beside that version, give a reason, and select **Release** again. Where you can, remove the value and upload a new
copy instead.

## Find documents other apps filed

When Corsac or Fennec files a document in Vulpes, it arrives as a file page whose note links back to the record it
came from:

- A document that is open to everyone in its app and belongs to a client is in that client's space.
- Any other signed document from Corsac is in the **Corsac** space, in a folder called **Signed documents**.
- Any other document from Fennec is in the **Fennec** space, in a folder called **Documents**.

People who can manage Vulpes can open the **Corsac** and **Fennec** spaces. A later version of the same document
becomes the next version of the same page, wherever someone has moved it since.

## Search

1. Type in the search box on **Home**, or open the search at the top of the sidebar (Ctrl K, ⌘ K on a Mac).
2. To see every match with filters, select **Search** beside the box on **Home**. The **Search** page finds a page
   by any words in its title, its text, or the text of a file.
3. Narrow the results with **Filter**: **Space**, **Kind** (**Docs**, **Files**, **Interactive pages**), **Author**,
   **Changed** and **Tag**. The spaces the matches are in are also listed above the results, one press each.
4. Where search by meaning is switched on, choose **Match**: **Words and meaning** also finds pages that say the
   same thing in other words; **Words only** does not.

Every word has to be on the page, so fewer words find more. Search only ever lists pages you can open.

## Ask a question

1. Select **Ask a question** on **Home** or on the **Search** page, or the Ask box at the top of a space to ask only
   that space.
2. Write the question in a full sentence, the way you would ask a colleague.
3. Read the answer. Under each point are links to the passages it came from, and **Read from** lists every page Ask
   read. The answer is written by AI from pages you can open, so check what it cites.
4. To ask more, use **Ask a follow-up**. To keep the answer, select **Save as a page**: it is saved in your personal
   space.

Ask reads only the pages you can open, and leaves out any space whose managers have kept it out of Ask.

## Troubleshooting

### "The file is over 500 MB, the most one version holds."

The server limits one file version (500 MB unless whoever runs the server has changed it). Split or compress the
file.

### "This space has used ... of its ... upload quota"

The space is full. Remove files from it and empty them from its **Trash**, or ask someone who can manage Vulpes to
raise the space's quota in its **People and settings**, **How it works**, **Files**.

### A file "cannot be shared until a manager releases it"

The file holds something shaped like a credential, or Vulpes could not read it. See
[What the scan chips mean](#what-the-scan-chips-mean).

### There is no Ask box

Vulpes is not connected to Foxden Admin, AI is not set up in Admin, or Ask is switched off for your company in
**Settings**, **Search and Ask**. Ask someone who can manage Vulpes.

### "Nothing you can open answers this."

No page you can open holds the answer. Try other words, or search instead.

### "You can ask 6 questions a minute."

Ask has a limit per person. Wait a moment, then ask again.

### A document from Corsac or Fennec did not arrive

Filing is a setting in that app: ask someone who can manage it whether it is on. A space that is archived or deleted
in Vulpes takes no new documents; once a manager of the space restores it, the document's next version arrives.
