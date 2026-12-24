import { NextResponse } from "next/server";
import { GETDashboardStats } from "@/lib/api-handlers";
import { requireAuth, resolveOrganisationId } from "@/lib/api-auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);

  const { error, session } = await requireAuth(["super_admin", "manager", "org_admin"]);
  if (error) return error;

  // Org admins only ever see their own organisation, whatever the query string says.
  const isOrgAdmin = session!.user.role === "org_admin";
  const scope: "org" | "global" = isOrgAdmin || searchParams.get("scope") === "org" ? "org" : "global";

  const organisationId =
    scope === "org" ? (await resolveOrganisationId(session!)) ?? undefined : undefined;
  if (isOrgAdmin && !organisationId) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  return GETDashboardStats(scope, organisationId);
}
