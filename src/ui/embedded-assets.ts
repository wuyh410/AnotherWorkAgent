declare const __AWA_EMBEDDED_UI__: Record<string, string> | undefined;

export function getEmbeddedUiAsset(relPath: string): string | undefined {
  if (typeof __AWA_EMBEDDED_UI__ === "undefined" || !__AWA_EMBEDDED_UI__) {
    return undefined;
  }
  const key = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  return Object.prototype.hasOwnProperty.call(__AWA_EMBEDDED_UI__, key)
    ? __AWA_EMBEDDED_UI__[key]
    : undefined;
}
