import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { systemSettings } from "@/lib/db/schema";
import { requireAuth } from "@/lib/api-auth";
import { logAction, getClientIp } from "@/lib/audit";
import { SYSTEM_SETTING_DEFAULTS as DEFAULTS, getSystemSettings } from "@/lib/system-settings";

export async function GET() {
  try {
    return NextResponse.json(await getSystemSettings());
  } catch (error: any) {
    console.error("[system-settings] GET failed:", error);
    return NextResponse.json({ error: "Failed to load system settings" }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const { error, session } = await requireAuth(["super_admin"]);
    if (error) return error;

    const body = await request.json();
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }

    const updates = [];
    for (const [key, value] of Object.entries(body)) {
      if (key in DEFAULTS) {
        const valStr = String(value ?? "").trim();
        updates.push(
          db
            .insert(systemSettings)
            .values({ key, value: valStr, updatedAt: new Date() })
            .onConflictDoUpdate({
              target: systemSettings.key,
              set: { value: valStr, updatedAt: new Date() },
            })
        );
      }
    }

    if (updates.length > 0) {
      await Promise.all(updates);

      await logAction({
        userId: session!.user.id,
        role: session!.user.role,
        action: "UPDATED_SYSTEM_SETTINGS",
        entity: "SystemSetting",
        metadata: { keys: Object.keys(body) },
        ipAddress: getClientIp(request),
      });
    }

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error("[system-settings] PATCH failed:", error);
    return NextResponse.json({ error: error.message ?? "Failed to update settings" }, { status: 500 });
  }
}
