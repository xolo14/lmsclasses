import { redirect, notFound } from "next/navigation";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { getStudentCourseContent } from "@/lib/content-access";
import { StudentCourseDetail } from "@/components/student/StudentCourseDetail";

const courseIdSchema = z.string().uuid();

export default async function StudentCourseDetailPage({
  params,
}: {
  params: Promise<{ courseId: string }>;
}) {
  const session = await auth();
  if (!session?.user?.id || session.user.role !== "student") {
    redirect("/");
  }

  const { courseId } = await params;
  const parsed = courseIdSchema.safeParse(courseId);
  if (!parsed.success) {
    notFound();
  }

  const content = await getStudentCourseContent(session.user.id, parsed.data);
  if (!content) {
    redirect("/student/courses?error=not-enrolled");
  }

  const { courseTitle, courseType, ...rest } = content;
  // Students only need to know whether a link exists; joining always goes through the join route,
  // which checks access and records attendance.
  const courseContent = {
    ...rest,
    liveClasses: rest.liveClasses.map((cls) => ({
      ...cls,
      meetingLink: cls.meetingLink ? "available" : null,
      calendarHtmlLink: null,
    })),
  };

  return (
    <StudentCourseDetail
      courseTitle={courseTitle}
      courseId={parsed.data}
      courseType={courseType}
      content={JSON.parse(JSON.stringify(courseContent))}
    />
  );
}
