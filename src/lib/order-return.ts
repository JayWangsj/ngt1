export function orderReturnTarget(value: string | undefined, id: string) {
  const requested = value ?? "";
  if (/^\/customers(?:\/[a-zA-Z0-9_-]+)?(?:\?|$)/.test(requested))
    return { href: requested, customer: true };
  const list =
    requested === "/orders" || requested.startsWith("/orders?")
      ? requested
      : "/orders";
  return { href: `${list}#order-${id}`, customer: false };
}
