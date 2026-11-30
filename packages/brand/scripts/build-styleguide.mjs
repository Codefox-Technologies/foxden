// packages/brand/scripts/build-styleguide.mjs
// Generates dist/styleguide.html - the Codefox Design System reference.
// Single self-contained page (assets inlined as data URIs). All brand DATA
// flows from tokens/ + assets/; the type/spacing scales are the v1 reference
// presentation scales (tokenization ships with the product migrations);
// page chrome (spacing, borders) is local to this script.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const core = JSON.parse(readFileSync(join(root, 'tokens/core.json'), 'utf8'));
const products = JSON.parse(readFileSync(join(root, 'tokens/products.json'), 'utf8'));
const coreCss = readFileSync(join(root, 'dist/core.css'), 'utf8');

const M = core.families.machine;
const D = core.families.den;

const mime = { '.png': 'image/png', '.svg': 'image/svg+xml' };
const inlined = new Map();
const inline = rel => {
  if (!inlined.has(rel)) {
    const p = join(root, 'assets', rel);
    // The public export leaves out marks that are not Foxden's (Pulse, Tonecast): the guide draws those empty.
    if (!existsSync(p)) console.warn(`styleguide: ${rel} is not in this tree, drawn empty`);
    inlined.set(rel, existsSync(p) ? `data:${mime[extname(p)]};base64,${readFileSync(p).toString('base64')}` : 'data:,');
  }
  return inlined.get(rel);
};
const fox = inline('codefox/fox.svg');
const wordmarkInk = inline('codefox/wordmark-on-ink.svg');

// Pulse's marks stay out of the public export (tools/public-repo/policy.json): a product with no lockup in this tree is not drawn.
const machineProducts = products.filter(p => p.family === 'machine' && p.id !== 'codefox' && existsSync(join(root, 'assets', `machine/${p.id}-lockup-on-ink.svg`)));
// A den product whose head is not drawn yet (Vulpes Library) has an accent but no mark to draw.
const denProducts = products.filter(p => p.family === 'den' && p.species);
const recallP = denProducts.find(p => p.id === 'recall');
const fennecP = denProducts.find(p => p.id === 'fennec');

const sw = (hex, name, use) => `
  <div class="sw"><div class="c" style="background:${hex}"></div>
  <span><b>${hex}</b>${name}</span><em>${use}</em></div>`;

/* ================= 1 · architecture (visual hierarchy) ================= */
const lockupChip = p => `
  <div class="chip"><img src="${inline(`machine/${p.id}-lockup-on-ink.svg`)}" height="23" alt="CODEFOX ${p.displayName.toUpperCase()}"></div>`;

const architecture = `
<section id="architecture">
  <p class="eyebrow">The family</p>
  <h2>Brand architecture</h2>
  <p class="lede">One rule decides placement: <b>brand independence scales with audience independence.</b> Three families, three attribution mechanisms.</p>
  <div class="tree">
    <div class="tree-root"><div><img class="wm" src="${wordmarkInk}" height="34" alt="Codefox">
      <span class="rootsub">THE MASTER BRAND</span></div></div>
    <div class="tree-stem"></div>
    <div class="tree-rail"><i></i><i></i><i></i></div>
    <div class="tree-row">
      <div class="branch b-machine">
        <p class="tag">The machine</p>
        <p class="test">&ldquo;Is this how we deliver the service?&rdquo;</p>
        <p class="attr-line">Attribution: none - it <b>is</b> Codefox</p>
        <p class="dom">DOMAIN · codefox.ai</p>
        <div class="chips">${machineProducts.map(lockupChip).join('')}
          <div class="chip"><img src="${fox}" width="28" height="28" alt=""><span>CODEFOX.AI</span></div>
          <div class="chip"><img src="${fox}" width="28" height="28" alt=""><span>DOCUMENTS · PRINT VOICE</span><i class="vd" style="background:${M.accentInk}"></i></div></div>
        <div class="voice"><i class="vd" style="background:${M.accent}"></i><i class="vd" style="background:${M.foreground}"></i><span>${core.type.display} · ${core.type.body} · ${core.type.mono}</span></div>
      </div>
      <div class="branch b-den">
        <p class="tag">The fox den</p>
        <p class="test">&ldquo;Built to run our own business on.&rdquo;</p>
        <p class="attr-line">Attribution: the species + the byline</p>
        <p class="dom">PAGE · codefox.ai/&lt;product&gt; &nbsp;·&nbsp; APP · subdomain</p>
        <div class="chips">${denProducts.map(p => `
          <div class="chip"><img src="${inline(`den/${p.displayName.toLowerCase()}-lockup-on-light.svg`)}" height="22" alt="${p.displayName} ${p.descriptor}">${p.dormant ? '<b class="chip-dorm">DORMANT</b>' : ''}<i class="vd" style="background:${p.accent.light}"></i></div>`).join('')}</div>
        <div class="voice">${denProducts.map(p => `<i class="vd" style="background:${p.accent.light}"></i>`).join('')}<i class="vd vd-line" style="background:${D.groundLight}"></i><span>${core.type.display} · ${core.type.body} · ${core.type.mono}</span></div>
      </div>
      <div class="branch b-solo">
        <p class="tag">Standalone</p>
        <p class="test">&ldquo;Built for its own market from day one.&rdquo;</p>
        <p class="attr-line">Attribution: byline + anchored wordmark</p>
        <p class="dom">DOMAIN · its own - where graduation leads</p>
        <div class="solo-spec"><div class="tc-lockup"><img src="${inline('tonecast/icon.png')}" width="44" height="44" alt="Tonecast mark"><span class="tc-word">Tonecast</span></div><span class="byline">by <b>Codefox</b></span></div>
        <p class="solo-note">Own system, own repos - foxden ships only the attribution lockup. The byline is the one drop of parent color inside its sovereign palette; navy <b>#1C2A47</b> sampled once from the production icon.</p>
        <div class="voice"><i class="vd" style="background:#1C2A47"></i><span>Instrument Serif · Satoshi · Geist Mono</span></div>
      </div>
    </div>
    <div class="dial"><span>THE GRADUATION DIAL</span>
      <div class="dial-track">${['internal tool', 'den product', 'open source', 'commercial standalone'].map(s => `<div class="stop"><b></b><span>${s}</span></div>`).join('')}</div>
      <em>no step requires a rebrand - the attribution lives in the name</em></div>
  </div>
</section>`;

/* ================= 2 · logo ================= */
const dont = (style, label) => `
  <div class="dont"><div class="dont-frame"><img src="${fox}" width="52" height="52" alt="" style="${style}"></div>
  <span>${label}</span></div>`;

const logo = `
<section id="logo">
  <p class="eyebrow">The mark</p>
  <h2>Logo</h2>
  <p class="lede">The low-poly fox head is the parent&rsquo;s mark. The complete centered head + wordmark lockup belongs to the parent alone; machine layers carry their own layer marks and CODEFOX lockups; the den uses other species; Tonecast uses no fox at all.</p>
  <div class="logo-stage">
    <div class="logo-tile lt-ink"><img src="${fox}" width="116" height="116" alt="The Codefox fox"><span>ON INK · PRIMARY</span></div>
    <div class="logo-tile lt-paper"><img src="${fox}" width="116" height="116" alt=""><span>ON PAPER · PRINT &amp; LIGHT UI</span></div>
    <div class="logo-tile lt-ink"><div class="big-lockup"><img class="wm" src="${wordmarkInk}" height="46" alt="Codefox wordmark"></div><span>THE WORDMARK LOCKUP</span></div>
  </div>
  <div class="rulegrid">
    <div class="rulecard"><h3>Clear space</h3><p>Keep <b>¼ of the mark&rsquo;s height</b> clear on all sides. Nothing enters it - text, marks, edges.</p></div>
    <div class="rulecard"><h3>Minimum size</h3><p><b>24px</b> digital / <b>10mm</b> print for the head in UI placement; <b>96px / 30mm</b> for the lockup. Browser tabs and favicons run 14&ndash;16px under production condition 3 (masters pending).</p></div>
    <div class="rulecard"><h3>Backgrounds</h3><p>Ink <b>${M.ink}</b>, tile <b>${M.tile}</b>, paper <b>${D.groundLight}</b>, or document white <b>${D.surfaceLight}</b> only. Never photography, gradients, or accent fields.</p></div>
    <div class="rulecard"><h3>Exclusivity</h3><p>The red fox = the parent and its machine. Species heads = the den. Tonecast = no fox.</p></div>
  </div>
  <h3>Never</h3>
  <div class="dontrow">
    ${dont('filter:hue-rotate(160deg)', 'recolor')}
    ${dont('transform:rotate(24deg)', 'rotate')}
    ${dont('transform:scaleX(1.45)', 'stretch')}
    ${dont('filter:drop-shadow(3px 5px 4px rgba(0,0,0,.6))', 'add effects')}
    <div class="dont"><div class="dont-frame"><span class="respell">Code&#70;ox</span></div><span>respell</span></div>
  </div>
</section>`;

/* ================= 3 · color ================= */
const color = `
<section id="color">
  <p class="eyebrow">Tokens · color</p>
  <h2>Color</h2>
  <p class="lede">One orange, owned by the parent. Species pick den palettes. Documents print ink on white, the orange only as a mark: color varies by <b>medium</b>, never by brand.</p>
  <h3>Machine</h3><div class="swatches">
    ${sw(M.ink, 'ink', 'site + console grounds')}
    ${sw(M.tile, 'tile', 'app-icon tiles')}
    ${sw(M.accent, 'accent', 'THE Codefox orange - the parent’s')}
    ${sw(M.line, 'line', 'borders on ink')}
    ${sw(M.accentInk, 'accentInk', 'orange as text on light grounds: document labels, links')}
    ${sw(M.printTeal, 'printTeal', 'diagram lines and secondary tints')}
    ${sw(M.foreground, 'foreground', 'text on ink')}</div>
  <div class="callout"><b>The den rule:</b> every den product gets its own species color and mark - everything else (type, components, spacing, chassis) stays the machine&rsquo;s design system. A den product is Codefox design wearing its species colors.</div>
  <h3>Den chassis <span class="soft">shared with the standalone family - blessed, deliberate</span></h3>
  <div class="swatches">
    ${sw(D.groundLight, 'groundLight', 'light surfaces')}${sw(D.groundDark, 'groundDark', 'dark surfaces')}
    ${sw(D.surfaceLight, 'surfaceLight', 'cards, light')}${sw(D.surfaceDark, 'surfaceDark', 'cards, dark')}
    ${sw(D.inkLight, 'inkLight', 'text on light')}${sw(D.inkDark, 'inkDark', 'text on dark')}
    ${sw(D.borderLight, 'borderLight', 'lines, light')}${sw(D.borderDark, 'borderDark', 'lines, dark')}</div>
  ${denProducts.map(p => `
  <h3>${p.displayName} <span class="soft">${p.species} - the species picks the palette</span></h3>
  <div class="swatches">
    ${sw(p.accent.light, 'accent · light theme', 'interactive + brand moments')}
    ${sw(p.accent.dark, 'accent · dark theme', 'same role, dark surfaces')}
    ${sw(p.accent.ink, 'accent ink', 'accent-colored TEXT (4.5:1 gated)')}</div>`).join('')}
  <h3>Standalone · Tonecast <span class="soft">governed in the Tonecast repos - shown for the family map</span></h3>
  <div class="swatches">
    ${sw('#1C2A47', 'navy', 'the mark + display moments (sampled from the production icon)')}
    ${sw('#F6F5F0', 'cream', 'icon foreground')}</div>
  <h3>Semantic <span class="soft">fleet-wide</span></h3>
  <div class="swatches">${sw(core.semantic.success, 'success', 'positive states')}${sw(core.semantic.danger, 'danger', 'errors · recording')}${sw(core.semantic.warning, 'warning', 'attention · caution')}</div>
  <div class="callout">Every pair is gated by WCAG tests in CI (<code>tests/contrast.test.mjs</code>): den inks and accent-inks at 4.5:1, accents at 3:1, machine accent at 3:1 on ink and tile. Corsac&rsquo;s stone was darkened past that gate (light and ink) - the system corrects itself. Fennec wears its own indigo theme (${fennecP.accent.light}), gated pair by pair in the same file.</div>
</section>`;

