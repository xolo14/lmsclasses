import { z } from "zod";

function emptyToUndefined(val: unknown) {
  if (val === "" || val === null || val === undefined) return undefined;
  return val;
}

export const DirectStudentSchema = z
  .object({
    name: z.string().min(2).max(100),
    email: z.string().email(),
    phone: z.string().regex(/^\d{10}$/, "Phone must be 10 digits"),
    password: z.string().min(8),
    confirmPassword: z.string(),
    collegeName: z.preprocess(emptyToUndefined, z.string().optional()),
    courseId: z.string().uuid("Select a course"),
    batchId: z.string().uuid("Select a batch"),
    directEnrollment: z.literal(true),
  })
  .refine((d) => d.password === d.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });

export type DirectStudentInput = z.infer<typeof DirectStudentSchema>;
