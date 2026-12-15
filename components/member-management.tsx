"use client";

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Plus, Edit, Trash2, Search, CalendarClock, Filter, RotateCcw, X } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { authenticatedFetch } from "@/lib/authenticated-fetch";
import type { Member, Payment, Plan, CustomPlan } from "@/lib/supabase";
import { detectContractTable } from "@/lib/contract-table";
import type { ContractTableName } from "@/lib/contract-table";
import {
  calculatePlanEndDate,
  formatDateForAlert,
  getRealMemberStatus as getRealStatus,
  MEMBERS_PER_BATCH,
  filterMembers,
  getLatestPlanStartDateByMember,
  getLatestCustomPlanByMember,
  getComplementFilterIndex,
  type ComplementStatusFilter,
  getMembersToFollowUp,
  getExpiringCustomPlans,
  getExpiringMembers,
  getExpiredMembers,
  getMembersWithBalanceDue,
  getDaysUntilExpiration,
  getLongTermPlanFollowUps,
  getPlanIndexes,
  hasOverduePartialInstallment,
  sortMembers,
  type MemberSortOption,
  toLocalDate,
} from "@/features/members/member-utils";
import {
  CARD_BRANDS,
  createInitialNewMember,
  PAYMENT_METHODS,
} from "@/features/members/member-form";
import { MemberStatusBadge } from "@/features/members/components/member-status-badge";
import {
  deleteMemberAndPayments,
  createMemberWithInitialPayment,
  updateMemberFlag,
  updateMemberAndRelatedNames,
} from "@/features/members/member-repository";

export interface MemberManagementProps {
  members: Member[];
  setMembers: (members: Member[]) => void;
  payments: Payment[];
  setPayments: (payments: Payment[]) => void;
  plans: Plan[];
  customPlans: CustomPlan[];
  setCustomPlans: (plans: CustomPlan[]) => void;
  gymId: string;
  initialFilter?: string;
  onFilterChange?: (filter: string) => void;
  serverPaging?: boolean;
}