/* ================= 4 · type ================= */
const T = core.type;
const SCALE = [
  ['Display', `${T.display} 600`, '40 / 1.10', 'display', 'Where AI prototypes become products.'],
  ['H1', `${T.display} 600`, '30 / 1.20', 'display', 'The delivery operating system.'],
  ['H2', `${T.display} 600`, '24 / 1.25', 'display', 'Meetings, remembered.'],
  ['H3', `${T.display} 600`, '18 / 1.30', 'display', 'Phase 3 - Hardening Sprints'],
  ['Body large', `${T.body} 400`, '17 / 1.55', 'body', 'Senior engineers. Outcome-priced. You own every line we produce.'],
  ['Body', `${T.body} 400`, '15 / 1.60', 'body', 'The default reading and data face for every machine and den surface, light or dark.'],
  ['Body strong', `${T.body} 600`, '15 / 1.60', 'body', 'Emphasis inside body copy - never a substitute for a heading.'],
  ['Small', `${T.body} 400`, '13 / 1.50', 'body', 'Captions, metadata, helper text, table secondary cells.'],
  ['Eyebrow', `${T.mono} 400`, '11 · +0.20em · caps', 'mono', 'SECTION LABELS · WORK-ITEM REFS'],
  ['Code', `${T.mono} 400`, '13 / 1.55', 'mono', 'npm run styleguide'],
];
const scaleRow = ([name, face, size, fam, sample]) => {
  const px = parseInt(size);
  const lh = size.includes('/') ? parseFloat(size.split('/')[1]) : 1.2;
  const heavy = face.includes('600') || face.includes('500');
  const caps = name === 'Eyebrow';
  return `<div class="trow">
    <div class="tmeta"><b>${name}</b><span>${face}</span><span>${size}</span><code>--brand-font-${fam}</code></div>
    <div class="tsample" style="font-family:var(--brand-font-${fam}),${fam === 'mono' ? 'monospace' : 'sans-serif'};font-size:${px}px;line-height:${lh};${heavy ? 'font-weight:600;' : ''}${caps ? 'letter-spacing:.2em;text-transform:uppercase;' : ''}">${sample}</div></div>`;
};
const type = `
<section id="type">
  <p class="eyebrow">Tokens · type</p>
  <h2>Typography</h2>
  <p class="lede">Two type systems, not three per family: <b>${core.type.display}</b>, <b>${core.type.body}</b> and <b>${core.type.mono}</b> carry machine AND den - inside those families, species and color differentiate, fonts never do. Only the standalone family owns its type.</p>
  <div class="typefam">
    <div class="tf tf-machine"><p class="tag">The machine</p>
      <span class="tf-display" style="font-family:var(--brand-font-display),sans-serif;font-weight:600">AaBbGg 0123</span><span class="tf-face">${core.type.display} 600 · display</span>
      <p class="tf-body" style="font-family:var(--brand-font-body),sans-serif">How the family reads - body copy, data, captions.</p><span class="tf-face">${core.type.body} · body</span>
      <span class="tf-mono" style="font-family:var(--brand-font-mono),monospace">LABELS · CODE · 0123</span><span class="tf-face">${core.type.mono} · mono</span>
    </div>
    <div class="tf tf-den"><p class="tag">The fox den</p>
      <span class="tf-display" style="font-family:var(--brand-font-display),sans-serif;font-weight:600">AaBbGg 0123</span><span class="tf-face">${core.type.display} 600 · display</span>
      <p class="tf-body" style="font-family:var(--brand-font-body),sans-serif">How the family reads - body copy, data, captions.</p><span class="tf-face">${core.type.body} · body</span>
      <span class="tf-mono" style="font-family:var(--brand-font-mono),monospace">LABELS · CODE · 0123</span><span class="tf-face">${core.type.mono} · mono</span>
      <span class="tf-badge">= THE MACHINE&rsquo;S STACK · IDENTICAL BY DESIGN</span>
    </div>
    <div class="tf tf-solo"><p class="tag">Standalone · Tonecast</p>
      <span class="tf-display" style="font-family:'Instrument Serif',Georgia,serif">AaBbGg 0123</span><span class="tf-face">Instrument Serif · display</span>
      <p class="tf-body" style="font-family:'Satoshi',sans-serif">How the family reads - body copy, data, captions.</p><span class="tf-face">Satoshi · body</span>
      <span class="tf-mono" style="font-family:'Geist Mono',monospace">LABELS · CODE · 0123</span><span class="tf-face">Geist Mono · mono</span>
      <span class="tf-badge">OWN TYPE · GOVERNED IN THE TONECAST REPOS</span>
    </div>
  </div>
  <h3>The working scale <span class="soft">machine + den - Tonecast&rsquo;s scale lives in its repos</span></h3>
  <div class="tscale">${SCALE.map(scaleRow).join('')}</div>
  <div class="callout">Reference scale v1 - proven on this page and the product mocks; scale tokenization ships with the product migrations. Documents keep the same faces on paper: ${core.type.display} 700 headings set tight in ink, ${core.type.body} for reading, ${core.type.mono} for labels and code (<code>tools/codefox-docs</code>).</div>
  <h3>The register map <span class="soft">what&rsquo;s shared, what&rsquo;s sovereign</span></h3>
  <table class="regmap">
    <tr><th></th><th>THE MACHINE</th><th>THE FOX DEN</th><th>STANDALONE · TONECAST</th></tr>
    <tr><td>DISPLAY</td><td colspan="2" class="shared" style="font-family:var(--brand-font-display),sans-serif;font-weight:600">${core.type.display} 600 - one face across both</td><td style="font-family:'Instrument Serif',Georgia,serif;font-size:15px">Instrument Serif</td></tr>
    <tr><td>BODY</td><td colspan="2" class="shared" style="font-family:var(--brand-font-body),sans-serif">${core.type.body}</td><td style="font-family:'Satoshi',sans-serif">Satoshi</td></tr>
    <tr><td>MONO</td><td colspan="2" class="shared" style="font-family:var(--brand-font-mono),monospace">${core.type.mono}</td><td style="font-family:'Geist Mono',monospace">Geist Mono</td></tr>
    <tr><td>GROUNDS</td><td><i class="vd" style="background:${M.ink}"></i>ink ${M.ink}</td><td colspan="2" class="shared"><i class="vd vd-line" style="background:${D.groundLight}"></i><i class="vd" style="background:${D.groundDark}"></i>paper chassis ${D.groundLight} · ${D.groundDark} - shared, blessed</td></tr>
    <tr><td>ACCENT</td><td><i class="vd" style="background:${M.accent}"></i>THE orange ${M.accent}</td><td>${denProducts.map(p => `<i class="vd" style="background:${p.accent.light}"></i>`).join('')}species accents - never orange</td><td><i class="vd" style="background:#1C2A47"></i>navy #1C2A47</td></tr>
    <tr><td>THE FOX</td><td>red fox head</td><td>other species heads</td><td>no fox at all</td></tr>
    <tr><td>ATTRIBUTION</td><td>none - it <b>is</b> Codefox</td><td>species + byline</td><td>byline + anchored wordmark</td></tr>
    <tr><td>DOMAIN</td><td colspan="2" class="shared">the Codefox domain - product pages at codefox.ai/&lt;product&gt;; apps deploy on subdomains</td><td>its own - where graduation leads</td></tr>
  </table>
  <h3>The lockup register <span class="soft">Montserrat 600 + Fragment Mono 400 - lockup faces, never UI faces</span></h3>
  <div class="lockreg">
    <div class="lockchip lc-ink"><img src="${inline('machine/protocol-lockup-on-ink.svg')}" height="30" alt="CODEFOX PROTOCOL"></div>
    <div class="lockchip lc-light"><img src="${inline('den/fennec-lockup-on-light.svg')}" height="30" alt="Fennec CRM"></div>
    <p class="locknote">One grammar fleet-wide (the geometry law, §4): the mark leads with its ink at 2.125&times; cap on the cap band - glyph tile for the machine, species head for the den - then a 0.67-cap ink gap, the strong name in Montserrat 600 caps at 0.067em (the wordmark face), and the metadata in Fragment Mono 400 at 0.89&times; cap-to-cap, 0.12em tracking, 0.5em gap, baselines aligned. Machine: CODEFOX + layer in THE accent (accentInk on light). Den: species + descriptor in the species accent (ink variant on light, dark variant on dark). All shipped as outlined vectors.</p>
  </div>
</section>`;

/* ================= 5 · space ================= */
const space = `
<section id="space">
  <p class="eyebrow">Tokens · space</p>
  <h2>Spacing, radius &amp; elevation</h2>
  <p class="lede">An 8-based scale with a 4px half-step. Machine surfaces are flat - hierarchy comes from borders and ground shifts, never shadows. Den surfaces may use the two paper shadows.</p>
  <h3>Spacing scale</h3>
  <div class="sprow">${[4, 8, 12, 16, 24, 32, 48, 64].map(s => `<div class="sp"><div class="spbar" style="width:${s}px"></div><span>${s}</span></div>`).join('')}</div>
  <h3>Radii</h3>
  <div class="radrow">
    <div class="rad"><div class="radbox" style="border-radius:8px"></div><span>8 · inputs, chips</span></div>
    <div class="rad"><div class="radbox" style="border-radius:12px"></div><span>12 · cards</span></div>
    <div class="rad"><div class="radbox" style="border-radius:14px"></div><span>14 · panels</span></div>
    <div class="rad"><div class="radbox" style="border-radius:22%"></div><span>22% · icon tiles</span></div></div>
  <h3>Elevation</h3>
  <div class="elevrow">
    <div class="elev e-machine"><b>MACHINE</b><span>flat + 1px ${M.line} borders; ground shifts ${M.ink} → #111 → #1C1917 <em>(v1 reference shades - tokenized with the migrations)</em></span></div>
    <div class="elev e-den" style="box-shadow:0 1px 2px rgba(34,31,26,.06)"><b>DEN · SHADOW-SM</b><span>0 1px 2px rgba(ink,.06)</span></div>
    <div class="elev e-den" style="box-shadow:0 4px 14px rgba(34,31,26,.10)"><b>DEN · SHADOW-MD</b><span>0 4px 14px rgba(ink,.10)</span></div></div>
</section>`;

/* ================= 5b · motion ================= */
const motion = `
<section id="motion">
  <p class="eyebrow">Physics</p>
  <h2>Motion &amp; interaction</h2>
  <p class="lede">The machine doesn&rsquo;t perform - it responds. Motion communicates state change, never delight; den surfaces may soften it, never slow it. <span class="soft">Reference v1 - this page runs it; motion tokens ship with the product migrations.</span></p>
  <h3>Durations <span class="soft">1px = 1ms</span></h3>
  <div class="durrow">
    <div class="dur"><div class="durbar" style="width:80px"></div><b>80ms</b><span>feedback - hover, press, focus</span></div>
    <div class="dur"><div class="durbar" style="width:150px"></div><b>150ms</b><span>state - toggles, reveals, accent shifts</span></div>
    <div class="dur"><div class="durbar" style="width:240px"></div><b>240ms</b><span>surfaces - panels, dialogs. The ceiling.</span></div>
  </div>
  <h3>Live <span class="soft">hover these - the buttons run the spec</span></h3>
  <div class="btnrow">
    <button class="btn-primary demo-m">Machine · 80ms ease-out</button>
    <button class="d-primary demo-d" style="background:${recallP.accent.light}">Den · 150ms ease-out</button>
  </div>
  <div class="rulegrid">
    <div class="rulecard"><h3>Ease</h3><p><code>ease-out</code> for entrances, <code>ease-in-out</code> between states. Never bounce, never spring, never linear color.</p></div>
    <div class="rulecard"><h3>What may move</h3><p>Opacity, transform, color. Layout never animates - nothing reflows on hover.</p></div>
    <div class="rulecard"><h3>Reduced motion</h3><p><code>prefers-reduced-motion</code> collapses every duration to zero. Non-negotiable.</p></div>
    <div class="rulecard"><h3>No decoration</h3><p>No parallax, no scroll-jacking, no ambient loops. If it moves, it is telling the user something.</p></div>
  </div>
</section>`;

