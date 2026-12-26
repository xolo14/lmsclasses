import { and, eq, ne, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { batches, studentCourses } from "@/lib/db/schema";

/** Active students currently placed in a batch. */
export async function countBatchStudents(batchId: string, excludeStudentId?: string): Promise<number> {
  const [row] = await db
    .select({ c: sql<number>`count(*)::int` })
    .from(studentCourses)
    .where(
      and(
        eq(studentCourses.batchId, batchId),
        eq(studentCourses.isActive, true),
        excludeStudentId ? ne(studentCourses.studentId, excludeStudentId) : undefined
      )
    );
  return row?.c ?? 0;
}

/**
 * Returns an error message when the batch has reached its "Max slots", otherwise null.
 * A batch with no limit set is never full. `excludeStudentId` ignores a student who is
 * already in the batch (re-saving the same enrollment must not be rejected).
 */
export async function batchFullError(batchId: string, excludeStudentId?: string): Promise<string | null> {
  const [batch] = await db
    .select({ name: batches.name, maxSlots: batches.maxSlots })
    .from(batches)
    .where(eq(batches.id, batchId))
    .limit(1);
  if (!batch || batch.maxSlots == null || batch.maxSlots <= 0) return null;
  const enrolled = await countBatchStudents(batchId, excludeStudentId);
  if (enrolled < batch.maxSlots) return null;
  return `Batch "${batch.name}" is full (${enrolled}/${batch.maxSlots}). Increase its max slots or choose another batch.`;
}
