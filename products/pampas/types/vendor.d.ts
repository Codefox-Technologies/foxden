declare module "opentype.js" {
  export interface Path {
    toPathData(options?: { decimalPlaces?: number; flipY?: boolean }): string;
  }

  export interface Font {
    getAdvanceWidth(text: string, fontSize: number): number;
    getPath(text: string, x: number, y: number, fontSize: number): Path;
  }

  // The .mjs build Turbopack resolves has named exports only — declare `parse`
  // as named so the import shape matches both the bundler and vitest.
  export function parse(buffer: ArrayBuffer): Font;
}

declare module "qrcode" {
  const QRCode: {
    toString(text: string, options: { type: "svg" }): Promise<string>;
    toDataURL(text: string, options: { width: number }): Promise<string>;
  };

  export default QRCode;
}
