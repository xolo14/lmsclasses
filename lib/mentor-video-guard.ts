import type { Session } from "next-auth";
import { isGcsVideoReference, parseGcsObjectKey } from "@/lib/gcs";
import { assertVideoEntitlement } from "@/lib/video-entitlement";

/**
 * A mentor may only attach a stored (private bucket) video that they uploaded for this
 * batch/class — i.e. it sits in that upload folder — or one they can already play because it
 * belongs to their own courses. Without this, a mentor could paste the key of another course's
 * paid recording and gain (and hand out) access to it. External links (YouTube etc.) are not
 * restricted, and staff are never restricted.
 */
export async function mentorMayAttachVideo(
  session: Session,
  videoRef: string,
  uploadFolder: string | null
): Promise<boolean> {
  if (session.user.role !== "mentor") return true;
  if (!isGcsVideoReference(videoRef)) return true;
  const key = parseGcsObjectKey(videoRef);
  if (!key) return false;
  if (uploadFolder && key.startsWith(`${uploadFolder}/`)) return true;
  return assertVideoEntitlement(session, videoRef);
}
