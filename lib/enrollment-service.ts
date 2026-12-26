import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  batches,
  courseRecordings,
  liveClasses,
  liveCourses,
  organisations,
  recordCourses,
  recordedModuleProgress,
  slots,
  studentCourses,
  users,
  type EnrollmentAccessType,
  type EnrollmentStatus,
  type LiveCourse,
  type RecordCourse,
} from "@/lib/db/schema";
import type { AssignCoursesInput, UpdateEnrollmentInput } from "@/lib/validations/enrollment";
import { logAction } from "@/lib/audit";
import { hasRecordedAccess } from "@/lib/content-access";
import { batchFullError } from "@/lib/batch-capacity";

/** Super admin may assign extra courses only to direct/platform students (no organisation). */
export function isDirectPlatformStudent(student: { organisationId: string | null }): boolean {
  return !student.organisationId;
}

export const SUPER_ADMIN_DIRECT_STUDENT_ONLY_MSG =
  "Super admin can only assign courses to direct students. Organisation students must be managed by their org admin.";

export type ResolvedCourse = {
  id: string;
  type: "live" | "record";
  title: string;
  slug: string | null;
  thumbnailUrl: string | null;
  description: string | null;
  hasLive: boolean;
  hasRecorded: boolean;
  price: string;
  liveCourse?: LiveCourse;
  recordCourse?: RecordCourse;
};

export type EnrollmentWithCourse = {
  id: string;
  studentId: string;
  courseId: string;
  courseType: "live" | "record";
  courseTitle: string;
  courseSlug: string | null;
  courseThumbnail: string | null;
  accessType: EnrollmentAccessType;
  liveAccess: boolean;
  recordedAccess: boolean;
  batchId: string | null;
  organisationId: string | null;
  status: EnrollmentStatus;
  completionPercentage: number;
  liveClassesAttended: number;
  recordedModulesWatched: number;
  totalModules: number;
  certificate: boolean;
  enrolledAt: Date | null;
  lastAccessedAt: Date | null;
  nextLiveClassAt: Date | null;
};

type Actor = {
  userId: string;
  role: string;
  organisationId?: string | null;
  ipAddress?: string;
};

export async function resolveCourse(courseId: string): Promise<ResolvedCourse | null> {
  const [live] = await db.select().from(liveCourses).where(eq(liveCourses.id, courseId)).limit(1);
  if (live) {
    return {
      id: live.id,
      type: "live",
      title: live.title,
      slug: live.slug,
      thumbnailUrl: live.thumbnailUrl,
      description: live.description,
      hasLive: live.hasLive ?? true,
      hasRecorded: live.hasRecorded ?? false,
      price: live.price,
      liveCourse: live,
    };
  }
  const [record] = await db.select().from(recordCourses).where(eq(recordCourses.id, courseId)).limit(1);
  if (record) {
    return {
      id: record.id,
      type: "record",
      title: record.title,
      slug: record.slug,
      thumbnailUrl: record.thumbnailUrl,
      description: record.description,
      hasLive: record.hasLive ?? false,
      hasRecorded: record.hasRecorded ?? true,
      price: record.price,
      recordCourse: record,
    };
  }
  return null;
}

export async function getSlotSummary(
  organisationId: string,
  course: ResolvedCourse
): Promise<{ total: number; used: number; remaining: number; slotRows: (typeof slots.$inferSelect)[] }> {
  const slotRows = await db
    .select()
    .from(slots)
    .where(
      and(
        eq(slots.organisationId, organisationId),
        course.type === "live"
          ? eq(slots.courseId, course.id)
          : eq(slots.recordCourseId, course.id)
      )
    );
  const total = slotRows.reduce((s, r) => s + r.totalSlots, 0);
  const used = slotRows.reduce((s, r) => s + (r.usedSlots ?? 0), 0);
  return { total, used, remaining: Math.max(0, total - used), slotRows };
}

