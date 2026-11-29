// A fixture for the unit tests, not a default: the suite's sign-in domains have none (@codefox/shared/env
// signInDomainsShape), and a test that builds its own environment still needs one to parse. The value is the one
// the tests ran on while codefox.ai was the default, so no test's meaning changed with it.
process.env.ALLOWED_EMAIL_DOMAINS ??= "codefox.ai";

// newer jsdom (30) ships a user-agent rule hiding `[popover]:not(:popover-open)`
// but still have no `showPopover`, so a popover the shared overlays render (and
// which opens here by merely being rendered) would be display:none and vanish
// from Testing Library's accessible tree. An important author rule outranks the
// user-agent one, so this puts back what the jsdom tests were written against.
// A no-op in the node environment.
if (typeof document !== "undefined") {
  const style = document.createElement("style");
  style.textContent = "[popover] { display: block !important; }";
  document.head.appendChild(style);
}
