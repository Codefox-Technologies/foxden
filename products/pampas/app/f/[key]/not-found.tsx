import { respondentHostStyle } from "@/app/respondent-host";

// An unknown or never-published form key: the respondent's ground, no Pampas chrome, no admin links.
export default function FormNotFound() {
  return (
    <main className="pf-host" style={respondentHostStyle()}>
      <div className="pf-form pf-form--error">
        <h1 style={{ margin: "0 0 8px", fontSize: "1.25em" }}>Form not found</h1>
        <p>This form doesn&apos;t exist or has moved. Check the link you were sent, or ask whoever sent it for a new one.</p>
      </div>
    </main>
  );
}
