import { db } from "@/lib/db";
import { systemSettings } from "@/lib/db/schema";

export const SYSTEM_SETTING_DEFAULTS = {
  hero_card_title: "Full Stack Bootcamp",
  hero_card_subtitle: "12 weeks · Live + Recorded",
  hero_card_student_count: "500+",
  hero_card_student_label: "Active Students",
  hero_card_live_badge: "Live class starting soon",
  hero_card_btn_text: "Join Live Class",
};

export type SystemSettings = typeof SYSTEM_SETTING_DEFAULTS;

/** Landing-page settings merged over their defaults. Throws if the database is unreachable. */
export async function getSystemSettings(): Promise<SystemSettings> {
  const rows = await db.select().from(systemSettings);
  const settings = { ...SYSTEM_SETTING_DEFAULTS };
  for (const row of rows) {
    if (row.key in SYSTEM_SETTING_DEFAULTS) {
      settings[row.key as keyof SystemSettings] = row.value;
    }
  }
  return settings;
}