export async function consumeOneSlot(slotRows: (typeof slots.$inferSelect)[]): Promise<boolean> {
  for (const row of slotRows) {
    const [updated] = await db
      .update(slots)
      .set({ usedSlots: sql`COALESCE(${slots.usedSlots}, 0) + 1` })
      .where(
        and(eq(slots.id, row.id), sql`COALESCE(${slots.usedSlots}, 0) < ${slots.totalSlots}`)
      )
      .returning({ id: slots.id });
    if (updated) return true;
  }
  return false;
}

export async function freeOneSlot(
  organisationId: string,
  course: ResolvedCourse
): Promise<void> {
  const condition =
    course.type === "live"
      ? eq(slots.courseId, course.id)
      : eq(slots.recordCourseId, course.id);
  const [row] = await db
    .select()
    .from(slots)
    .where(and(eq(slots.organisationId, organisationId), condition, sql`COALESCE(${slots.usedSlots}, 0) > 0`))
    .limit(1);
  if (row) {
    await db
      .update(slots)
      .set({ usedSlots: sql`GREATEST(COALESCE(${slots.usedSlots}, 0) - 1, 0)` })
      .where(eq(slots.id, row.id));
  }
}

function deriveAccessFlags(
  accessType: EnrollmentAccessType,
  course: ResolvedCourse
): { liveAccess: boolean; recordedAccess: boolean } {
  const liveAccess =
    (accessType === "live" || accessType === "both") && course.hasLive;
  const recordedAccess =
    (accessType === "recorded" || accessType === "both") && course.hasRecorded;
  return { liveAccess, recordedAccess };
}

function validateAccessTypeForCourse(
  accessType: EnrollmentAccessType,
  course: ResolvedCourse
): string | null {
  if (accessType === "live" && !course.hasLive) {
    return `Course "${course.title}" does not support live access`;
  }
  if (accessType === "recorded" && !course.hasRecorded) {
    return `Course "${course.title}" does not support recorded access`;
  }
  if (accessType === "both" && (!course.hasLive || !course.hasRecorded)) {
    return `Course "${course.title}" does not support both live and recorded access`;
  }
  return null;
}

async function findActiveEnrollment(studentId: string, course: ResolvedCourse) {
  const [row] = await db
    .select()
    .from(studentCourses)
    .where(
      and(
        eq(studentCourses.studentId, studentId),
        course.type === "live"
          ? eq(studentCourses.liveCourseId, course.id)
          : eq(studentCourses.recordCourseId, course.id),
        or(eq(studentCourses.status, "active"), eq(studentCourses.status, "paused")),
        eq(studentCourses.isActive, true)
      )
    )
    .limit(1);
  return row ?? null;
}

async function findAnyEnrollment(studentId: string, course: ResolvedCourse) {
  const [row] = await db
    .select()
    .from(studentCourses)
    .where(
      and(
        eq(studentCourses.studentId, studentId),
        course.type === "live"
          ? eq(studentCourses.liveCourseId, course.id)
          : eq(studentCourses.recordCourseId, course.id)
      )
    )
    .limit(1);
  return row ?? null;
}

