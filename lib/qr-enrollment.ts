import { z } from "zod";
import { CARD_BRANDS, PAYMENT_METHODS } from "@/features/members/member-form";

export const RECEIPTS_BUCKET = "member-enrollment-receipts";
export const MAX_RECEIPT_BYTES = 4 * 1024 * 1024;
export const normalizeDocument = (value: string) => value.replace(/[^0-9a-z]/gi, "").toUpperCase();
export const localToday = () => new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Montevideo", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date());

export const enrollmentSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(3).max(150),
  cedula: z.string().trim().max(30).transform(normalizeDocument).pipe(z.string().min(5).max(20)),
  email: z.string().trim().email().max(200),
  phone: z.string().trim().min(6).max(40),
  referral_source: z.string().trim().max(150).default(""),
  plan_id: z.string().min(1).max(150),
  method: z.string().refine((value) => PAYMENT_METHODS.includes(value)),
  card_brand: z.string().max(40).default(""),
  card_installments: z.coerce.number().int().min(1).max(24).default(1),
  consent: z.literal(true),
  website: z.string().max(0).default(""),
}).superRefine((data, ctx) => {
  if (data.method.startsWith("Tarjeta") && !CARD_BRANDS.includes(data.card_brand)) {
    ctx.addIssue({ code: "custom", path: ["card_brand"], message: "Seleccioná la marca de la tarjeta." });
  }
});

export const configSchema = z.object({
  gymId: z.string().min(1).max(150),
  enabled: z.boolean(),
  transfer_instructions: z.string().trim().max(2000),
  plan_ids: z.array(z.string().min(1).max(150)).max(200),
});

export type Enrollment = {
  id: string; name: string; cedula: string; email: string; phone: string;
  referral_source: string; plan_name: string; price: number; method: string;
  card_brand: string | null; card_installments: number | null;
  receipt_path: string | null; status: "pending" | "approved" | "rejected";
  created_at: string; reviewed_at: string | null; review_note: string | null;
  member_id: string | null;
};

export function validReceiptSignature(bytes: Uint8Array, mime: string) {
  const begins = (...prefix: number[]) => prefix.every((value, index) => bytes[index] === value);
  if (mime === "application/pdf") return begins(37, 80, 68, 70, 45);
  if (mime === "image/jpeg") return begins(255, 216, 255);
  if (mime === "image/png") return begins(137, 80, 78, 71, 13, 10, 26, 10);
  if (mime === "image/webp") return begins(82, 73, 70, 70) && [87, 69, 66, 80].every((n, i) => bytes[i + 8] === n);
  return false;
}
