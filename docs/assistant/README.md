# Integración de asistentes — instalación de ensayo

Este paquete agrega `POST /api/integrations/assistant` a Next.js y una RPC PostgreSQL transaccional. No está desplegado ni habilitado en Supabase por copiar los archivos.

1. Revisar y ejecutar **una vez** `001-assistant.sql` en una base de ensayo del gimnasio, con respaldo. Requiere tablas `gyms`, `prospects`, `members`, `plans`, `activities` y `prospects.scheduled_date/scheduled_time`. La migración es transaccional; si la forma real difiere, aborta. Los tests usan un esquema sintético basado en el código, no una copia del esquema real.
2. En este proyecto de asistentes ejecutar `node --experimental-strip-types scripts/prepare-gym-client.ts GYM_ID_REAL`. Crea un token en un archivo local ignorado por Git y SQL con **solo su hash**. No imprime el secreto ni ejecuta consultas. Ejecutar ese SQL en la base de ensayo.
3. Revisar actividades activas y sus horarios, precios/moneda, zona y duración de respaldo. El piloto usa `America/Montevideo`, duración de respaldo 60 min, UYU y `capacity_enabled=false`. El endpoint usa horarios de `activities.schedule`, no inventa clases. Habilitar la fila de `assistant_private.clients` recién al confirmar estos datos.
4. En el servidor del gimnasio configurar `NEXT_PUBLIC_SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY`. La clave de servicio nunca se entrega al bot ni al navegador. El endpoint no usa fallback anónimo. Configurar en el bot `GYM_CONNECTOR=http`, `GYM_API_URL` HTTPS y el token generado como `GYM_API_TOKEN`.
5. Probar catálogo, registro, agenda/reagenda y cierre con un contacto de ensayo. Repetir una escritura con igual `Idempotency-Key`: devuelve la misma respuesta. Cambiar argumentos con esa clave debe devolver 409. Verificar dos tokens de gimnasios distintos.

La ruta se puede ejecutar con Next.js local; el conector del bot permite HTTP únicamente en pruebas explícitas de loopback. La configuración habitual exige HTTPS. No publicar ni habilitar producción sin autorización.

## Comportamiento

- El hash del token fija `gym_id`; se rechazan campos adicionales. Credenciales desconocidas/deshabilitadas no acceden a datos. Browser roles no pueden ejecutar la RPC ni leer tablas privadas.
- Alta y actualización buscan teléfono normalizado (incluye variantes móviles uruguayas). Duplicados anteriores devuelven conflicto; no se fusionan. Para gimnasios habilitados un trigger impide nuevos interesados duplicados incluso desde la UI. No se impone teléfono único a socios: teléfonos compartidos se derivan como ambigüedad.
- La operación y su respuesta idempotente se guardan en la misma transacción. La clave se comparte por gimnasio, no entre gimnasios. `schedule` vuelve a validar catálogo y guarda fecha/hora local; cada reagendado tiene versión nueva.
- Asistencia declarada y cierre comercial tienen columnas separadas en `assistant_private.links`. No se usa el mapeo legado `no_asistio → not_interested`. Cerrar también limpia la fecha/hora pendiente en `prospects`, para detener el recordatorio de email existente; conserva la prueba histórica en links.
- Con cupos habilitados se rechaza la agenda con `capacity_adapter_required`: falta compartir el cupo con `class_reservations` de forma atómica. No se sobrerreserva ni se ofrece una implementación ficticia.
- Origen publicitario y referencia al interesado permanecen aunque se borre el interesado. La conversión manual pasa `assistant_source_prospect_id` al crear socio; el trigger valida mismo gimnasio y guarda vínculo explícito. La columna es obligatoria para ese flujo nuevo: si falta la migración, la aplicación debe fallar, no descartar silenciosamente el vínculo.

## Límites pendientes

La conversión manual preexistente todavía escribe socio, contrato y pago en pasos distintos; este cambio conserva la atribución, pero **no vuelve atómica toda esa conversión**. No hay herramientas del bot para crear pagos o socios. El estado comercial nuevo todavía no se muestra en el panel legado. Falta emitir/consumir eventos cuando se cambia agenda/cierre desde el panel, y políticas de retención de requests/links. `memberLinked` no autoriza revelar datos privados.

No ejecutar la migración de asistente central en esta base. Esta migración corresponde exclusivamente al sistema de gimnasios.