export async function assignCoursesToStudent(
  input: AssignCoursesInput,
  actor: Actor
): Promise<{ enrolled: string[]; skipped: string[]; errors: string[] }> {
  const enrolled: string[] = [];
  const skipped: string[] = [];
  const errors: string[] = [];

  const [student] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, input.studentId), eq(users.role, "student")))
    .limit(1);
  if (!student) {
    return { enrolled: [], skipped: [], errors: ["Student not found"] };
  }
  if (student.deletedAt) {
    return { enrolled: [], skipped: [], errors: ["Student is in trash; restore first"] };
  }

  if (actor.role === "super_admin" && !isDirectPlatformStudent(student)) {
    return { enrolled: [], skipped: [], errors: [SUPER_ADMIN_DIRECT_STUDENT_ONLY_MSG] };
  }

  const orgId = student.organisationId;
  if (!orgId && actor.role === "org_admin") {
    return { enrolled: [], skipped: [], errors: ["Student has no organisation"] };
  }

  if (actor.role === "org_admin" && (!actor.organisationId || student.organisationId !== actor.organisationId)) {
    return { enrolled: [], skipped: [], errors: ["Cannot assign courses to students outside your organisation"] };
  }

  const isPlatformStaff = actor.role === "super_admin" || actor.role === "manager";
  // Only platform staff may assign without consuming slots
  const treatAsFree = Boolean(input.isFree) && isPlatformStaff;
  const now = new Date();
  const liveFrom = input.liveAccessFrom ?? now;
  const recordedFrom = input.recordedAccessFrom ?? now;

  for (const courseId of input.courseIds) {
    const course = await resolveCourse(courseId);
    if (!course) {
      errors.push(`Course ${courseId} not found`);
      continue;
    }

    const accessErr = validateAccessTypeForCourse(input.accessType, course);
    if (accessErr) {
      errors.push(accessErr);
      continue;
    }

    const active = await findActiveEnrollment(input.studentId, course);
    if (active) {
      skipped.push(course.title);
      continue;
    }

    const { liveAccess, recordedAccess } = deriveAccessFlags(input.accessType, course);

    if (input.batchId) {
      const [batch] = await db
        .select({
          id: batches.id,
          courseId: batches.courseId,
          organisationId: batches.organisationId,
          deletedAt: batches.deletedAt,
        })
        .from(batches)
        .where(eq(batches.id, input.batchId))
        .limit(1);
      if (!batch || batch.deletedAt) {
        errors.push(`${course.title}: batch not found`);
        continue;
      }
      if (batch.courseId !== course.id) {
        errors.push(`${course.title}: batch does not belong to this course`);
        continue;
      }
      if (actor.role === "org_admin") {
        const orgOk = batch.organisationId == null || batch.organisationId === actor.organisationId;
        if (!orgOk) {
          errors.push(`${course.title}: batch is not visible to your organisation`);
          continue;
        }
      }
      const fullError = await batchFullError(input.batchId, input.studentId);
      if (fullError) {
        errors.push(`${course.title}: ${fullError}`);
        continue;
      }
    }

    if (liveAccess && course.type === "live" && !input.batchId && actor.role === "org_admin") {
      errors.push(`${course.title}: batch required for live access`);
      continue;
    }

    // Resolve prior enrollment BEFORE touching slot counters so reactivation
    // does not double-consume (or free) seats that were already held.
    const prior = await findAnyEnrollment(input.studentId, course);
    const alreadyHeldSlot = prior?.slotConsumed === true;
    const wantsSlot = !treatAsFree && !!orgId;

    let slotConsumed = false;
    let slotNewlyConsumed = false;

    if (wantsSlot) {
      if (alreadyHeldSlot) {
        // Reuse the seat already counted in slots.usedSlots
        slotConsumed = true;
      } else {
        const { remaining, slotRows } = await getSlotSummary(orgId!, course);
        if (!isPlatformStaff && remaining <= 0) {
          errors.push(`${course.title}: no slots available`);
          continue;
        }
        if (slotRows.length > 0) {
          const ok = await consumeOneSlot(slotRows);
          if (!ok && !isPlatformStaff) {
            errors.push(`${course.title}: failed to consume slot`);
            continue;
          }
          slotConsumed = ok;
          slotNewlyConsumed = ok;
        } else if (isPlatformStaff && course.type === "live") {
          await db.insert(slots).values({
            organisationId: orgId!,
            courseId: course.id,
            // Staff enrolled this student without a purchase: count exactly this one seat.
            totalSlots: 1,
            usedSlots: 1,
          });
          slotConsumed = true;
          slotNewlyConsumed = true;
        }
      }
    } else if (alreadyHeldSlot && orgId) {
      // Switching to free (or no-org) — release the previously held seat
      await freeOneSlot(orgId, course);
      slotConsumed = false;
    }

    try {
      if (prior) {
        await db
          .update(studentCourses)
          .set({
            batchId: liveAccess ? input.batchId ?? null : null,
            organisationId: orgId,
            assignedBy: actor.userId,
            accessType: input.accessType,
            liveAccess,
            liveAccessFrom: liveAccess ? liveFrom : null,
            liveAccessUntil: liveAccess ? input.liveAccessUntil ?? null : null,
            recordedAccess,
            recordedAccessFrom: recordedAccess ? recordedFrom : null,
            recordedAccessUntil: recordedAccess ? input.recordedAccessUntil ?? null : null,
            slotConsumed,
            isFree: treatAsFree,
            adminNotes: input.adminNotes ?? null,
            status: "active",
            isActive: true,
            revokedAt: null,
            revokeReason: null,
            pausedAt: null,
            pauseReason: null,
            enrolledAt: now,
            updatedAt: now,
          })
          .where(eq(studentCourses.id, prior.id));

        await logAction({
          userId: actor.userId,
          role: actor.role as "super_admin",
          action: "enrollment.reactivated",
          entity: "Enrollment",
          entityId: prior.id,
          metadata: {
            studentId: input.studentId,
            courseId: course.id,
            courseType: course.type,
            accessType: input.accessType,
          },
          ipAddress: actor.ipAddress,
        });

        const { checkAndAutoIssueForEnrollment } = await import("@/lib/services/certificate-service");
        void checkAndAutoIssueForEnrollment(prior.id);
        enrolled.push(course.title);
        continue;
      }

      const [row] = await db
        .insert(studentCourses)
        .values({
          studentId: input.studentId,
          liveCourseId: course.type === "live" ? course.id : null,
          recordCourseId: course.type === "record" ? course.id : null,
          batchId: liveAccess ? input.batchId ?? null : null,
          organisationId: orgId,
          assignedBy: actor.userId,
          enrollmentSource: orgId ? "org_admin" : "super_admin",
          accessType: input.accessType,
          liveAccess,
          liveAccessFrom: liveAccess ? liveFrom : null,
          liveAccessUntil: liveAccess ? input.liveAccessUntil ?? null : null,
          recordedAccess,
          recordedAccessFrom: recordedAccess ? recordedFrom : null,
          recordedAccessUntil: recordedAccess ? input.recordedAccessUntil ?? null : null,
          slotConsumed,
          isFree: treatAsFree,
          adminNotes: input.adminNotes ?? null,
          status: "active",
          isActive: true,
        })
        .returning();

      await logAction({
        userId: actor.userId,
        role: actor.role as "super_admin",
        action: "enrollment.created",
        entity: "Enrollment",
        entityId: row.id,
        metadata: {
          studentId: input.studentId,
          courseId: course.id,
          courseType: course.type,
          accessType: input.accessType,
        },
        ipAddress: actor.ipAddress,
      });

      const { checkAndAutoIssueForEnrollment } = await import("@/lib/services/certificate-service");
      void checkAndAutoIssueForEnrollment(row.id);

      // New live-access student → add them to upcoming Google Calendar invites (fire-and-forget).
      if (course.type === "live" && liveAccess) {
        void scheduleAttendeeSync(course.id, row.batchId ?? null);
      }

      enrolled.push(course.title);
    } catch (err) {
      if (slotNewlyConsumed && orgId) await freeOneSlot(orgId, course);
      errors.push(`${course.title}: ${err instanceof Error ? err.message : "enrollment failed"}`);
    }
  }

  return { enrolled, skipped, errors };
}

