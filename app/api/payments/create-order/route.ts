import { NextResponse } from "next/server";
import { eq, and, sql, isNull, gte } from "drizzle-orm";
import { db } from "@/lib/db";
import { liveCourses, recordCourses, payments, coupons } from "@/lib/db/schema";
import { requireAuth, resolveOrganisationId } from "@/lib/api-auth";
import { buySlotsSchema } from "@/lib/validations";
import { getClientIp } from "@/lib/audit";
import { fulfillSlotPurchase } from "@/lib/payments-fulfill";
import { formatApiError } from "@/lib/utils";
import {
  getRazorpayInstance,
  getRazorpayKeyId,
  getRazorpayKeySecret,
} from "@/lib/razorpay";
import { checkRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    if (body.source === "public") {
      const ip = getClientIp(request) ?? "unknown";
      const limited = checkRateLimit(`public-order:${ip}`, 10, 10 * 60 * 1000);
      if (!limited.allowed) {
        return NextResponse.json(
          { error: "Too many requests. Try again later." },
          { status: 429, headers: { "Retry-After": String(limited.retryAfterSec) } }
        );
      }
      const courseId = body.courseId as string | undefined;
      const amount = Number(body.amount);
      if (!courseId || !Number.isFinite(amount) || amount <= 0) {
        return NextResponse.json({ error: "Invalid course or amount" }, { status: 400 });
      }

      const [course] = await db
        .select()
        .from(recordCourses)
        .where(and(eq(recordCourses.id, courseId), eq(recordCourses.isActive, true), isNull(recordCourses.deletedAt)))
        .limit(1);
      if (!course) {
        return NextResponse.json({ error: "Course not found" }, { status: 404 });
      }

      const price = parseFloat(course.price);
      if (Math.abs(price - amount) > 0.01) {
        return NextResponse.json({ error: "Amount mismatch" }, { status: 400 });
      }

      const { createPublicOrder, getRazorpayKeyId } = await import("@/lib/razorpay");
      const order = await createPublicOrder(price, courseId);
      const keyId = getRazorpayKeyId();

      return NextResponse.json({
        orderId: order.id,
        amount: price,
        currency: order.currency,
        key: keyId,
      });
    }

    const { error, session } = await requireAuth(["org_admin"]);
    if (error) return error;

    const parsed = buySlotsSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: formatApiError(parsed.error.flatten(), "Invalid request") },
        { status: 400 }
      );
    }

    const { courseId, slotsCount } = parsed.data;
    const couponCode = (body.couponCode as string | undefined)?.trim();
    const courseType = (body.courseType as string | undefined) === "record" ? "record" : "live";
    const organisationId = await resolveOrganisationId(session!);
    if (!organisationId) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const [liveCourse] =
      courseType === "live"
        ? await db
            .select()
            .from(liveCourses)
            .where(and(eq(liveCourses.id, courseId), eq(liveCourses.isActive, true), isNull(liveCourses.deletedAt)))
            .limit(1)
        : [undefined];
    const [recordCourse] =
      courseType === "record"
        ? await db
            .select()
            .from(recordCourses)
            .where(and(eq(recordCourses.id, courseId), eq(recordCourses.isActive, true), isNull(recordCourses.deletedAt)))
            .limit(1)
        : [undefined];
    const course = liveCourse ?? recordCourse;
    if (!course) {
      return NextResponse.json({ error: "Course not found" }, { status: 404 });
    }

    const rawTotal = parseFloat(course.price) * slotsCount;
    let finalAmount = rawTotal;
    let discountAmount = 0;
    let couponId: string | null = null;

    if (couponCode) {
      // Validate coupon code case-insensitively
      const [coupon] = await db
        .select()
        .from(coupons)
        .where(
          and(
            eq(sql`lower(${coupons.code})`, couponCode.toLowerCase()),
            isNull(coupons.deletedAt)
          )
        )
        .limit(1);

      if (!coupon) {
        return NextResponse.json({ error: "Coupon code not found" }, { status: 400 });
      }

      if (!coupon.isActive) {
        return NextResponse.json({ error: "Coupon is inactive" }, { status: 400 });
      }

      const now = new Date();
      if (coupon.startsAt && new Date(coupon.startsAt) > now) {
        return NextResponse.json({ error: "Coupon has not started yet" }, { status: 400 });
      }

      if (coupon.expiresAt && new Date(coupon.expiresAt) < now) {
        return NextResponse.json({ error: "Coupon has expired" }, { status: 400 });
      }

      if (coupon.maxUses !== null && (coupon.usesCount ?? 0) >= coupon.maxUses) {
        return NextResponse.json({ error: "Coupon use limit exceeded" }, { status: 400 });
      }

      // Check organization assignment
      if (coupon.organisationId && coupon.organisationId !== organisationId) {
        return NextResponse.json({ error: "This coupon is not assigned to your organisation" }, { status: 400 });
      }

      const minOrder = parseFloat(coupon.minOrderAmount ?? "0.00");
      if (rawTotal < minOrder) {
        return NextResponse.json({ error: `Minimum order amount of ₹${minOrder} not met` }, { status: 400 });
      }

      const value = parseFloat(coupon.discountValue);
      if (coupon.discountType === "percent") {
        discountAmount = (rawTotal * value) / 100;
      } else {
        discountAmount = value;
      }

      if (discountAmount > rawTotal) {
        discountAmount = rawTotal;
      }

      finalAmount = rawTotal - discountAmount;
      couponId = coupon.id;
    }

    const amountKey = finalAmount.toFixed(2);

    // Idempotency — reuse pending only for same org+course+amount+slots+coupon within 60s
    // Never reuse zero-amount rows across different slot counts
    const sixtySecondsAgo = new Date(Date.now() - 60_000);
    const pendingConditions = [
      eq(payments.organisationId, organisationId),
      courseType === "record"
        ? eq(payments.recordCourseId, courseId)
        : eq(payments.liveCourseId, courseId),
      eq(payments.status, "pending"),
      eq(payments.amount, amountKey),
      eq(payments.slotsCount, slotsCount),
      gte(payments.createdAt, sixtySecondsAgo),
      isNull(payments.razorpayPaymentId),
    ];
    if (couponId) {
      pendingConditions.push(eq(payments.couponId, couponId));
    } else {
      pendingConditions.push(isNull(payments.couponId));
    }

    const [recentPending] = await db
      .select()
      .from(payments)
      .where(and(...pendingConditions))
      .limit(1);

    let payment = recentPending ?? null;
    if (!payment) {
      const inserted = await db
        .insert(payments)
        .values({
          organisationId,
          liveCourseId: courseType === "live" ? courseId : null,
          recordCourseId: courseType === "record" ? courseId : null,
          adminId: session!.user.id,
          amount: amountKey,
          slotsCount,
          couponId,
          discountAmount: discountAmount > 0 ? discountAmount.toFixed(2) : null,
          status: "pending",
        })
        .returning();
      payment = inserted[0] ?? null;
    }
    if (!payment) {
      return NextResponse.json({ error: "Failed to create payment record" }, { status: 500 });
    }

    // Zero amount checkout path (e.g. 100% discount coupon applied)
    if (finalAmount === 0) {
      const result = await fulfillSlotPurchase(payment.id, {
        razorpayOrderId: `free_${payment.id}`,
        razorpayPaymentId: `free_pay_${Date.now()}`,
        userId: session!.user.id,
        role: session!.user.role,
        ipAddress: getClientIp(request),
      });

      if (!result.ok) {
        return NextResponse.json({ error: "Fulfillment failed" }, { status: 500 });
      }

      return NextResponse.json({
        paymentId: payment.id,
        amount: 0,
        slotsCount,
        zeroAmount: true,
        message: "Order placed for free via coupon discount!",
      });
    }

    const razorpay = getRazorpayInstance();
    const keyId = getRazorpayKeyId();

    if (!razorpay || !keyId || !getRazorpayKeySecret()) {
      await db.update(payments).set({ status: "failed" }).where(eq(payments.id, payment.id));
      return NextResponse.json(
        {
          error:
            "Razorpay is not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET on the server.",
        },
        { status: 503 }
      );
    }

    let orderId = payment.razorpayOrderId;
    if (!orderId) {
      const order = await razorpay.orders.create({
        // Must equal the stored amount (2 dp) or verification later reports a mismatch.
        amount: Math.round(Number(amountKey) * 100),
        currency: "INR",
        receipt: payment.id,
      });
      orderId = order.id;
      await db
        .update(payments)
        .set({ razorpayOrderId: orderId })
        .where(eq(payments.id, payment.id));
    }

    return NextResponse.json({
      paymentId: payment.id,
      orderId,
      amount: finalAmount,
      currency: "INR",
      key: keyId,
    });
  } catch (err) {
    console.error("[payments/create-order] error:", err);
    return NextResponse.json({ error: "Failed to create order" }, { status: 500 });
  }
}
