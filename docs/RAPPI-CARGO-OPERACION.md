# Rappi Cargo en BOLT Despachos

BOLT Despachos prioriza por defecto un vehículo propio apto y disponible, con Cargo como respaldo para Turbo y Turbo Dividido. En el piloto exclusivo de Cargo, Turbo solicita el servicio al quedar listo y Programado solicita un servicio inmediato dentro de la franja reservada, si la estimación de Cargo cabe antes del cierre. El adaptador de producción usa el gateway oficial de Colombia y queda desactivado de forma predeterminada. [Documentación oficial de Cargo](https://cargo-docs.dev.rappi.com/api/) · [Ambientes](https://cargo-docs.dev.rappi.com/getting-started/environments)

En el [modo exclusivo de flota propia](OPERACION-PWA.md#apertura-del-checkout-real), el servidor omite Cargo aunque encuentre credenciales en el entorno.

## Autorización de efectivo de Agrocentro

Obtener del ejecutivo de Cargo la confirmación operativa del recaudo para la cuenta de Agrocentro en Colombia y la credencial de producción con acceso a validación, creación, estado y cancelación. Los correos anteriores contienen un borrador de convenio y acceso de desarrollo.

Para Álamos, Kennedy y Suba se necesita el ID de recogida autorizado, su correspondencia con la dirección y ciudad de la sede, el tipo de vehículo admitido, la carga útil y el volumen útil con embalaje. Confirmar además el límite por despacho, las restricciones de mercancía, el costo de envío, los recargos, la comisión e impuestos del recaudo, y el calendario y cuenta de liquidación. El precio estimado que devuelve Cargo se usa para el presupuesto de transporte. Confirmar las comisiones y la liquidación en el acuerdo comercial.

## Variables del servidor

- `BOLT_RAPPI_CARGO_ENABLED=1` una vez que la empresa haya autorizado la operación.
- `BOLT_PILOT_CARGO_ONLY=1` selecciona Cargo para los nuevos despachos del piloto. Es incompatible con `BOLT_PILOT_OWN_FLEET_ONLY=1`. El checkout comprueba la carga configurada de la sede y el límite de efectivo. Despachos valida la disponibilidad y la tarifa con Cargo al solicitar el servicio.
- `BOLT_RAPPI_CARGO_USER_TOKEN` como variable privada del servidor. La credencial debe corresponder al ambiente de producción en Colombia.
- `BOLT_RAPPI_CARGO_SETTINGS` como JSON con los campos de la tabla. Los valores deben corresponder a los datos aprobados por Cargo y la operación de BOLT.
- `BOLT_PILOT_CHECKOUT_ENABLED=1` abre el checkout en producción. Configúrala después de verificar las sedes, el recaudo y la capacidad para el modo de despacho elegido.

| Campo | Valor requerido |
| --- | --- |
| `cashCollectionApproved` | `true` después de recibir la autorización de recaudo |
| `cashApprovalReference` | Referencia del acuerdo operativo, sin credenciales |
| `maxCashCOP` | Límite entero de recaudo en COP por despacho |
| `externalBudgetCOP` | Presupuesto de transporte externo en COP para la compra |
| `sites` | Configuración independiente de `HUB_ALAMOS`, `HUB_KENNEDY` y `HUB_SUBA` |

Cada entrada de `sites` requiere `pickingPointId` (ID numérico de Cargo o identificador externo de cadena), `vehicleType: "BIKE"`, `maxLoadGrams`, `cargoDimensionsCm` (largo, ancho y alto), `maxVolumeCm3` y `packagingGrams`. Los tres puntos deben ser distintos. Las variables permanecen en el backend. Cliente y Admin acceden a la operación de BOLT mediante su API.

El piloto exclusivo calcula el peso bruto por entrega con el menor límite entre el tope de BOLT, la capacidad verificada de la sede y 50 kg. Turbo admite hasta dos entregas. Programado necesita cupo para todas las entregas en la franja elegida. Cargo comprueba disponibilidad y tarifa cuando la bodega marca lista cada entrega. Cada solicitud tiene una referencia y un importe de recaudo propios.

### Límites de consultas a Cargo

BOLT limita por separado la cotización, las solicitudes de servicio y el seguimiento. Así se puede consultar un servicio ya solicitado aunque se haya agotado el cupo diario de cotizaciones. Los máximos iniciales de BOLT son configurables por instalación.

| Prefijo de variable | Operación | Por despacho por minuto | Total por minuto | Simultáneas | Total al día |
| --- | --- | ---: | ---: | ---: | ---: |
| `BOLT_CARGO_QUOTE_` | Cotizar | 2 | 60 | 4 | 2.000 |
| `BOLT_CARGO_BOOKING_` | Solicitar o cancelar | 2 | 60 | 4 | 2.000 |
| `BOLT_CARGO_TRACKING_` | Consultar el estado y conciliar | 12 | 120 | 8 | 10.000 |

Agrega al prefijo `PER_IDENTITY_PER_MINUTE`, `TOTAL_PER_MINUTE`, `MAX_CONCURRENT` o `DAILY_LIMIT` para ajustar la columna correspondiente. El piloto conserva el uso diario en el volumen operativo y renueva el cupo a medianoche de Bogotá. Si se agota el cupo de seguimiento, el despacho conserva su referencia y queda pendiente de conciliación. Una cotización o un aviso de entrega del proveedor deja intactos el saldo por recaudar y la liquidación bancaria.

## Avisos de estado de Cargo

Configura en el servidor un secreto independiente de la llave de Cargo en `BOLT_RAPPI_CARGO_WEBHOOK_SECRET`. Coordina con el ejecutivo de Rappi Cargo el alta de `POST /api/v1/webhooks/rappi-cargo` en el dominio HTTPS de BOLT y de la cabecera `X-Bolt-Cargo-Token` con el mismo secreto. El endpoint se habilita en la instalación operativa de Cargo. [Contrato de Order Status y su callback](https://cargo-docs.dev.rappi.com/api/)

El aviso se vincula al despacho por `external_order_id` y al servicio contratado por `cargo_order_id`. Bolt Admin y Pedidos actualizan la vista al registrar un cambio. La consulta de estado sigue disponible para despachos anteriores y avisos que se retrasen. Los cambios de estado repetidos conservan la referencia, la reserva de inventario y el saldo.

Cuando el historial de Cargo incluye el evento de salida con hora verificable, BOLT usa esa hora para registrar la recogida y el reloj Turbo. Si Cargo reporta salida con hora pendiente, Pedidos muestra el estado de ruta y Coordinación puede acreditar la hora. Cuando Cargo reporta la entrega, ambas vistas la muestran. Bolt Admin mantiene el recaudo pendiente hasta la verificación del PIN, el importe y el comprobante.

## Avisos push en Bolt Cliente

- Configura `BOLT_WEB_PUSH_PUBLIC_KEY`, `BOLT_WEB_PUSH_PRIVATE_KEY` y `BOLT_WEB_PUSH_SUBJECT` en el backend operativo. Usa un par VAPID persistente y un contacto con formato `mailto:`. La clave privada permanece en el servidor.
- El cliente toca **Activar avisos del pedido** en el seguimiento. En iPhone con iOS 16.4 o posterior, primero agrega Bolt Cliente a la pantalla de inicio y ábrelo desde su ícono. El permiso se solicita al activar los avisos.
- Los avisos de 3 y 1 minuto usan lecturas vigentes de Cargo. El aviso de llegada se envía cuando Cargo reporta que el repartidor está en la dirección del cliente. El aviso de entrega usa el estado reportado por Cargo. Cada dispositivo recibe el avance de ese pedido y se omiten avisos anteriores cuando llega una etapa más reciente.
- En caso de rotación de claves VAPID, los dispositivos deben volver a activar suscripciones con el nuevo par. Las suscripciones se conservan hasta 30 días y se eliminan antes si el servicio push las da de baja o termina el pedido.

## Mapa privado del despacho

El servidor controla la visualización con `BOLT_CARGO_TRACKING_MAP_ENABLED`, desactivada de forma predeterminada. El seguimiento aprovecha la respuesta de estado del despacho. Cada teléfono consulta a BOLT con el acceso de su compra. La llave de Cargo permanece en el servidor.

La posición y la estimación se muestran durante la custodia confirmada y con una lectura vigente del repartidor asignado. La hora visible corresponde a la muestra. Cuando caduca, el cliente conserva el último estado confirmado y puede actualizarlo. Cada entrega de Turbo Dividido tiene su propio seguimiento.

Para retirar el GPS externo, quita la bandera o usa el valor `0` y reinicia la misma versión. La última posición se guarda en memoria. La operación de Despachos conserva sus referencias, el estado del pedido y la conciliación de efectivo. Antes de habilitar datos reales, confirma con el ejecutivo de Cargo el significado y la frecuencia de la hora de ubicación para la cuenta colombiana. La personalización del enlace enviado por Rappi requiere confirmación aparte.

## Verificación sin crear pedidos

1. Con el token de producción, consulta `GET /picking-point/list/` y `GET /picking-point/view/{id}/` cuando se conoce el ID numérico. Confirma que cada sede existe y corresponde a la dirección aprobada.
2. Con una dirección y contacto autorizados, usa `POST /v3/order-validate/` con `payment_method: "CASH"` para cada sede. Solicita un servicio inmediato en moneda colombiana. Valida cobertura, tarifa, recargos y el límite del importe, sin usar el endpoint de creación.
3. Verifica de forma separada la consignación, el soporte que emitirá Cargo y la conciliación bancaria. La consulta de disponibilidad y el estado de entrega solo confirman el servicio reportado.

BOLT envía como `total_value` el saldo de efectivo ya calculado para ese despacho y deja `user_tip` en cero para evitar sumarlo dos veces. Cada solicitud real usa la referencia estable de BOLT. Si la creación no responde, Despachos consulta esa misma referencia y conserva la solicitud pendiente mientras el resultado siga inconcluyente. Los cambios de custodia y el recaudo requieren conciliación en BOLT. La entrega reportada por Cargo requiere evidencia de recaudo antes de registrar el pago. [Referencia de Cargo v3](https://cargo-docs.dev.rappi.com/api/)

En Despachos, Coordinación puede acreditar una recogida con hora pendiente cuando la presencia. Para una recogida anterior, registra la hora real con zona horaria y la referencia del soporte. También se exige esa evidencia si Cargo ya reporta la entrega al destinatario y la recogida sigue pendiente en BOLT. El cronómetro de Turbo empieza en la hora acreditada de cada recogida y usa el tiempo de trayecto cotizado para esa dirección. Si el tiempo del trayecto no está verificado, solo se muestra el tiempo transcurrido.

Para cerrar la entrega, Coordinación verifica el PIN y la referencia de recaudo con el importe exacto del despacho. La liquidación bancaria registra por separado la línea del comprobante, el neto y las deducciones verificadas. Un retorno libera inventario cuando Coordinación confirma la devolución física y que el despacho no recaudó.