export async function updateEnrollment(
  enrollmentId: string,
  input: UpdateEnrollmentInput,
  actor: Actor
): Promise<{ success: boolean; error?: string }> {
  const [existing] = await db
    .select()
    .from(studentCourses)
    .where(eq(studentCourses.id, enrollmentId))
    .limit(1);
  if (!existing) return { success: false, error: "Enrollment not found" };

  if (
    actor.role === "org_admin" &&
    (!actor.organisationId || existing.organisationId !== actor.organisationId)
  ) {
    return { success: false, error: "Enrollment not found" };
  }

  const courseId = existing.liveCourseId ?? existing.recordCourseId;
  if (!courseId) return { success: false, error: "Invalid enrollment" };
  const course = await resolveCourse(courseId);
  if (!course) return { success: false, error: "Course not found" };

  if (input.accessType) {
    const err = validateAccessTypeForCourse(input.accessType, course);
    if (err) return { success: false, error: err };
  }

  const accessType = input.accessType ?? existing.accessType;
  const flags = deriveAccessFlags(accessType, course);
  // Only re-derive the access flags when the access type itself is being changed; an edit of
  // notes, dates or batch must leave manually set flags alone.
  const accessTypeChanged = input.accessType !== undefined && input.accessType !== existing.accessType;
  const liveAccess = input.liveAccess ?? (accessTypeChanged ? flags.liveAccess : existing.liveAccess);
  const recordedAccess =
    input.recordedAccess ?? (accessTypeChanged ? flags.recordedAccess : existing.recordedAccess);

  const status = input.status ?? existing.status;
  const isActive = status === "active" || status === "completed";

  if (input.batchId) {
    const [batch] = await db
      .select({
        courseId: batches.courseId,
        organisationId: batches.organisationId,
        deletedAt: batches.deletedAt,
      })
      .from(batches)
      .where(eq(batches.id, input.batchId))
      .limit(1);
    if (!batch || batch.deletedAt || batch.courseId !== course.id) {
      return { success: false, error: "Batch does not belong to this course" };
    }
    if (actor.role === "org_admin") {
      const orgOk = batch.organisationId == null || batch.organisationId === actor.organisationId;
      if (!orgOk) return { success: false, error: "Batch is not visible to your organisation" };
    }
    if (input.batchId !== existing.batchId) {
      const fullError = await batchFullError(input.batchId, existing.studentId);
      if (fullError) return { success: false, error: fullError };
    }
  }

  const wasInactive = existing.status === "revoked" || existing.status === "expired" || existing.status === "paused";
  if (status === "active" && wasInactive && existing.organisationId && !existing.slotConsumed && !existing.isFree) {
    const { remaining, slotRows } = await getSlotSummary(existing.organisationId, course);
    if (remaining <= 0 || slotRows.length === 0) {
      return { success: false, error: "No slots available to reactivate this enrollment" };
    }
    const ok = await consumeOneSlot(slotRows);
    if (!ok) return { success: false, error: "Failed to consume a slot for reactivation" };
  }

  if (status === "revoked" && existing.slotConsumed && existing.organisationId) {
    // CAS: free seat only if still marked slotConsumed
    const freed = await db
      .update(studentCourses)
      .set({ slotConsumed: false, updatedAt: new Date() })
      .where(
        and(eq(studentCourses.id, enrollmentId), eq(studentCourses.slotConsumed, true))
      )
      .returning({ id: studentCourses.id });
    if (freed.length > 0) {
      await freeOneSlot(existing.organisationId, course);
    }
  }

  await db
    .update(studentCourses)
    .set({
      ...(input.accessType !== undefined && { accessType: input.accessType }),
      liveAccess,
      ...(input.liveAccessFrom !== undefined && { liveAccessFrom: input.liveAccessFrom }),
      ...(input.liveAccessUntil !== undefined && { liveAccessUntil: input.liveAccessUntil }),
      recordedAccess,
      ...(input.recordedAccessFrom !== undefined && { recordedAccessFrom: input.recordedAccessFrom }),
      ...(input.recordedAccessUntil !== undefined && { recordedAccessUntil: input.recordedAccessUntil }),
      ...(input.batchId !== undefined && { batchId: input.batchId }),
      status,
      isActive,
      ...(status === "active" && wasInactive && existing.organisationId && !existing.slotConsumed && !existing.isFree
        ? { slotConsumed: true }
        : {}),
      ...(status === "paused" && { pausedAt: new Date(), pauseReason: input.pauseReason ?? null }),
      ...(status === "revoked" && {
        revokedAt: new Date(),
        revokeReason: input.revokeReason ?? null,
        slotConsumed: false,
      }),
      ...(input.adminNotes !== undefined && { adminNotes: input.adminNotes }),
      updatedAt: new Date(),
    })
    .where(eq(studentCourses.id, enrollmentId));

  await logAction({
    userId: actor.userId,
    role: actor.role as "super_admin",
    action: status === "revoked" ? "enrollment.revoked" : "enrollment.access_changed",
    entity: "Enrollment",
    entityId: enrollmentId,
    metadata: { old: existing, new: input },
    ipAddress: actor.ipAddress,
  });

  // Live access / status / batch changes alter who should be on the Google invite.
  if (course.type === "live") {
    const batchChanged = input.batchId !== undefined && input.batchId !== existing.batchId;
    void scheduleAttendeeSync(course.id, batchChanged ? null : existing.batchId ?? null);
  }

  return { success: true };
}

