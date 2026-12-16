# Altas de socios por QR

El formulario público crea una solicitud pendiente. Solo la aprobación de recepción crea el socio y su pago inicial. El cobro por tarjeta se realiza en el POS del gimnasio; el formulario registra el tipo de tarjeta, marca y cuotas, sin datos de la tarjeta.

## Instalación

1. Aplicar `docs/2026-12-15-qr-enrollment.sql` en el SQL Editor del proyecto Supabase del sistema. La migración crea dos tablas, dos funciones y un bucket privado. Puede ejecutarse nuevamente sin borrar solicitudes.
2. Verificar que el servidor tenga `SUPABASE_SERVICE_ROLE_KEY`, además de las variables existentes de Supabase. Nunca exponer esta clave en variables `NEXT_PUBLIC_*`.
3. Instalar dependencias con `pnpm install --frozen-lockfile` y publicar la aplicación.
4. Entrar a **Administración → Alta nuevo socio QR**, elegir los planes, completar las instrucciones bancarias si se aceptan transferencias y guardar con las inscripciones habilitadas.
5. Abrir el formulario desde el dominio publicado, probar una solicitud y descargar el QR. El QR generado desde localhost o una vista previa apunta a ese entorno; imprimir el generado desde producción.

Sin la migración, Administración muestra un mensaje de instalación pendiente y el formulario no admite inscripciones. Las inscripciones están deshabilitadas por defecto en cada gimnasio.

## Uso

- URL pública: `/alta-socio/[gymId]`. Solo muestra nombre/logo del gimnasio, planes habilitados y datos para transferir.
- Se solicitan nombre, documento, teléfono, email, procedencia opcional, plan y forma de pago.
- La transferencia admite JPG, PNG, WebP o PDF de hasta 4 MB. Adjuntar es opcional; recepción puede revisar el comprobante presencialmente.
- Recepción pulsa **Actualizar**, revisa la solicitud y abre el comprobante mediante un enlace privado con vigencia de cinco minutos.
- Antes de aprobar, confirma la fecha de inicio del plan, fecha de cobro, importe y método indicado. La primera versión registra el precio completo del plan, no cuotas parciales de deuda con el gimnasio. Las cuotas de tarjeta corresponden al POS.
- El precio y la duración quedan fijados según el plan al enviar la solicitud. El plan debe seguir activo al aprobarla. Si los datos o la forma de pago son incorrectos, rechazar con un motivo y solicitar un nuevo envío.
- La aprobación crea socio y pago en una transacción; si falla cualquiera de los dos, no se guarda ninguno. También registra quién revisó la solicitud y cuándo.
- Las solicitudes aprobadas y rechazadas se consultan desde el selector de estado. Los comprobantes permanecen asociados a esas solicitudes.
- **Nuevo pago QR** permite recibir pagos de socios existentes con aprobación. Su activación y funcionamiento se describen en `docs/qr-payments.md`.

## Validaciones

El servidor valida gimnasio, suscripción, planes habilitados, precio, campos y contenido de archivos. El público no puede consultar solicitudes ni invocar las funciones de alta directamente. Las tablas tienen RLS sin políticas públicas; las operaciones pasan por los endpoints del servidor.

Los reintentos de una misma solicitud usan un identificador estable. Se bloquean solicitudes pendientes o socios existentes con el mismo documento normalizado dentro del gimnasio. Las aprobaciones QR se serializan por gimnasio y son idempotentes. Un límite de 100 solicitudes por hora por gimnasio y 5 por documento por día reduce envíos abusivos, junto con un campo trampa y límites de tamaño.

## Pruebas

```sh
node --test tests/*.test.cjs
node node_modules/typescript/bin/tsc --noEmit --incremental false
pnpm build
```

`tests/qr-enrollment.test.cjs` aplica la migración en PostgreSQL local en memoria (PGlite) con un esquema de prueba. Comprueba idempotencia, rollback, aislamiento por gimnasio, restricciones de acceso, precios del servidor y validación de comprobantes. No usa ni modifica la base real. La comprobación final en el entorno publicado debe incluir una transferencia con adjunto, un alta por tarjeta, rechazo y doble aprobación.
