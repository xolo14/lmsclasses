import { NextResponse } from "next/server";
import { requireCronSecret } from "@/lib/cron-auth";
import { processDelayedFollowUpEmails } from "@/lib/widget/lead-admin-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const unauthorized = requireCronSecret(request);
  if (unauthorized) return unauthorized;

  const sent = await processDelayedFollowUpEmails();
  return NextResponse.json({ ok: true, sent });
}
