import type { CustomPlan, Member, Payment, Plan } from "@/lib/supabase";
import { getExpiredMembers, getExpiringMembers, getExpiringCustomPlans, getLatestCustomPlanByMember, getLongTermPlanFollowUps, getMembersToFollowUp, getMembersWithPartialDueSoon, getPlanIndexes, getRealMemberStatus, hasOverduePartialInstallment, toLocalDate } from "@/features/members/member-utils";

export const ALERTS = [
  { id: "expiring", label: "Plan por vencer · sin contactar", description: "Planes que vencen en los próximos 10 días, pendientes de contacto.", template: "Hola {nombre}, somos de {gimnasio}. Tu plan {plan} vence el {vencimiento}. ¿Querés coordinar tu renovación?" },
  { id: "contacted", label: "Plan por vencer · ya contactados", description: "Mismo plazo de 10 días, marcados como contactados en Socios.", template: "Hola {nombre}, te escribimos de {gimnasio} para dar seguimiento a la renovación de tu plan {plan}, que vence el {vencimiento}." },
  { id: "expired", label: "Plan vencido", description: "Socios con hasta 30 días desde el vencimiento, según el estado de Socios.", template: "Hola {nombre}, somos de {gimnasio}. Tu plan {plan} venció el {vencimiento}. ¿Te ayudamos a renovarlo?" },
  { id: "installment", label: "Cuota parcial vencida", description: "Saldo mayor a cero con fecha de cuota pendiente igual o anterior a hoy.", template: "Hola {nombre}, somos de {gimnasio}. Tenés un saldo pendiente de {saldo}, con fecha de pago {fecha_cuota}. Contactanos para coordinar el pago." },
  { id: "installment_soon", label: "Cuota parcial por vencer", description: "Saldo pendiente con fecha de cuota entre hoy y los próximos 10 días.", template: "Hola {nombre}, somos de {gimnasio}. Te recordamos que tu próxima cuota vence el {fecha_cuota}. Tu saldo pendiente total es {saldo}." },
  { id: "follow_up", label: "Seguimiento inicial", description: "Entre 5 y 12 días desde el inicio del último plan o el alta, pendientes de seguimiento.", template: "Hola {nombre}, somos de {gimnasio}. ¿Cómo venís con tus entrenamientos? Contanos si necesitás ayuda." },
  { id: "long_plan", label: "Seguimiento de planes largos", description: "Planes de al menos 5 meses que cumplieron 120 días, vigentes y pendientes de seguimiento.", template: "Hola {nombre}, te escribimos de {gimnasio}. Queremos saber cómo venís con tu plan {plan}. ¿Coordinamos un seguimiento?" },
  { id: "complement", label: "Complemento por vencer", description: "Complementos que aparecen en la alerta actual de Socios: último complemento activo por socio, con vencimiento en los próximos 10 días.", template: "Hola {nombre}, somos de {gimnasio}. Tu complemento {complemento} vence el {vencimiento_complemento}. ¿Querés renovarlo?" },
  { id: "inactive", label: "Socios inactivos", description: "Socios que figuran como inactivos según la fecha de vencimiento de su plan.", template: "Hola {nombre}, somos de {gimnasio}. ¡Nos gustaría volver a verte entrenando! ¿Te contamos las opciones para retomar?" },
] as const;
export type AlertId = typeof ALERTS[number]["id"];
export const TOKENS = ["nombre", "nombre_completo", "gimnasio", "plan", "vencimiento", "saldo", "fecha_cuota", "complemento", "vencimiento_complemento"] as const;
export function templateError(template: string) {
  if (!template.trim() || template.length > 2000) return "El mensaje debe tener entre 1 y 2000 caracteres.";
  const unknown = [...template.matchAll(/\{([^{}]+)\}/g)].find((match) => !(TOKENS as readonly string[]).includes(match[1]));
  return unknown ? `Variable desconocida: ${unknown[0]}. Usá los botones de datos disponibles.` : "";
}
export function whatsappPhone(value: string) {
  if (!/^[+\d\s().-]+$/.test(value.trim())) return null;
  let digits = value.replace(/\D/g, "");
  const international = value.trim().startsWith("+") || digits.startsWith("00");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (!international) {
    if (/^09\d{7}$/.test(digits)) digits = `598${digits.slice(1)}`;
    else if (/^9\d{7}$/.test(digits)) digits = `598${digits}`;
    else if (!digits.startsWith("598")) return null;
  }
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
}
export function alertRecipients(gymId: string, members: Member[], payments: Payment[], plans: Plan[], customPlans: CustomPlan[]) {
  const localMembers = members.filter((m) => m.gym_id === gymId);
  const localPayments = payments.filter((p) => p.gym_id === gymId);
  const indexes = getPlanIndexes(plans.filter((p) => p.gym_id === gymId));
  const complements = customPlans.filter((p) => p.gym_id === gymId);
  const expiringComplements = getExpiringCustomPlans(complements, getLatestCustomPlanByMember(complements));
  const complementByMember = new Map(expiringComplements.map((p) => [p.member_id, p]));
  const longIds = new Set(getLongTermPlanFollowUps(localMembers, localPayments, indexes.byId, indexes.byName).map((p) => p.memberId));
  const groups: Record<AlertId, Member[]> = {
    expiring: getExpiringMembers(localMembers, false), contacted: getExpiringMembers(localMembers, true),
    expired: getExpiredMembers(localMembers), installment: localMembers.filter(hasOverduePartialInstallment),
    installment_soon: getMembersWithPartialDueSoon(localMembers),
    follow_up: getMembersToFollowUp(localMembers, localPayments), long_plan: localMembers.filter((m) => longIds.has(m.id)),
    complement: localMembers.filter((m) => complementByMember.has(m.id)), inactive: localMembers.filter((m) => getRealMemberStatus(m) === "inactive"),
  };
  return { groups, complementByMember };
}
const dateLabel = (value?: string | null) => {
  const date = toLocalDate(value ?? "");
  return Number.isNaN(date.getTime()) ? "sin fecha registrada" : date.toLocaleDateString("es-UY");
};
export function renderAlertMessage(template: string, member: Member, gymName: string, complement?: CustomPlan) {
  const values: Record<typeof TOKENS[number], string> = {
    nombre: member.name.trim().split(/\s+/)[0] || "socio", nombre_completo: member.name, gimnasio: gymName,
    plan: member.plan?.replace(/^\s*\d+\s*[-–—]\s*(?=\S)/u, "").trim() || "sin plan", vencimiento: dateLabel(member.next_payment),
    saldo: new Intl.NumberFormat("es-UY", { style: "currency", currency: "UYU" }).format(member.balance_due ?? 0),
    fecha_cuota: dateLabel(member.next_installment_due), complemento: complement?.name ?? "sin complemento en esta alerta",
    vencimiento_complemento: dateLabel(complement?.end_date),
  };
  return template.replace(/\{([^{}]+)\}/g, (original, key: string) => values[key as keyof typeof values] ?? original);
}
