export function orderReturnTarget(value: string | undefined) {
  const fallback = { href: "/orders", customer: false, dashboard: false };
  if (!value || /[\\\x00-\x20]/.test(value)) return fallback;
  try {
    decodeURIComponent(value);
    const url = new URL(value, "https://ngt.invalid");
    if (!value.startsWith("/") || url.origin !== "https://ngt.invalid")
      return fallback;
    const customer = /^\/customers(?:\/[a-zA-Z0-9_-]+)?$/.test(url.pathname);
    const dashboard = url.pathname === "/";
    if (!customer && !dashboard && url.pathname !== "/orders") return fallback;
    return { href: url.pathname + url.search, customer, dashboard };
  } catch {
    return fallback;
  }
}
