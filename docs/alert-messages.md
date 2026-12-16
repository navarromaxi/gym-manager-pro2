# Mensajes por alertas

Aplicar `2026-12-16-alert-messages.sql` en Supabase y publicar la aplicación. Requiere la misma configuración de servicio del servidor que los paneles QR.

En Administración → Mensajes por alertas, cada club puede elegir una alerta, editar y guardar su plantilla. Las plantillas sugeridas se usan cuando todavía no hay una personalizada. El guardado afecta solamente a la alerta y al club elegidos. No cambia socios ni pagos.

Los filtros reutilizan los criterios actuales de `features/members/member-utils.ts`. La alerta de complementos conserva el criterio existente: último complemento por socio. Las fechas y estados se calculan igual que en Socios, con la fecha local del navegador. Los datos corresponden a la carga actual del panel.

La lista permite buscar por nombre, cédula o teléfono y mostrar más resultados de a 25. Cada fila ofrece vista previa del texto. Los teléfonos móviles locales de Uruguay se normalizan a +598; otros países requieren el formato internacional con + o 00. Corregir teléfonos inválidos en la ficha del socio.

WhatsApp se abre mediante un enlace con el destinatario y texto codificado. Recepción confirma el envío en WhatsApp. No hay envío automático ni historial de entrega. Al pulsar Abrir WhatsApp (sin pedir confirmación):

- Plan por vencer sin contactar: pasa a ya contactados para ese vencimiento (`members.expiring_contacted_for`). Si renueva por cualquier vía, vuelve a sin contactar.
- Seguimiento inicial: sale de la alerta (`members.followed_up`).
- Seguimiento de planes largos: sale hasta que haya un plan con otro inicio (`members.long_plan_followed_up_for`).
- Complemento por vencer: sale hasta que cambie su vencimiento o haya otro complemento (`custom_plans.contacted_end_date`).
- El resto de las alertas no cambia.

Cada cambio muestra un aviso flotante con Deshacer durante 10 segundos; los errores quedan hasta cerrarlos.

Requiere aplicar `2026-12-16-alert-contacted.sql` (planes largos y complementos) y `2026-12-16-expiring-contacted-for.sql` (plan por vencer). Los cambios sin guardar bloquean el enlace para evitar usar otra plantilla por accidente. Antes de reclamar un pago, revisar solicitudes pendientes en Nuevo pago QR; esta versión no las excluye automáticamente.

Pruebas: `node --test tests/alert-messages.test.cjs`. Incluyen filtros, aislamiento de datos, teléfonos, variables, autorización de endpoints y permisos de la migración en PostgreSQL local (PGlite).
