/**
 * The README of each folder Pampas hands the gateway's shell (folders.ts). They are what a model reads before it
 * writes a file, so each says its whole format and ends in an example that saves as it stands.
 */

export const FORMS_README = `# Forms

One file is one form: \`/pampas/forms/<key>.yaml\`. The key is in the form's public address (\`/f/<key>\`): lower-case
letters, digits and \`_\`, starting with a letter (a \`-\` in a new file's name is saved as \`_\`). It does not change once the form is made.

- **Saving a file saves a draft.** People keep seeing the published version until \`publish_form\`. The one exception is
  \`name\`, which is the same for both.
- \`preview_form\` opens the draft, \`get_publish_preview\` says what publishing would change. Both take the form's id,
  which saving a file answers and \`list_forms\` lists.
- Copy a file to copy a form. Start from a ready one: \`cp /pampas/templates/nps.yaml /pampas/forms/pulse.yaml\`.
- \`rm\` deletes a draft that was never published, has no responses and has nothing its file does not say (the settings
  under "Not in the file" below, destinations, recipients). Close any other form with \`unpublish_form\`.
- A number that is words goes in quotes, or it is refused when it would lose its form: \`hint: "0044"\`, \`placeholder: "+447700900123"\`.
- Comments are not kept.

## The smallest form

\`\`\`yaml
name: Newsletter feedback
fields:
  - What did you like?
  - label: Your email
    type: email
\`\`\`

## A question

\`label\` is all it needs. The rest:

| | |
|---|---|
| \`type\` | \`short_text\` (when left out), \`long_text\`, \`email\`, \`phone\`, \`url\`, \`number\`, \`date\`, \`select\` (when it has options), \`multi_select\`, \`picture_choice\`, \`ranking\`, \`yes_no\`, \`rating\`, \`opinion_scale\`, \`matrix\`, \`address\`, \`signature\`, \`file_upload\`, \`section\` (a heading), \`statement\` (words alone) |
| \`key\` | names the answer in exports, rules and \`@{field.key}\`; made from the label |
| \`required\`, \`hint\`, \`placeholder\`, \`default\` | |
| \`options\` | a list of words, or \`{ id: words }\`; for pictures \`- { id, label, image }\` |
| \`allow_other\`, \`shuffle\`, \`dropdown\`, \`min_choices\`, \`max_choices\` | for a choice |
| \`rows\`, \`columns\`, \`multiple\` | for a matrix; rows and columns are written like options, and \`multiple: true\` takes several per row |
| \`scale\` | \`{ min, max, min_label, max_label }\` for a rating or opinion_scale |
| \`min_length\`, \`max_length\`, \`pattern\`, \`min\`, \`max\`, \`min_date\`, \`max_date\` | what an answer must be; \`error\` is what to say when it is not |
| \`must_be_yes\` | a yes_no that only a yes passes |
| \`accept\`, \`max_files\`, \`max_file_bytes\`, \`max_image_dimension\` | for a file_upload |
| \`starts_hidden\` | hidden until a rule shows it |
| \`prefillable\` | a link may fill it in |
| \`autocomplete\`, \`inputmode\`, \`side_image\` | |

**A question keeps its answers by its key.** Reword a label freely and leave \`key\` as it is. Once a form has answers a
key is fixed, and a new question needs a key of its own. A question's \`id\`, which \`create_destination\` takes, is its
key unless the file gives an \`id\`; leave that one alone too. An option keeps its answers by its id in the same way:
reword it as \`{ id: New words }\`.

## Steps

For more than one screen, put the questions under steps:

\`\`\`yaml
steps:
  - title: About you
    fields: [...]
  - title: Your project
    cover: https://example.com/picture.jpg
    fields: [...]
\`\`\`

A step's \`id\`, which a rule jumps to, is made from its title. Within a question's label, hint or a screen's words,
\`@{field.email}\`, \`@{var.total}\` and \`@{hidden.source}\` put in what is known by then; \`@{field.first_name|there}\` says
what to put when nothing is.

## Rules

\`\`\`yaml
variables:
  - { name: total, start: 0 }
hidden_fields: [source]
rules:
  - when: { field: budget, gte: 10000 }
    then: { show: timeline, require: timeline }
  - when:
      any:
        - { field: topics, includes_any: [Design, Research] }
        - { hidden_field: source, is: partner }
    then:
      - jump: your_project
      - { calculate: total, add: 5 }
\`\`\`

\`when\` is one condition, a list (all of them), or \`{ all: [...] }\` and \`{ any: [...] }\`, one inside the other if need be.
A condition is about a \`field\` (by key), a \`variable\` or a \`hidden_field\`, and compares with one of \`is\`, \`is_not\`,
\`contains\`, \`not_contains\`, \`starts_with\`, \`gt\`, \`gte\`, \`lt\`, \`lte\`, \`before\`, \`after\`, \`includes_any\`,
\`includes_all\`, \`is_empty: true\`, \`is_not_empty: true\`. An option is named by its id or its words. \`then\` can \`show\`,
\`hide\` or \`require\` a question, \`jump\` to a step, or \`calculate\` a variable with \`set\`, \`add\`, \`subtract\`, \`multiply\`
or \`divide\` by a number, \`{ field: key }\` or \`{ variable: name }\`.

## The rest

| | |
|---|---|
| \`welcome\` | a first screen: a title, or \`{ title, message, cover }\` |
| \`thank_you\` | the last one: a title, or \`{ title, message, cover, redirect, redirect_params: { parameter: key } }\` |
| \`layout\` | \`classic\` (a step at a time) or \`focus\` (a question at a time) |
| \`theme\` | \`den\`, \`editorial\`, \`dark\`, \`minimal\`, \`signal\`, \`grove\`, \`contrast\`, the name of a file in \`/pampas/themes\`, or its own values (that folder's README) |
| \`closing\` | \`{ after_responses, at: 2027-01-31T17:00:00Z, message }\` |
| \`editing\` | \`{ enabled: true, days: 30 }\`: people may change their answers |
| \`privacy\` | \`{ url, line }\` |
| \`capture_utm\` | \`false\` stops keeping a link's campaign tags |
| \`language\` | \`en\` |

For a picture of your own, \`upload_form_asset\` answers an address to put in \`cover\`, \`image\` or a theme's \`logo\`.

**Not in the file, because each takes effect at once on a live form**: test mode, the captcha, AI and the
sites that may embed it (\`get_share_settings\`, \`update_share_settings\`). A password and page scripts are set by a
person, on the form's Share page. How long responses are kept is given to \`publish_form\`.

**A form that asks for an email or a phone number can make each response a lead in Fennec**: \`create_destination\` with
\`{ type: fennec, mapping: {} }\` reads the mapping from the questions. \`make_lead\` does it for one response.

## An example

\`\`\`yaml
name: Project enquiry
welcome:
  title: Tell us about your project
  message: It takes two minutes.
steps:
  - title: About you
    fields:
      - label: Your name
        required: true
        autocomplete: name
      - label: Work email
        key: email
        type: email
        required: true
  - title: Your project
    fields:
      - label: What do you need?
        key: need
        options: [Design, Engineering, Something else]
        required: true
      - label: Tell us more, @{field.your_name}
        key: details
        type: long_text
        starts_hidden: true
      - label: How soon do you want to start?
        key: urgency
        type: opinion_scale
        scale: { min: 1, max: 5, min_label: No hurry, max_label: This week }
rules:
  - when: { field: need, is: Something else }
    then: { show: details, require: details }
thank_you:
  title: Thank you
  message: We answer within two working days.
theme: editorial
\`\`\`
`;

