import { db } from "@/lib/db";
import { payments } from "@/lib/db/schema";

/**
 * Record a confirmed widget / partner-API course sale in the payments table so it shows on the
 * Payments page and in Total Revenue (those read only this table).
 * Safe to call more than once: the Razorpay payment id is unique, so repeats are ignored.
 */
export async function recordLeadSalePayment(input: {
  recordCourseId: string;
  amountPaise: number | null | undefined;
  razorpayOrderId: string | null | undefined;
  razorpayPaymentId: string | null | undefined;
}): Promise<void> {
  const payId = input.razorpayPaymentId?.trim();
  // Only real gateway payments count (manual conversions and test keys have no pay_ id).
  if (!payId || !payId.startsWith("pay_") || payId.startsWith("pay_test")) return;
  if (!input.amountPaise || input.amountPaise <= 0) return;
  try {
    await db
      .insert(payments)
      .values({
        organisationId: null,
        liveCourseId: null,
        recordCourseId: input.recordCourseId,
        adminId: null,
        amount: (input.amountPaise / 100).toFixed(2),
        slotsCount: 1,
        razorpayOrderId: input.razorpayOrderId ?? null,
        razorpayPaymentId: payId,
        status: "success",
      })
      .onConflictDoNothing({ target: payments.razorpayPaymentId });
  } catch (err) {
    // Never fail an enrollment because the revenue row could not be written.
    console.error("[lead-sale-payment]", err instanceof Error ? err.message : err);
  }
}