/* ================= 6 · components ================= */
const components = `
<section id="components">
  <p class="eyebrow">Patterns</p>
  <h2>Components</h2>
  <p class="lede">One component grammar, two skins. Machine wears ink + the parent orange; den products wear the chassis + their species accent. Values flow from tokens wherever a token exists; the v1 surface shades are reference pending the migration tokenization.</p>
  <div class="skins">
    <div class="skin sk-machine">
      <p class="skin-label">MACHINE SKIN · <code>families.machine</code></p>
      <div class="mock-nav"><img src="${inline('machine/pulse-lockup-on-ink.svg')}" height="25" alt="CODEFOX PULSE"><i></i><a>Console</a><a>Docs</a></div>
      <div class="mock-card">
        <p class="m-eyebrow">PHASE 3 / 5 · HARDENING</p>
        <p class="mockh">Delivery, visible.</p>
        <p class="m-body">Two work items moved to review today. Next checkpoint Thursday.</p>
        <div class="btnrow"><button class="btn-primary">Open the console</button><button class="btn-ghost">View log</button></div>
      </div>
      <div class="mock-row"><span class="m-input">REF · CFX-114</span><span class="m-badge">ACTIVE</span></div>
      <p class="tokens-used">bg <code>ink</code> · surface <code>#111</code> · border <code>line</code> · action <code>accent</code> · text <code>foreground</code></p>
    </div>
    <div class="skin sk-den">
      <p class="skin-label">DEN SKIN · <code>products[].accent</code></p>
      <div class="d-card">
        <p class="d-eyebrow" style="color:${recallP.accent.ink}">ARCTIC · TUE 14:00 · 32 MIN · 4 SPEAKERS</p>
        <p class="mockh">Weekly pipeline review</p>
        <p class="d-body">Two discovery calls booked for Thursday. SOW draft lands tomorrow.</p>
        <div class="btnrow"><button class="d-primary" style="background:${recallP.accent.light}">Open notes</button><button class="d-secondary">Share</button></div>
        <div class="d-foot"><span class="pill" style="background:color-mix(in srgb,${recallP.accent.light} 12%,white);color:${recallP.accent.ink}">Notes ready</span><span class="byline">by <b>Codefox</b></span></div>
      </div>
      <div class="d-card" style="margin-top:14px">
        <p class="d-eyebrow" style="color:${fennecP.accent.ink}">FENNEC · DEAL</p>
        <p class="mockh">Perfume Co - website build</p>
        <div class="btnrow"><button class="d-primary" style="background:${fennecP.accent.light}">Open deal</button>
        <span class="pill" style="background:color-mix(in srgb,${fennecP.accent.light} 12%,white);color:${fennecP.accent.ink}">Qualified</span></div>
      </div>
      <p class="tokens-used">ground <code>groundLight</code> · card <code>surfaceLight</code> · border <code>borderLight</code> · action <code>accent.light</code> · accent text <code>accent.ink</code></p>
    </div>
  </div>
  <div class="callout">Buttons: primary = accent fill with ${M.foreground}/${D.surfaceLight} text - white on accent always, an accepted contrast exception by founder ruling; secondary = transparent + 1px border. Focus ring = product accent, 2px at 2px offset, never removed. Disabled = 40% opacity, never a new color. Pills tint the accent at ~12% for their ground.</div>
</section>`;

/* ================= 6b · do/don't ================= */
const pair = (doM, dontM, cap) => `
    <div class="pair"><div class="pv"><span class="pvtag ok">DO</span>${doM}</div>
    <div class="pv"><span class="pvtag no">DON&rsquo;T</span>${dontM}</div>
    <p class="paircap">${cap}</p></div>`;
const dodont = `
<section id="dodont">
  <p class="eyebrow">Guardrails</p>
  <h2>Do / don&rsquo;t</h2>
  <p class="lede">The six mistakes the system is built to prevent - each traces to a law.</p>
  <div class="pairs">
    ${pair(
      `<button class="mini-btn" style="background:${recallP.accent.light}">Open notes</button>`,
      `<button class="mini-btn" style="background:${M.accent}">Open notes</button>`,
      `Den actions wear the species accent - ${M.accent} is the parent&rsquo;s alone <b>(law 01)</b>.`)}
    ${pair(
      `<div class="mini-ink"><span class="byline">by <b>Codefox</b></span></div>`,
      `<div class="mini-ink"><img src="${wordmarkInk}" height="12" alt=""><span class="byline">by <b>Codefox</b></span></div>`,
      `Byline <i>or</i> anchor - never both in one view.`)}
    ${pair(
      `<div class="mini-ink"><div class="mini-flat">REF · CFX-114</div></div>`,
      `<div class="mini-ink" style="box-shadow:0 12px 26px rgba(5,5,5,.4)"><div class="mini-flat">REF · CFX-114</div></div>`,
      `Machine surfaces are flat - hierarchy is borders and ground shifts, never shadows.`)}
    ${pair(
      `<div class="mini-doc"><span class="mini-bar"></span><span class="mini-head">4 · Delivery gates</span><span class="mini-line"></span></div>`,
      `<div class="mini-doc"><span class="mini-head mini-fill">4 · Delivery gates</span><span class="mini-line"></span></div>`,
      `On paper the orange is a mark (a bar, a bullet, a label), never a fill <b>(law 03)</b>.`)}
    ${pair(
      `<span class="m-eyebrow-x">PHASE 3 · HARDENING</span>`,
      `<b style="font-size:15px">Phase 3 - Hardening</b>`,
      `Section labels are mono-caps eyebrows - bold body is never a heading.`)}
    ${pair(
      `<span class="byline lg">by <b>Codefox</b></span>`,
      `<span class="byline lg">by <b style="color:${recallP.accent.light}">Codefox</b></span>`,
      `The byline is always ${core.type.display} 600 in the parent orange - one drop, never restyled.`)}
  </div>
</section>`;

/* ================= 6c · print register ================= */
const print = `
<section id="print">
  <p class="eyebrow">The medium register</p>
  <h2>Documents · the print voice</h2>
  <p class="lede">Color varies by <b>medium</b>, never by brand. On paper the system speaks ink on white: ${core.type.display} headings set tight and heavy, ${core.type.body} for reading, ${core.type.mono} for labels and code, and the orange only as a mark: a bar over a section, a bullet, a label. A4 by default. Branded PDFs ship from <code>tools/codefox-docs</code> - a token consumer, not a second brand.</p>
  <div class="pages">
    <figure class="pagefig"><div class="page cover">
      <span class="doc-head"><img src="${inline('codefox/wordmark-on-light.svg')}" height="11" alt="Codefox"><span>STATEMENT OF WORK</span></span>
      <span class="doc-rule"></span>
      <span class="doc-kicker">AUGUST 2026</span>
      <span class="doc-title">Pulse rollout,<br>phase three</span>
      <span class="doc-meta">Prepared for Perfume Co</span>
      <span class="doc-foot"><span>CODEFOX L.L.C-FZ · CODEFOX.AI</span><span>1 / 6</span></span>
    </div><figcaption>COVER · TYPE AND THE WORDMARK · NO ART</figcaption></figure>
    <figure class="pagefig"><div class="page">
      <span class="doc-head"><img src="${inline('codefox/wordmark-on-light.svg')}" height="11" alt="Codefox"><span>STATEMENT OF WORK</span></span>
      <span class="doc-bar"></span>
      <span class="doc-h1">Hardening sprints</span>
      <p class="doc-p">Two-week cycles with a fixed review gate. Every item leaves with tests, documentation, and a named owner.</p>
      <span class="doc-h2">Scope</span>
      <p class="doc-p">The console, the API surface, and the deploy path. Nothing enters mid-sprint.</p>
      <div class="doc-table"><span>ITEM</span><span>OWNER</span><span>GATE</span></div>
      <div class="doc-tr"><span>Auth hardening</span><span>SR</span><span>review</span></div>
      <div class="doc-tr"><span>Deploy dry-run</span><span>AC</span><span>sign-off</span></div>
      <span class="doc-foot"><span>CODEFOX L.L.C-FZ · CODEFOX.AI</span><span>4 / 6</span></span>
    </div><figcaption>BODY · ${core.type.display.toUpperCase()} 700 HEADINGS · ${core.type.body.toUpperCase()} FOR READING</figcaption></figure>
    <div class="print-rules">
      <div class="rulecard"><h3>The constants</h3><p>The fox mark and the three faces. Only the color register changes on paper.</p></div>
      <div class="rulecard"><h3>Orange is a mark</h3><p>${M.accent} draws a bar, a bullet or the fox; ${M.accentInk} carries orange text. Never a fill or a ground.</p></div>
      <div class="rulecard"><h3>One pipeline</h3><p>PDFs come from <code>tools/codefox-docs</code>. No hand-set documents.</p></div>
    </div>
  </div>
</section>`;

/* ================= 7 · icons ================= */
const PRODSET = [['pulse', 'PULSE'], ['probe', 'PROBE'], ['protocol', 'PROTOCOL'], ['admin', 'ADMIN']];
const FOXSET = [['fox-pulse', 'PULSE'], ['fox-probe', 'PROBE'], ['fox-protocol', 'PROTOCOL'], ['fox-admin', 'ADMIN']];
const markRow = (set, cls, withLockups) => `
  <div class="markset ${cls}">${set.map(([f, n]) => `
  <figure><div class="steps">
    <img src="${inline(`machine/${f}.svg`)}" width="128" height="128" alt="">
    <img src="${inline(`machine/${f}.svg`)}" width="48" height="48" alt="">
    <img src="${inline(`machine/${f}.svg`)}" width="16" height="16" alt="">
  </div><figcaption>CODEFOX ${n}</figcaption></figure>`).join('')}
    <figure><img src="${fox}" width="128" height="128" alt=""><figcaption>CODEFOX (PARENT)</figcaption></figure>
    <div class="tabstrip"><span class="striplabel">BROWSER TABS</span>
      ${set.map(([f, n]) => `<div class="tab"><img src="${inline(`machine/${f}.svg`)}" width="14" height="14" alt="">${n[0]}${n.slice(1).toLowerCase()}</div>`).join('')}
      <div class="tab"><img src="${fox}" width="14" height="14" alt="">codefox.ai</div></div>
    ${withLockups ? `<div class="lockstrip"><span class="striplabel">THE LOCKUPS</span>
      ${set.map(([, n]) => `<div class="lockchip lc-ink"><img src="${inline(`machine/${n.toLowerCase()}-lockup-on-ink.svg`)}" height="34" alt="CODEFOX ${n}"></div>`).join('')}
    </div>` : ''}
  </div>`;
