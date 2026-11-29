<script setup>
// The portal's top bar, in place of VitePress's own (config.mjs aliases VPNavBar.vue here). One full-width bar: the
// fox and the name, search in the middle, the theme switch and Install on the right; under it, on a wide screen, one
// tab per section. Search, the theme switch and the phone menu are VitePress's own parts.
import { computed } from 'vue';
import { useRoute, withBase } from 'vitepress';
import VPNavBarSearch from 'vitepress/dist/client/theme-default/components/VPNavBarSearch.vue';
import VPNavBarAppearance from 'vitepress/dist/client/theme-default/components/VPNavBarAppearance.vue';
import VPNavBarHamburger from 'vitepress/dist/client/theme-default/components/VPNavBarHamburger.vue';
import { SECTIONS, svg } from './sections.js';

defineProps({ isScreenOpen: Boolean });
defineEmits(['toggle-screen']);

const route = useRoute();
const tabs = SECTIONS.filter((s) => s.dir !== 'releases');
const active = computed(() => tabs.find((t) => route.path.startsWith(`/${t.dir}/`))?.dir ?? null);
</script>

<template>
  <div class="FxNavBar" :class="{ 'screen-open': isScreenOpen }">
    <div class="fx-row">
      <a class="fx-brand" :href="withBase('/')" aria-label="Foxden docs, start page">
        <img class="fx-brand__fox" :src="withBase('/foxden.svg')" alt="" />
        <span class="fx-brand__name">Foxden</span>
        <span class="fx-brand__pill">Docs</span>
      </a>
      <div class="fx-search"><VPNavBarSearch /></div>
      <div class="fx-actions">
        <VPNavBarAppearance class="fx-appearance" />
        <a class="fx-cta" :href="withBase('/get-started/install')">
          Install
          <span class="fx-cta__arrow" v-html="svg('arrow', 14)" />
        </a>
        <VPNavBarHamburger class="fx-hamburger" :active="isScreenOpen" @click="$emit('toggle-screen')" />
      </div>
    </div>
    <nav class="fx-tabs" aria-label="Sections">
      <a
        v-for="t in tabs"
        :key="t.dir"
        class="fx-tab"
        :class="{ active: active === t.dir }"
        :href="withBase(`/${t.dir}/`)"
        :aria-current="active === t.dir ? 'page' : undefined"
      >
        <span class="fx-tab__icon" v-html="svg(t.icon, 16)" />
        {{ t.text }}
      </a>
    </nav>
  </div>
</template>

<style scoped>
.FxNavBar {
  /* VitePress's frame (.VPNav) lets clicks through to the page; the bar itself takes them. */
  pointer-events: auto;
  height: var(--vp-nav-height);
  background: color-mix(in srgb, var(--vp-c-bg) 88%, transparent);
  backdrop-filter: saturate(160%) blur(12px);
  -webkit-backdrop-filter: saturate(160%) blur(12px);
  border-bottom: 1px solid var(--vp-c-divider);
}

.fx-row {
  display: flex;
  align-items: center;
  gap: 24px;
  height: 64px;
  padding: 0 24px;
}

.fx-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
  color: var(--vp-c-text-1);
  text-decoration: none;
}

.fx-brand__fox {
  width: 28px;
  height: 28px;
}

.fx-brand__name {
  font-family: var(--fx-display);
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.fx-brand__pill {
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-family: var(--vp-font-family-mono);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.fx-search {
  flex: 1;
  display: flex;
  justify-content: flex-end;
}

.fx-search :deep(.VPNavBarSearch) {
  flex-grow: 0;
  padding: 0;
}

/* On a phone, search is VitePress's own icon button; from a tablet up, a wide box in the middle of the bar. */
@media (min-width: 768px) {
  .fx-search {
    justify-content: center;
  }

  .fx-search :deep(.VPNavBarSearch) {
    width: 100%;
    max-width: 520px;
  }

  .fx-search :deep(#local-search) {
    width: 100%;
  }

  .fx-search :deep(.DocSearch-Button) {
    width: 100%;
    height: 38px;
    justify-content: space-between;
    border: 1px solid var(--vp-c-divider);
    border-radius: 10px;
    background: var(--vp-c-bg-soft);
  }

  .fx-search :deep(.DocSearch-Button:hover) {
    border-color: var(--vp-c-brand-1);
  }
}

.fx-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}

.fx-cta {
  display: none;
  align-items: center;
  gap: 6px;
  padding: 0 14px;
  height: 34px;
  border-radius: 8px;
  background: var(--vp-button-brand-bg);
  color: var(--vp-button-brand-text);
  font-size: 14px;
  font-weight: 600;
  text-decoration: none;
  transition: background-color 0.2s;
}

.fx-cta:hover {
  background: var(--vp-button-brand-hover-bg);
}

.fx-cta__arrow {
  display: flex;
}

.fx-tabs {
  display: none;
}

@media (min-width: 768px) {
  .fx-row {
    padding: 0 32px;
  }

  .fx-cta {
    display: inline-flex;
  }

  .fx-tabs {
    display: flex;
    gap: 4px;
    height: 47px;
    padding: 0 22px;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .fx-tabs::-webkit-scrollbar {
    display: none;
  }
}

.fx-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  padding: 0 10px;
  color: var(--vp-c-text-2);
  font-size: 14.5px;
  font-weight: 500;
  text-decoration: none;
  transition: color 0.2s;
}

.fx-tab__icon {
  display: flex;
  opacity: 0.8;
}

.fx-tab:hover {
  color: var(--vp-c-text-1);
}

.fx-tab.active {
  color: var(--vp-c-text-1);
}

.fx-tab.active .fx-tab__icon {
  color: var(--vp-c-brand-1);
  opacity: 1;
}

.fx-tab.active::after {
  content: '';
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: -1px;
  height: 2px;
  border-radius: 2px;
  background: var(--vp-c-brand-1);
}
</style>
