<script setup>
// Above each page's title: where the page sits (section, then app), a button that copies the page as Markdown for an
// AI assistant, and one line of labels from the front matter (what kind of page, who it is for, where it applies,
// what it needs). See contribute/write-docs.md for the fields.
import { computed, ref } from 'vue';
import { useData, useRoute, withBase } from 'vitepress';
import { APPS, SECTIONS, svg } from './sections.js';

const { frontmatter } = useData();
const route = useRoute();

const TYPES = {
  quickstart: 'Quickstart',
  tutorial: 'Tutorial',
  task: 'Guide',
  concept: 'Concept',
  reference: 'Reference',
  troubleshooting: 'Troubleshooting',
  outsider: 'For people outside the company',
  release: 'Release notes',
};
const MODES = {
  connected: 'With Foxden Admin',
  alone: 'App on its own',
  both: 'With or without Foxden Admin',
};

const parts = computed(() => route.path.split('/').filter(Boolean));
const section = computed(() => SECTIONS.find((s) => s.dir === parts.value[0]) ?? null);
const app = computed(() => (parts.value[0] === 'apps' && parts.value.length > 2 ? APPS.find((a) => a.dir === parts.value[1]) ?? null : null));

const type = computed(() => TYPES[frontmatter.value.type] ?? null);
const mode = computed(() => (outsider.value ? null : MODES[frontmatter.value.mode] ?? null));
// A page for someone outside the company (a signer, a form filler, a meeting guest) is read by a person with no
// account: who it is for and whether Admin is installed mean nothing to them, so those labels stay off it.
const outsider = computed(() => frontmatter.value.type === 'outsider');
const who = computed(() => (outsider.value ? null : frontmatter.value.who ?? null));
const needs = computed(() => {
  const n = frontmatter.value.needs;
  if (!n) return null;
  return Array.isArray(n) ? n.join(', ') : String(n);
});
const generated = computed(() => frontmatter.value.generated ?? null);

// The Markdown copy the build writes beside each page: /apps/fennec.md for /apps/fennec/, /x/y.md for /x/y.
const markdownUrl = computed(() => withBase(`${route.path.replace(/\/$/, '').replace(/\.html$/, '')}.md`));
const copied = ref(false);
async function copyPage() {
  try {
    const text = await (await fetch(markdownUrl.value)).text();
    await navigator.clipboard.writeText(text);
    copied.value = true;
    setTimeout(() => (copied.value = false), 1800);
  } catch {
    window.open(markdownUrl.value, '_blank');
  }
}
</script>

<template>
  <div class="fx-doc-header">
    <div class="fx-doc-header__row">
      <nav v-if="section" class="fx-crumbs" aria-label="Breadcrumb">
        <a :href="withBase(`/${section.dir}/`)">{{ section.text }}</a>
        <template v-if="app">
          <span class="fx-crumbs__sep">/</span>
          <a :href="withBase(`/apps/${app.dir}/`)" class="fx-crumbs__app">
            <img :src="withBase(`/apps/${app.dir}.svg`)" alt="" />{{ app.name }}
          </a>
        </template>
      </nav>
      <span v-else />
      <div class="fx-doc-actions">
        <button type="button" class="fx-copy" @click="copyPage">
          <span class="fx-copy__icon" v-html="svg(copied ? 'check' : 'copy', 14)" />
          {{ copied ? 'Copied' : 'Copy page' }}
        </button>
        <a class="fx-copy fx-copy--quiet" :href="markdownUrl" target="_blank" rel="noopener">Markdown</a>
      </div>
    </div>
    <div v-if="type || who || mode || needs || generated" class="fx-labels">
      <span v-if="type" class="fx-label fx-label--type">{{ type }}</span>
      <span v-if="who" class="fx-label"><span class="fx-label__key">For</span>{{ who }}</span>
      <span v-if="mode" class="fx-label">{{ mode }}</span>
      <span v-if="needs" class="fx-label"><span class="fx-label__key">Needs</span>{{ needs }}</span>
      <span v-if="generated" class="fx-label fx-label--generated"><span class="fx-label__key">Generated from</span><code>{{ generated }}</code></span>
    </div>
  </div>
</template>
