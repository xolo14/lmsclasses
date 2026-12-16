import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { DirectStudentSchema } from "@/lib/validations/super-admin-student";
import { createDirectEnrolledStudent, DirectStudentError } from "@/lib/services/direct-student";
import { logAction, getClientIp } from "@/lib/audit";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const { error, session } = await requireAuth(["super_admin", "manager"]);
  if (error) return error;

  try {
    const body = await request.json();
    const parsed = DirectStudentSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
    }

    const created = await createDirectEnrolledStudent(parsed.data, {
      actor: {
        userId: session!.user.id,
        role: session!.user.role,
        ipAddress: getClientIp(request),
      },
    });

    await logAction({
      userId: session!.user.id,
      role: session!.user.role,
      action: "DIRECT_STUDENT_CREATED",
      entity: "Student",
      entityId: created.student.id,
      metadata: {
        courseId: parsed.data.courseId,
        batchId: parsed.data.batchId,
        directEnrollment: true,
      },
      ipAddress: getClientIp(request),
    });

    return NextResponse.json(created, { status: 201 });
  } catch (err) {
    if (err instanceof DirectStudentError) {
      return NextResponse.json(
        { error: err.message, ...(err.fields ? { details: err.fields } : {}) },
        { status: err.status }
      );
    }
    console.error("[super-admin/students]", err);
    const msg = err instanceof Error ? err.message : "Failed to create student";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
