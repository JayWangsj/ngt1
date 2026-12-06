import { requireActor } from "@/lib/session";
import { CustomerDetail } from "@/components/customer-detail";
export default async function CustomerDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ q?: string; view?: string; initial?: string }>;
}) {
  await requireActor();
  const { id } = await params;
  const { q = "", view, initial } = await searchParams;
  return (
    <CustomerDetail
      id={id}
      query={q}
      initial={initial}
      historyOnly={view === "history"}
    />
  );
}
