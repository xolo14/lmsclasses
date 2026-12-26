import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { db } from "@/lib/db";
import { studentCourses } from "@/lib/db/schema";
import { consumeOneSlot, getSlotSummary, resolveCourse } from "@/lib/enrollment-service";

/**
 * Re-activate a restored student's enrollments.
 * Only enrollments that were in good standing (active/completed) come back — ones that were
 * revoked, paused or expired before the delete stay as they were. Deleting a student frees their
 * organisation seat, so each organisation enrollment takes a seat again; when the organisation has
 * no seat left that enrollment stays inactive and is counted in `noSeat`.
 */
export async function restoreStudentEnrollments(
  studentId: string,
  organisationId?: string | null
): Promise<{ restored: number; noSeat: number }> {
  const rows = await db
    .select()
    .from(studentCourses)
    .where(
      and(
        eq(studentCourses.studentId, studentId),
        eq(studentCourses.isActive, false),
        or(inArray(studentCourses.status, ["active", "completed"]), isNull(studentCourses.status)),
        organisationId ? eq(studentCourses.organisationId, organisationId) : undefined
      )
    );

  let restored = 0;
  let noSeat = 0;
  for (const row of rows) {
    let slotConsumed = row.slotConsumed;
    if (row.organisationId && !row.slotConsumed && !row.isFree) {
      const courseId = row.liveCourseId ?? row.recordCourseId;
      const course = courseId ? await resolveCourse(courseId) : null;
      if (course) {
        const { slotRows } = await getSlotSummary(row.organisationId, course);
        // No seat rows at all means this organisation/course is not seat-tracked.
        if (slotRows.length > 0) {
          const ok = await consumeOneSlot(slotRows);
          if (!ok) {
            noSeat += 1;
            continue;
          }
          slotConsumed = true;
        }
      }
    }
    await db
      .update(studentCourses)
      .set({ isActive: true, slotConsumed, updatedAt: new Date() })
      .where(eq(studentCourses.id, row.id));
    restored += 1;
  }
  return { restored, noSeat };
}
