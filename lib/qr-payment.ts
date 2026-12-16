import { z } from "zod";
import { CARD_BRANDS, PAYMENT_METHODS } from "@/features/members/member-form";
import { normalizeDocument } from "@/lib/qr-enrollment";

export const qrPaymentLookupSchema = z.object({
  cedula: z.string().max(30).transform(normalizeDocument).pipe(z.string().min(5).max(20)),
  website: z.string().max(0).default(""),
});
export const qrPaymentSchema = z.object({
  id: z.string().uuid(), token: z.string().min(1).max(3000),
  kind: z.enum(["new_plan", "balance"]), plan_id: z.string().max(150).default(""),
  quoted_plan_price: z.coerce.number().finite().nonnegative().max(10000000).default(0),
  amount: z.coerce.number().finite().positive().max(10000000).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 0.00001),
  method: z.string().refine((value) => PAYMENT_METHODS.includes(value)),
  card_brand: z.string().max(40).default(""),
  card_installments: z.coerce.number().int().min(1).max(24).default(1),
  website: z.string().max(0).default(""),
}).superRefine((data, ctx) => {
  if (data.kind === "new_plan" && !data.plan_id) ctx.addIssue({ code: "custom", path: ["plan_id"], message: "Elegí un plan." });
  if (data.method.startsWith("Tarjeta") && !CARD_BRANDS.includes(data.card_brand)) ctx.addIssue({ code: "custom", path: ["card_brand"], message: "Elegí la marca de tarjeta." });
});

export const qrPaymentDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
});

export const paymentSummary = (balance: number, price: number, amount: number) => {
  const total = Math.round((balance + price) * 100) / 100;
  return { total, remaining: Math.round((total - amount) * 100) / 100,
    towardsBalance: Math.min(balance, amount), towardsPlan: Math.max(0, Math.round((amount - balance) * 100) / 100) };
};

export type QRPaymentRequest = {
  id: string; member_id: string; member_name: string; cedula: string;
  kind: "new_plan" | "balance"; plan_name: string | null; plan_id: string | null;
  previous_plan: string | null; previous_end: string | null;
  balance_before: number; plan_price: number; amount: number; remaining_balance: number;
  method: string; card_brand: string | null; card_installments: number | null;
  receipt_path: string | null; status: "pending" | "approved" | "rejected";
  created_at: string; reviewed_at: string | null; review_note: string | null;
  start_date: string | null; payment_date: string | null; next_due: string | null;
};