const icons = `
<section id="icons">
  <style>.markset{display:none}.markset.on{display:contents}
  .msw{display:flex;gap:8px;align-items:center;margin:0 0 14px}
  .msw button{font-family:var(--brand-font-mono),monospace;font-size:10px;font-weight:400;letter-spacing:.14em;padding:6px 14px;border-radius:8px;border:1px solid var(--brand-machine-line);background:transparent;color:#85858F;cursor:pointer}
  .msw button.on{background:var(--brand-machine-accent);color:var(--brand-machine-tile);border-color:var(--brand-machine-accent)}
  .msw em{font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.12em;color:#85858F;font-style:normal;margin-left:8px}
  .lockstrip{display:flex;gap:14px;flex-wrap:wrap;align-items:center;margin:18px 0 4px}
  .lockreg{display:flex;gap:14px;flex-wrap:wrap;align-items:center;margin:14px 0}
  .lockchip{border-radius:10px;padding:12px 18px;display:inline-flex;align-items:center}
  .lc-ink{background:var(--brand-machine-ink)}
  .lc-light{background:var(--brand-den-ground-light);border:1px solid var(--brand-den-border-light)}
  .locknote{flex-basis:100%;color:var(--pg-muted);font-size:12.5px;max-width:680px;line-height:1.55;margin:6px 0 0}</style>
  <p class="eyebrow">Assets · marks</p>
  <h2>Iconography</h2>
  <p class="lede">The machine speaks in <b>instruments</b> - four glyphs, one 44-unit stroke physics (row ruling, 6 Aug 2026). The fox row - one head, four incisions - is the <b>reserve system</b>: complete, frozen as approved, kept behind the toggle. Plus the species heads of the den.</p>
  <div class="dark"><h3>The machine · 128 / 48 / 16
    <span class="msw"><button id="ms-glyph" class="on">GLYPHS · PRODUCTION</button><button id="ms-fox">FOXES · RESERVE</button><em>ROW RULED 6 AUG 2026</em></span></h3>
    ${markRow(PRODSET, 'set-glyph on', true)}
    ${markRow(FOXSET, 'set-fox', false)}
  </div>
  <script>(function(){var f=document.getElementById('ms-fox'),g=document.getElementById('ms-glyph');
  function pick(fox){document.querySelector('.set-fox').classList.toggle('on',fox);document.querySelector('.set-glyph').classList.toggle('on',!fox);
  f.classList.toggle('on',fox);g.classList.toggle('on',!fox);}
  f.addEventListener('click',function(){pick(true)});g.addEventListener('click',function(){pick(false)});})();</script>
  <h3>The den</h3>
  <figure class="denfig"><img src="${inline('den/fennec.svg')}" width="96" height="96" alt=""><figcaption>FENNEC <em>production vector</em></figcaption></figure>
  <figure class="denfig"><img src="${inline('den/arctic.svg')}" width="96" height="96" alt=""><figcaption>ARCTIC <em>production vector</em></figcaption></figure>
  <figure class="denfig"><img src="${inline('den/corsac.svg')}" width="96" height="96" alt=""><figcaption>CORSAC <em>production vector</em></figcaption></figure>
  <div class="lockstrip"><span class="striplabel">DEN LOCKUPS</span>
    ${denProducts.map(p => `<div class="lockchip lc-light"><img src="${inline(`den/${p.displayName.toLowerCase()}-lockup-on-light.svg`)}" height="26" alt=""></div>`).join('')}
  </div>
  <div class="rulegrid">
    <div class="rulecard"><h3>Tile</h3><p>Always ${M.tile}, radius 22%. The tile ships with the mark - never re-tile.</p></div>
    <div class="rulecard"><h3>One weight</h3><p>The production row carries one optical weight - the 44-unit stroke physics. Never restyle locally. (The reserve fox row keeps its incision physics, frozen.)</p></div>
    <div class="rulecard"><h3>16px</h3><p>The glyphs separate cleanly at 16 - four distinct silhouettes. Hand-pixeled favicon masters still ship with the migrations (production condition 3 - open).</p></div>
    <div class="rulecard"><h3>Never</h3><p>No recolors, no den hues on machine marks, no red fox for den products, no motif without its mark.</p></div>
  </div>
</section>`;

/* ================= 7b · construction (the geometry law, drawn) ================= */
// Constants from brand.md §4 "The geometry law" - lockup coordinate space:
// type size 100, baseline y=100, cap 70 (capline y=30, cap mid y=65);
// mark ink = 2.125*cap = 148.75 centered on the cap band (y -9.38..139.38);
// mark-to-type ink gap = 0.67*cap = 46.9; band pad 4; viewBox y -13.4 h 156.8.
const CG = {
  cap: 30, base: 100, mid: 65, markTop: -9.375, markBot: 139.375,
  monoCap: 37.79, // Fragment Mono cap top at 0.89x, measured from the shipped runs
};
const guide = (x1, y1, x2, y2, dash = '7 5') =>
  `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="var(--brand-machine-print-teal)" stroke-width="1.6" stroke-dasharray="${dash}" opacity=".65"/>`;
const tick = (x, y, v) => v
  ? `<line x1="${x - 7}" y1="${y}" x2="${x + 7}" y2="${y}" stroke="var(--brand-machine-print-teal)" stroke-width="1.6"/>`
  : `<line x1="${x}" y1="${y - 7}" x2="${x}" y2="${y + 7}" stroke="var(--brand-machine-print-teal)" stroke-width="1.6"/>`;
const clabel = (x, y, text, size, anchor = 'middle') =>
  `<text x="${x}" y="${y}" font-family="Fragment Mono,monospace" font-size="${size}" letter-spacing=".12em" fill="var(--brand-machine-print-teal)" text-anchor="${anchor}">${text}</text>`;
// horizontal measure: line + end ticks + label beneath
const measureH = (x1, x2, y, label, fs) =>
  `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="var(--brand-machine-print-teal)" stroke-width="1.6"/>${tick(x1, y, false)}${tick(x2, y, false)}${clabel((x1 + x2) / 2, y + fs * 1.7, label, fs)}`;
// vertical measure: line + end ticks + label left of it
const measureV = (y1, y2, x, label, fs) =>
  `<line x1="${x}" y1="${y1}" x2="${x}" y2="${y2}" stroke="var(--brand-machine-print-teal)" stroke-width="1.6"/>${tick(x, y1, true)}${tick(x, y2, true)}${clabel(x - 12, (y1 + y2) / 2 + fs * .35, label, fs, 'end')}`;

const lockupSkeleton = () => {
  // machine pulse lockup: w 1099.4, tile 0..148.75, type at 195.65,
  // CODEFOX ink 195.65..746.74, layer pen at 796.74 (0.5em after ink end)
  const W = 1099.4, tileR = 148.75, typeX = 195.65, cfEnd = 746.74, lyX = 796.74;
  const fs = 15;
  return `<svg viewBox="-235 -80 1640 350" role="img" aria-label="Lockup construction: cap band, mark box, and gap measures">
    <image x="0" y="-13.4" width="${W}" height="156.8" href="${inline('machine/pulse-lockup-on-light.svg')}"/>
    ${guide(-40, CG.cap, W + 180, CG.cap)}${clabel(W + 190, CG.cap + fs * .35, 'CAP', fs, 'start')}
    ${guide(-40, CG.base, W + 180, CG.base)}${clabel(W + 190, CG.base + fs * .35, 'BASELINE', fs, 'start')}
    ${guide(-40, CG.mid, W + 180, CG.mid, '2 6')}${clabel(W + 190, CG.mid + fs * .35, 'CAP MID', fs, 'start')}
    <rect x="0" y="${CG.markTop}" width="${tileR}" height="148.75" fill="none" stroke="var(--brand-machine-print-teal)" stroke-width="1.6" stroke-dasharray="7 5" opacity=".65"/>
    <circle cx="${tileR / 2}" cy="${CG.mid}" r="4" fill="none" stroke="var(--brand-machine-print-teal)" stroke-width="1.6"/>
    ${measureV(CG.markTop, CG.markBot, -28, '2.125 × CAP · INK', fs)}
    <line x1="${W + 35}" y1="${CG.monoCap}" x2="${W + 35}" y2="${CG.base}" stroke="var(--brand-machine-print-teal)" stroke-width="1.6"/>${tick(W + 35, CG.monoCap, true)}${tick(W + 35, CG.base, true)}
    ${clabel(W + 35, 126, '0.89 × CAP', fs)}
    ${measureH(tileR, typeX, 172, '0.67 CAP', fs)}
    ${measureH(cfEnd, lyX, 172, '0.5 EM', fs)}
    ${clabel(0, 232, 'MARK INK CENTERED ON CAP MID', fs, 'start')}
  </svg>`;
};

const denSkeleton = () => {
  // fennec lockup: w 886.8, head ink 0..160.67, type at 207.57
  const W = 886.8, headR = 160.67, typeX = 207.57;
  const fs = 14;
  return `<svg viewBox="-215 -75 1330 330" role="img" aria-label="Den lockup construction: the same skeleton with a species head">
    <image x="0" y="-13.4" width="${W}" height="156.8" href="${inline('den/fennec-lockup-on-light.svg')}"/>
    ${guide(-40, CG.cap, W + 100, CG.cap)}${clabel(W + 110, CG.cap + fs * .35, 'CAP', fs, 'start')}
    ${guide(-40, CG.base, W + 100, CG.base)}${clabel(W + 110, CG.base + fs * .35, 'BASELINE', fs, 'start')}
    ${guide(-40, CG.mid, W + 100, CG.mid, '2 6')}${clabel(W + 110, CG.mid + fs * .35, 'CAP MID', fs, 'start')}
    <rect x="0" y="${CG.markTop}" width="${headR}" height="148.75" fill="none" stroke="var(--brand-machine-print-teal)" stroke-width="1.6" stroke-dasharray="7 5" opacity=".65"/>
    ${measureV(CG.markTop, CG.markBot, -28, '2.125 × CAP · INK', fs)}
    ${measureH(headR, typeX, 172, '0.67 CAP', fs)}
    ${clabel(0, 226, 'INK BOX — THE MEASURED THING', fs, 'start')}
  </svg>`;
};

const tileConstruction = () => {
  const fs = 21;
  return `<svg viewBox="-160 -60 900 700" role="img" aria-label="Tile construction: 512 grid, radius 112, stroke 44">
    <image x="0" y="0" width="512" height="512" href="${inline('machine/pulse.svg')}"/>
    ${guide(256, -35, 256, 560)}${guide(-35, 256, 560, 256)}
    <circle cx="256" cy="256" r="7" fill="none" stroke="var(--brand-machine-print-teal)" stroke-width="2"/>
    <path d="M 0 112 A 112 112 0 0 1 112 0" fill="none" stroke="var(--brand-machine-print-teal)" stroke-width="3"/>
    <line x1="30" y1="30" x2="-14" y2="-14" stroke="var(--brand-machine-print-teal)" stroke-width="1.6"/>
    ${clabel(-20, -22, 'R 112', fs, 'end')}
    ${measureH(0, 512, 580, '512 · GLYPH INK CENTERED ON (256, 256)', fs)}
    <line x1="488" y1="322" x2="540" y2="352" stroke="var(--brand-machine-print-teal)" stroke-width="1.6"/>
    ${clabel(548, 360, 'STROKE 44', fs, 'start')}
  </svg>`;
};

const headConstruction = () => {
  // corsac master: viewBox 31.6 24.5 961.8 961.8; ink x 65.03..959.87 y 24.58..986.27
  const fs = 30;
  return `<svg viewBox="-270 -110 1560 1440" role="img" aria-label="Head box construction: ink-tight square, short axis centered">
    <rect x="31.6" y="24.5" width="961.8" height="961.8" fill="none" stroke="var(--brand-machine-print-teal)" stroke-width="2.6"/>
    <image x="31.6" y="24.5" width="961.8" height="961.8" href="${inline('den/corsac.svg')}"/>
    <rect x="65.03" y="24.58" width="894.84" height="961.69" fill="none" stroke="var(--brand-machine-print-teal)" stroke-width="2.6" stroke-dasharray="14 10" opacity=".65"/>
    ${guide(512.5, -60, 512.5, 1050, '4 12')}
    <line x1="31.6" y1="1060" x2="65.03" y2="1060" stroke="var(--brand-machine-print-teal)" stroke-width="2.4"/>${tick(31.6, 1060, false)}${tick(65.03, 1060, false)}
    <line x1="959.87" y1="1060" x2="993.4" y2="1060" stroke="var(--brand-machine-print-teal)" stroke-width="2.4"/>${tick(959.87, 1060, false)}${tick(993.4, 1060, false)}
    ${clabel(512.5, 1075, 'EQUAL SLACK', fs)}
    ${clabel(512.5, 1200, 'SQUARE BOX = INK LONG SIDE', fs)}
    ${clabel(512.5, 1255, 'SHORT AXIS CENTERED · ≤0.1 ROUNDING SLACK', fs)}
  </svg>`;
};

const clearspaceFigs = () => {
  const fs1 = 34, fs2 = 26;
  return `<div class="construct-pair">
  <svg viewBox="-460 -240 2040 830" role="img" aria-label="Wordmark clearspace: one cap height">
    <rect x="-103" y="-103" width="1317.2" height="425" fill="none" stroke="var(--brand-machine-print-teal)" stroke-width="3" stroke-dasharray="16 12" opacity=".65"/>
    <image x="0" y="0" width="1111.2" height="219" href="${inline('codefox/wordmark-on-light.svg')}"/>
    ${measureV(-103, 0, -140, '1 × CAP', fs1)}
    ${clabel(555.6, 440, 'CLEARSPACE = 1 CAP HEIGHT, ALL SIDES', fs1)}
    ${clabel(555.6, 495, 'CONSUMER-SIDE, NEVER BAKED IN', fs1)}
  </svg>
  <svg viewBox="-360 -190 1340 1105" role="img" aria-label="Tile clearspace: the corner radius">
    <rect x="-112" y="-112" width="736" height="736" fill="none" stroke="var(--brand-machine-print-teal)" stroke-width="2.4" stroke-dasharray="13 10" opacity=".65"/>
    <image x="0" y="0" width="512" height="512" href="${inline('machine/probe.svg')}"/>
    ${measureV(-112, 0, -140, 'R (112)', fs2)}
    ${clabel(256, 700, 'TILE CLEARSPACE = THE CORNER RADIUS', fs2)}
  </svg></div>`;
};

