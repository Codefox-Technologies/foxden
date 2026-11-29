import "@codefoxai/pampas-react/styles.css";
import { respondentHostStyle } from "@/app/respondent-host";

// Most people who land on a missing page here followed a form link, so this wears the respondent's
// ground, not the app's chrome, and offers no way into the admin. React hoists the <title>.
export default function NotFound() {
  return (
    <main className="pf-host" style={respondentHostStyle()}>
      <title>Page not found</title>
      <div className="pf-form pf-form--error">
        <h1 style={{ margin: "0 0 8px", fontSize: "1.25em" }}>Page not found</h1>
        <p>This page doesn&apos;t exist or has moved. Check the link you were sent, or ask whoever sent it for a new one.</p>
      </div>
    </main>
  );
}
