"use client";

import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DirectStudentSchema,
  type DirectStudentInput,
} from "@/lib/validations/super-admin-student";
import { generatePassword } from "@/lib/razorpay";
import { toast } from "@/lib/toast";

interface AddDirectStudentModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

type CourseOption = { id: string; title: string; price: string; isActive: boolean; duration?: string | null; type: "live" | "record" };
type BatchOption = { id: string; name: string; courseId: string; organisationId: string | null };

export function AddDirectStudentModal({ isOpen, onClose, onSuccess }: AddDirectStudentModalProps) {
  const [showPassword, setShowPassword] = useState(false);
  const [submitError, setSubmitError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  const form = useForm<DirectStudentInput>({
    resolver: zodResolver(DirectStudentSchema),
    defaultValues: {
      name: "",
      email: "",
      phone: "",
      password: "",
      confirmPassword: "",
      collegeName: "",
      directEnrollment: true,
    },
  });

  const courseId = form.watch("courseId");

  const { data: courses = [] } = useQuery<CourseOption[]>({
    queryKey: ["courses-for-direct-student"],
    queryFn: async () => {
      const liveRes = await fetch("/api/live-courses");
      if (!liveRes.ok) throw new Error("Failed to load courses");
      const liveData = await liveRes.json();
      return (Array.isArray(liveData) ? liveData : [])
        .map((c: CourseOption) => ({ ...c, type: "live" as const }))
        .filter((c: CourseOption) => c.isActive !== false)
        .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true }));
    },
    enabled: isOpen,
  });

  const { data: batches = [] } = useQuery<BatchOption[]>({
    queryKey: ["batches-for-direct-student", courseId],
    queryFn: async () => {
      const res = await fetch(`/api/batches?courseId=${courseId}`);
      if (!res.ok) return [];
      const data = await res.json();
      return Array.isArray(data) ? data : [];
    },
    enabled: isOpen && !!courseId,
  });

  useEffect(() => {
    if (isOpen) {
      const generatedPassword = generatePassword(12);
      form.reset({
        name: "",
        email: "",
        phone: "",
        password: generatedPassword,
        confirmPassword: generatedPassword,
        collegeName: "",
        directEnrollment: true,
        courseId: undefined,
        batchId: undefined,
      });
      setSubmitError(undefined);
      setShowPassword(true);
    }
  }, [isOpen, form]);

  useEffect(() => {
    if (!courseId) form.setValue("batchId", undefined as unknown as string);
  }, [courseId, form]);

  const onSubmit = async (data: DirectStudentInput) => {
    setSubmitting(true);
    setSubmitError(undefined);
    try {
      const res = await fetch("/api/super-admin/students", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(typeof json.error === "string" ? json.error : "Failed to create student");
      }
      const generatedPassword = generatePassword(12);
      form.reset({
        name: "",
        email: "",
        phone: "",
        password: generatedPassword,
        confirmPassword: generatedPassword,
        collegeName: "",
        directEnrollment: true,
        courseId: undefined,
        batchId: undefined,
      });
      if (json.emailSent === false) {
        toast.warning(
          `Student created, but the welcome email to ${data.email} was not sent${
            typeof json.emailError === "string" ? ` (${json.emailError})` : ""
          }. Use "Resend welcome email" on their row once mail is fixed.`
        );
      }
      onSuccess();
      onClose();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Failed to create student");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[min(90dvh,90vh)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add Student Directly</DialogTitle>
          <DialogDescription>
            Select a live course and batch. The student is enrolled without an organisation. No payment required.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6" autoComplete="off">
          <div className="space-y-4">
            <p className="text-sm font-medium text-muted-foreground">Student Details</p>

            <div className="space-y-2">
              <Label htmlFor="ds-name">Full Name</Label>
              <Input id="ds-name" {...form.register("name")} />
              {form.formState.errors.name && (
                <p className="text-xs text-destructive">{form.formState.errors.name.message}</p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="ds-email">Email Address</Label>
              <Input
                id="ds-email"
                type="email"
                autoComplete="off"
                readOnly
                onFocus={(e) => e.target.removeAttribute("readonly")}
                {...form.register("email")}
              />
              {form.formState.errors.email && (
                <p className="text-xs text-destructive">{form.formState.errors.email.message}</p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="ds-phone">Phone Number</Label>
              <Input id="ds-phone" {...form.register("phone")} />
              {form.formState.errors.phone && (
                <p className="text-xs text-destructive">{form.formState.errors.phone.message}</p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="ds-password">Password</Label>
              <p className="text-xs text-muted-foreground">Auto-generated — sent in the welcome email. You can edit before saving.</p>
              <div className="relative">
                <Input
                  id="ds-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  {...form.register("password")}
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {form.formState.errors.password && (
                <p className="text-xs text-destructive">{form.formState.errors.password.message}</p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="ds-confirm">Confirm Password</Label>
              <Input
                id="ds-confirm"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                {...form.register("confirmPassword")}
              />
              {form.formState.errors.confirmPassword && (
                <p className="text-xs text-destructive">
                  {form.formState.errors.confirmPassword.message}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="ds-college">College / Institution (optional)</Label>
              <Input id="ds-college" {...form.register("collegeName")} />
              {form.formState.errors.collegeName && (
                <p className="text-xs text-destructive">
                  {form.formState.errors.collegeName.message}
                </p>
              )}
            </div>
          </div>

          <div className="space-y-4">
            <p className="text-sm font-medium text-muted-foreground">Course and batch</p>

            <div className="space-y-2">
              <Label>Course</Label>
              <Select
                value={courseId}
                onValueChange={(v) => {
                  form.setValue("courseId", v, { shouldValidate: true });
                  form.setValue("batchId", undefined as unknown as string, { shouldValidate: true });
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select a live course" />
                </SelectTrigger>
                <SelectContent>
                  {courses.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.title} — ₹{parseFloat(c.price).toLocaleString("en-IN")}
                      {c.duration ? ` (${c.duration})` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {form.formState.errors.courseId && (
                <p className="text-xs text-destructive">{form.formState.errors.courseId.message}</p>
              )}
            </div>

            <div className="space-y-2">
              <Label>Batch</Label>
              <Select
                value={form.watch("batchId")}
                onValueChange={(v) => form.setValue("batchId", v, { shouldValidate: true })}
                disabled={!courseId}
              >
                <SelectTrigger>
                  <SelectValue placeholder={courseId ? "Select a batch" : "Select a course first"} />
                </SelectTrigger>
                <SelectContent>
                  {batches.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.name}
                      {b.organisationId === null ? " (Direct)" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {form.formState.errors.batchId && (
                <p className="text-xs text-destructive">{form.formState.errors.batchId.message}</p>
              )}
              {courseId && batches.length === 0 && (
                <p className="text-xs text-destructive">
                  This course has no batches. Create a batch before adding the student.
                </p>
              )}
            </div>
          </div>

          {submitError && <p className="text-sm text-destructive">{submitError}</p>}

          <Button type="submit" disabled={submitting || !courseId || !form.watch("batchId")} className="w-full">
            {submitting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Creating...
              </>
            ) : (
              "Create Student"
            )}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