/**
 * Fire-and-forget attendee re-sync for upcoming Google-backed classes of a course.
 * Imported lazily so enrollment code paths never load googleapis unless needed.
 */
function scheduleAttendeeSync(courseId: string, batchId: string | null): Promise<void> {
  return import("@/lib/services/liveClassGoogleSync")
    .then(({ syncCourseAttendees }) => syncCourseAttendees(courseId, { batchId }))
    .then((r) => {
      if (r.synced || r.failed) console.log("[google-sync] attendees", { courseId, ...r });
    })
    .catch((err) => console.error("[google-sync] attendee sync failed", err instanceof Error ? err.message : err));
}

export async function getStudentEnrollmentsRich(
  studentId: string
): Promise<EnrollmentWithCourse[]> {
  const rows = await db
    .select({
      enrollment: studentCourses,
      liveTitle: liveCourses.title,
      liveSlug: liveCourses.slug,
      liveThumb: liveCourses.thumbnailUrl,
      liveHasLive: liveCourses.hasLive,
      liveHasRecorded: liveCourses.hasRecorded,
      liveTotalModules: liveCourses.totalModules,
      recordTitle: recordCourses.title,
      recordSlug: recordCourses.slug,
      recordThumb: recordCourses.thumbnailUrl,
      recordHasLive: recordCourses.hasLive,
      recordHasRecorded: recordCourses.hasRecorded,
      recordTotalModules: recordCourses.totalModules,
    })
    .from(studentCourses)
    .leftJoin(liveCourses, eq(studentCourses.liveCourseId, liveCourses.id))
    .leftJoin(recordCourses, eq(studentCourses.recordCourseId, recordCourses.id))
    .where(
      and(
        eq(studentCourses.studentId, studentId),
        or(eq(studentCourses.status, "active"), eq(studentCourses.status, "completed"))
      )
    )
    .orderBy(asc(sql`lower(coalesce(${liveCourses.title}, ${recordCourses.title}))`));

  const result: EnrollmentWithCourse[] = [];

  for (const row of rows) {
    const e = row.enrollment;
    const isLive = !!e.liveCourseId;
    const courseId = (isLive ? e.liveCourseId : e.recordCourseId)!;

    let nextLiveClassAt: Date | null = null;
    if (e.liveAccess && e.batchId) {
      const [next] = await db
        .select({ scheduledAt: liveClasses.scheduledAt })
        .from(liveClasses)
        .where(
          and(
            eq(liveClasses.batchId, e.batchId),
            inArray(liveClasses.status, ["scheduled", "live"]),
            sql`(${liveClasses.scheduledAt} + (COALESCE(${liveClasses.duration}, 60) * INTERVAL '1 minute')) > NOW()`,
            isNull(liveClasses.deletedAt)
          )
        )
        .orderBy(asc(liveClasses.scheduledAt))
        .limit(1);
      nextLiveClassAt = next?.scheduledAt ?? null;
    }

    let totalModules = isLive ? row.liveTotalModules ?? 0 : row.recordTotalModules ?? 0;
    if (!totalModules && e.recordCourseId) {
      const [count] = await db
        .select({ c: sql<number>`count(*)::int` })
        .from(courseRecordings)
        .where(
          and(eq(courseRecordings.recordCourseId, e.recordCourseId), eq(courseRecordings.isPublished, true))
        );
      totalModules = count?.c ?? 0;
    }

    result.push({
      id: e.id,
      studentId: e.studentId,
      courseId,
      courseType: isLive ? "live" : "record",
      courseTitle: (isLive ? row.liveTitle : row.recordTitle)!,
      courseSlug: isLive ? row.liveSlug : row.recordSlug,
      courseThumbnail: isLive ? row.liveThumb : row.recordThumb,
      accessType: isLive && e.accessType !== "both" ? "live" : (e.accessType || (isLive ? "live" : "recorded")),
      liveAccess: isLive ? true : e.liveAccess,
      recordedAccess: isLive && e.accessType !== "both" ? false : e.recordedAccess,
      batchId: e.batchId,
      organisationId: e.organisationId,
      status: e.status,
      completionPercentage: e.completionPercentage,
      liveClassesAttended: e.liveClassesAttended,
      recordedModulesWatched: e.recordedModulesWatched,
      totalModules,
      certificate: e.certificate,
      enrolledAt: e.enrolledAt,
      lastAccessedAt: e.lastAccessedAt,
      nextLiveClassAt,
    });
  }

  return result;
}

