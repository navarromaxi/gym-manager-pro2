import { type ClassValue, clsx } from "clsx"
import { twMerge } from "tailwind-merge"
import { Member } from "@/lib/supabase";
import { getRealMemberStatus } from "@/features/members/member-utils";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}


//Logica para poder utilizar que me recalcule el stado del socio para mostrar los inactivos
export function getRealStatus(member: Member): "active" | "expired" | "inactive" {
  return getRealMemberStatus(member);
}