export function customerInitial(name: string) {
  const first = name
    .trim()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .charAt(0)
    .toUpperCase();
  return /^[A-Z]$/.test(first) ? first : "other";
}

export function normalizeCustomerInitial(value?: string | null) {
  if (value === "other") return value;
  return value && /^[a-z]$/i.test(value) ? value.toUpperCase() : "";
}

export function customerListUrl(query: string, initial = "") {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (normalizeCustomerInitial(initial))
    params.set("initial", normalizeCustomerInitial(initial));
  return `/customers${params.size ? `?${params}` : ""}`;
}

export function customerDetailUrl(
  id: string,
  query: string,
  initial = "",
  history = false,
) {
  const params = new URLSearchParams(
    customerListUrl(query, initial).split("?")[1],
  );
  if (history) params.set("view", "history");
  return `/customers/${encodeURIComponent(id)}${params.size ? `?${params}` : ""}`;
}