export async function updateModuleProgress(input: {
  enrollmentId: string;
  studentId: string;
  moduleIndex: number;
  moduleTitle: string;
  watchedSeconds: number;
  durationSeconds: number;
  isCompleted?: boolean;
  notes?: string;
}): Promise<{ completionPercentage: number; certificateUnlocked: boolean }> {
  const [enrollment] = await db
    .select()
    .from(studentCourses)
    .where(
      and(eq(studentCourses.id, input.enrollmentId), eq(studentCourses.studentId, input.studentId))
    )
    .limit(1);
  if (!enrollment || !hasRecordedAccess(enrollment)) {
    return { completionPercentage: 0, certificateUnlocked: false };
  }

  if (!enrollment.recordCourseId) {
    return { completionPercentage: enrollment.completionPercentage ?? 0, certificateUnlocked: false };
  }

  const published = await db
    .select({ id: courseRecordings.id })
    .from(courseRecordings)
    .where(
      and(eq(courseRecordings.recordCourseId, enrollment.recordCourseId), eq(courseRecordings.isPublished, true))
    )
    .orderBy(asc(courseRecordings.sortOrder), asc(courseRecordings.createdAt));
  const total = published.length;
  if (total === 0 || input.moduleIndex >= total) {
    return { completionPercentage: enrollment.completionPercentage ?? 0, certificateUnlocked: false };
  }

  const duration = input.durationSeconds;
  const derivedCompleted =
    duration > 0 ? input.watchedSeconds >= 0.9 * duration : Boolean(input.isCompleted && input.watchedSeconds > 0);
  const now = new Date();
  await db
    .insert(recordedModuleProgress)
    .values({
      enrollmentId: input.enrollmentId,
      studentId: input.studentId,
      liveCourseId: enrollment.liveCourseId,
      recordCourseId: enrollment.recordCourseId,
      moduleIndex: input.moduleIndex,
      moduleTitle: input.moduleTitle,
      watchedSeconds: input.watchedSeconds,
      durationSeconds: input.durationSeconds,
      isCompleted: derivedCompleted,
      completedAt: derivedCompleted ? now : null,
      lastWatchedAt: now,
      notes: input.notes ?? null,
    })
    .onConflictDoUpdate({
      target: [recordedModuleProgress.enrollmentId, recordedModuleProgress.moduleIndex],
      set: {
        watchedSeconds: input.watchedSeconds,
        isCompleted: derivedCompleted,
        completedAt: derivedCompleted ? now : null,
        lastWatchedAt: now,
        notes: input.notes ?? null,
      },
    });

  const completed = await db
    .select({ c: sql<number>`count(*)::int` })
    .from(recordedModuleProgress)
    .where(
      and(eq(recordedModuleProgress.enrollmentId, input.enrollmentId), eq(recordedModuleProgress.isCompleted, true))
    );

  const pct = Math.min(100, Math.round(((completed[0]?.c ?? 0) / Math.max(total, 1)) * 100));
  const certificateUnlocked = pct >= 100;

  await db
    .update(studentCourses)
    .set({
      recordedModulesWatched: completed[0]?.c ?? 0,
      completionPercentage: pct,
      lastAccessedAt: now,
      ...(certificateUnlocked && {
        completedAt: now,
        status: "completed" as const,
        // Keep isActive true so completed courses remain visible/accessible
        isActive: true,
      }),
      updatedAt: now,
    })
    .where(eq(studentCourses.id, input.enrollmentId));

  if (certificateUnlocked) {
    const { triggerAutoIssuance } = await import("@/lib/services/certificate-service");
    void triggerAutoIssuance(input.enrollmentId);
  }

  return { completionPercentage: pct, certificateUnlocked };
}

