import { supabase, type Member } from "@/lib/supabase";

// Si falta una columna tiene que fallar visiblemente, en lugar de dar por guardado
// algo que no se guardó. La única excepción está en markMemberAlert.
async function update(table: "members" | "custom_plans", gymId: string, id: string, changes: Record<string, unknown>) {
  const { data, error } = await supabase.from(table).update(changes).eq("gym_id", gymId).eq("id", id).select("id");
  if (error) throw error;
  if (!data?.length) throw new Error("No se actualizó ningún registro.");
}

export const expiringContactedChanges = (member: Member): Partial<Member> => ({
  expiring_soon_contacted: true,
  expiring_contacted_for: member.next_payment.slice(0, 10),
});

/** Devuelve los cambios que efectivamente se guardaron. */
export async function markMemberAlert(gymId: string, memberId: string, changes: Partial<Member>): Promise<Partial<Member>> {
  try {
    await update("members", gymId, memberId, changes);
    return changes;
  } catch (error) {
    // Antes de aplicar la migración, plan por vencer sigue funcionando con el sí/no anterior.
    const message = (error as { message?: string } | null)?.message ?? "";
    if (!("expiring_contacted_for" in changes) || !message.includes("expiring_contacted_for")) throw error;
    const { expiring_contacted_for: _missing, ...legacy } = changes;
    await update("members", gymId, memberId, legacy);
    return legacy;
  }
}

export async function setComplementContacted(gymId: string, planId: string, endDate: string | null) {
  const changes = { contacted_end_date: endDate };
  await update("custom_plans", gymId, planId, changes);
  return changes;
}