const construction = `
<section id="construction">
  <p class="eyebrow">The geometry law</p>
  <h2>Construction</h2>
  <p class="lede"><b>Ink over box:</b> every proportion, gap, centering and minimum measures the mark&rsquo;s ink - its painted extents - never its viewBox (ruled 6 Aug 2026). These drawings carry the constants; <code>scripts/compose.py</code> enforces them mechanically.</p>
  <h3>The lockup skeleton <span class="soft">one grammar for machine and den - drawn on CODEFOX PULSE</span></h3>
  <div class="construct">${lockupSkeleton()}</div>
  <h3>Same skeleton, species head <span class="soft">the head&rsquo;s ink box is what the grammar scales - trace padding never leaks in</span></h3>
  <div class="construct">${denSkeleton()}</div>
  <div class="construct-row">
    <div><h3>The tile</h3><div class="construct">${tileConstruction()}</div></div>
    <div><h3>Head boxes hug ink</h3><div class="construct">${headConstruction()}</div></div>
  </div>
  <h3>Clearspace <span class="soft">the consumer&rsquo;s job - assets ship no padding</span></h3>
  <div class="construct">${clearspaceFigs()}</div>
  <div class="rulegrid">
    <div class="rulecard"><h3>Ink over box</h3><p>ViewBoxes are framing. The moment a rule reads the box, its slack leaks into the render - the den heads once shipped at an 11% size spread this way.</p></div>
    <div class="rulecard"><h3>The constants</h3><p>Mark ink <b>2.125 × cap</b> on the cap-band midline; mark-to-type ink gap <b>0.67 × cap</b>; metadata at 0.89 × cap, 0.12em, 0.5em gap.</p></div>
    <div class="rulecard"><h3>Boxes hug ink</h3><p>Marks: square, ink-tight long axis, short axis centered (&le;0.1 slack). Lockups: horizontal ink-tight; vertical = type band &cup; mark ink.</p></div>
    <div class="rulecard"><h3>Tolerance</h3><p>Ink center within &plusmn;0.5% of box center. Verified with <code>getBBox</code> measurement, not by eye - and re-verified on every recut.</p></div>
  </div>
</section>`;

/* ================= 8 · attribution ================= */
const attribution = `
<section id="attribution">
  <p class="eyebrow">The contract</p>
  <h2>Attribution</h2>
  <p class="lede">Two registers, <b>never both in one view</b>. The byline is the default wherever text lives; the full wordmark anchors exactly once per property.</p>
  <div class="attr-grid">
    <figure class="attr-fig"><img src="${inline('lockups/byline.svg')}" height="22" alt="by Codefox"><figcaption>INLINE BYLINE · LIGHT</figcaption></figure>
    <figure class="attr-fig af-dark"><img src="${inline('lockups/byline-dark.svg')}" height="22" alt=""><figcaption>INLINE BYLINE · DARK</figcaption></figure>
    <div class="anchor-mock">
      <div class="anchor-page">· · ·</div>
      <div class="anchor-foot"><div class="mini-lockup"><img class="wm" src="${wordmarkInk}" height="15" alt="Codefox"></div><span class="foot-links">Privacy · Terms · Blog</span></div>
      <p class="anchor-cap">ANCHOR · FULL WORDMARK · ONCE PER PROPERTY · FOOTER BOTTOM-LEFT</p>
    </div>
  </div>
  <div class="rulegrid">
    <div class="rulecard"><h3>The byline</h3><p>&ldquo;<span class="byline">by <b>Codefox</b></span>&rdquo; - Codefox always ${core.type.display} 600 in ${M.accent}. One drop of parent color inside a sovereign palette.</p></div>
    <div class="rulecard"><h3>The anchor</h3><p>Site footer bottom-left + the app about screen. It <b>replaces</b> the byline there - never stacked.</p></div>
    <div class="rulecard"><h3>Sovereign zones</h3><p>Hero and nav belong to the product, always. Attribution never enters them.</p></div>
    <div class="rulecard"><h3>Who carries it</h3><p>Den + standalone products. The machine carries nothing - it is Codefox.</p></div>
  </div>
</section>`;

/* ================= 9 · illustrations ================= */
const states = [
  ['protocol', 'BLUEPRINT', 'The prototype - drawn, not yet built.', 'CODEFOX PROTOCOL · the fox, phased'],
  ['probe', 'MID-SCAN', 'Under the instruments - half wireframe, half real.', 'CODEFOX PROBE · the instrument that looks'],
  ['pulse', 'ALIVE', 'Rendered and running.', 'CODEFOX PULSE · the instrument that listens'],
  ['admin', 'SEALED', 'Hardened, gated, handed over.', 'CODEFOX ADMIN · the fox, gated'],
];
const illustrations = `
<section id="illustrations">
  <p class="eyebrow">Assets · story</p>
  <h2>Render states</h2>
  <p class="lede">The delivery story drawn - <b>&ldquo;prototypes become products&rdquo;</b> in four fixed frames, each belonging to the machine layer that does that work. For the /ecosystem page and pitch decks - <b>never as app icons</b>, never in product UI.</p>
  <div class="storyline">${states.map(([n, name, story, home], i) => `
    <figure class="frame"><span class="fnum">0${i + 1}</span>
      <img src="${inline(`illustrations/renderstate-${n}.png`)}" alt="${name.toLowerCase()} render state">
      <figcaption><b>${name}</b><span>${story}</span><em>${home}</em></figcaption></figure>`).join('')}
  </div>
  <h3>In context <span class="soft">the sequence is the sentence - it always reads left to right</span></h3>
  <div class="slide">
    <div><p class="s-eyebrow">CODEFOX · /ECOSYSTEM</p>
      <p class="s-line">Where AI prototypes become&nbsp;products.</p></div>
    <div class="s-strip">${states.map(([n], i) => `<img src="${inline(`illustrations/renderstate-${n}.png`)}" width="64" height="64" alt="">${i < 3 ? '<span class="s-arrow">→</span>' : ''}`).join('')}</div>
  </div>
  <div class="rulegrid">
    <div class="rulecard"><h3>Where they live</h3><p>The /ecosystem page and pitch decks - the parent does the bragging. Product surfaces use the marks, never these.</p></div>
    <div class="rulecard"><h3>The ground</h3><p>Frames ship full-bleed - blueprint on paper by design, the rest on ink. Place on ink or paper, never on accent fields.</p></div>
    <div class="rulecard"><h3>The order</h3><p>Blueprint → mid-scan → alive → sealed, always. Reordered frames tell a different story.</p></div>
  </div>
</section>`;

/* ================= 10 · voice ================= */
const voice = `
<section id="voice">
  <p class="eyebrow">Language</p>
  <h2>Voice &amp; naming</h2>
  <p class="lede">Copy is sales language - the company's go-to-market strategy governs claims; this section governs mechanics.</p>
  <div class="rulegrid">
    <div class="rulecard"><h3>The name</h3><p><b>Codefox</b>. Never a capital F mid-word, never hyphenated. Enforced by tests in this package.</p></div>
    <div class="rulecard"><h3>Never &ldquo;dev shop&rdquo;</h3><p>In formal or client-facing text: &ldquo;a senior-only software engineering firm&rdquo;.</p></div>
    <div class="rulecard"><h3>Site line</h3><p>&ldquo;Where AI prototypes <s>stay broken</s> <b>become products</b>.&rdquo; Door copy comes from the GTM&rsquo;s three doors.</p></div>
    <div class="rulecard"><h3>OPEN · entity string</h3><p>Three legal-entity strings ship today. One canonical string (owner: Anselm) then propagates to every footer.</p></div>
    <div class="rulecard"><h3>OPEN · kickers</h3><p>The document-kicker treatment (keep / rename / prune / delete) is with the founder; the print mock&rsquo;s kicker is provisional until the letter.</p></div>
    <div class="rulecard"><h3>OPEN · Admin&rsquo;s name</h3><p>Admin / Auth / Management consolidate to one name in the Admin migration (owner: Anselm).</p></div>
    <div class="rulecard"><h3>Resolved · Arctic</h3><p>Recall → <b>Arctic</b> (6 Aug 2026, blank slate - zero users). Den convention: species names + quiet descriptors. App id stays <code>recall</code>.</p></div>
  </div>
</section>`;

/* ================= 12 · rules ================= */
const rules = `
<section id="rules">
  <p class="eyebrow">The law</p>
  <h2>Rules</h2>
  <p class="lede">The short list that resolves arguments.</p>
  <div class="rulegrid laws">
    <div class="rulecard"><h3>01</h3><p>${M.accent} is the parent&rsquo;s. Den products never wear it as an accent.</p></div>
    <div class="rulecard"><h3>02</h3><p>The species picks the den product&rsquo;s name, mark, and palette; everything else stays the machine&rsquo;s design system.</p></div>
    <div class="rulecard"><h3>03</h3><p>Color varies by medium, never by brand: screen is ink + orange, print is ink on white with the orange only as a mark. The fox and the type are the constants.</p></div>
    <div class="rulecard"><h3>04</h3><p>Tokens win over prose. If any document disagrees with <code>tokens/*.json</code>, fix the document.</p></div>
    <div class="rulecard"><h3>05</h3><p>Independence scales with audience independence. The dial only turns outward.</p></div>
    <div class="rulecard"><h3>06</h3><p>Nothing ships hand-copied. Assets and values flow from this package or not at all.</p></div>
    <div class="rulecard"><h3>07</h3><p>Den products face the world at codefox.ai/&lt;product&gt; - the path is the attribution; their apps deploy on subdomains. The standalone owns its domain. Graduation is when a fox leaves.</p></div>
  </div>
</section>`;

/* ================= 11 · assets ================= */
const ASSETS = [
  ['codefox/fox.svg', 'the parent fox head - the one true vector', 'FINAL VECTOR', 'ink', [fox]],
  ['codefox/wordmark-on-{ink,light}.svg', 'the wordmark lockup - Montserrat 600 outlined + the fox', 'FINAL VECTOR', 'ink', [wordmarkInk]],
  ['machine/{pulse,probe,protocol,admin}.svg', 'the four machine marks - the glyph row (ruled 6 Aug 2026)', 'FINAL VECTOR', 'ink',
    machineProducts.map(p => inline(`machine/${p.id}.svg`))],
  ['machine/{pulse,probe,protocol,admin}-lockup-on-{ink,light}.svg', 'the layer lockups - glyph tile + the wordmark extended by mono metadata', 'FINAL VECTOR', 'ink', [inline('machine/protocol-lockup-on-ink.svg')]],
  ['machine/fox-{pulse,probe,protocol,admin}.svg', 'the fox reserve row - frozen as approved (row ruling: glyphs won)', 'RESERVE', 'ink',
    ['fox-protocol', 'fox-admin'].map(f => inline(`machine/${f}.svg`))],
  ['den/{fennec,arctic,corsac}-lockup-on-{light,dark}.svg', 'den word-pair lockups - the machine grammar mirrored', 'FINAL VECTOR', 'light', [inline('den/fennec-lockup-on-light.svg')]],
  ['lockups/byline{,-dark}.svg', 'the byline device - text as paths', 'FINAL VECTOR', 'light', [inline('lockups/byline.svg')]],
  ['den/fennec.svg', 'the Fennec species head', 'FINAL VECTOR', 'light', [inline('den/fennec.svg')]],
  ['den/arctic.svg', 'the Arctic species head', 'FINAL VECTOR', 'light', [inline('den/arctic.svg')]],
  ['den/corsac.svg', 'the Corsac species head', 'FINAL VECTOR', 'light', [inline('den/corsac.svg')]],
  ['tonecast/icon.png', 'Tonecast production icon - governed in its repos', 'PRODUCTION', 'light', [inline('tonecast/icon.png')]],
  ['illustrations/renderstate-*.png', 'the four render states - /ecosystem + decks', 'FINAL RASTER', 'light',
    ['protocol', 'probe', 'pulse', 'admin'].map(n => inline(`illustrations/renderstate-${n}.png`))],
];
const assetRow = ([path, role, status, ground, imgs]) => `
  <div class="arow"><div class="athumb${ground === 'ink' ? ' at-ink' : ''}">${imgs.map(i => `<img src="${i}" alt="">`).join('')}</div>
  <div class="ainfo"><code>${path}</code><span>${role}</span></div>
  <span class="astatus ${status.includes('PENDING') || status.includes('CANDIDATE') || status.includes('RESERVE') ? 'st-pend' : 'st-ok'}">${status}</span></div>`;