export async function listEnrollmentsForAdmin(filters: {
  studentId?: string;
  orgId?: string;
  courseId?: string;
  courseType?: "live" | "record";
  status?: EnrollmentStatus;
  accessType?: EnrollmentAccessType;
  limit?: number;
  offset?: number;
}) {
  const conditions = [isNull(users.deletedAt)];
  if (filters.studentId) conditions.push(eq(studentCourses.studentId, filters.studentId));
  if (filters.orgId === "direct") {
    conditions.push(isNull(studentCourses.organisationId));
  } else if (filters.orgId) {
    conditions.push(eq(studentCourses.organisationId, filters.orgId));
  }
  if (filters.status) conditions.push(eq(studentCourses.status, filters.status));
  if (filters.accessType) conditions.push(eq(studentCourses.accessType, filters.accessType));
  if (filters.courseId) {
    conditions.push(
      or(
        eq(studentCourses.liveCourseId, filters.courseId),
        eq(studentCourses.recordCourseId, filters.courseId)
      )!
    );
  }
  if (filters.courseType === "live") {
    conditions.push(isNotNull(studentCourses.liveCourseId));
  } else if (filters.courseType === "record") {
    conditions.push(isNotNull(studentCourses.recordCourseId));
  }

  return db
    .select({
      enrollment: studentCourses,
      studentName: users.name,
      studentEmail: users.email,
      studentLmsId: users.lmsId,
      studentPhone: users.phone,
      studentCollegeName: users.collegeName,
      studentIsActive: users.isActive,
      studentOrganisationId: users.organisationId,
      orgName: organisations.name,
      liveTitle: liveCourses.title,
      recordTitle: recordCourses.title,
      batchName: batches.name,
    })
    .from(studentCourses)
    .innerJoin(users, eq(studentCourses.studentId, users.id))
    .leftJoin(organisations, eq(studentCourses.organisationId, organisations.id))
    .leftJoin(liveCourses, eq(studentCourses.liveCourseId, liveCourses.id))
    .leftJoin(recordCourses, eq(studentCourses.recordCourseId, recordCourses.id))
    .leftJoin(batches, eq(studentCourses.batchId, batches.id))
    .where(and(...conditions))
    // id tie-break keeps offset paging stable when enrolledAt values collide
    .orderBy(desc(studentCourses.enrolledAt), desc(studentCourses.id))
    .limit(filters.limit ?? 100)
    .offset(filters.offset ?? 0);
}
