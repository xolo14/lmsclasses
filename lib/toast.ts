"use client";

export type ToastVariant = "default" | "warning" | "success" | "error";
export type ToastItem = { id: number; message: string; variant: ToastVariant };

type Listener = (items: ToastItem[]) => void;

let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<Listener>();

function emit() {
  for (const l of listeners) l(items);
}

export function subscribeToasts(listener: Listener): () => void {
  listeners.add(listener);
  listener(items);
  return () => {
    listeners.delete(listener);
  };
}

export function dismissToast(id: number) {
  items = items.filter((t) => t.id !== id);
  emit();
}

/** Minimal toast: toast.warning("...") from any client component. */
function push(message: string, variant: ToastVariant, durationMs = 8000) {
  const id = nextId++;
  items = [...items, { id, message, variant }];
  emit();
  if (durationMs > 0) setTimeout(() => dismissToast(id), durationMs);
}

export const toast = {
  show: (m: string) => push(m, "default"),
  success: (m: string) => push(m, "success"),
  warning: (m: string) => push(m, "warning", 10000),
  error: (m: string) => push(m, "error", 10000),
};
