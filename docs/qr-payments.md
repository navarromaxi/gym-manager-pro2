# Nuevo pago QR para socios existentes

## Activación

1. Con la migración de altas QR ya instalada, aplicar `docs/2026-12-15-qr-payments.sql` en Supabase SQL Editor.
2. Publicar la aplicación con `SUPABASE_SERVICE_ROLE_KEY` configurada únicamente en el servidor.
3. Entrar en **Administración → Nuevo pago QR**, habilitar los pagos, elegir los planes ofrecidos y guardar. Sin planes seleccionados se puede usar el formulario solamente para abonar saldos pendientes.
4. Completar las instrucciones de transferencia si se acepta ese método. La configuración es independiente del QR de nuevas altas.
5. Abrir y probar el formulario desde el dominio publicado. Descargar el QR de producción para imprimirlo: un QR generado en localhost apunta al entorno local.

## Flujo del socio

La URL es `/nuevo-pago/[gymId]`. Al ingresar su cédula, el socio ve su nombre completo, plan actual y saldo pendiente dentro de ese gimnasio, sin contraseña, código por teléfono ni confirmación adicional de identidad. El formulario no muestra email, teléfono ni comprobantes anteriores.

Puede elegir renovar/cambiar de plan o pagar solamente su saldo. Se muestran saldo anterior, precio del nuevo plan, total, importe a pagar y saldo que quedaría después de la aprobación. No se aceptan importes mayores al total, negativos o con más de dos decimales.

Se aceptan efectivo, débito, crédito y transferencia. La tarjeta se cobra en el POS; el socio indica marca y cuotas del cobro completo. El comprobante es obligatorio para transferencias y admite JPG, PNG, WebP o PDF de hasta 4 MB. Tanto el formulario como el servidor rechazan transferencias sin archivo o con un archivo vacío. El envío siempre queda pendiente: no modifica la cuenta ni acredita el pago automáticamente.

## Aprobación y saldos

- Recepción verifica el cobro y la fecha de pago. Para un nuevo plan debe revisar también la fecha de inicio. Si se renueva el mismo plan vigente, se sugiere el vencimiento actual como inicio; se puede corregir.
- Si queda deuda, recepción debe indicar el vencimiento de ese saldo antes de aprobar. No se fija una cantidad de cuotas de financiación del gimnasio; se registra el abono y el saldo restante en la cuenta del socio.
- Cálculo: **saldo anterior + precio del nuevo plan − importe recibido = saldo restante**. En un pago de deuda solamente, el precio del nuevo plan es cero y no se modifica el plan ni su vencimiento.
- El dinero se aplica primero a la deuda anterior. Si también se contrata un plan nuevo, se registran por separado el abono a deuda y el importe aplicado al plan. Los dos registros suman exactamente lo recibido, comparten la referencia de solicitud y usan el mismo comprobante. Si todo el dinero se destina a deuda anterior, el registro del nuevo plan lleva importe cero y ese plan queda pendiente de pago.
- El registro de pagos, la actualización de la cuenta y la aprobación se guardan en una transacción. Una repetición de la aprobación no crea más pagos.
- Si el plan, saldo o pagos cambiaron desde que el socio envió la solicitud, la aprobación se bloquea. Recepción debe revisar la cuenta y rechazar la solicitud obsoleta con una nota; el socio puede enviar una actualizada. Así se evita aprobar sobre saldos antiguos.
- Si cambia el precio antes de enviar, se solicita recargar el formulario. El precio aceptado al enviar queda guardado para revisión.
- Se puede rechazar una solicitud sin registrar pagos ni modificar la cuenta. Los comprobantes permanecen consultables en las solicitudes revisadas.

## Acceso y pruebas

La consulta por cédula es pública dentro de cada gimnasio habilitado, tal como se solicitó para el club. Se limita a 30 consultas por origen y 500 por gimnasio cada 15 minutos; los intentos fallidos también cuentan. No equivale a autenticar al socio. Una referencia firmada de 30 minutos vincula el envío a la ficha consultada y al gimnasio, evitando cambiar el identificador del socio en el formulario.

Las tablas y funciones no tienen acceso directo para usuarios públicos o autenticados. Los endpoints administrativos verifican la titularidad del gimnasio. Los comprobantes usan el bucket privado de altas QR y solo se abren desde Administración mediante enlaces de cinco minutos.

```sh
node --test tests/*.test.cjs
node node_modules/typescript/bin/tsc --noEmit --incremental false
pnpm build
```

Las pruebas de pagos QR ejecutan la migración en PostgreSQL local (PGlite), con fixtures aislados. Cubren pagos completos y parciales, preservación de deuda, distribución de importes, doble envío/aprobación, rechazo, cambios de saldo, rollback y acceso por gimnasio. Antes de imprimir el QR, probar el circuito completo contra el entorno real ya migrado.