const assets = `
<section id="assets">
  <p class="eyebrow">The vault</p>
  <h2>Assets</h2>
  <p class="lede">Everything ships from <code>packages/brand/assets/</code> - nothing hand-copied <b>(law 06)</b>. Status tracked here.</p>
  <div class="avault">${ASSETS.map(assetRow).join('')}</div>
  <div class="callout">Open work, deferred by design: hand-pixeled 16px favicon masters, OG share templates. The vector column is complete - wordmark, den heads, machine marks, bylines.</div>
</section>`;

/* ================= page ================= */
const NAV = ['architecture', 'logo', 'color', 'type', 'space', 'motion', 'components', 'dodont', 'print', 'icons', 'construction', 'attribution', 'illustrations', 'voice', 'assets', 'rules'];
const NAVLABEL = { dodont: 'do / don&rsquo;t' };

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Codefox Design System</title>
<link href="https://fonts.googleapis.com/css2?family=Sora:wght@500;600;700&family=Source+Sans+3:wght@400;500;600&family=Fragment+Mono&family=Instrument+Serif&family=Geist+Mono&family=Montserrat:wght@600&display=swap" rel="stylesheet">
<link href="https://api.fontshare.com/v2/css?f[]=satoshi@400,500&display=swap" rel="stylesheet">
<style>${coreCss}
/* ---- page chrome: uses the tokens it documents ---- */
:root{--pg-ground:var(--brand-den-ground-light);--pg-surface:var(--brand-den-surface-light);--pg-border:var(--brand-den-border-light);--pg-ink:var(--brand-den-ink-light);--pg-soft:#5E584F;--pg-muted:#726D67;--pg-tint:#FBF5EC;--pg-shared:#F6F1E7;--pg-eyebrow:var(--brand-machine-accent-ink);--pg-line:#C9BFAE;--pg-codebg:rgba(0,0,0,.06);--pg-swline:rgba(0,0,0,.14);--pg-dont:#B23A2E}
html[data-theme=dark]{--pg-ground:var(--brand-den-ground-dark);--pg-surface:var(--brand-den-surface-dark);--pg-border:var(--brand-den-border-dark);--pg-ink:var(--brand-den-ink-dark);--pg-soft:#C9C0B2;--pg-muted:#9E9689;--pg-tint:var(--brand-den-surface-dark);--pg-shared:#262218;--pg-eyebrow:var(--brand-machine-accent);--pg-line:#4A443A;--pg-codebg:rgba(255,255,255,.09);--pg-swline:rgba(255,255,255,.16);--pg-dont:#D96C5F}
@media (prefers-color-scheme:dark){html:not([data-theme=light]){--pg-ground:var(--brand-den-ground-dark);--pg-surface:var(--brand-den-surface-dark);--pg-border:var(--brand-den-border-dark);--pg-ink:var(--brand-den-ink-dark);--pg-soft:#C9C0B2;--pg-muted:#9E9689;--pg-tint:var(--brand-den-surface-dark);--pg-shared:#262218;--pg-eyebrow:var(--brand-machine-accent);--pg-line:#4A443A;--pg-codebg:rgba(255,255,255,.09);--pg-swline:rgba(255,255,255,.16);--pg-dont:#D96C5F}}
/* specimens keep their true grounds - pin their ink so page-theme flips never bleed in */
.b-den,.b-solo,.tf-den,.tf-solo,.d-card,.e-den,.pv,.attr-fig,.solo-spec,.mini-doc,.page,.construct{color:var(--brand-den-ink-light)}
/* construction drawings: white drafting ground, teal guides */
.construct{background:var(--brand-den-surface-light);border:1px solid var(--brand-den-border-light);border-radius:14px;padding:22px 26px}
.construct svg{display:block;width:100%;height:auto}
.construct-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px;align-items:start}
.construct-pair{display:grid;grid-template-columns:3fr 2fr;gap:34px;align-items:center}
@media (max-width:760px){.construct-pair{grid-template-columns:1fr}}
nav .theme{margin-left:auto;background:none;border:1px solid var(--brand-machine-line);color:var(--brand-machine-foreground);border-radius:7px;font-size:13px;line-height:1;padding:5px 9px;cursor:pointer}
nav .theme:hover{border-color:var(--brand-machine-accent);color:var(--brand-machine-accent)}
*{box-sizing:border-box}
:focus-visible{outline:2px solid var(--brand-machine-accent);outline-offset:2px}
.sk-den :focus-visible{outline-color:var(--brand-danger)}
html{scroll-behavior:smooth}
body{margin:0;font-synthesis:none;font-family:var(--brand-font-body),sans-serif;background:var(--pg-ground);color:var(--pg-ink);font-size:15px;line-height:1.6;-webkit-font-smoothing:antialiased}
b,strong{font-weight:600}
code{font-family:var(--brand-font-mono),monospace;font-size:.85em;background:var(--pg-codebg);padding:1px 5px;border-radius:5px}
nav{position:sticky;top:0;z-index:10;display:flex;flex-wrap:wrap;align-items:center;gap:8px 20px;min-height:56px;padding:8px 40px;background:var(--brand-machine-ink);border-bottom:1px solid var(--brand-machine-line)}
nav .brand{display:flex;align-items:center;gap:10px;margin-right:10px}
nav .brand img{height:19px;width:auto;display:block}
nav .brand small{font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.18em;color:#85858F;border-left:1px solid var(--brand-machine-line);padding-left:10px}
nav a{color:var(--brand-machine-foreground);opacity:.72;font-family:var(--brand-font-mono),monospace;font-size:10px;letter-spacing:.14em;text-decoration:none;text-transform:uppercase}
nav a:hover{opacity:1;color:var(--brand-machine-accent)}
header.hero{background:var(--brand-machine-ink);color:var(--brand-machine-foreground);padding:66px 40px 60px}
.hero-inner{max-width:1140px;margin:0 auto;display:flex;gap:40px;align-items:center;flex-wrap:wrap}
.hero-inner>img{width:118px;height:118px}
.hero .eyebrow{color:var(--brand-machine-accent);margin-bottom:12px;font-size:11px;letter-spacing:.2em}
.hero h1{font-family:var(--brand-font-display),sans-serif;font-weight:700;font-size:46px;letter-spacing:-.02em;line-height:1.08;margin:0 0 12px}
.hero p{color:#A1A1AA;max-width:46em;margin:0;font-size:16px}
.hero code{background:rgba(255,255,255,.08)}
section{max-width:1140px;margin:0 auto;padding:58px 40px;border-bottom:1px solid var(--pg-border);scroll-margin-top:74px}
.eyebrow{font-family:var(--brand-font-mono),monospace;font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:var(--pg-eyebrow);margin:0 0 12px}
h2{font-family:var(--brand-font-display),sans-serif;font-weight:600;font-size:30px;letter-spacing:-.01em;margin:0 0 10px}
h3{font-family:var(--brand-font-mono),monospace;font-weight:400;font-size:11px;letter-spacing:.18em;text-transform:uppercase;opacity:.62;margin:34px 0 14px}
.mockh,.rulecard h3{font-family:var(--brand-font-display),sans-serif;font-weight:600;font-size:15px;letter-spacing:0;text-transform:none;opacity:1;margin:0 0 6px}
p{line-height:1.6;margin:0 0 12px}
.lede{font-size:16.5px;max-width:62ch;color:var(--pg-soft);margin-bottom:28px}
.soft{font-family:var(--brand-font-body),sans-serif;font-weight:400;font-size:11.5px;color:var(--pg-muted);letter-spacing:.02em;text-transform:none}
.callout{background:var(--pg-tint);border:1px solid var(--pg-border);border-radius:10px;padding:14px 18px;font-size:13.5px;color:var(--pg-soft);margin-top:28px;max-width:none}
/* tree */
.tree-root{display:flex;gap:16px;align-items:center;background:var(--brand-machine-ink);border-radius:14px;padding:18px 28px;width:fit-content;margin:0 auto}
img.wm{display:block;width:auto}
.rootsub{font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.2em;color:var(--brand-machine-accent)}
.tree-stem{width:1px;height:26px;background:var(--pg-line);margin:0 auto}
.tree-rail{position:relative;height:22px}
.tree-rail::before{content:"";position:absolute;left:16.66%;right:16.66%;top:0;height:1px;background:var(--pg-line)}
.tree-rail i{position:absolute;top:0;width:1px;height:22px;background:var(--pg-line)}
.tree-rail i:nth-child(1){left:16.66%}.tree-rail i:nth-child(2){left:50%}.tree-rail i:nth-child(3){left:83.33%}
.tree-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:16px}
.branch{border-radius:14px;padding:22px;border:1px solid var(--pg-border);display:flex;flex-direction:column}
.branch .tag{font-family:var(--brand-font-mono),monospace;font-size:10.5px;letter-spacing:.18em;text-transform:uppercase;margin:0 0 8px}
.branch .test{font-size:12.5px;font-style:italic;color:#726D67;margin:0 0 4px}
.branch .attr-line{font-size:12px;margin:0 0 6px;color:#5E584F}
.branch .dom{font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.14em;margin:0 0 16px;color:#726D67}
.b-machine .dom{color:#85858F}
.b-machine{background:var(--brand-machine-ink);color:var(--brand-machine-foreground)}
.b-machine .tag{color:var(--brand-machine-accent)}
.b-machine .test{color:#85858F}.b-machine .attr-line{color:#A1A1AA}
.b-den{background:var(--brand-den-surface-light)}
.b-den .tag{color:var(--brand-machine-accent-ink)}
.b-solo{background:#EEF1F7}.b-solo .tag{color:#1C2A47}
.chips{display:flex;flex-direction:column;gap:8px}
.chip{display:flex;gap:10px;align-items:center;font-family:var(--brand-font-mono),monospace;font-size:10.5px;letter-spacing:.08em;background:rgba(127,127,127,.09);border-radius:9px;padding:7px 11px}
.chip img{background:none}
.b-den .chip{background:var(--brand-den-surface-light);border:1px solid var(--brand-den-border-light)}
.chip .vd{margin-left:auto}
.chip .chip-dorm{margin-left:auto;font-size:9.5px;letter-spacing:.12em;font-weight:400;color:#726D67;border:1px solid var(--brand-den-border-light);border-radius:5px;padding:1px 6px}
.chip .chip-dorm+.vd{margin-left:0}
.vd{width:10px;height:10px;border-radius:50%;flex:none}
.vd-line{box-shadow:inset 0 0 0 1px rgba(0,0,0,.14)}
.voice{display:flex;gap:7px;align-items:center;margin-top:auto;padding-top:12px;border-top:1px solid rgba(127,127,127,.22);font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.1em;color:#726D67}
.branch .chips,.branch .solo-spec{margin-bottom:16px}
.voice span{margin-left:3px}
.b-machine .voice{color:#85858F}
.solo-spec{background:var(--brand-den-surface-light);border:1px solid #D9DEEA;border-radius:10px;padding:20px 18px 16px;display:flex;flex-direction:column;gap:9px;align-items:flex-start}
.tc-lockup{display:flex;gap:13px;align-items:center}
.tc-lockup img{border-radius:10px;display:block}
.tc-word{font-family:'Instrument Serif',Georgia,serif;font-size:36px;line-height:1;color:#1C2A47}
.solo-note{font-size:11px;line-height:1.55;color:#5E584F;margin:12px 0 0}
.dial{display:flex;gap:12px;align-items:center;flex-wrap:wrap;justify-content:center;margin-top:28px;font-family:var(--brand-font-mono),monospace;font-size:10.5px;letter-spacing:.12em}
.dial>span{width:100%;text-align:center;font-size:9.5px;letter-spacing:.2em;color:var(--pg-muted)}
.dial-track{display:flex;width:min(680px,100%);position:relative;margin:2px 0}
.dial-track::before{content:"";position:absolute;left:12.5%;right:12.5%;top:5px;height:1px;background:var(--pg-line)}
.stop{flex:1;display:flex;flex-direction:column;align-items:center;gap:9px;position:relative}
.stop b{width:11px;height:11px;border-radius:50%;background:var(--pg-ground);border:2px solid var(--brand-machine-accent);box-sizing:border-box}
.stop:last-child b{background:var(--brand-machine-accent)}
.stop span{font-size:10px;letter-spacing:.12em;text-align:center;font-weight:400}
.dial em{width:100%;text-align:center;color:var(--pg-muted);font-family:var(--brand-font-body),sans-serif;font-size:12px;font-style:italic;letter-spacing:0}
/* logo */
.logo-stage{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:16px}
.logo-tile{border-radius:14px;padding:36px 20px 18px;display:flex;flex-direction:column;align-items:center;justify-content:space-between;gap:22px;min-height:220px}
.logo-tile>span{font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.16em}
.lt-ink{background:var(--brand-machine-ink);color:#85858F}
.lt-paper{background:var(--brand-den-surface-light);border:1px solid var(--brand-den-border-light);color:#726D67}
.big-lockup{display:flex;align-items:center;gap:16px;flex:1}
.rulegrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px;margin-top:24px}
.rulecard{background:var(--pg-surface);border:1px solid var(--pg-border);border-radius:12px;padding:16px 18px;font-size:13px;color:var(--pg-soft)}
.rulecard p{margin:0}
.laws .rulecard h3{color:var(--brand-machine-accent);font-family:var(--brand-font-mono),monospace;font-size:12px;font-weight:400;margin-bottom:6px}
.dontrow{display:flex;gap:18px;flex-wrap:wrap}
.dont{display:flex;flex-direction:column;align-items:center;gap:8px;font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.14em;color:var(--pg-dont);text-transform:uppercase}
.dont-frame{width:92px;height:92px;padding:10px;box-sizing:border-box;background:var(--brand-machine-ink);border-radius:14px;display:flex;align-items:center;justify-content:center;overflow:hidden;position:relative}
.dont-frame:after{content:"";position:absolute;inset:0;background:linear-gradient(to top right,transparent 47.5%,var(--pg-dont) 48.5%,var(--pg-dont) 51.5%,transparent 52.5%)}
.respell{font-family:'Montserrat',sans-serif;font-weight:600;letter-spacing:.067em;color:var(--brand-machine-foreground);font-size:16px}
/* color */
.swatches{display:flex;flex-wrap:wrap;gap:14px}
.sw{width:126px;font-family:var(--brand-font-mono),monospace;font-size:10px;line-height:1.5}
.sw .c{height:64px;border-radius:10px;border:1px solid var(--pg-swline);margin-bottom:7px}
.sw b{display:block;font-weight:400}
.sw span{opacity:.85}
.sw em{display:block;font-style:normal;color:var(--pg-muted);font-family:var(--brand-font-body),sans-serif;font-size:10.5px;line-height:1.45;margin-top:3px;letter-spacing:0}
/* type families */
.typefam{display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:16px;margin-bottom:34px}
.tf{border-radius:14px;padding:22px;border:1px solid var(--pg-border);display:flex;flex-direction:column}
.tf .tag{font-family:var(--brand-font-mono),monospace;font-size:10.5px;letter-spacing:.18em;text-transform:uppercase;margin:0 0 18px}
.tf-display{font-size:40px;line-height:1.05}
.tf-body{font-size:14.5px;line-height:1.55;margin:16px 0 0;max-width:30ch}
.tf-mono{font-size:11px;letter-spacing:.1em;margin-top:16px}
.tf-face{display:block;font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.12em;color:#726D67;margin-top:5px}
.tf-badge{margin-top:18px;width:fit-content;font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.14em;padding:5px 9px;border-radius:6px;background:rgba(127,127,127,.12)}
.tf-machine{background:var(--brand-machine-ink);color:var(--brand-machine-foreground)}
.tf-machine .tag{color:var(--brand-machine-accent)}
.tf-machine .tf-face{color:#85858F}
.tf-den{background:var(--brand-den-surface-light)}
.tf-den .tag{color:var(--brand-machine-accent-ink)}
.tf-solo{background:#EEF1F7}
.tf-solo .tag{color:#1C2A47}
.tf-solo .tf-display,.tf-solo .tf-body,.tf-solo .tf-mono{color:#1C2A47}
/* register map */
.regmap{width:100%;border-collapse:collapse;margin-top:24px;font-size:13px;background:var(--pg-surface);border:1px solid var(--pg-border);border-radius:14px;overflow:hidden}
.regmap th{font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.14em;font-weight:400;text-align:left;padding:12px 16px;color:var(--pg-muted);border-bottom:1px solid var(--pg-border)}
.regmap td{padding:12px 16px;border-bottom:1px solid var(--pg-border);vertical-align:middle}
.regmap tr:last-child td{border-bottom:none}
.regmap td:first-child{font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.16em;color:var(--pg-muted);width:110px}
.regmap td.shared{background:var(--pg-shared)}
.regmap .vd{display:inline-block;vertical-align:middle;margin-right:7px;box-shadow:inset 0 0 0 1px var(--pg-swline)}
.regmap .vd+.vd{margin-left:-3px}
/* type scale */
.tscale{border:1px solid var(--pg-border);border-radius:14px;background:var(--pg-surface);overflow:hidden}
.trow{display:grid;grid-template-columns:230px 1fr;gap:24px;align-items:center;padding:16px 24px;border-bottom:1px solid var(--pg-border)}
.trow:last-child{border-bottom:none}
.tmeta{display:flex;flex-direction:column;gap:2px;font-size:11px;color:var(--pg-muted)}
.tmeta b{color:var(--pg-ink);font-size:12.5px;font-family:var(--brand-font-body),sans-serif}
.tmeta code{width:fit-content;font-size:9.5px}
.tsample{overflow:hidden}
/* space */
.sprow{display:flex;gap:24px;align-items:flex-end;flex-wrap:wrap}
.sp{display:flex;flex-direction:column;gap:6px;align-items:center;font-family:var(--brand-font-mono),monospace;font-size:10px}
.spbar{height:36px;background:var(--brand-machine-accent);border-radius:3px}
.radrow,.elevrow{display:flex;gap:24px;flex-wrap:wrap}
.rad{display:flex;flex-direction:column;gap:9px;align-items:center;font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.08em}
.radbox{width:84px;height:84px;background:var(--pg-surface);border:2px solid var(--brand-machine-accent)}
.elev{width:230px;border-radius:12px;padding:16px;font-size:11.5px;display:flex;flex-direction:column;gap:6px}
.elev b{font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.14em;font-weight:400}
.e-machine{background:var(--brand-machine-ink);color:#A1A1AA;border:1px solid var(--brand-machine-line)}
.e-machine b{color:var(--brand-machine-accent)}
.e-den{background:var(--brand-den-surface-light);color:#726D67;border:1px solid var(--brand-den-border-light)}
/* components */
.skins{display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:16px}
.skin{border-radius:14px;padding:24px}
.skin-label{font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.16em;margin:0 0 18px}
.sk-machine{background:var(--brand-machine-ink);color:var(--brand-machine-foreground)}
.sk-machine .skin-label{color:var(--brand-machine-accent)}
.sk-machine code{background:rgba(255,255,255,.09)}
.mock-nav{display:flex;gap:10px;align-items:center;background:#111;border:1px solid var(--brand-machine-line);border-radius:10px;padding:9px 14px;font-family:var(--brand-font-display),sans-serif;font-size:12px;letter-spacing:.12em;margin-bottom:14px}
.mock-nav i{flex:1}
.mock-nav a{color:#A1A1AA;font-family:var(--brand-font-body),sans-serif;font-size:12px;letter-spacing:0}
.mock-card{background:#111;border:1px solid var(--brand-machine-line);border-radius:12px;padding:18px}
.m-eyebrow{font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.16em;color:var(--brand-machine-accent);margin:0 0 8px}
.m-body{font-size:13px;color:#A1A1AA;margin:0 0 14px}
.btnrow{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
button{font-family:var(--brand-font-body),sans-serif;font-size:13px;font-weight:600;border-radius:8px;padding:9px 16px;cursor:pointer;border:none}
.btn-primary{background:var(--brand-machine-accent);color:var(--brand-machine-foreground)}
.btn-ghost{background:transparent;color:var(--brand-machine-foreground);border:1px solid var(--brand-machine-line)}
.mock-row{display:flex;gap:10px;margin-top:14px;align-items:center}
.m-input{background:#111;border:1px solid var(--brand-machine-line);border-radius:8px;color:#A1A1AA;font-family:var(--brand-font-mono),monospace;font-size:11px;padding:9px 12px;flex:1}
.m-badge{font-family:var(--brand-font-mono),monospace;font-size:9px;letter-spacing:.12em;color:#4ADE80;border:1px solid #2A3B2E;border-radius:99px;padding:4px 10px}
.tokens-used{font-size:10.5px;color:#726D67;margin:16px 0 0}
.sk-machine .tokens-used{color:#85858F}
.sk-den{background:var(--brand-den-ground-light);border:1px solid var(--brand-den-border-light)}
.sk-den .skin-label{color:var(--brand-machine-accent-ink)}
.d-card{background:var(--brand-den-surface-light);border:1px solid var(--brand-den-border-light);border-radius:12px;padding:18px;box-shadow:0 1px 2px rgba(34,31,26,.06)}
.d-eyebrow{font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.14em;margin:0 0 8px}
.d-body{font-size:13px;color:#5E584F;margin:0 0 14px}
.d-primary{color:var(--brand-den-surface-light)}
.d-secondary{background:transparent;border:1px solid var(--brand-den-border-light);color:var(--brand-den-ink-light)}
.d-foot{display:flex;justify-content:space-between;align-items:center;margin-top:14px;border-top:1px solid var(--brand-den-border-light);padding-top:12px}
.pill{border-radius:99px;padding:3px 11px;font-size:11px;font-weight:600}
.byline{font-size:11.5px;color:#726D67}
.anchor-foot .byline,.mini-ink .byline{color:#9C9186}
.byline b{font-family:var(--brand-font-display),sans-serif;color:var(--brand-machine-accent);font-weight:600}
/* icons */
.dark{background:var(--brand-machine-ink);color:var(--brand-machine-foreground);border-radius:16px;padding:26px 28px 18px;margin:6px 0 10px}
.dark h3{color:var(--brand-machine-accent);opacity:1;margin-top:0}
.dark figcaption{opacity:.66}
figure{display:inline-flex;flex-direction:column;align-items:center;gap:10px;margin:0 22px 22px 0;vertical-align:top}
figure img{align-self:center;max-width:100%}
figcaption{font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.16em;opacity:.72;text-align:center}
figcaption em{display:block;font-style:normal;opacity:.6;margin-top:3px;font-size:9.5px}
.steps{display:flex;align-items:flex-end;gap:14px}
.tabstrip{display:flex;gap:8px;align-items:center;margin-top:8px;border-top:1px solid var(--brand-machine-line);padding-top:16px;flex-wrap:wrap}
.striplabel{font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.16em;color:#85858F;margin-right:8px}
.tab{display:flex;gap:7px;align-items:center;background:#1C1917;border:1px solid var(--brand-den-border-dark);border-radius:8px 8px 0 0;padding:6px 13px;font-size:11.5px;color:#A1A1AA;font-family:var(--brand-font-body),sans-serif}
.denfig img{background:var(--brand-den-surface-light);border:1px solid var(--brand-den-border-light);border-radius:16px;padding:10px;object-fit:contain}
/* attribution */
.attr-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px}
.attr-fig{margin:0;background:var(--brand-den-surface-light);border:1px solid var(--brand-den-border-light);border-radius:12px;padding:28px 20px;display:flex;flex-direction:column;gap:16px;align-items:center;justify-content:center}
.af-dark{background:var(--brand-machine-ink);border-color:var(--brand-machine-line)}
.af-dark figcaption{color:#A1A1AA;opacity:1}
.anchor-mock{display:flex;flex-direction:column;border:1px solid var(--pg-border);border-radius:12px;overflow:hidden}
.anchor-page{flex:1;background:var(--brand-den-surface-light);color:#C9BFAE;display:flex;align-items:center;justify-content:center;font-size:20px;min-height:64px}
.anchor-foot{background:var(--brand-machine-ink);display:flex;justify-content:space-between;align-items:center;padding:13px 16px}
.mini-lockup{display:flex;gap:8px;align-items:center}
.foot-links{font-size:10px;color:#85858F}
.anchor-cap{padding:10px 12px;background:var(--brand-den-surface-light);border-top:1px solid var(--brand-den-border-light);color:#726D67;font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.14em;margin:0;text-align:center}
/* story */
.storyline{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:16px;margin-bottom:8px}
.frame{margin:0;position:relative}
.frame img{width:100%;height:auto;border-radius:14px;display:block}
.fnum{position:absolute;top:10px;left:10px;font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.12em;color:var(--brand-machine-accent);background:var(--brand-machine-tile);padding:3px 7px;border-radius:6px}
.frame figcaption{display:flex;flex-direction:column;gap:3px;margin-top:10px}
.frame figcaption b{font-family:var(--brand-font-mono),monospace;font-size:10px;letter-spacing:.16em;font-weight:400}
.frame figcaption span{font-family:var(--brand-font-body),sans-serif;font-size:12px;letter-spacing:0;color:var(--pg-soft)}
.frame figcaption em{font-family:var(--brand-font-mono),monospace;font-style:normal;font-size:9.5px;letter-spacing:.12em;color:var(--pg-muted)}
.slide{background:var(--brand-machine-ink);border-radius:14px;padding:34px 36px;display:flex;gap:30px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin-bottom:28px}
.s-eyebrow{font-family:var(--brand-font-mono),monospace;font-size:9px;letter-spacing:.2em;color:var(--brand-machine-accent);margin:0 0 10px}
.s-line{font-family:var(--brand-font-display),sans-serif;font-weight:600;font-size:26px;line-height:1.15;color:var(--brand-machine-foreground);margin:0;max-width:14em}
.s-strip{display:flex;gap:8px;align-items:center}
.s-strip img{border-radius:9px;display:block}
.s-arrow{font-family:var(--brand-font-mono),monospace;font-size:13px;color:var(--brand-machine-accent)}
footer{max-width:1140px;margin:0 auto;padding:28px 40px 44px;font-family:var(--brand-font-mono),monospace;font-size:10px;letter-spacing:.12em;opacity:.55;display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px}
/* motion */
.durrow{display:flex;flex-direction:column;gap:12px;margin-bottom:8px}
.dur{display:flex;align-items:center;gap:14px;font-size:12.5px}
.durbar{height:10px;border-radius:5px;background:var(--brand-machine-accent);flex:none}
.dur b{font-family:var(--brand-font-mono),monospace;font-size:11px;font-weight:400;width:48px;flex:none}
.dur span{color:var(--pg-muted)}
.demo-m{transition:filter .08s ease-out,transform .08s ease-out}
.demo-m:hover{filter:brightness(1.12);transform:translateY(-1px)}
.demo-d{transition:filter .15s ease-out,transform .15s ease-out}
.demo-d:hover{filter:brightness(1.08);transform:translateY(-1px)}
@media (prefers-reduced-motion:reduce){.demo-m,.demo-d{transition:none}html{scroll-behavior:auto}}
/* do/don't */
.pairs{display:grid;grid-template-columns:repeat(auto-fit,minmax(350px,1fr));gap:16px}
.pair{border:1px solid var(--pg-border);border-radius:14px;background:var(--pg-surface);padding:14px;display:grid;grid-template-columns:1fr 1fr;gap:10px}
.paircap{grid-column:1/-1;font-size:11.5px;color:var(--pg-soft);margin:4px 2px 0}
.pv{border-radius:10px;border:1px solid var(--brand-den-border-light);background:var(--brand-den-ground-light);padding:12px;min-height:96px;display:flex;flex-direction:column;gap:10px;align-items:flex-start;justify-content:center}
.pvtag{font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.16em;padding:2px 7px;border-radius:5px}
.ok{background:#E3EFEA;color:#28695A}.no{background:#F5E4E2;color:#B53328}
.mini-btn{border:none;border-radius:8px;padding:8px 14px;color:var(--brand-den-surface-light);font-family:var(--brand-font-body),sans-serif;font-size:12.5px;font-weight:500}
.mini-ink{background:var(--brand-machine-ink);border-radius:8px;padding:12px 14px;width:100%;display:flex;gap:10px;align-items:center;justify-content:space-between}
.mini-ink img{display:block}
.mini-flat{border:1px solid var(--brand-machine-line);border-radius:7px;padding:7px 11px;color:#A1A1AA;font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.1em;background:#111}
.mini-doc{background:var(--brand-den-surface-light);border:1px solid var(--brand-den-border-light);border-radius:8px;padding:12px 14px;width:100%;display:flex;flex-direction:column;gap:7px}
.mini-head{font-family:var(--brand-font-display),sans-serif;font-weight:700;font-size:14px;letter-spacing:-.02em;color:var(--brand-machine-ink)}
.mini-bar{height:2px;width:18px;background:var(--brand-machine-accent)}
.mini-fill{background:var(--brand-machine-accent);color:#fff;padding:3px 8px;border-radius:3px}
.mini-line{height:1px;background:var(--brand-den-border-light);width:80%}
.m-eyebrow-x{font-family:var(--brand-font-mono),monospace;font-size:10px;letter-spacing:.16em;color:var(--brand-machine-accent-ink)}
.byline.lg{font-size:14px}
/* print register */
.pages{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px;align-items:start}
.pagefig{margin:0}
.page{aspect-ratio:1/1.414;background:var(--brand-den-surface-light);border:1px solid var(--brand-den-border-light);border-radius:6px;box-shadow:0 1px 2px rgba(34,31,26,.06);padding:26px 24px;display:flex;flex-direction:column;gap:9px;align-items:flex-start}
.page .doc-foot,.page .doc-table,.page .doc-tr{align-self:stretch}
.page.cover{gap:13px}
.doc-head{align-self:stretch;display:flex;justify-content:space-between;align-items:flex-end;padding-bottom:5px;border-bottom:1px solid var(--brand-den-border-light);font-family:var(--brand-font-mono),monospace;font-size:6px;letter-spacing:.12em;color:#8A8378}
.doc-head img{display:block}
.page.cover .doc-rule{margin-top:auto}
.doc-rule{height:2px;width:30px;background:var(--brand-machine-accent)}
.doc-kicker{font-family:var(--brand-font-mono),monospace;font-size:7.5px;letter-spacing:.14em;color:var(--brand-machine-accent-ink)}
.doc-title{font-family:var(--brand-font-display),sans-serif;font-weight:700;font-size:25px;line-height:1.05;letter-spacing:-.04em;color:var(--brand-machine-ink)}
.doc-meta{font-size:10px;color:#6B645A;margin-bottom:10px}
.doc-bar{height:2px;width:16px;background:var(--brand-machine-accent);margin-top:8px}
.doc-h1{font-family:var(--brand-font-display),sans-serif;font-weight:700;font-size:15px;letter-spacing:-.025em;color:var(--brand-machine-ink)}
.doc-h2{font-family:var(--brand-font-display),sans-serif;font-weight:600;font-size:11px;letter-spacing:-.01em;color:var(--brand-machine-ink);margin-top:5px}
.doc-p{font-size:9.5px;line-height:1.5;color:var(--brand-den-ink-light);margin:0}
.doc-table{display:grid;grid-template-columns:2fr 1fr 1fr;font-family:var(--brand-font-mono),monospace;font-size:6.5px;letter-spacing:.1em;color:#6B645A;border-bottom:1px solid var(--brand-machine-ink);padding:4px 0;margin-top:5px}
.doc-tr{display:grid;grid-template-columns:2fr 1fr 1fr;font-size:9px;color:var(--brand-den-ink-light);padding:5px 0;border-bottom:1px solid var(--brand-den-border-light)}
.doc-tr span:first-child{font-weight:600;color:var(--brand-machine-ink)}
.doc-foot{margin-top:auto;display:flex;justify-content:space-between;align-items:center;font-family:var(--brand-font-mono),monospace;font-size:6px;letter-spacing:.1em;color:#8A8378}
.pagefig figcaption{font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.16em;color:var(--pg-muted);text-align:center;margin-top:10px}
.print-rules{display:flex;flex-direction:column;gap:12px}
/* asset vault */
.avault{border:1px solid var(--pg-border);border-radius:14px;background:var(--pg-surface);overflow:hidden}
.arow{display:flex;gap:18px;align-items:center;padding:13px 18px;border-bottom:1px solid var(--pg-border)}
.arow:last-child{border-bottom:none}
.athumb{display:flex;gap:8px;align-items:center;justify-content:center;min-width:130px;padding:8px 10px;border-radius:9px;background:var(--brand-den-ground-light)}
.athumb img{height:30px;width:auto;display:block}
.at-ink{background:var(--brand-machine-ink)}
.ainfo{display:flex;flex-direction:column;gap:2px;flex:1;min-width:0}
.ainfo code{width:fit-content}
.ainfo span{font-size:11.5px;color:var(--pg-muted)}
.astatus{font-family:var(--brand-font-mono),monospace;font-size:9.5px;letter-spacing:.12em;padding:4px 9px;border-radius:6px;white-space:nowrap}
.st-ok{background:#E3EFEA;color:#28695A}
.st-pend{background:#F6EBDA;color:var(--brand-machine-accent-ink)}
@media (max-width:960px){section{padding:44px 24px}nav{padding:8px 24px}.hero{padding:44px 24px}.hero h1{font-size:34px}.trow{grid-template-columns:1fr;gap:8px}footer{padding:24px}.tree-rail{display:none}.pair{grid-template-columns:1fr}.arow{flex-wrap:wrap}}
</style></head><body>
<nav><div class="brand"><img class="wm" src="${wordmarkInk}" alt="Codefox"><small>DESIGN SYSTEM</small></div>
${NAV.map(s => `<a href="#${s}">${NAVLABEL[s] || s}</a>`).join('')}<button class="theme" id="thm" aria-label="Toggle light / dark">◐</button></nav>
<header class="hero"><div class="hero-inner">
  <img src="${fox}" alt="The Codefox fox">
  <div><p class="eyebrow">The source of truth · @codefox/brand</p>
  <h1>Codefox Design System</h1>
  <p>Three families, one system. Every brand value on this page is generated from <code>tokens/</code> and <code>assets/</code> - if a value disagrees with any other document, the token is right <b>(law 04)</b>.</p></div>
</div></header>
${architecture}${logo}${color}${type}${space}${motion}${components}${dodont}${print}${icons}${construction}${attribution}${illustrations}${voice}${assets}${rules}
<footer><span>GENERATED FROM tokens/ + assets/ · DO NOT EDIT dist/styleguide.html BY HAND</span><span>@codefox/brand · npm run styleguide → :4780</span></footer>
<script>
(function () {
  var KEY = 'cfx-styleguide-theme', root = document.documentElement;
  var fromUrl = new URLSearchParams(location.search).get('theme');
  var saved = fromUrl || localStorage.getItem(KEY);
  if (saved === 'dark' || saved === 'light') root.dataset.theme = saved;
  document.getElementById('thm').addEventListener('click', function () {
    var dark = (root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark';
    root.dataset.theme = dark ? 'light' : 'dark';
    localStorage.setItem(KEY, root.dataset.theme);
  });
})();
</script>
</body></html>`;

writeFileSync(join(root, 'dist/styleguide.html'), html);
console.log(`dist/styleguide.html written (${(html.length / 1024).toFixed(0)} KB)`);
