"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Calendar, CalendarDays, Clock, ExternalLink, Video } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { CalendarEventProps } from "@/components/calendar/EventDetailDialog";
import { classEndMs, classStillRelevant, countdownLabel, joinWindowOpen } from "@/lib/live-class-window";
import { formatDateTime } from "@/lib/utils";

type FeedEvent = { id: string; title: string; extendedProps: CalendarEventProps };

const LOOKBACK_MS = 6 * 3_600_000; // catches long classes that are still running
const LOOKAHEAD_MS = 14 * 86_400_000;

/**
 * "What's next" strip for the portal home pages: the next few live classes with a one-click Join.
 * Reads the role-scoped calendar feed, so each role only ever sees its own classes.
 */
export function UpcomingClassesPanel({
  role,
  calendarHref,
  courseHref,
  max = 4,
}: {
  role: "student" | "mentor";
  calendarHref: string;
  /** Optional link builder to the course page for a class. */
  courseHref?: (courseId: string) => string;
  max?: number;
}) {
  const { data: events = [], isLoading, isError } = useQuery<FeedEvent[]>({
    queryKey: ["upcoming-classes", role],
    queryFn: async () => {
      const t = Date.now();
      const params = new URLSearchParams({
        start: new Date(t - LOOKBACK_MS).toISOString(),
        end: new Date(t + LOOKAHEAD_MS).toISOString(),
      });
      const res = await fetch(`/api/calendar/events?${params}`);
      if (!res.ok) throw new Error("Failed to load classes");
      const json = await res.json();
      return Array.isArray(json) ? json : [];
    },
    refetchInterval: 60_000,
    staleTime: 30_000,
  });

  // Ticks every 30s so countdowns move and Join enables itself without a reload.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const upcoming = events
    .map((e) => ({
      id: e.id,
      title: e.title,
      props: e.extendedProps,
      timing: {
        scheduledAt: e.extendedProps.scheduledAtIso,
        duration: e.extendedProps.duration,
        status: e.extendedProps.status,
      },
    }))
    .filter((e) => classStillRelevant(e.timing, now));
  const shown = upcoming.slice(0, max);
  const isStudent = role === "student";

  return (
    <section aria-label="Upcoming live classes" className="border border-swiss-black/10 bg-swiss-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-swiss-black/10 px-4 py-3">
        <h2 className="flex items-center gap-2 font-bold">
          <Video className="h-4 w-4 text-swiss-red" /> Upcoming live classes
        </h2>
        <Button size="sm" variant="ghost" asChild>
          <Link href={calendarHref}>
            <CalendarDays className="mr-1 h-3.5 w-3.5" /> Full calendar
          </Link>
        </Button>
      </div>

      {isLoading ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">Loading classes…</p>
      ) : isError ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">
          Could not load your classes. Open the calendar to see your schedule.
        </p>
      ) : shown.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">
          No live classes scheduled in the next 14 days.
        </p>
      ) : (
        <ul className="divide-y divide-swiss-black/10">
          {shown.map((e) => {
            const open = isStudent ? joinWindowOpen(e.timing, now) : true;
            const inProgress =
              e.props.status === "live" ||
              (now >= new Date(e.props.scheduledAtIso).getTime() && now <= classEndMs(e.timing));
            const linkPending =
              e.props.meetStatus === "pending" || e.props.meetStatus === "failed";
            const subtitle = [e.props.courseTitle, e.props.batchName, !isStudent ? null : e.props.mentorName]
              .filter(Boolean)
              .join(" · ");
            return (
              <li
                key={e.id}
                className={`flex flex-wrap items-center justify-between gap-3 px-4 py-3 ${
                  inProgress ? "bg-swiss-red/5" : ""
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-semibold truncate">{e.title}</p>
                    {inProgress ? (
                      <Badge className="bg-swiss-red text-white text-[10px]">LIVE NOW</Badge>
                    ) : (
                      <Badge variant="outline" className="text-[10px]">
                        {countdownLabel(e.timing, now)}
                      </Badge>
                    )}
                  </div>
                  {subtitle &&
                    (courseHref ? (
                      <Link
                        href={courseHref(e.props.courseId)}
                        className="text-sm text-muted-foreground hover:underline"
                      >
                        {subtitle}
                      </Link>
                    ) : (
                      <p className="text-sm text-muted-foreground">{subtitle}</p>
                    ))}
                  <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                    <Clock className="h-3 w-3" /> {formatDateTime(e.props.scheduledAtIso)} · {e.props.duration} min
                  </p>
                  {linkPending && (
                    <p className="mt-0.5 text-xs text-amber-700">
                      The meeting link is still being prepared.
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" asChild>
                    <a href={e.props.icsUrl}>
                      <Calendar className="mr-1 h-3 w-3" /> Add to calendar
                    </a>
                  </Button>
                  {open ? (
                    <Button size="sm" asChild>
                      <a href={e.props.joinUrl} target="_blank" rel="noopener noreferrer">
                        <ExternalLink className="mr-1 h-3 w-3" /> {isStudent ? "Join class" : "Open Meet"}
                      </a>
                    </Button>
                  ) : (
                    <Button size="sm" disabled title="Opens 10 minutes before the class">
                      Join opens 10 min before
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {upcoming.length > shown.length && (
        <p className="border-t border-swiss-black/10 px-4 py-2 text-xs text-muted-foreground">
          +{upcoming.length - shown.length} more in the next 14 days —{" "}
          <Link href={calendarHref} className="underline">
            see the calendar
          </Link>
          .
        </p>
      )}
    </section>
  );
}
