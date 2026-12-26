import bcrypt from "bcryptjs";
import { customAlphabet } from "nanoid";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { batches, liveCourses, studentCourses, users } from "@/lib/db/schema";
import { batchFullError } from "@/lib/batch-capacity";
import { sendStudentWelcomeWithAudit, type EmailAuditActor } from "@/lib/services/welcome-email-audit";
import type { DirectStudentInput } from "@/lib/validations/super-admin-student";

const nanoid6 = customAlphabet("ABCDEFGHJKLMNPQRSTUVWXYZ23456789", 6);

export class DirectStudentError extends Error {
  status: number;
  fields?: unknown;
  constructor(message: string, status = 400, fields?: unknown) {
    super(message);
    this.status = status;
    this.fields = fields;
  }
}

async function createUniqueLmsId(): Promise<string> {
  for (let i = 0; i < 3; i++) {
    const lmsId = `LMS${nanoid6()}`;
    const [existing] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.lmsId, lmsId))
      .limit(1);
    if (!existing) return lmsId;
  }
  throw new DirectStudentError("Failed to generate unique LMS ID", 500);
}

export async function createDirectEnrolledStudent(
  data: DirectStudentInput,
  options?: { enrollmentSource?: string; actor?: EmailAuditActor }
) {
  const email = data.email.trim().toLowerCase();

  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email)) // includes trashed accounts: the email column is unique
    .limit(1);
  if (existing) throw new DirectStudentError("Email already registered", 409);

  const [liveCourse] = await db
    .select({ id: liveCourses.id, title: liveCourses.title })
    .from(liveCourses)
    .where(
      and(eq(liveCourses.id, data.courseId), eq(liveCourses.isActive, true), isNull(liveCourses.deletedAt))
    )
    .limit(1);
  if (!liveCourse) {
    throw new DirectStudentError("Select an active live course. Record courses cannot be used here.", 404);
  }

  const [batch] = await db
    .select({ id: batches.id, name: batches.name })
    .from(batches)
    .where(
      and(eq(batches.id, data.batchId), eq(batches.courseId, data.courseId), isNull(batches.deletedAt))
    )
    .limit(1);
  if (!batch) throw new DirectStudentError("Invalid batch for selected course", 400);
  const fullError = await batchFullError(batch.id);
  if (fullError) throw new DirectStudentError(fullError, 409);

  const lmsId = await createUniqueLmsId();
  const hashedPassword = await bcrypt.hash(data.password, 12);

  const [student] = await db
    .insert(users)
    .values({
      name: data.name,
      email,
      phone: data.phone,
      password: hashedPassword,
      role: "student",
      lmsId,
      collegeName: data.collegeName ?? null,
      organisationId: null,
    })
    .returning();

  await db.insert(studentCourses).values({
    studentId: student.id,
    liveCourseId: data.courseId,
    recordCourseId: null,
    batchId: data.batchId,
    organisationId: null,
    enrollmentSource: options?.enrollmentSource ?? "super_admin",
    accessType: "live",
    liveAccess: true,
    recordedAccess: false,
    status: "active",
    isActive: true,
  });

  // Awaited, never throws: a mail failure must not block student creation.
  // Writes EMAIL_SENT / EMAIL_FAILED to the audit log either way.
  const emailOutcome = await sendStudentWelcomeWithAudit({
    student: { id: student.id, name: student.name, email: student.email, lmsId },
    password: data.password,
    courseTitle: liveCourse.title,
    actor: options?.actor,
    trigger: "create",
  });

  return {
    student: { id: student.id, name: student.name, email: student.email, lmsId },
    courseTitle: liveCourse.title,
    batchName: batch.name,
    enrolled: true as const,
    emailSent: emailOutcome.emailSent,
    ...(emailOutcome.emailSent ? {} : { emailError: emailOutcome.emailError }),
  };
}