export const THEMES_README = `# Themes

One file is one saved theme, which a person can also pick in the form builder. A form takes a copy: \`theme: Spring\` in
its file, so changing or deleting a theme here changes no form.

Every value is optional. Colours go in quotes, because a \`#\` starts a comment.

| | |
|---|---|
| \`name\` | what people see; the file is named after it |
| \`preset\` | the look it starts from: \`den\`, \`editorial\`, \`dark\`, \`minimal\`, \`signal\`, \`grove\`, \`contrast\` |
| \`accent\`, \`on_accent\`, \`background\`, \`text\`, \`border\` | colours; \`on_accent\` is the words on a button |
| \`radius\` | corners in pixels, 0 to 32 |
| \`density\` | \`compact\`, \`regular\` or \`relaxed\` |
| \`font\` | a font family: one of the built-in ones, or one a manager installed |
| \`buttons\` | \`solid\` or \`outline\` |
| \`covers\` | \`inset\` or \`full\` |
| \`progress\` | \`bar\`, \`steps\`, \`time\` or \`none\` |
| \`logo\`, \`background_image\` | an https address, or the one \`upload_form_asset\` answered |
| \`css\` | your own rules; addresses on other sites are taken out |

\`\`\`yaml
name: Spring
preset: minimal
accent: "#2F6B4F"
background: "#FBF9F4"
radius: 12
buttons: solid
\`\`\`
`;

export const TEMPLATES_README = `# Templates

Ready forms, to read and copy. Nothing here can be changed. Each file is a form's file and starts with what it is for:

\`\`\`sh
head -1 /pampas/templates/*.yaml
cp /pampas/templates/contact.yaml /pampas/forms/enquiries.yaml
sed -i 's/^name: .*/name: Enquiries/' /pampas/forms/enquiries.yaml
\`\`\`
`;
