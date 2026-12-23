import { Suspense } from "react";
import { AI_OFF_WORDS } from "@codefox/shared/ai/mode.ts";
import { Select } from "@brand/react/controls";
import { ActionForm } from "@/components/action-form";
import { Field } from "@/components/ui";
import { features } from "@/config/env";
import { db } from "@/db/client";
import { renameRecords } from "@/modules/leads/noun";
import { libraryPairIssue } from "@/modules/library/pair";
import { closingPaperWord } from "@/modules/paper/kinds";
import { getSettings } from "@/modules/settings/registry";
import { SaveRow, SettingsForms, SettingsSection } from "../components";
import { moveDocumentsToLibraryAction, setClientDocumentsAction, setConfidentialDocumentsAction, setPaperFieldsAction, setPaperSubjectFromCallsAction, setPaperTemplatesAction } from "../option-actions";
import { PaperTemplateCheck } from "./paper-template-check";
import { PaperTemplatePicker } from "./paper-template-picker";

const checkCls = "mt-0.5 size-4 shrink-0 accent-[var(--fx-accent-fill)]";
const inputCls = "fx-input";

export async function DocumentOptions() {
  const [settings, closingPaper] = await Promise.all([getSettings(db), closingPaperWord(db)]);
  // Null while Library is connected: client documents then live there.
  const libraryIssue = libraryPairIssue();

  return (
    <>
        {features.corsacPaper() ? (
          <SettingsSection
            id="paper-templates"
            title="Agreements drawn at the stage"
            description="The Corsac templates an opportunity's agreements are drawn from."
            help="A kind with no template is never drawn. Share each template with the organisation in Corsac first. The other company fills in its own registered name, number and address."
          >
            <SettingsForms>
              <Suspense fallback={<p className="text-xs text-muted-foreground">Asking Corsac about each template…</p>}>
                <PaperTemplateCheck configured={settings.paperTemplates} />
              </Suspense>
              <Suspense fallback={<p className="text-xs text-muted-foreground">Asking Corsac for its templates…</p>}>
                <PaperTemplatePicker templates={settings.paperTemplates} fields={settings.paperFields} />
              </Suspense>
              <details className="space-y-4">
                <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Edit as text</summary>
              <ActionForm action={setPaperTemplatesAction} className="space-y-4">
                <Field label="Templates">
                  <input
                    name="templates"
                    defaultValue={settings.paperTemplates.join(", ")}
                    placeholder="nda=doc_1a2b, sow=doc_3c4d"
                    className={inputCls}
                  />
                </Field>
                <SaveRow />
              </ActionForm>
              <ActionForm action={setPaperFieldsAction} className="space-y-4">
                <Field label="Field map">
                  <textarea
                    name="fields"
                    rows={5}
                    defaultValue={settings.paperFields.join(",\n")}
                    placeholder={"doc_1a2b.role.counterparty=Receiving Party,\ndoc_1a2b.role.us=Our company,\ndoc_1a2b.counterparty_name=fld_33"}
                    className="fx-textarea font-mono text-xs"
                  />
                </Field>
                <SaveRow
                  note={
                    <p>
                      {settings.paperTemplates.length === 0
                        ? "No templates, so no agreement is drawn."
                        : `${settings.paperTemplates.length} template${settings.paperTemplates.length === 1 ? "" : "s"}, ${settings.paperFields.length} mapping${settings.paperFields.length === 1 ? "" : "s"}.`}
                    </p>
                  }
                />
              </ActionForm>
              </details>
              <ActionForm action={setPaperSubjectFromCallsAction} className="space-y-4">
                <label className="flex items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    name="fromCalls"
                    defaultChecked={settings.paperSubjectFromCalls}
                    // Without a model there is nothing to switch on; an option already on can still be turned off.
                    disabled={!features.llm() && !settings.paperSubjectFromCalls}
                    className={checkCls}
                  />
                  <span>
                    <span className="font-semibold">Write the purpose line from the calls</span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                      On, one model pass reads the deal&apos;s call and meeting transcripts and writes the NDA&apos;s purpose
                      (and the {closingPaper}&apos;s scope) in one sentence, shown on the deal with the lines it was drawn from and
                      left editable. Off, the template&apos;s own general wording stays. The purpose line defines what the
                      NDA covers, so read what it writes on real deals before switching this on.
                      {!features.llm() && !settings.paperSubjectFromCalls ? ` Not available yet: this server has no model to ask. ${AI_OFF_WORDS}.` : ""}
                    </span>
                  </span>
                </label>
                <SaveRow
                  note={settings.paperSubjectFromCalls && !features.llm() ? (
                      <p className="text-xs font-medium text-danger-600" role="alert">
                        Nothing is written from the calls yet: this server has no model to ask, so the template&apos;s own
                        wording stays. {AI_OFF_WORDS}; that is set in the server&apos;s environment and takes a restart.
                      </p>
                    ) : null
                  }
                />
              </ActionForm>
            </SettingsForms>
          </SettingsSection>
        ) : null}
        {features.module("documents") ? (
          <SettingsSection
            id="confidential-documents"
            title="Confidential documents"
            description={renameRecords("Who can open a document marked confidential on a company or an opportunity.", settings)}
            help="Confidential means somebody marked it so, or its text held something shaped like a password, a key or a token."
          >
            <ActionForm action={setConfidentialDocumentsAction} className="space-y-4">
              <Field label="Confidential documents are visible to">
                <Select key={settings.confidentialDocumentsVisibleTo} name="visibleTo" defaultValue={settings.confidentialDocumentsVisibleTo}>
                  <option value="admins">Managers only (the default)</option>
                  <option value="everyone">Everyone</option>
                </Select>
              </Field>
              <SaveRow />
            </ActionForm>
          </SettingsSection>
        ) : null}
        {features.module("documents") && libraryIssue === null ? (
          <SettingsSection
            id="client-documents"
            title="Client documents"
            description="Vulpes Library is connected, so a client's documents live in its client space there."
            help={renameRecords(
              "Everyone who can open a client's space in Vulpes reads its documents there, and the company page links to it. Moving the documents takes each with all its versions, a confidential one into a space only managers read. Retired ones, and ones holding what looks like a credential, stay here, where the people who could open them still can.",
              settings,
            )}
          >
            <SettingsForms>
              <ActionForm action={setClientDocumentsAction} className="space-y-4">
                <Field label="A company gets its client space in Vulpes">
                  <Select key={settings.clientSpacesFor} name="spacesFor" defaultValue={settings.clientSpacesFor}>
                    <option value="first_opportunity">{renameRecords("Once it has an opportunity (the default)", settings)}</option>
                    <option value="every_company">As soon as it is added</option>
                    <option value="none">Never by itself</option>
                  </Select>
                </Field>
                <SaveRow />
              </ActionForm>
              <ActionForm action={moveDocumentsToLibraryAction} className="space-y-4">
                <SaveRow
                  label="Move documents to Vulpes"
                  note={<p>Moves every document still here that may leave into its client&apos;s space, with all its versions, each in the background. Until then each stays readable here. Press again to see how far it has got; nothing moves twice.</p>}
                />
              </ActionForm>
            </SettingsForms>
          </SettingsSection>
        ) : null}
    </>
  );
}
