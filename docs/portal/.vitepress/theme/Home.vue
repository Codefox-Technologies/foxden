<script setup>
// The start page: search first, the four ways in by reader, the apps with their own marks and colours, and the
// sections that go deeper. Every link leads to a page the portal has; the words follow contribute/write-docs.md.
import { ref } from 'vue';
import { withBase } from 'vitepress';
import { APPS, svg } from './sections.js';

const POPULAR = [
  { text: 'Install Foxden', link: '/get-started/install' },
  { text: 'Connect your AI assistant', link: '/connect/ai-assistant' },
  { text: 'Give people access', link: '/run-your-company/people' },
  { text: 'Back up and restore', link: '/self-host/backup' },
];

const PATHS = [
  { icon: 'grid', tone: 'ember', title: 'Use the apps', text: 'Day-to-day guides for everyone who works in Fennec, Arctic, Corsac and the rest.', link: '/apps/', cta: 'Browse the apps' },
  { icon: 'building', tone: 'indigo', title: 'Run your company', text: 'People and their access, sign-in, your brand and AI, set once in Foxden Admin, and how sharing works in every app.', link: '/run-your-company/', cta: 'Set up your company' },
  { icon: 'server', tone: 'teal', title: 'Self-host', text: 'Plan, install, update, back up and secure the server Foxden runs on.', link: '/self-host/', cta: 'Run your server' },
  { icon: 'plug', tone: 'plum', title: 'Connect and build', text: 'Bring in AI assistants, receive events and build on the APIs.', link: '/connect/', cta: 'Connect Foxden' },
];

const DEEPER = [
  { icon: 'layers', title: 'Inside Foxden', text: 'How the parts fit together, where data lives and how access is decided.', link: '/how-it-works/' },
  { icon: 'book', title: 'Reference', text: 'Every server setting, command, agent tool and event, generated from the code.', link: '/reference/' },
  { icon: 'branch', title: 'Contribute', text: 'Set up the code, make a change and write docs.', link: '/contribute/' },
];

const INSTALL = 'curl -fsSL https://admin.codefox.ai/cli | bash';
const copied = ref(false);
async function copyInstall() {
  try {
    await navigator.clipboard.writeText(INSTALL);
    copied.value = true;
    setTimeout(() => (copied.value = false), 1800);
  } catch {
    /* The command stays on screen to copy by hand. */
  }
}

function openSearch() {
  document.querySelector('.DocSearch-Button')?.click();
}
</script>

<template>
  <div class="fx-home">
    <section class="fx-hero">
      <div class="fx-hero__glow" aria-hidden="true" />
      <div class="fx-hero__inner">
        <div class="fx-hero__copy">
          <p class="fx-eyebrow">Foxden documentation</p>
          <h1 class="fx-hero__title">Use, run and build on Foxden</h1>
          <p class="fx-hero__lead">
            The business suite you host on your own server: a CRM, meeting notes, e-signatures, forms, support chat,
            calls, documents, marketing and boards for your team's work, with one sign-in and one connection for AI
            assistants.
          </p>
          <button type="button" class="fx-hero__search" @click="openSearch">
            <span v-html="svg('search', 18)" />
            <span class="fx-hero__search-text">Search the docs</span>
            <kbd>⌘ K</kbd>
          </button>
          <div class="fx-popular">
            <span class="fx-popular__label">Popular</span>
            <a v-for="p in POPULAR" :key="p.link" :href="withBase(p.link)">{{ p.text }}</a>
          </div>
        </div>
        <div class="fx-terminal">
          <div class="fx-terminal__bar">
            <span class="fx-terminal__dots"><i /><i /><i /></span>
            <span class="fx-terminal__title">Install on one server</span>
          </div>
          <div class="fx-terminal__body">
            <div class="fx-terminal__line">
              <span class="fx-terminal__prompt">$</span>
              <code>{{ INSTALL }}</code>
              <button type="button" class="fx-terminal__copy" :aria-label="copied ? 'Copied' : 'Copy the command'" @click="copyInstall">
                <span v-html="svg(copied ? 'check' : 'copy', 15)" />
              </button>
            </div>
            <div class="fx-terminal__line"><span class="fx-terminal__prompt">$</span><code>sudo -i</code></div>
            <div class="fx-terminal__line"><span class="fx-terminal__prompt">#</span><code>FOXDEN_LOCAL=1 foxden init</code></div>
            <p class="fx-terminal__note">The installer asks which apps you want and your domain, then sets everything up.</p>
          </div>
          <a class="fx-terminal__link" :href="withBase('/get-started/install')">
            Read the install guide <span v-html="svg('arrow', 14)" />
          </a>
        </div>
      </div>
    </section>

    <div class="fx-home__body">
      <section class="fx-block">
        <h2 class="fx-block__title">Choose your path</h2>
        <div class="fx-paths">
          <a v-for="p in PATHS" :key="p.link" class="fx-path" :class="`tone-${p.tone}`" :href="withBase(p.link)">
            <span class="fx-path__icon" v-html="svg(p.icon, 22)" />
            <strong>{{ p.title }}</strong>
            <span class="fx-path__text">{{ p.text }}</span>
            <span class="fx-path__cta">{{ p.cta }} <span v-html="svg('arrow', 14)" /></span>
          </a>
        </div>
      </section>

      <section class="fx-block">
        <div class="fx-block__head">
          <h2 class="fx-block__title">The apps</h2>
          <a class="fx-block__more" :href="withBase('/apps/across-the-apps/')">Journeys across the apps <span v-html="svg('arrow', 14)" /></a>
        </div>
        <div class="fx-apps">
          <a
            v-for="a in APPS"
            :key="a.dir"
            class="fx-app"
            :style="{ '--app': a.accent, '--app-dark': a.dark }"
            :href="withBase(`/apps/${a.dir}/`)"
          >
            <span class="fx-app__mark"><img :src="withBase(`/apps/${a.dir}.svg`)" alt="" /></span>
            <span class="fx-app__text">
              <strong>{{ a.name }}</strong>
              <span>{{ a.what }}</span>
            </span>
          </a>
          <a class="fx-app fx-app--admin" :href="withBase('/run-your-company/')">
            <span class="fx-app__mark"><img :src="withBase('/foxden.svg')" alt="" /></span>
            <span class="fx-app__text">
              <strong>Foxden Admin</strong>
              <span>The console: people, sign-in, AI and the server</span>
            </span>
          </a>
        </div>
      </section>

      <section class="fx-block">
        <h2 class="fx-block__title">Go deeper</h2>
        <div class="fx-deeper">
          <a v-for="d in DEEPER" :key="d.link" class="fx-deep" :href="withBase(d.link)">
            <span class="fx-deep__icon" v-html="svg(d.icon, 20)" />
            <span>
              <strong>{{ d.title }}</strong>
              <span>{{ d.text }}</span>
            </span>
          </a>
        </div>
      </section>
    </div>
  </div>
</template>
