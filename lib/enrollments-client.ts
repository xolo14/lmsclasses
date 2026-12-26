type EnrollmentsListResponse = {
  data?: unknown[];
  hasNextPage?: boolean;
  nextOffset?: number | null;
  error?: string;
};

/** Walk offset pages of /api/enrollments so admin lists are not truncated at 500. */
export async function fetchAllEnrollments<T extends { id: string } = any>(
  searchParams: Record<string, string | undefined> = {}
): Promise<T[]> {
  const all: T[] = [];
  const seen = new Set<string>();
  let offset = 0;
  for (let i = 0; i < 100; i++) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(searchParams)) {
      if (value) params.set(key, value);
    }
    params.set("limit", "500");
    if (offset > 0) params.set("offset", String(offset));
    const res = await fetch(`/api/enrollments?${params}`);
    const json = (await res.json().catch(() => ({}))) as EnrollmentsListResponse;
    if (!res.ok) throw new Error(json.error || "Failed to load enrollments");
    const rows = (Array.isArray(json.data) ? json.data : []) as T[];
    for (const row of rows) {
      // A row can shift between pages if an enrollment is created mid-walk.
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      all.push(row);
    }
    if (!json.hasNextPage || typeof json.nextOffset !== "number") break;
    offset = json.nextOffset;
  }
  return all;
}
