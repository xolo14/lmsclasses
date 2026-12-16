"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { dismissToast, subscribeToasts, type ToastItem } from "@/lib/toast";

const VARIANT_CLASS: Record<ToastItem["variant"], string> = {
  default: "border-border bg-background text-foreground",
  success: "border-emerald-500/40 bg-emerald-50 text-emerald-900",
  warning: "border-amber-500/50 bg-amber-50 text-amber-900",
  error: "border-red-500/40 bg-red-50 text-red-900",
};

export function Toaster() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  useEffect(() => subscribeToasts(setToasts), []);

  if (toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[100] flex w-[min(92vw,380px)] flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={`pointer-events-auto flex items-start gap-3 rounded-md border p-3 text-sm shadow-lg ${VARIANT_CLASS[t.variant]}`}
        >
          <span className="flex-1">{t.message}</span>
          <button type="button" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
