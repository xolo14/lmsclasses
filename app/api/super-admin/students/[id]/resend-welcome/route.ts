import { NextResponse } from "next/server";
import { randomInt } from "crypto";
import bcrypt from "bcryptjs";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { liveCourses, studentCourses, users } from "@/lib/db/schema";
import { requireAuth } from "@/lib/api-auth";
import { logAction, getClientIp } from "@/lib/audit";
import { sendStudentWelcomeWithAudit } from "@/lib/services/welcome-email-audit";

export const runtime = "nodejs";

const PASSWORD_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";

function generateTempPassword(length = 12): string {
  let out = "";
  for (let i = 0; i < length; i++) out += PASSWORD_CHARS.charAt(randomInt(PASSWORD_CHARS.length));
  return out;
}

/**
 * Resend the welcome email to a student.
 * Stored passwords are bcrypt hashes, so the original cannot be recovered:
 * a new temporary password is set and emailed. If the email fails, the previous
 * password hash is restored so the student is never locked out by a failed send.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { error, session } = await requireAuth(["super_admin"]);
  if (error) return error;

  const { id } = await params;

  try {
    const [student] = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        lmsId: users.lmsId,
        password: users.password,
      })
      .from(users)
      .where(and(eq(users.id, id), eq(users.role, "student"), isNull(users.deletedAt)))
      .limit(1);
    if (!student) return NextResponse.json({ error: "Student not found" }, { status: 404 });
    if (!student.lmsId) {
      return NextResponse.json({ error: "Student has no LMS ID" }, { status: 409 });
    }

    const [course] = await db
      .select({ title: liveCourses.title })
      .from(studentCourses)
      .innerJoin(liveCourses, eq(studentCourses.liveCourseId, liveCourses.id))
      .where(eq(studentCourses.studentId, id))
      .orderBy(desc(studentCourses.enrolledAt))
      .limit(1);

    const actor = {
      userId: session!.user.id,
      role: session!.user.role,
      ipAddress: getClientIp(request),
    };

    const newPassword = generateTempPassword();
    await db
      .update(users)
      .set({ password: await bcrypt.hash(newPassword, 12), updatedAt: new Date() })
      .where(eq(users.id, id));

    const outcome = await sendStudentWelcomeWithAudit({
      student: { id: student.id, name: student.name, email: student.email, lmsId: student.lmsId },
      password: newPassword,
      courseTitle: course?.title,
      actor,
      trigger: "resend",
    });

    if (!outcome.emailSent) {
      // Email never reached the student: put the previous password back.
      await db
        .update(users)
        .set({ password: student.password, updatedAt: new Date() })
        .where(eq(users.id, id));
      return NextResponse.json(
        { emailSent: false, error: outcome.emailError ?? "Email could not be sent" },
        { status: 502 }
      );
    }

    await logAction({
      ...actor,
      action: "STUDENT_PASSWORD_RESET",
      entity: "Student",
      entityId: id,
      metadata: { reason: "welcome_email_resend" },
    });

    return NextResponse.json({ emailSent: true });
  } catch (err) {
    console.error("[super-admin/students/resend-welcome]", err);
    return NextResponse.json({ error: "Failed to resend welcome email" }, { status: 500 });
  }
}
