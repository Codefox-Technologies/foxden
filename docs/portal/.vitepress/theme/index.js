import DefaultTheme from 'vitepress/theme';
import { h } from 'vue';
// The suite's own typefaces, served with the site: Sora for headings, Source Sans 3 for text, Fragment Mono for code.
import '@fontsource-variable/sora';
import '@fontsource-variable/source-sans-3';
import '@fontsource/fragment-mono';
import DocHeader from './DocHeader.vue';
import Home from './Home.vue';
import './custom.css';

// The default theme with Foxden's own top bar (NavBar.vue, swapped in by config.mjs), a header above each page
// (breadcrumbs, Copy page, the page's labels) and the start page's component.
export default {
  extends: DefaultTheme,
  Layout: () => h(DefaultTheme.Layout, null, { 'doc-before': () => h(DocHeader) }),
  enhanceApp({ app }) {
    app.component('FoxdenHome', Home);
  },
};
