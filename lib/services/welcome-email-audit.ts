import { EmailDeliveryError, sendWelcomeEmail } from "@/lib/email";
import { getAppUrl } from "@/lib/app-url";
import { logAction } from "@/lib/audit";
import type { Role } from "@/lib/db/schema";

export type EmailAuditActor = {
  userId?: string;
  role?: Role;
  ipAddress?: string;
};

export type WelcomeEmailOutcome = {
  emailSent: boolean;
  emailError?: string;
  emailErrorCode?: string;
};

/**
 * Sends the student welcome email and writes an EMAIL_SENT / EMAIL_FAILED audit entry.
 * Never throws: a mail failure must not block student creation or resend responses.
 * The password is deliberately NOT stored in the audit metadata.
 */
export async function sendStudentWelcomeWithAudit(params: {
  student: { id: string; name: string; email: string; lmsId: string };
  password: string;
  courseTitle?: string;
  actor?: EmailAuditActor;
  trigger: "create" | "resend";
}): Promise<WelcomeEmailOutcome> {
  const { student, password, courseTitle, actor, trigger } = params;
  const to = student.email.trim().toLowerCase();
  const auditBase = {
    userId: actor?.userId,
    role: actor?.role,
    entity: "Student",
    entityId: student.id,
    ipAddress: actor?.ipAddress,
  };

  try {
    const result = await sendWelcomeEmail({
      to,
      name: student.name,
      lmsId: student.lmsId,
      password,
      courseTitle,
      loginUrl: `${getAppUrl()}/login`,
    });

    await logAction({
      ...auditBase,
      action: "EMAIL_SENT",
      metadata: {
        type: "WELCOME_STUDENT",
        trigger,
        to,
        studentId: student.id,
        messageId: result.messageId ?? null,
        provider: result.mode,
        providerResponse: result.response ?? null,
        accepted: result.accepted ?? [],
        rejected: result.rejected ?? [],
      },
    });
    return { emailSent: true };
  } catch (err) {
    const delivery = err instanceof EmailDeliveryError ? err : null;
    const message = err instanceof Error ? err.message : String(err);
    const code =
      delivery?.code ?? ((err as { code?: unknown } | null)?.code != null ? String((err as { code?: unknown }).code) : undefined);

    console.error("[email] student welcome failed", { to, studentId: student.id, code, error: message });

    try {
      await logAction({
        ...auditBase,
        action: "EMAIL_FAILED",
        metadata: {
          type: "WELCOME_STUDENT",
          trigger,
          to,
          studentId: student.id,
          error: message,
          errorCode: code ?? null,
          provider: delivery?.result.mode ?? null,
          accepted: delivery?.result.accepted ?? [],
          rejected: delivery?.result.rejected ?? [],
        },
      });
    } catch (auditErr) {
      console.error("[email] failed to write EMAIL_FAILED audit log", auditErr);
    }
    return { emailSent: false, emailError: message, emailErrorCode: code };
  }
}
