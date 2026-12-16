import { supabase, type CustomPlan, type Member } from "@/lib/supabase";

// Sin fallback de columnas a propósito: si falta la migración, tiene que fallar
// visiblemente en lugar de dar por guardado algo que no se guardó.
async function update(table: "members" | "custom_plans", gymId: string, id: string, changes: Record<string, unknown>) {
  const { data, error } = await supabase.from(table).update(changes).eq("gym_id", gymId).eq("id", id).select("id");
  if (error) throw error;
  if (!data?.length) throw new Error("No se actualizó ningún registro.");
}

export async function markMemberAlert(gymId: string, memberId: string, changes: Partial<Member>) {
  await update("members", gymId, memberId, changes);
  return changes;
}

export async function markComplementContacted(gymId: string, plan: CustomPlan) {
  const changes = { contacted_end_date: plan.end_date.slice(0, 10) };
  await update("custom_plans", gymId, plan.id, changes);
  return changes;
}