export function MemberManagement({
  members,
  setMembers,
  payments,
  setPayments,
  plans,
  customPlans,
  setCustomPlans,
  gymId,
  initialFilter = "all",
  onFilterChange,
  serverPaging = false,
}: MemberManagementProps) {
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
  const [editingMember, setEditingMember] = useState<Member | null>(null);
  const [editingPlanStartDate, setEditingPlanStartDate] = useState("");
  const [editingPlanPaymentId, setEditingPlanPaymentId] = useState<string | null>(
    null
  );
  const editDescriptionRef = useRef<HTMLTextAreaElement | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState(searchTerm);

  useEffect(() => {
    const id = setTimeout(
      () => setDebouncedSearch(searchTerm.trim().toLowerCase()),
      250
    ); // 250ms
    return () => clearTimeout(id);
  }, [searchTerm]);

  const [statusFilter, setStatusFilter] = useState(initialFilter);
  const [planFilter, setPlanFilter] = useState("all");
  const [complementFilter, setComplementFilter] = useState("all");
  const [complementStatusFilter, setComplementStatusFilter] = useState<ComplementStatusFilter>("current");
  const [sortOption, setSortOption] = useState<MemberSortOption>(
    "recent_activity_desc"
  );
  const [newMember, setNewMember] = useState(createInitialNewMember);
  const isCardPayment = ["Tarjeta de Crédito", "Tarjeta de Débito"].includes(
    newMember.paymentMethod
  );
  const [contractTable, setContractTable] = useState<ContractTableName | null>(
    null
  );
  const [refreshKey, setRefreshKey] = useState(0);
  const [visibleCount, setVisibleCount] = useState(MEMBERS_PER_BATCH);
  const [dismissedCustomPlanAlertIds, setDismissedCustomPlanAlertIds] =
    useState<string[]>([]);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [pendingDeleteMemberId, setPendingDeleteMemberId] =
    useState<string | null>(null);

  const planIndexes = useMemo(() => getPlanIndexes(plans), [plans]);
  const planById = planIndexes.byId;
  const planByName = planIndexes.byName;
  const availablePlanNames = useMemo(
    () =>
      Array.from(
        new Set(
          plans
            .map((plan) => plan.name?.trim())
            .filter((planName): planName is string => Boolean(planName))
        )
      ).sort((first, second) => first.localeCompare(second, "es")),
    [plans]
  );

  const latestCustomPlanByMember = useMemo(
    () => getLatestCustomPlanByMember(customPlans),
    [customPlans]
  );

  const complementFilterIndex = useMemo(
    () => getComplementFilterIndex(customPlans, gymId, new Date(), complementStatusFilter),
    [customPlans, gymId, complementStatusFilter]
  );

  const selectedPlanForNewMember = useMemo(() => {
    return plans.find((p) => p.name === newMember.plan) ?? null;
  }, [plans, newMember.plan]);

  const calculatedPlanEndDate = useMemo(
    () =>
      calculatePlanEndDate(newMember.planStartDate, selectedPlanForNewMember),
    [newMember.planStartDate, selectedPlanForNewMember]
  );

  const nextInstallmentDueValue =
    newMember.installments === 1
      ? calculatedPlanEndDate
      : newMember.nextInstallmentDue || calculatedPlanEndDate;

  useEffect(() => {
    const checkTable = async () => {
      const table = await detectContractTable();
      setContractTable(table);
    };

    checkTable();
  }, []);
  useEffect(() => {
    setStatusFilter(initialFilter);
  }, [initialFilter]);

  useEffect(() => {
    if (onFilterChange) {
      onFilterChange(statusFilter);
    }
  }, [statusFilter, onFilterChange]);

  useEffect(() => {
    if (serverPaging) {
      console.warn(
        "serverPaging se paso a MemberManagement, pero esta version no implementa paginacion desde el servidor."
      );
    }
  }, [serverPaging]);

  const expiringCustomPlans = useMemo(
    () => getExpiringCustomPlans(customPlans, latestCustomPlanByMember),
    [customPlans, latestCustomPlanByMember]
  );

  const sortedMembers = useMemo(
    () => sortMembers(members, sortOption),
    [members, sortOption]
  );

  const membersToFollowUp = useMemo(
    () => getMembersToFollowUp(members, payments),
    [members, payments]
  );
  const followUpMemberIds = useMemo(
    () => new Set(membersToFollowUp.map((member) => member.id)),
    [membersToFollowUp]
  );
  const longTermPlanFollowUps = useMemo(
    () => getLongTermPlanFollowUps(members, payments, planById, planByName),
    [members, payments, planById, planByName]
  );
  const latestPlanStartDateByMember = useMemo(
    () => getLatestPlanStartDateByMember(payments),
    [payments]
  );
  const longTermFollowUpMemberIds = useMemo(
    () => new Set(longTermPlanFollowUps.map((alert) => alert.memberId)),
    [longTermPlanFollowUps]
  );

  const filteredMembers = useMemo(() => {
    const expiringCustomPlanMemberIds =
      statusFilter === "custom_expiring"
        ? new Set(expiringCustomPlans.map((plan) => plan.member_id))
        : null;
    const membersByStatusAndSearch = filterMembers({
      members: sortedMembers,
      search: debouncedSearch,
      statusFilter,
      followUpMemberIds,
      longTermFollowUpMemberIds,
      expiringCustomPlanMemberIds,
      hasOverduePartialInstallment,
    });
    const membersByComplement = complementFilter === "all"
      ? membersByStatusAndSearch
      : membersByStatusAndSearch.filter((member) =>
          complementFilterIndex.memberIdsByName.get(complementFilter.slice(5))?.has(member.id)
        );
    if (planFilter === "all") return membersByComplement;
    if (planFilter === "without_plan") {
      return membersByComplement.filter((member) => !member.plan?.trim());
    }
    return membersByComplement.filter(
      (member) => member.plan?.trim() === planFilter
    );
  }, [
    sortedMembers,
    debouncedSearch,
    statusFilter,
    expiringCustomPlans,
    longTermFollowUpMemberIds,
    followUpMemberIds,
    planFilter,
    complementFilter,
    complementFilterIndex,
  ]);

  useEffect(() => {
    setVisibleCount(MEMBERS_PER_BATCH);
  }, [debouncedSearch, sortOption, statusFilter, planFilter, complementFilter, complementStatusFilter]);

  const hasActiveSearch = debouncedSearch.length > 0;
  const totalFiltered = filteredMembers.length;
  const currentVisibleCount = hasActiveSearch
    ? totalFiltered
    : Math.min(visibleCount, totalFiltered);
  const displayedMembers = filteredMembers.slice(0, currentVisibleCount);
  const canLoadMore = !hasActiveSearch && currentVisibleCount < totalFiltered;

  const handleLoadMore = () => {
    setVisibleCount((prev) =>
      Math.min(prev + MEMBERS_PER_BATCH, filteredMembers.length)
    );
  };

  const syncMemberWithFusionar = async (memberId: string) => {
    try {
      const response = await authenticatedFetch("/api/facial-access", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gymId, action: "sync_members", memberId }),
      });
      if (response.status === 403) return null;

      const payload = (await response.json().catch(() => null)) as
        | { error?: string; failures?: string[] }
        | null;
      if (!response.ok || payload?.failures?.length) {
        return payload?.error ?? payload?.failures?.[0] ?? "No se pudo sincronizar con Fusionar.";
      }
      return null;
    } catch {
      return "El socio quedó guardado, pero no se pudo sincronizar con Fusionar.";
    }
  };

  const getLatestPlanPayment = (memberId: string) => {
    let latestPayment: Payment | null = null;
    let latestStartTime = -Infinity;

    for (const payment of payments) {
      if (
        payment.member_id !== memberId ||
        payment.type !== "plan" ||
        !payment.start_date
      ) {
        continue;
      }
      const startTime = toLocalDate(payment.start_date).getTime();
      if (!Number.isNaN(startTime) && startTime > latestStartTime) {
        latestPayment = payment;
        latestStartTime = startTime;
      }
    }

    return latestPayment;
  };

  const openEditMember = (member: Member) => {
    const latestPlanPayment = getLatestPlanPayment(member.id);
    setEditingMember(member);
    setEditingPlanPaymentId(latestPlanPayment?.id ?? null);
    setEditingPlanStartDate(latestPlanPayment?.start_date ?? member.last_payment ?? "");
    setIsEditDialogOpen(true);
  };

  const handleAddMember = async () => {
    try {
      const startDate = new Date(newMember.planStartDate);
      const nextPayment = new Date(startDate);
      const selectedPlan = plans.find((p) => p.name === newMember.plan);

      if (!selectedPlan) {
        alert("Debes seleccionar un plan");
        return;
      }
      if (newMember.planPrice < 0) {
        alert("Debes ingresar un precio válido");
        return;
      }
      const installments = newMember.installments || 1;
      const paymentAmount =
        newMember.planPrice === 0
          ? 0
          : installments === 1
          ? newMember.planPrice
          : newMember.paymentAmount;
      if (newMember.planPrice > 0 && paymentAmount <= 0) {
        alert("Debes ingresar un monto válido");
        return;
      }
      if (paymentAmount > newMember.planPrice) {
        alert("El monto no puede ser mayor al precio del plan");
        return;
      }

      if (selectedPlan.duration_type === "days") {
        nextPayment.setDate(nextPayment.getDate() + selectedPlan.duration);
      } else if (selectedPlan.duration_type === "months") {
        nextPayment.setMonth(nextPayment.getMonth() + selectedPlan.duration);
      } else if (selectedPlan.duration_type === "years") {
        nextPayment.setFullYear(
          nextPayment.getFullYear() + selectedPlan.duration
        );
      }

      const nextPaymentISO = nextPayment.toISOString().split("T")[0];
      const nextInstallmentDue =
        installments === 1
          ? nextPaymentISO
          : newMember.nextInstallmentDue || nextPaymentISO;

      const today = new Date();
      const diffTime = today.getTime() - nextPayment.getTime();
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

      let memberStatus: "active" | "expired" | "inactive" = "active";
      let inactiveLevel: "green" | "yellow" | "red" | undefined = undefined;

      if (nextPayment > today) {
        memberStatus = "active";
      } else if (diffDays > 0) {
        if (diffDays > 30) {
          memberStatus = "inactive";
          inactiveLevel = "yellow";
        } else {
          memberStatus = "expired";
        }
      } else {
        memberStatus = "expired";
      }

      const planName = selectedPlan?.name || newMember.plan || "";
      const paymentDescription =
        newMember.description?.trim() || `Pago de plan ${planName}`.trim();
      const memberId = `${gymId}_member_${Date.now()}`;

      const member: Member = {
        id: memberId,
        gym_id: gymId,
        name: newMember.name,
        email: newMember.email,
        phone: newMember.phone,
        cedula: newMember.cedula?.trim() || null,
        referral_source: newMember.referralSource || null,
        plan: newMember.plan,
        plan_price: newMember.planPrice,
        description: newMember.description || null,
        join_date: newMember.paymentDate,
        last_payment: newMember.planStartDate,
        next_payment: nextPaymentISO,
        next_installment_due: nextInstallmentDue,
        status: memberStatus,
        inactive_level: inactiveLevel,
        balance_due: newMember.planPrice - paymentAmount,
        followed_up: false,
        expiring_soon_contacted: false,
      };

      // Crear pago inicial
      const payment: Payment = {
        id: `${gymId}_payment_${Date.now()}`,
        gym_id: gymId,
        member_id: memberId,
        member_name: member.name,
        amount: paymentAmount,
        date: newMember.paymentDate,
        start_date: newMember.planStartDate,
        plan: member.plan,
        method: newMember.paymentMethod,
        card_brand: ["Tarjeta de Crédito", "Tarjeta de Débito"].includes(
          newMember.paymentMethod
        )
          ? newMember.cardBrand
          : undefined,
        card_installments:
          newMember.paymentMethod === "Tarjeta de Crédito"
            ? newMember.cardInstallments
            : undefined,
        type: "plan",
        description: paymentDescription,
        plan_id: selectedPlan?.id,
      };

      await createMemberWithInitialPayment({
        member,
        payment,
        contractTable,
        installments,
        planId: selectedPlan?.id,
      });

      // Actualizar estados locales
      setMembers([...members, member]);
      setPayments([...payments, payment]);

      const fusionarError = await syncMemberWithFusionar(member.id);
      if (fusionarError) {
        alert(`El socio se creó, pero quedó pendiente de sincronización facial: ${fusionarError}`);
      }

      setNewMember(createInitialNewMember());
      setIsAddDialogOpen(false);
    } catch (error) {
      console.error("Error agregando miembro:", error);
      alert(error instanceof Error ? error.message : "Error al agregar el miembro. Inténtalo de nuevo.");
    }
  };

  const handleEditMember = async () => {
    if (!editingMember) return;

    try {
      const currentMember = members.find((member) => member.id === editingMember.id);
      const originalPlanStartDate = editingPlanPaymentId
        ? payments.find((payment) => payment.id === editingPlanPaymentId)?.start_date ?? ""
        : currentMember?.last_payment ?? "";
      const planStartDateChanged =
        Boolean(editingPlanStartDate) &&
        editingPlanStartDate !== originalPlanStartDate;
      const resetExpiringSoonContacted =
        !!currentMember &&
        currentMember.next_payment !== editingMember.next_payment;
      const nextPaymentDate = new Date(editingMember.next_payment);
      const today = new Date();
      const diffDays = Math.ceil(
        (today.getTime() - nextPaymentDate.getTime()) / 86400000
      );
      let newStatus: "active" | "expired" | "inactive" = "active";
      let newInactive: "green" | "yellow" | "red" | undefined;
      if (diffDays > 0) {
        if (diffDays <= 30) {
          newStatus = "expired";
        } else {
          newStatus = "inactive";
          newInactive = "yellow";
        }
      }
      await updateMemberAndRelatedNames(editingMember.id, editingMember.name, {
        name: editingMember.name,
        email: editingMember.email,
        phone: editingMember.phone,
        cedula: editingMember.cedula ?? null,
        // Se conserva el fin del plan: este campo solo refleja el inicio elegido.
        last_payment: editingPlanStartDate || editingMember.last_payment,
        next_payment: editingMember.next_payment,
        next_installment_due:
          editingMember.next_installment_due || editingMember.next_payment,
        expiring_soon_contacted: resetExpiringSoonContacted
          ? false
          : editingMember.expiring_soon_contacted ?? false,
        status: newStatus,
        inactive_level: newInactive,
      });

      // El inicio que se muestra en Socios vive en el pago de plan más reciente.
      // No se recalcula el vencimiento ni se modifica el plan al corregirlo.
      if (editingPlanPaymentId && planStartDateChanged) {
        const { error: paymentError } = await supabase
          .from("payments")
          .update({ start_date: editingPlanStartDate })
          .eq("id", editingPlanPaymentId);
        if (paymentError) throw paymentError;
      }

      const updatedMembers = members.map((m) =>
        m.id === editingMember.id
          ? {
              ...editingMember,
              last_payment: editingPlanStartDate || editingMember.last_payment,
              expiring_soon_contacted: resetExpiringSoonContacted
                ? false
                : editingMember.expiring_soon_contacted,
              status: newStatus,
              inactive_level: newInactive,
            }
          : m
      );
      const updatedPayments = payments.map((payment) =>
        payment.member_id !== editingMember.id
          ? payment
          : {
              ...payment,
              member_name: editingMember.name,
              ...(payment.id === editingPlanPaymentId && planStartDateChanged
                ? { start_date: editingPlanStartDate }
                : {}),
            }
      );

      const updatedCustomPlans = customPlans.map((plan) =>
        plan.member_id === editingMember.id
          ? { ...plan, member_name: editingMember.name }
          : plan
      );

      setMembers(updatedMembers);
      setPayments(updatedPayments);
      setCustomPlans(updatedCustomPlans);
      const fusionarError = await syncMemberWithFusionar(editingMember.id);
      if (fusionarError) {
        alert(`Los cambios del socio se guardaron, pero quedaron pendientes de sincronización facial: ${fusionarError}`);
      }
      setIsEditDialogOpen(false);
      setEditingMember(null);
    } catch (error) {
      console.error("Error editando miembro:", error);
      alert("Error al editar el miembro. Inténtalo de nuevo.");
    }
  };

  const handleDeleteMember = async (id: string) => {
    try {
      await deleteMemberAndPayments(id);

      // Actualizar estados locales
      setMembers(members.filter((m) => m.id !== id));
      setPayments(payments.filter((p) => p.member_id !== id));
    } catch (error) {
      console.error("Error eliminando miembro:", error);
      alert("Error al eliminar el miembro. Inténtalo de nuevo.");
    }
  };
  const confirmDeleteMember = async () => {
    if (!pendingDeleteMemberId) return;
    const memberId = pendingDeleteMemberId;
    setPendingDeleteMemberId(null);
    setDeleteDialogOpen(false);

    if (!confirm("Estas seguro de que quieres eliminar este miembro?")) return;

    await handleDeleteMember(memberId);
  };

  //Función para marcar como contactado
  const handleMarkAsFollowedUp = async (memberId: string) => {
    try {
      await updateMemberFlag(memberId, "followed_up");

      const updatedMembers = members.map((m) =>
        m.id === memberId ? { ...m, followed_up: true } : m
      );
      setMembers(updatedMembers);
      setRefreshKey((prev) => prev + 1); // Forzar rerender
    } catch (error) {
      console.error("Error al marcar como contactado:", error);
      alert("No se pudo marcar como contactado.");
    }
  };

  const handleMarkLongPlanFollowedUp = async (memberId: string) => {
    try {
      setMembers(
        members.map((m) =>
          m.id === memberId ? { ...m, long_plan_followed_up: true } : m
        )
      );
      setRefreshKey((prev) => prev + 1);
    } catch (error) {
      console.error(
        "Error al marcar seguimiento de plan largo como realizado:",
        error
      );
      alert("No se pudo marcar el seguimiento del plan largo.");
    }
  };

  const handleMarkExpiringSoonContacted = async (memberId: string) => {
    try {
      await updateMemberFlag(memberId, "expiring_soon_contacted");

      setMembers(
        members.map((m) =>
          m.id === memberId ? { ...m, expiring_soon_contacted: true } : m
        )
      );
      setRefreshKey((prev) => prev + 1);
    } catch (error) {
      console.error("Error al marcar próximo a vencerse como contactado:", error);
      alert("No se pudo marcar el próximo vencimiento como contactado.");
    }
  };

  const expiringMembers = getExpiringMembers(members, false);
  const expiringSoonContactedMembers = getExpiringMembers(members, true);
  const expiredMembers = getExpiredMembers(members);
  const membersWithBalanceDue = getMembersWithBalanceDue(members);
  const todayMidnight = new Date();
  todayMidnight.setHours(0, 0, 0, 0);
  const membersWithPartialDueSoon = membersWithBalanceDue.filter((member) => {
    if (!member.next_installment_due) return false;
    const dueDate = toLocalDate(member.next_installment_due);
    if (Number.isNaN(dueDate.getTime())) return false;
    const diffDays = Math.ceil(
      (dueDate.getTime() - todayMidnight.getTime()) / 86400000
    );
    return diffDays <= 10 && diffDays >= 0;
  });
  const membersWithPartialOverdue = members.filter(
    hasOverduePartialInstallment
  );
  const expiringCustomPlansForAlert = expiringCustomPlans;
  const visibleExpiringCustomPlansForAlert = expiringCustomPlansForAlert.filter(
    (plan) => !dismissedCustomPlanAlertIds.includes(plan.id)
  );
  const expiringCustomPlanMembersCount = new Set(
    expiringCustomPlansForAlert.map((plan) => plan.member_id)
  ).size;
  const handleDismissCustomPlanAlert = useCallback((planId: string) => {
    setDismissedCustomPlanAlertIds((prev) =>
      prev.includes(planId) ? prev : [...prev, planId]
    );
  }, []);

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h2 className="text-3xl font-bold tracking-tight">
            Gestión de Socios
          </h2>
          <p className="text-muted-foreground">
            Administra los miembros del gimnasio
          </p>
        </div>
        <Dialog open={isAddDialogOpen} onOpenChange={setIsAddDialogOpen}>
          <DialogTrigger asChild>
            <Button>
              <Plus className="mr-2 h-4 w-4" />
              Nuevo Socio
            </Button>
          </DialogTrigger>
          <DialogContent className="sm:max-w-5xl">
            <DialogHeader>
              <DialogTitle>Agregar Nuevo Socio</DialogTitle>
              <DialogDescription>
                Completa los datos del nuevo miembro del gimnasio.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-6 py-4 max-h-[80vh] overflow-y-auto pr-2">
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                <div className="grid gap-2">
                  <Label htmlFor="name">Nombre completo</Label>
                  <Input
                    id="name"
                    value={newMember.name}
                    onChange={(e) =>
                      setNewMember({ ...newMember, name: e.target.value })
                    }
                    placeholder="Juan Pérez"
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="email">Email</Label>
                  <Input
                    id="email"
                    type="email"
                    value={newMember.email}
                    onChange={(e) =>
                      setNewMember({ ...newMember, email: e.target.value })
                    }
                    placeholder="juan@email.com"
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="referralSource">Como nos conocistes?</Label>
                  <Select
                    value={newMember.referralSource || "none"}
                    onValueChange={(value) =>
                      setNewMember({
                        ...newMember,
                        referralSource: value === "none" ? "" : value,
                      })
                    }
                  >
                    <SelectTrigger id="referralSource">
                      <SelectValue placeholder="Sin seleccionar" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Sin seleccionar</SelectItem>
                      <SelectItem value="Facebook">Facebook</SelectItem>
                      <SelectItem value="Instagram">Instagram</SelectItem>
                      <SelectItem value="Referido">Referido</SelectItem>
                      <SelectItem value="Pase por el club">
                        Pase por el club
                      </SelectItem>
                      <SelectItem value="Whatssap">Whatssap</SelectItem>
                      <SelectItem value="Otro">Otro</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="phone">Teléfono</Label>
                  <Input
                    id="phone"
                    value={newMember.phone}
                    onChange={(e) =>
                      setNewMember({ ...newMember, phone: e.target.value })
                    }
                    placeholder="099123456"
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="cedula">Cedula</Label>
                  <Input
                    id="cedula"
                    value={newMember.cedula}
                    onChange={(e) =>
                      setNewMember({ ...newMember, cedula: e.target.value })
                    }
                    placeholder="Ej: 12345678"
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="planStartDate">
                    Fecha de inicio del plan
                  </Label>
                  <Input
                    id="planStartDate"
                    type="date"
                    value={newMember.planStartDate}
                    onChange={(e) => {
                      const value = e.target.value;
                      const computedNext = calculatePlanEndDate(
                        value,
                        selectedPlanForNewMember
                      );
                      setNewMember({
                        ...newMember,
                        planStartDate: value,
                        nextInstallmentDue:
                          newMember.installments === 1
                            ? computedNext
                            : newMember.nextInstallmentDue || computedNext,
                      });
                    }}
                  />
                  <p className="text-xs text-muted-foreground">
                    El plan se calculará desde esta fecha (útil si se registra
                    con atraso)
                  </p>
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="paymentDate">Fecha de pago</Label>
                  <Input
                    id="paymentDate"
                    type="date"
                    value={newMember.paymentDate}
                    onChange={(e) => {
                      const value = e.target.value;
                      setNewMember((previous) => {
                        const shouldSyncPlanStart =
                          !previous.planStartDate ||
                          previous.planStartDate === previous.paymentDate;

                        if (!shouldSyncPlanStart) {
                          return {
                            ...previous,
                            paymentDate: value,
                          };
                        }

                        const syncedPlanStartDate = value;
                        const relatedPlan =
                          plans.find((plan) => plan.name === previous.plan) ??
                          null;
                        const computedNext = calculatePlanEndDate(
                          syncedPlanStartDate,
                          relatedPlan
                        );

                        return {
                          ...previous,
                          paymentDate: value,
                          planStartDate: syncedPlanStartDate,
                          nextInstallmentDue:
                            previous.installments === 1
                              ? computedNext
                              : previous.nextInstallmentDue || computedNext,
                        };
                      });
                    }}
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="plan">Plan</Label>
                  <Select
                    value={newMember.plan}
                    onValueChange={(value) => {
                      const selectedPlan = plans.find((p) => p.name === value);
                      const computedNext = calculatePlanEndDate(
                        newMember.planStartDate,
                        selectedPlan
                      );
                      setNewMember({
                        ...newMember,
                        plan: value,
                        planPrice: selectedPlan?.price || 0,
                        installments: 1,
                        paymentAmount: selectedPlan?.price || 0,
                        nextInstallmentDue: computedNext,
                      });
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Selecciona un plan" />
                    </SelectTrigger>
                    <SelectContent>
                    {plans
                      .filter((plan) => plan.is_active !== false)
                      .map((plan) => (
                        <SelectItem key={plan.id} value={plan.name}>
                          {plan.name} - ${plan.price}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {newMember.plan && (
                  <>
                    <div className="grid gap-2">
                      <Label htmlFor="planPrice">Precio total del plan</Label>
                      <Input
                        id="planPrice"
                        type="number"
                        value={newMember.planPrice}
                        onChange={(e) => {
                          const price = parseFloat(e.target.value) || 0;
                          setNewMember({
                            ...newMember,
                            planPrice: price,
                            paymentAmount:
                              newMember.installments === 1
                                ? price
                                : newMember.paymentAmount,
                          });
                        }}
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="installments">Cantidad de cuotas</Label>
                      <Select
                        value={newMember.installments.toString()}
                        onValueChange={(value) => {
                          const installments = parseInt(value);
                          const computedNext = calculatePlanEndDate(
                            newMember.planStartDate,
                            selectedPlanForNewMember
                          );
                          setNewMember({
                            ...newMember,
                            installments,
                            paymentAmount:
                              installments === 1 ? newMember.planPrice : 0,
                            nextInstallmentDue:
                              installments === 1
                                ? computedNext
                                : newMember.nextInstallmentDue || computedNext,
                          });
                        }}
                      >
                        <SelectTrigger>
                          <SelectValue placeholder="Selecciona cuotas" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="1">1</SelectItem>
                          <SelectItem value="2">2</SelectItem>
                          <SelectItem value="3">3</SelectItem>
                           <SelectItem value="4">4</SelectItem>
                          <SelectItem value="5">5</SelectItem>
                          <SelectItem value="6">6</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    {newMember.installments > 1 && (
                      <div className="grid gap-2">
                        <Label htmlFor="paymentAmount">Monto a abonar</Label>
                        <Input
                          id="paymentAmount"
                          type="number"
                          value={newMember.paymentAmount}
                          onChange={(e) =>
                            setNewMember({
                              ...newMember,
                              paymentAmount: parseFloat(e.target.value) || 0,
                            })
                          }
                        />
                        <p className="text-xs text-muted-foreground">
                          Saldo pendiente: $
                          {(
                            newMember.planPrice - newMember.paymentAmount
                          ).toFixed(2)}
                        </p>
                      </div>
                    )}
                    <div className="grid gap-2">
                      <Label htmlFor="nextInstallmentDue">
                        Vencimiento próxima cuota
                      </Label>
                      <Input
                        id="nextInstallmentDue"
                        type="date"
                        value={nextInstallmentDueValue}
                        onChange={(e) =>
                          setNewMember({
                            ...newMember,
                            nextInstallmentDue: e.target.value,
                          })
                        }
                        disabled={newMember.installments === 1}
                      />
                      <p className="text-xs text-muted-foreground">
                        {newMember.installments === 1
                          ? "Se utilizará la misma fecha que el fin del plan."
                          : "Registra cuándo debería abonarse la próxima cuota."}
                      </p>
                    </div>
                  </>
                )}
                <div className="grid gap-2">
                  <Label htmlFor="paymentMethod">Método de Pago</Label>
                  <Select
                    value={newMember.paymentMethod}
                    onValueChange={(value) =>
                      setNewMember({
                        ...newMember,
                        paymentMethod: value,
                        cardBrand: "",
                      })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Selecciona método de pago" />
                    </SelectTrigger>
                    <SelectContent>
                      {PAYMENT_METHODS.map((method) => (
                        <SelectItem key={method} value={method}>
                          {method}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {isCardPayment && (
                  <div className="grid gap-2">
                    <Label>Tipo de Tarjeta</Label>
                    <Select
                      value={newMember.cardBrand}
                      onValueChange={(value) =>
                        setNewMember({ ...newMember, cardBrand: value })
                      }
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Selecciona tarjeta" />
                      </SelectTrigger>
                      <SelectContent>
                        {CARD_BRANDS.map((brand) => (
                          <SelectItem key={brand} value={brand}>
                            {brand}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
                {newMember.paymentMethod === "Tarjeta de Crédito" && (
                  <div className="grid gap-2">
                    <Label htmlFor="cardInstallments">
                      Número de cuotas en la tarjeta
                    </Label>
                    <Input
                      id="cardInstallments"
                      type="number"
                      min={1}
                      value={newMember.cardInstallments}
                      onChange={(e) =>
                        setNewMember({
                          ...newMember,
                          cardInstallments: parseInt(e.target.value) || 1,
                        })
                      }
                    />
                  </div>
                )}
                <div className="grid gap-2 md:col-span-2 lg:col-span-3">
                  <Label htmlFor="description">Descripción</Label>
                  <Textarea
                    id="description"
                    value={newMember.description}
                    onChange={(e) => {
                      const { value } = e.target
                      setNewMember((prev) => ({
                        ...prev,
                        description: value,
                      }))
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Tab" && !e.shiftKey) {
                        e.preventDefault();
                        const textarea = e.currentTarget;
                        const { selectionStart, selectionEnd, value } =
                          textarea;
                        const newValue =
                          value.slice(0, selectionStart) +
                          "\n" +
                          value.slice(selectionEnd);
                        setNewMember((prev) => ({
                          ...prev,
                          description: newValue,
                        }));
                        requestAnimationFrame(() => {
                          const cursorPosition = selectionStart + 1;
                          textarea.selectionStart = cursorPosition;
                          textarea.selectionEnd = cursorPosition;
                        });
                      }
                    }}
                    placeholder="Notas adicionales del socio"
                    className="min-h-[160px] resize-none"
                  />
                </div>
              </div>
            </div>
            <DialogFooter>
              <Button
                type="submit"
                onClick={handleAddMember}
                disabled={
                  newMember.paymentMethod === "Tarjeta de Crédito" &&
                  (!newMember.cardBrand || newMember.cardInstallments < 1)
                }
              >
                Agregar Socio
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      {/* Filters */}
      <Card className="overflow-hidden border-0 bg-slate-950 shadow-xl shadow-emerald-950/20">
        <CardHeader className="border-0 bg-gradient-to-r from-emerald-600 via-teal-600 to-cyan-600 px-5 py-4 text-white">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/15 ring-1 ring-white/20">
                <Filter className="h-4 w-4" />
              </div>
              <div>
                <CardTitle className="text-base text-white">Encontrá socios rápidamente</CardTitle>
                <p className="text-sm text-white/80">Buscá, ordená y segmentá la lista en un solo lugar.</p>
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="self-start border-white/30 bg-white/10 text-white hover:bg-white/20 hover:text-white sm:self-auto"
              onClick={() => {
                setSearchTerm("");
                setSortOption("recent_activity_desc");
                setStatusFilter("all");
                setPlanFilter("all");
                setComplementFilter("all");
                setComplementStatusFilter("current");
              }}
            >
              <RotateCcw className="mr-2 h-3.5 w-3.5" />
              Limpiar filtros
            </Button>
          </div>
        </CardHeader>
        <CardContent className="bg-gradient-to-br from-slate-950 via-slate-950 to-emerald-950/70 p-5">
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <div className="rounded-xl border-2 border-slate-300 bg-white p-3 shadow-sm">
              <Label htmlFor="member-search" className="mb-2 block text-sm font-semibold text-slate-900">Buscar socio</Label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-slate-500" />
                <Input
                  id="member-search"
                  placeholder="Buscar por nombre, email o telefono..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="h-11 rounded-md border-2 border-slate-400 bg-white pl-9 pr-3 text-sm text-slate-900 caret-slate-900 placeholder:text-slate-500 focus-visible:outline-none focus-visible:border-teal-600 focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-2"
                />
              </div>
            </div>
            <div className="rounded-xl border-2 border-slate-300 bg-white p-3 shadow-sm">
              <Label htmlFor="member-sort" className="mb-2 block text-sm font-semibold text-slate-900">Ordenar por</Label>
              <Select value={sortOption} onValueChange={(value) => setSortOption(value as MemberSortOption)}>
                <SelectTrigger id="member-sort" className="h-11 w-full border-2 border-slate-400 bg-white text-slate-900 hover:border-teal-600 focus:border-teal-600 focus:ring-teal-600 [&>svg]:text-slate-600 [&>svg]:opacity-100"><SelectValue placeholder="Ordenar por" /></SelectTrigger>
                <SelectContent className="border-slate-300 bg-white text-slate-900 [&_[role=option]:focus]:bg-teal-50 [&_[role=option]:focus]:text-slate-900">
                  <SelectItem value="recent_activity_desc">Orden actual (mas recientes primero)</SelectItem>
                  <SelectItem value="plan_end_asc">Fin del plan ascendente</SelectItem>
                  <SelectItem value="plan_end_desc">Fin del plan descendente</SelectItem>
                  <SelectItem value="installment_due_asc">Proxima cuota ascendente</SelectItem>
                  <SelectItem value="installment_due_desc">Proxima cuota descendente</SelectItem>
                  <SelectItem value="days_remaining_asc">Dias restantes ascendente</SelectItem>
                  <SelectItem value="days_remaining_desc">Dias restantes descendente</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="rounded-xl border-2 border-slate-300 bg-white p-3 shadow-sm">
              <Label htmlFor="member-status" className="mb-2 block text-sm font-semibold text-slate-900">Estado</Label>
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger id="member-status" className="h-11 w-full border-2 border-slate-400 bg-white text-slate-900 hover:border-teal-600 focus:border-teal-600 focus:ring-teal-600 [&>svg]:text-slate-600 [&>svg]:opacity-100"><SelectValue placeholder="Estado" /></SelectTrigger>
                <SelectContent className="border-slate-300 bg-white text-slate-900 [&_[role=option]:focus]:bg-teal-50 [&_[role=option]:focus]:text-slate-900">
                  <SelectItem value="all">Todos</SelectItem>
                  <SelectItem value="active">Activos</SelectItem>
                  <SelectItem value="expired">Vencidos (hasta 30 días)</SelectItem>
                  <SelectItem value="inactive">Inactivos (+30 días)</SelectItem>
                  <SelectItem value="expiring_soon">Próximo a vencerse (10 días)</SelectItem>
                  <SelectItem value="expiring_soon_contacted">Próximo a vencerse - contactados</SelectItem>
                  <SelectItem value="custom_expiring">Personalizados por vencer (10 días)</SelectItem>
                  <SelectItem value="balance_due">Cuota parcial vencida</SelectItem>
                  <SelectItem value="follow_up">Seguimiento pendiente</SelectItem>
                  <SelectItem value="long_plan_follow_up">Seguimiento cuota semestral (120 días)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="rounded-xl border-2 border-slate-300 bg-white p-3 shadow-sm">
              <Label htmlFor="member-plan" className="mb-2 block text-sm font-semibold text-slate-900">Plan principal</Label>
              <Select value={planFilter} onValueChange={setPlanFilter}>
                <SelectTrigger id="member-plan" className="h-11 w-full border-2 border-slate-400 bg-white text-slate-900 hover:border-teal-600 focus:border-teal-600 focus:ring-teal-600 [&>svg]:text-slate-600 [&>svg]:opacity-100"><SelectValue placeholder="Tipo de plan" /></SelectTrigger>
                <SelectContent className="border-slate-300 bg-white text-slate-900 [&_[role=option]:focus]:bg-teal-50 [&_[role=option]:focus]:text-slate-900">
                  <SelectItem value="all">Todos los planes</SelectItem>
                  <SelectItem value="without_plan">Sin plan asignado</SelectItem>
                  {availablePlanNames.map((planName) => <SelectItem key={planName} value={planName}>{planName}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="rounded-xl border-2 border-slate-300 bg-white p-3 shadow-sm">
              <Label htmlFor="member-complement" className="mb-2 block text-sm font-semibold text-slate-900">Plan complementario</Label>
              <Select value={complementFilter} onValueChange={setComplementFilter}>
                <SelectTrigger id="member-complement" aria-describedby="member-complement-help" className="h-11 w-full border-2 border-slate-400 bg-white text-slate-900 hover:border-teal-600 focus:border-teal-600 focus:ring-teal-600 [&>svg]:text-slate-600 [&>svg]:opacity-100"><SelectValue placeholder="Todos los complementos" /></SelectTrigger>
                <SelectContent className="border-slate-300 bg-white text-slate-900 [&_[role=option]:focus]:bg-teal-50 [&_[role=option]:focus]:text-slate-900">
                  <SelectItem value="all">Todos los complementos</SelectItem>
                  {complementFilterIndex.options.map(({ value, label }) => (
                    <SelectItem key={value} value={`plan:${value}`}>{label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p id="member-complement-help" className="mt-2 text-xs text-slate-600">Elegí un complemento y su estado para filtrar socios.</p>
            </div>
            <div className="rounded-xl border-2 border-slate-300 bg-white p-3 shadow-sm">
              <Label htmlFor="member-complement-status" className="mb-2 block text-sm font-semibold text-slate-900">Estado del complemento</Label>
              <Select value={complementStatusFilter} onValueChange={(value) => setComplementStatusFilter(value as ComplementStatusFilter)} disabled={complementFilter === "all"}>
                <SelectTrigger id="member-complement-status" aria-describedby="member-complement-status-help" className="h-11 w-full border-2 border-slate-400 bg-white text-slate-900 hover:border-teal-600 focus:border-teal-600 focus:ring-teal-600 [&>svg]:text-slate-600 [&>svg]:opacity-100"><SelectValue /></SelectTrigger>
                <SelectContent className="border-slate-300 bg-white text-slate-900 [&_[role=option]:focus]:bg-teal-50 [&_[role=option]:focus]:text-slate-900">
                  <SelectItem value="current">Vigentes</SelectItem>
                  <SelectItem value="all">Todos</SelectItem>
                  <SelectItem value="expired">Vencidos</SelectItem>
                </SelectContent>
              </Select>
              <p id="member-complement-status-help" className="mt-2 text-xs text-slate-600">
                {complementFilter === "all" ? "Elegí un plan complementario para filtrar por estado."
                  : complementStatusFilter === "all" ? "Incluye todo el historial, contando a cada socio una sola vez."
                  : complementStatusFilter === "expired" ? "Incluye socios con períodos vencidos, aunque hayan renovado después."
                  : "Solo complementos habilitados y vigentes hoy."}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Members Table */}
      <Card key={refreshKey}>
        <CardHeader>
          <CardTitle>Lista de Socios ({filteredMembers.length})</CardTitle>

          {membersWithPartialDueSoon.map((member) => (
            <div
              key={`partial-due-soon-${member.id}`}
              className="mt-2 rounded text-sm border-l-4 border-sky-500 bg-sky-100 p-3 text-sky-700"
            >
              ⚠️ El socio "{member.name}" se le vence una cuota pronto.
            </div>
          ))}

          {longTermPlanFollowUps.length > 0 && (
            <div className="mt-2 flex items-start justify-between gap-3 rounded border-l-4 border-sky-500 bg-sky-100 p-3 text-sm text-sky-700">
              <span>
                {`⚠️ Tienes ${longTermPlanFollowUps.length} socio${
                  longTermPlanFollowUps.length === 1 ? "" : "s"
                } con cuota semestral que ya cumpl${
                  longTermPlanFollowUps.length === 1 ? "ió" : "ieron"
                } 120 días y necesitan seguimiento.`}
              </span>
              <Button
                variant="ghost"
                className="text-sky-700 hover:underline"
                onClick={() => setStatusFilter("long_plan_follow_up")}
              >
                Ver socios para seguimiento
              </Button>
            </div>
          )}

          {membersWithPartialOverdue.length > 0 && (
            <div className="mt-2 text-sm text-rose-700 bg-rose-100 border-l-4 border-rose-500 p-3 rounded flex items-center justify-between">
              <span>
                ⚠️ Tienes {membersWithPartialOverdue.length} socio
                {membersWithPartialOverdue.length === 1 ? "" : "s"} con cuota
                parcial vencida.
              </span>
              <Button
                variant="ghost"
                className="text-rose-700 hover:underline"
                onClick={() => setStatusFilter("balance_due")}
              >
                Ver cuotas parciales vencidas
              </Button>
            </div>
          )}
          {visibleExpiringCustomPlansForAlert.map((plan) => {
            const memberName =
              plan.member_name ||
              members.find((member) => member.id === plan.member_id)?.name ||
              "Socio";
            const formattedEndDate = formatDateForAlert(plan.end_date);

            return (
              <div
                key={`custom-plan-expiring-alert-${plan.id}`}
                className="mt-2 flex items-start justify-between gap-3 rounded border-l-4 border-amber-500 bg-amber-100 p-3 text-sm text-amber-800"
              >
                <span>
                  ⚠️ Al socio "{memberName}" se le está por vencer el plan
                  personalizado en los próximos diez días
                  {formattedEndDate ? ` (vence el ${formattedEndDate}).` : "."}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="text-amber-700 hover:text-amber-900 hover:bg-amber-200"
                  onClick={() => handleDismissCustomPlanAlert(plan.id)}
                  aria-label="Descartar alerta de plan personalizado"
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            );
          })}
          {expiringMembers.length > 0 && (
            <div className="mt-2 text-sm text-orange-700 bg-orange-100 border-l-4 border-orange-500 p-3 rounded flex justify-between items-center">
              ⚠️ Tienes {expiringMembers.length} socios con vencimiento próximo
              (menos de 10 días).
              <Button
                variant="ghost"
                className="text-orange-700 hover:underline"
                onClick={() => setStatusFilter("expiring_soon")}
              >
                Ver socios por vencer
              </Button>
            </div>
          )}

          {expiringSoonContactedMembers.length > 0 && (
            <div className="mt-2 text-sm text-emerald-700 bg-emerald-100 border-l-4 border-emerald-500 p-3 rounded flex justify-between items-center">
              Tienes {expiringSoonContactedMembers.length} socios próximos a
              vencer ya contactados.
              <Button
                variant="ghost"
                className="text-emerald-700 hover:underline"
                onClick={() => setStatusFilter("expiring_soon_contacted")}
              >
                Ver contactados
              </Button>
            </div>
          )}

          {expiredMembers.length > 0 && (
            <div className="mt-2 text-sm text-rose-700 bg-rose-100 border-l-4 border-rose-500 p-3 rounded flex items-center justify-between">
              <span>
                ⚠️ Tienes {expiredMembers.length} socio
                {expiredMembers.length === 1 ? "" : "s"} con cuota vencida.
              </span>
              <Button
                variant="ghost"
                className="text-rose-700 hover:underline"
                onClick={() => setStatusFilter("expired")}
              >
                Ver socios vencidos
              </Button>
            </div>
          )}

          {expiringCustomPlanMembersCount > 0 && (
            <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50/60 p-4 text-sm shadow-sm">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex items-start gap-3 text-amber-800">
                  <CalendarClock className="mt-0.5 h-5 w-5 flex-shrink-0" />
                  <div>
                    <p className="font-medium">
                      {expiringCustomPlanMembersCount} socio
                      {expiringCustomPlanMembersCount === 1 ? "" : "s"} con plan
                      personalizado próximo
                      {expiringCustomPlanMembersCount === 1 ? "" : "s"} a vencer
                      (10 días).
                    </p>
                    <p className="text-xs text-amber-700">
                      Revisa estos planes para renovar o contactar a los socios.
                    </p>
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-amber-700 hover:text-amber-800 hover:underline"
                  onClick={() => setStatusFilter("custom_expiring")}
                >
                  Ver personalizados por vencer
                </Button>
              </div>
            </div>
          )}

          {membersToFollowUp.length > 0 && (
            <div className="mt-2 text-sm text-yellow-700 bg-yellow-100 border-l-4 border-yellow-500 p-3 rounded flex items-center justify-between">
              <span>
                ⚠️ Seguimiento pendiente: {membersToFollowUp.length} socio{membersToFollowUp.length === 1 ? "" : "s"} sin contactar.
                Se consideran entre 5 y 12 días desde el inicio del último plan
                (o desde el ingreso si no hay un inicio de plan registrado).
              </span>
              <Button
                variant="outline"
                size="sm"
                className="ml-4"
                onClick={() => setStatusFilter("follow_up")}
              >
                Ver socios pendientes
              </Button>
            </div>
          )}
        </CardHeader>
        {filteredMembers.length === 0 && (
          <div className="mt-2 text-sm text-muted-foreground">
            {debouncedSearch
              ? "No hay socios que coincidan con la búsqueda/estado."
              : "Aún no hay socios para mostrar con este filtro."}
          </div>
        )}

        <CardContent>
          <AlertDialog
            open={deleteDialogOpen}
            onOpenChange={(open) => {
              setDeleteDialogOpen(open);
              if (!open) {
                setPendingDeleteMemberId(null);
              }
            }}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Confirmar eliminacion</AlertDialogTitle>
                <AlertDialogDescription className="text-red-600">
                  Usted va a eliminar un socio y toda su informacion. Esta seguro que quiere hacerlo?
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancelar</AlertDialogCancel>
                <AlertDialogAction onClick={confirmDeleteMember}>
                  Aceptar
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <Table className="table-fixed text-xs">
            <TableHeader>
              <TableRow>
                <TableHead className="px-2">Nombre</TableHead>
                <TableHead className="px-2">Teléfono</TableHead>
                <TableHead className="px-2">Plan actual</TableHead>
                <TableHead className="px-2">Fecha de registro</TableHead>
                <TableHead className="px-2">Estado</TableHead>
                <TableHead className="px-2">Inicio del plan</TableHead>
                <TableHead className="px-2">Fin del plan</TableHead>
                <TableHead className="px-2">Días restantes</TableHead>
                <TableHead className="px-2">Próxima cuota</TableHead>
                <TableHead className="px-2">Saldo pendiente</TableHead>
                <TableHead className="px-2">Acciones</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {displayedMembers.map((member) => {
                const daysUntilExpiration = getDaysUntilExpiration(
                  member.next_payment
                );
                const planStartDate = latestPlanStartDateByMember.get(member.id);
                const customPlan = latestCustomPlanByMember.get(member.id);
                const parsedCustomPlanEndDate = customPlan?.end_date
                  ? toLocalDate(customPlan.end_date)
                  : null;
                const customPlanEndDate =
                  parsedCustomPlanEndDate &&
                  !Number.isNaN(parsedCustomPlanEndDate.getTime())
                    ? parsedCustomPlanEndDate.toLocaleDateString()
                    : customPlan?.end_date ?? null;
                return (
                  <TableRow key={member.id}>
                    <TableCell className="px-2 font-medium">{member.name}</TableCell>
                    <TableCell className="px-2">{member.phone || "-"}</TableCell>
                    <TableCell className="px-2">
                      <div>
                        {member.plan} - ${member.plan_price}
                      </div>
                      {customPlan && customPlanEndDate && (
                        <div className="ml-2 text-[11px] text-muted-foreground">
                          {(customPlan.name?.trim() || "Personalizado")} - {customPlanEndDate}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="px-2">
                      {member.join_date
                        ? toLocalDate(member.join_date).toLocaleDateString()
                        : "-"}
                    </TableCell>
                    <TableCell className="px-2">
                      <MemberStatusBadge
                        status={getRealStatus(member)}
                        inactiveLevel={member.inactive_level}
                      />
                    </TableCell>
                    <TableCell className="px-2">
                      {planStartDate
                        ? toLocalDate(planStartDate).toLocaleDateString()
                        : "-"}
                    </TableCell>
                    <TableCell className="px-2">
                      {member.next_payment
                        ? toLocalDate(member.next_payment).toLocaleDateString()
                        : "-"}
                    </TableCell>
                    <TableCell className="px-2">
                      <span
                        className={`font-medium ${
                          daysUntilExpiration < 0
                            ? Math.abs(daysUntilExpiration) > 30
                              ? "text-gray-600"
                              : "text-red-600"
                            : daysUntilExpiration <= 7
                            ? "text-orange-600"
                            : "text-green-600"
                        }`}
                      >
                        {daysUntilExpiration < 0
                          ? Math.abs(daysUntilExpiration) > 30
                            ? `${Math.abs(daysUntilExpiration)} días inactivo`
                            : `${Math.abs(daysUntilExpiration)} días vencido`
                          : daysUntilExpiration === 0
                          ? "Vence hoy"
                          : `${daysUntilExpiration} días`}
                      </span>
                    </TableCell>
                    <TableCell className="px-2">
                      {member.next_installment_due
                        ? toLocalDate(
                            member.next_installment_due
                          ).toLocaleDateString()
                        : member.next_payment
                        ? toLocalDate(member.next_payment).toLocaleDateString()
                        : "-"}
                    </TableCell>
                    <TableCell className="px-2">
                      {(member.balance_due ?? 0) > 0 ? (
                        <span className="text-red-600 font-semibold">
                          {`$${(member.balance_due ?? 0).toFixed(2)}`}
                        </span>
                      ) : (
                        "$0.00"
                      )}
                    </TableCell>
                    <TableCell className="px-2">
                      <div className="flex gap-1">
                        <Button
                          variant="outline"
                          size="icon"
                          onClick={() => {
                            if (statusFilter === "expiring_soon") {
                              handleMarkExpiringSoonContacted(member.id);
                              return;
                            }
                            if (statusFilter === "long_plan_follow_up") {
                              handleMarkLongPlanFollowedUp(member.id);
                              return;
                            }
                            if (statusFilter === "expiring_soon_contacted") {
                              return;
                            }
                            handleMarkAsFollowedUp(member.id);
                          }}
                          disabled={statusFilter === "expiring_soon_contacted"}
                        >
                          <span role="img" aria-label="check">
                            ✅
                          </span>
                        </Button>
                        <Button
                          variant="outline"
                          size="icon"
                          onClick={() => openEditMember(member)}
                        >
                          <Edit className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="outline"
                          size="icon"
                          onClick={() => {
                            setPendingDeleteMemberId(member.id);
                            setDeleteDialogOpen(true);
                          }}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <div className="mt-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="text-sm text-muted-foreground">
              {filteredMembers.length > 0 && (
                <>
                  Mostrando <strong>{displayedMembers.length}</strong> de{" "}
                  <strong>{filteredMembers.length}</strong> socios cargados
                </>
              )}
            </div>
            {canLoadMore && (
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={handleLoadMore}>
                  Cargar más socios
                </Button>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Edit Dialog */}
      <Dialog open={isEditDialogOpen} onOpenChange={setIsEditDialogOpen}>
        <DialogContent className="sm:max-w-5xl">
          <DialogHeader>
            <DialogTitle>Editar Socio</DialogTitle>
            <DialogDescription>Modifica los datos del socio.</DialogDescription>
          </DialogHeader>
          {editingMember && (
            <div className="grid gap-6 py-4 max-h-[80vh] overflow-y-auto pr-2">
              <div className="grid gap-4 md:grid-cols-2">
                <div className="grid gap-2">
                  <Label htmlFor="edit-name">Nombre completo</Label>
                  <Input
                    id="edit-name"
                    value={editingMember.name ?? ""}
                    onChange={(e) =>
                      setEditingMember({
                        ...editingMember,
                        name: e.target.value,
                      })
                    }
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="edit-email">Email</Label>
                  <Input
                    id="edit-email"
                    type="email"
                    value={editingMember.email ?? ""}
                    onChange={(e) =>
                      setEditingMember({
                        ...editingMember,
                        email: e.target.value,
                      })
                    }
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="edit-phone">Teléfono</Label>
                  <Input
                    id="edit-phone"
                    value={editingMember.phone ?? ""}
                    onChange={(e) =>
                      setEditingMember({
                        ...editingMember,
                        phone: e.target.value,
                      })
                    }
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="edit-cedula">Cedula</Label>
                  <Input
                    id="edit-cedula"
                    value={editingMember.cedula ?? ""}
                    onChange={(e) =>
                      setEditingMember({
                        ...editingMember,
                        cedula: e.target.value,
                      })
                    }
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="edit-plan-start-date">Inicio del plan</Label>
                  <Input
                    id="edit-plan-start-date"
                    type="date"
                    value={editingPlanStartDate}
                    required
                    onChange={(e) => setEditingPlanStartDate(e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    Modifica solo la fecha de inicio; no cambia el plan ni su fecha de fin.
                  </p>
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="edit-next-payment">Fin del plan</Label>
                  <Input
                    id="edit-next-payment"
                    type="date"
                    value={editingMember.next_payment ?? ""}
                    onChange={(e) =>
                      setEditingMember({
                        ...editingMember,
                        next_payment: e.target.value,
                      })
                    }
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="edit-next-installment">
                    Vencimiento próxima cuota
                  </Label>
                  <Input
                    id="edit-next-installment"
                    type="date"
                    value={
                      editingMember.next_installment_due ||
                      editingMember.next_payment ||
                      ""
                    }
                    onChange={(e) =>
                      setEditingMember({
                        ...editingMember,
                        next_installment_due: e.target.value,
                      })
                    }
                  />
                  <p className="text-xs text-muted-foreground">
                    Actualiza cuándo debería pagarse la próxima cuota pendiente.
                  </p>
                </div>
                <div className="grid gap-2 md:col-span-2">
                  <Label htmlFor="edit-description">Descripción</Label>
                  <Textarea
                    id="edit-description"
                    ref={editDescriptionRef}
                    value={editingMember.description || ""}
                    onChange={(e) => {
                      const value = e.currentTarget.value;
                      setEditingMember({
                        ...editingMember,
                        description: value,
                      });
                      const textarea = e.currentTarget;
                      textarea.style.height = "auto";
                      textarea.style.height = `${textarea.scrollHeight}px`;
                    }}
                    placeholder="Notas adicionales del socio"
                    className="min-h-[220px] resize-none overflow-hidden"
                  />
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button type="submit" onClick={handleEditMember}>
              Guardar Cambios
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
