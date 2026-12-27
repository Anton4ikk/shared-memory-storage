// Sort object keys and tool names; preserve array order (including schema arrays).
export function canonicalCatalogue(tools) {
  function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
    }
    return value;
  }
  return JSON.stringify(canonical([...tools].sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)));
}
export async function catalogueHash(tools) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalCatalogue(tools)));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}
