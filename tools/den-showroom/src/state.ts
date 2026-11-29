import { useEffect, useState } from "react";
import { safeLocal } from "@brand/react/storage";
import { PRODUCTS, type DenProduct } from "./products";

/**
 * What the showroom is wearing: a product, v9 on or off and the reading
 * direction, written on <html> as `data-product`, `data-den="v9"` (the
 * opt-in) and `dir="rtl"`, exactly as a product would. `?product=cape&v9=off`
 * or `?dir=rtl` in the URL wins, so a screenshot can ask.
 */
const query = new URLSearchParams(location.search);

function initial(): { product: DenProduct; v9: boolean; rtl: boolean } {
  const id = query.get("product") ?? safeLocal.get("showroom:product") ?? "fennec";
  const product = PRODUCTS.find((p) => p.id === id || p.fox === id || p.name.toLowerCase() === id) ?? PRODUCTS[0]!;
  const v9 = (query.get("v9") ?? safeLocal.get("showroom:v9") ?? "on") !== "off";
  const rtl = (query.get("dir") ?? safeLocal.get("showroom:dir") ?? "ltr") === "rtl";
  return { product, v9, rtl };
}
// Acceptance screens never mount the picker, so the remembered direction is set as the page loads.
if (initial().rtl) document.documentElement.dir = "rtl";

export function useWearing() {
  const [state, setState] = useState(initial);
  useEffect(() => {
    const html = document.documentElement;
    html.dataset.product = state.product.id;
    if (state.v9) html.dataset.den = "v9";
    else delete html.dataset.den;
    if (state.rtl) html.dir = "rtl";
    else html.removeAttribute("dir");
    safeLocal.set("showroom:product", state.product.id);
    safeLocal.set("showroom:v9", state.v9 ? "on" : "off");
    safeLocal.set("showroom:dir", state.rtl ? "rtl" : "ltr");
  }, [state]);
  return {
    ...state,
    setProduct: (id: string) => setState((s) => ({ ...s, product: PRODUCTS.find((p) => p.id === id) ?? s.product })),
    setV9: (v9: boolean) => setState((s) => ({ ...s, v9 })),
    setRtl: (rtl: boolean) => setState((s) => ({ ...s, rtl })),
  };
}
