/**
 * SVG -> PNG rasteriser running inside the Worker.
 *
 * `@resvg/resvg-wasm` ships as a compiled wasm module and needs explicit font data (it
 * does not read system fonts), so the vendored, licence-cleared Inter subsets in
 * `vendor/fonts` are handed to it directly. This replaces the Playwright step in
 * `ops/generate_social_cards.py`, which cannot run in a Worker at all.
 */

import wasmModule from "./vendor/resvg.wasm";
import fontRegular from "./vendor/fonts/Inter-Regular.subset.ttf";
import fontBold from "./vendor/fonts/Inter-Bold.subset.ttf";
import fontExtraBold from "./vendor/fonts/Inter-ExtraBold.subset.ttf";

export type SvgRasteriser = (svg: string) => Promise<Uint8Array>;

let ready: Promise<typeof import("@resvg/resvg-wasm")> | null = null;

async function loadResvg(): Promise<typeof import("@resvg/resvg-wasm")> {
  if (!ready) {
    ready = (async () => {
      const mod = await import("@resvg/resvg-wasm");
      await mod.initWasm(wasmModule);
      return mod;
    })();
  }
  return ready;
}

/** Rasterise a card SVG at its native 1200x630 size. */
export const rasteriseSvg: SvgRasteriser = async (svg: string) => {
  const { Resvg } = await loadResvg();
  const resvg = new Resvg(svg, {
    fitTo: { mode: "original" },
    font: {
      fontBuffers: [new Uint8Array(fontRegular), new Uint8Array(fontBold), new Uint8Array(fontExtraBold)],
      defaultFontFamily: "Inter",
      loadSystemFonts: false,
    },
  });
  const rendered = resvg.render();
  const png = rendered.asPng();
  rendered.free();
  return png;
};
