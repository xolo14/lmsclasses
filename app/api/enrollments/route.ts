import { NextResponse } from "next/server";
import { requireAuth, resolveOrganisationId } from "@/lib/api-auth";
import { listEnrollmentsForAdmin } from "@/lib/enrollment-service";
import type { EnrollmentAccessType, EnrollmentStatus } from "@/lib/db/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { error, session } = await requireAuth(["super_admin", "org_admin", "manager"]);
  if (error) return error;

  const { searchParams } = new URL(request.url);
  const studentId = searchParams.get("studentId") ?? undefined;
  const courseId = searchParams.get("courseId") ?? undefined;
  const courseTypeParam = searchParams.get("courseType");
  const courseType =
    courseTypeParam === "live" || courseTypeParam === "record" ? courseTypeParam : undefined;
  const status = searchParams.get("status") as EnrollmentStatus | null;
  const accessType = searchParams.get("accessType") as EnrollmentAccessType | null;
  const parsedLimit = parseInt(searchParams.get("limit") ?? "100", 10);
  const limit = Math.min(Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 100, 500);
  const parsedOffset = parseInt(searchParams.get("offset") ?? "0", 10);
  const offset = Number.isFinite(parsedOffset) && parsedOffset > 0 ? parsedOffset : 0;

  let orgId = searchParams.get("orgId") ?? undefined;
  if (session!.user.role === "org_admin") {
    const resolved = await resolveOrganisationId(session!);
    if (!resolved) {
      return NextResponse.json({ error: "Organisation not found for admin" }, { status: 403 });
    }
    orgId = resolved;
  }

  // Fetch one extra row to learn whether another page exists.
  const fetched = await listEnrollmentsForAdmin({
    studentId,
    orgId,
    courseId,
    courseType,
    status: status ?? undefined,
    accessType: accessType ?? undefined,
    limit: limit + 1,
    offset,
  });
  const hasNextPage = fetched.length > limit;
  const rows = hasNextPage ? fetched.slice(0, limit) : fetched;

  const data = rows.map((r) => {
    const isLive = Boolean(r.enrollment.liveCourseId);
    const rawAccess = r.enrollment.accessType;
    const accessType = isLive && rawAccess !== "both" ? "live" : rawAccess || (isLive ? "live" : "recorded");

    return {
      id: r.enrollment.id,
      studentId: r.enrollment.studentId,
      studentName: r.studentName,
      studentEmail: r.studentEmail,
      lmsId: r.studentLmsId,
      phone: r.studentPhone,
      collegeName: r.studentCollegeName,
      isActive: r.studentIsActive,
      organisationId: r.studentOrganisationId,
      enrollmentSource: r.enrollment.enrollmentSource,
      orgName: r.orgName,
      courseTitle: r.liveTitle ?? r.recordTitle,
      courseId: r.enrollment.liveCourseId ?? r.enrollment.recordCourseId,
      courseType: isLive ? "live" : "record",
      accessType,
      status: r.enrollment.status,
      completionPercentage: r.enrollment.completionPercentage,
      liveClassesAttended: r.enrollment.liveClassesAttended,
      recordedModulesWatched: r.enrollment.recordedModulesWatched,
      enrolledAt: r.enrollment.enrolledAt,
      lastAccessedAt: r.enrollment.lastAccessedAt,
      batchId: r.enrollment.batchId,
      batchName: r.batchName,
      liveAccessUntil: r.enrollment.liveAccessUntil,
      recordedAccessUntil: r.enrollment.recordedAccessUntil,
    };
  });

  return NextResponse.json({
    data,
    hasNextPage,
    nextOffset: hasNextPage ? offset + limit : null,
  });
}
