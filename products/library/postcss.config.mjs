/**
 * One PostCSS step, run by Next (Turbopack) on every stylesheet before Lightning CSS.
 *
 * Lightning CSS drops `backdrop-filter` when the same rule goes on to state `-webkit-backdrop-filter`
 * (parcel-bundler/lightningcss#537): the pair the chassis writes (`ui.css`, `shell.css`) comes out
 * as the prefixed half alone, whatever the browserslist targets, and Chrome and Firefox read only the
 * unprefixed one, so every frosted surface (a menu, the phone's top bar, the drawer) lost its blur.
 * With the unprefixed declaration alone, Lightning CSS writes both halves for the targets that need
 * the prefix (Next's default targets include Safari 16.4). So this removes the prefixed twin, only
 * where its rule already states the same value unprefixed. `app/styles/postcss.test.ts` holds it.
 */
export const backdropFilterOnce = {
  postcssPlugin: "library-backdrop-filter-once",
  Declaration: {
    "-webkit-backdrop-filter"(decl) {
      const twin = decl.parent?.nodes?.some((n) => n !== decl && n.type === "decl" && n.prop === "backdrop-filter" && n.value === decl.value && n.important === decl.important);
      if (twin) decl.remove();
    },
  },
};

export default { plugins: [backdropFilterOnce] };
