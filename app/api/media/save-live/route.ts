import { NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { classRecordings, liveClasses } from "@/lib/db/schema";
import { requireAuth } from "@/lib/api-auth";
import { mentorMayAttachVideo } from "@/lib/mentor-video-guard";
import { resolveLiveClassVideoObjectKey } from "@/lib/video-upload-server";
import { logAction, getClientIp } from "@/lib/audit";
import { readApiJson } from "@/lib/api-url-transport";
import { videoReferenceSchema } from "@/lib/validations/video-reference";
import {
  liveRecordingColumn,
  liveRecordingDisplayTitle,
  liveRecordingSlotsFromRow,
  type LiveRecordingSlot,
} from "@/lib/live-recording-slots";
import { liveRecordingSlotColumnsMissing, withLiveRecordingSlotColumns } from "@/lib/live-recording-query";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const saveSchema = z.object({
  liveClassId: z.string().uuid(),
  recordingUrl: videoReferenceSchema,
  slot: z.enum(["A", "B", "C"]).optional().default("A"),
});

/** Attach a GCS object key as the private recording for a live class. */
export async function POST(request: Request) {
  const { error, session } = await requireAuth(["super_admin", "manager", "mentor"]);
  if (error) return error;

  const parsed = saveSchema.safeParse(await readApiJson(request));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid recording data" },
      { status: 400 }
    );
  }

  const { liveClassId, recordingUrl, slot } = parsed.data;
  const recordingSlot = slot as LiveRecordingSlot;
  const column = liveRecordingColumn(recordingSlot);

  const [existing] = await db
    .select({
      id: liveClasses.id,
      title: liveClasses.title,
      courseId: liveClasses.courseId,
      batchId: liveClasses.batchId,
      mentorId: liveClasses.mentorId,
    })
    .from(liveClasses)
    .where(and(eq(liveClasses.id, liveClassId), isNull(liveClasses.deletedAt)))
    .limit(1);

  if (!existing) {
    return NextResponse.json({ error: "Live class not found." }, { status: 404 });
  }

  if (session!.user.role === "mentor" && existing.mentorId !== session!.user.id) {
    return NextResponse.json({ error: "You can only save recordings for your own classes." }, { status: 403 });
  }
  if (session!.user.role === "mentor") {
    const folder = await resolveLiveClassVideoObjectKey(liveClassId, "x.mp4")
      .then((r) => r.folderName)
      .catch(() => null);
    if (!(await mentorMayAttachVideo(session!, recordingUrl, folder))) {
      return NextResponse.json(
        { error: "This video does not belong to your class. Upload the recording from this page instead." },
        { status: 403 }
      );
    }
  }

  try {
    const slotRows = await withLiveRecordingSlotColumns(
      () =>
        db
          .select({
            recordingUrl: liveClasses.recordingUrl,
            recordingUrlB: liveClasses.recordingUrlB,
            recordingUrlC: liveClasses.recordingUrlC,
          })
          .from(liveClasses)
          .where(eq(liveClasses.id, liveClassId))
          .limit(1),
      async () => {
        const rows = await db
          .select({ recordingUrl: liveClasses.recordingUrl })
          .from(liveClasses)
          .where(eq(liveClasses.id, liveClassId))
          .limit(1);
        return rows.map((row) => ({ ...row, recordingUrlB: null, recordingUrlC: null }));
      }
    );
    const prevRow = slotRows[0];

    const [updated] = await db
      .update(liveClasses)
      .set(
        recordingSlot === "A"
          ? { recordingUrl, status: "completed" }
          : { [column]: recordingUrl, status: "completed" }
      )
      .where(eq(liveClasses.id, liveClassId))
      .returning({ id: liveClasses.id, recordingUrl: liveClasses.recordingUrl, status: liveClasses.status });

    const nextRow = {
      recordingUrl: recordingSlot === "A" ? recordingUrl : slotRows[0]?.recordingUrl ?? null,
      recordingUrlB: recordingSlot === "B" ? recordingUrl : slotRows[0]?.recordingUrlB ?? null,
      recordingUrlC: recordingSlot === "C" ? recordingUrl : slotRows[0]?.recordingUrlC ?? null,
    };
    const slotCount = liveRecordingSlotsFromRow(nextRow).length;
    const topicName = liveRecordingDisplayTitle(existing.title, recordingSlot, slotCount);

    if (existing.batchId) {
      try {
        // The "Recording Classes" copy of a live recording is found by the video it points at,
        // never by title: two classes in a batch may share a title.
        const copyWhere = and(
          eq(classRecordings.courseId, existing.courseId),
          eq(classRecordings.batchId, existing.batchId),
          eq(classRecordings.weekName, "Live recording"),
          isNull(classRecordings.deletedAt)
        );
        const findCopyByUrl = async (url: string | null | undefined) => {
          if (!url) return undefined;
          const [row] = await db
            .select({ id: classRecordings.id })
            .from(classRecordings)
            .where(and(copyWhere, eq(classRecordings.videoUrl, url)))
            .limit(1);
          return row;
        };

        // Keep the other parts' titles in step ("Title" → "Title – Part A") when a class gains parts.
        for (const other of liveRecordingSlotsFromRow(nextRow)) {
          if (other.slot === recordingSlot) continue;
          const otherCopy = await findCopyByUrl(other.url);
          if (otherCopy) {
            await db
              .update(classRecordings)
              .set({ topicName: liveRecordingDisplayTitle(existing.title, other.slot, slotCount) })
              .where(eq(classRecordings.id, otherCopy.id));
          }
        }

        const previousUrl =
          recordingSlot === "A"
            ? prevRow?.recordingUrl
            : recordingSlot === "B"
              ? prevRow?.recordingUrlB
              : prevRow?.recordingUrlC;
        const target = (await findCopyByUrl(previousUrl)) ?? (await findCopyByUrl(recordingUrl));
        if (target) {
          await db
            .update(classRecordings)
            .set({ videoUrl: recordingUrl, topicName, uploadedBy: session!.user.id })
            .where(eq(classRecordings.id, target.id));
        } else {
          await db.insert(classRecordings).values({
            courseId: existing.courseId,
            batchId: existing.batchId,
            weekName: "Live recording",
            topicName,
            videoUrl: recordingUrl,
            uploadedBy: session!.user.id,
          });
        }
      } catch (copyErr) {
        console.error("[save-live] class_recordings copy failed:", copyErr);
      }
    }

    await logAction({
      userId: session!.user.id,
      role: session!.user.role,
      action: "SAVED_LIVE_CLASS_RECORDING",
      entity: "LiveClass",
      entityId: liveClassId,
      metadata: { recordingUrl, slot: recordingSlot },
      ipAddress: getClientIp(request),
    });

    return NextResponse.json({ success: true, liveClass: updated });
  } catch (err) {
    if (recordingSlot !== "A" && liveRecordingSlotColumnsMissing(err)) {
      return NextResponse.json(
        { error: "Recording slots B and C are not in the database yet. Run npm run db:push." },
        { status: 503 }
      );
    }
    console.error("[save-live]", err);
    return NextResponse.json({ error: "Failed to save the live class recording." }, { status: 500 });
  }
}
