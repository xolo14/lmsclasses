/**
 * Join-window rules shared by the server (join route, auto-complete) and the client (Join buttons).
 * Pure functions only — safe to import from client components.
 */

/** Students may join from 10 min before start until 30 min after the scheduled end. */
export const JOIN_OPENS_BEFORE_MS = 10 * 60_000;
export const JOIN_CLOSES_AFTER_MS = 30 * 60_000;
export const JOIN_CLOSES_AFTER_MINUTES = JOIN_CLOSES_AFTER_MS / 60_000;

export type ClassTiming = {
  scheduledAt: Date | string;
  duration: number | null;
  status?: string | null;
};

export function classStartMs(cls: Pick<ClassTiming, "scheduledAt">): number {
  return new Date(cls.scheduledAt).getTime();
}

export function classEndMs(cls: Pick<ClassTiming, "scheduledAt" | "duration">): number {
  return classStartMs(cls) + (cls.duration ?? 60) * 60_000;
}

/** True while a student is allowed to click Join. */
export function joinWindowOpen(cls: ClassTiming, now: number): boolean {
  if (cls.status === "cancelled" || cls.status === "completed") return false;
  if (cls.status === "live") return true;
  return now >= classStartMs(cls) - JOIN_OPENS_BEFORE_MS && now <= classEndMs(cls) + JOIN_CLOSES_AFTER_MS;
}

/** True until the late-join grace period has passed (class is upcoming or in progress). */
export function classStillRelevant(cls: ClassTiming, now: number): boolean {
  if (cls.status === "cancelled" || cls.status === "completed") return false;
  return cls.status === "live" || classEndMs(cls) + JOIN_CLOSES_AFTER_MS > now;
}

export function countdownLabel(cls: ClassTiming, now: number): string {
  if (cls.status === "live") return "Live now";
  const diff = classStartMs(cls) - now;
  if (diff <= 0) return now <= classEndMs(cls) ? "In progress" : "Ending soon";
  const mins = Math.floor(diff / 60_000);
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  const rem = mins % 60;
  if (days > 0) return `Starts in ${days}d ${hours}h`;
  if (hours > 0) return `Starts in ${hours}h ${rem}m`;
  return `Starts in ${Math.max(1, rem)} min`;
}
