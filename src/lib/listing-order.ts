export type Frequency = { recentFrequency?: number; favorite?: boolean };

export function compareFrequency(a: Frequency, b: Frequency) {
  const tier = (item: Frequency) =>
    (item.recentFrequency ?? 0) >= 3 ? 0 : item.favorite ? 1 : 2;
  return (
    tier(a) - tier(b) || (b.recentFrequency ?? 0) - (a.recentFrequency ?? 0)
  );
}

export function compareListing(
  a: Frequency & { id: string; name: string },
  b: Frequency & { id: string; name: string },
) {
  return (
    compareFrequency(a, b) ||
    a.name.trim().localeCompare(b.name.trim(), "it", { sensitivity: "base" }) ||
    a.id.localeCompare(b.id, "it")
  );
}

export type CustomerLoyalty = {
  count: number;
  valuable: boolean;
  netCents?: number;
};

export function customerLoyalty(
  count: number,
  netCents: number,
  canViewAmount: boolean,
): CustomerLoyalty {
  return {
    count,
    valuable: count >= 3 && netCents >= 30_000,
    ...(canViewAmount ? { netCents } : {}),
  };
}
