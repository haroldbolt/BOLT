# Rappi Cargo en BOLT Despachos

BOLT Despachos prioriza por defecto un vehículo propio apto y disponible, con Cargo como respaldo para Turbo y Turbo Dividido. En el piloto exclusivo de Cargo, Turbo solicita el servicio al quedar listo y Programado solicita un servicio inmediato dentro de la franja reservada, si la estimación de Cargo cabe antes del cierre. El adaptador de producción usa el gateway oficial de Colombia y queda desactivado de forma predeterminada. [Documentación oficial de Cargo](https://cargo-docs.dev.rappi.com/api/) · [Ambientes](https://cargo-docs.dev.rappi.com/getting-started/environments)

En el [modo exclusivo de flota propia](OPERACION-PWA.md#apertura-del-checkout-real), el servidor omite Cargo aunque encuentre credenciales en el entorno.

## Piloto 6 · Transferencia de prueba en Kennedy

La invitación privada de una compra admite `assumedTransfer: true` solo con envío gratis, reserva Turbo automática y catálogo verificado. El servidor incluye el método en la cotización y exige una confirmación coincidente. Si la invitación cambia o caduca, hay que volver a entrar. El checkout público conserva sus reglas de efectivo.

Para la logística se dan por recibidos $1.000 COP. Cargo recibe `ONLINE`, $0 por recaudar y la solicitud de código de entrega. Solo el comprador puede ver el código que devuelva Cargo durante el trayecto. La entrega es real y la empresa asume el flete. La transferencia de prueba carece de transacción bancaria, se excluye de ventas y no admite liquidación de efectivo.

Para una cancelación anterior a la recogida, se verifica el estado de la misma reserva de Cargo y se conserva la reserva de inventario si el paquete ya estaba listo. En una transferencia de prueba, el pago sigue pendiente de verificación bancaria y el saldo por cobrar permanece en cero.

## Piloto 5 · Preparación en Kennedy

Aplica a compras nuevas de la prueba privada de Kennedy con búsqueda automática, una unidad apta, Turbo, $1.000 en efectivo y envío gratis al cliente. Mantener la misma invitación hasta confirmar el aviso de preparación. La prueba excluye el checkout público, los pedidos anteriores y Turbo Dividido.

1. Al confirmar la compra y reservar inventario, BOLT solicita el despacho con `preparation_time: 2`. Rappi usa esa estimación en minutos para planear la llegada. La búsqueda comienza durante el alistamiento. Cumplir dos minutos no marca el paquete como listo ni garantiza la llegada del repartidor.
2. Cuando el paquete esté listo, la sede verifica inventario, peso y tamaño y marca **Preparado** en BOLT Admin. BOLT envía el [aviso de preparación](https://cargo-docs.dev.rappi.com/api/#tag/Order-V3/operation/OrderControllerV3_orderReady) con el `rappi_order_id` del despacho original. Si falta ese ID, espera a que Cargo lo devuelva al consultar la misma orden.
3. Comprobar un solo despacho y el acuse HTTP 201 o la hora `order_ready_at` informada por Cargo. Si sigue buscando, Rappi puede acelerar la asignación. Si ya hay repartidor, le comunica que puede recoger el paquete. La recogida y el recaudo se verifican por separado.

Si el servidor agota el cupo antes de enviar el aviso, BOLT reintenta después de 5, 15 y 60 segundos. Ante una respuesta incierta consulta el estado sin repetir el envío. Si hay rechazo, datos contradictorios o falta de confirmación, revisar la orden original en Cargo antes de intervenir. Evitar crear otro despacho.

## Piloto 3 · Código de entrega según el pago

El checkout actual sigue limitado a efectivo. La regla se aplica a la entrega de Rappi Cargo al destinatario. El acceso a la sede, la recogida y la validación de la flota propia son independientes.

| Pago | Solicitud a Cargo | Seguimiento en BOLT |
|---|---|---|
| Efectivo contra entrega | `CASH` y `requires_handshake: false` | Sin código de entrega, incluso si llega uno inesperado. En Turbo Dividido se verifica el monto y el comprobante de cada despacho. |
| Transferencia aprobada por PSE o Bancolombia | `ONLINE` y `requires_handshake: true` | Solo el comprador autorizado ve el código de Cargo durante el trayecto, desde la recogida verificada. Rappi lo valida con el destinatario. |
| Transferencia pendiente, rechazada o reembolsada | Sin nueva reserva | Sin código. Un saldo por cobrar de cero nunca demuestra una transferencia. |

[Cargo V3](https://cargo-docs.dev.rappi.com/api/#tag/Order-V3/operation/OrderControllerV3_orderCreate) permite pedir la verificación al crear la orden. BOLT omite `handshake_code` en la solicitud para que Cargo genere el código. Cuando Cargo lo comunica por consulta o aviso autenticado, BOLT acepta de tres a seis dígitos y conserva los ceros iniciales. Si falta, no lo sustituye por un PIN de flota ni por el código de recogida. Al cerrar, cancelar o revocar la verificación, deja de mostrarse.

La transferencia se ha probado con datos ficticios. Su activación comercial y la distribución del importe prepagado entre varios despachos quedan fuera de este cambio. Las órdenes de Cargo en efectivo se concilian en Admin con recogida acreditada, cierre del mismo despacho, importe exacto y referencia del comprobante. Si Cargo indica que no debía recaudarse, revisa la discrepancia antes de registrar dinero.

## Piloto 2 de Kennedy

La invitación privada de una compra usa `shippingOnlyTrial: true`, `ownerTrial: false` y `autoRequestTurbo: true` dentro de `BOLT_KENNEDY_CHECKOUT`. Con la última opción desactivada, la sede solicita el despacho al marcar el paquete como preparado. Rotar la invitación solo cuando el despacho anterior ya tenga su referencia de Cargo. Nunca guardar el código en el repositorio ni incluirlo en una URL.

1. El cliente entra por `/prueba-kennedy` y elige una unidad apta de Kennedy. Debe ver Turbo, envío gratis y un total de $1.000 en efectivo. Confirmar inicia una entrega real. El comercio asume la tarifa de Cargo y la prueba no cancela el servicio automáticamente.
2. Tras comprobar disponibilidad, guardar el pedido y reservar inventario, BOLT solicita el repartidor mientras la sede prepara la compra. Admin conserva la verificación física del paquete. Marcarlo como preparado no vuelve a pedir el servicio. El cronómetro usa la recogida acreditada y la estimación del trayecto.
3. Con el mapa habilitado, el comprador ve la página oficial cuando Cargo proporciona un `tracking_url` válido para su despacho. Si el navegador impide mostrarla, puede tocar **Abrir** o **Mapa de BOLT**. Cargo controla sus mensajes y los datos visibles en su página. El enlace privado se excluye de Admin y de las vistas públicas y deja de mostrarse al finalizar o entrar en revisión.
4. Las confirmaciones de estado provienen del servidor de Cargo mediante consultas o avisos autenticados. El contenido de la página y el texto «Orden finalizada» no acreditan el recaudo.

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

En **Ver despacho**, «Primer aviso de Rappi Cargo» registra la hora de Bogotá del primer aviso autenticado que coincide con el servicio. Un sondeo puede actualizar el estado antes de ese aviso. «Sin aviso registrado» indica que BOLT aún no tiene evidencia de recepción. Para validar la integración, solicita al ejecutivo el registro en producción y una notificación de prueba acordada. Intercambia el secreto por un canal seguro.

| Estado de Cargo | Seguimiento y acción en BOLT |
| --- | --- |
| `canceled` con código 14, motivo `cancel_by_user` y cierre verificado antes de recoger | En la prueba privada de Kennedy con preparación rápida y efectivo o transferencia de prueba, Cliente y Admin muestran el pedido cancelado a la hora de Cargo. El saldo por recaudar queda en cero. La mercancía empacada conserva la reserva hasta confirmar su devolución física. |
| `pending_review` con código 3 y cierre verificado | Entregado por Cargo. Se detienen el GPS, el reloj y el sondeo. La hora de entrega corresponde al evento de Cargo. El recaudo queda por verificar. |
| `pending_review` incompleto o contradictorio | Pendiente de revisión. Se detienen el GPS y el reloj Turbo. Se sigue consultando el mismo despacho y queda bloqueado el registro del recaudo. |
| `delivered_to_user` | Entregado por Cargo. Coordinación verifica el cierre del mismo despacho y, en efectivo, el monto exacto y la referencia del comprobante. La liquidación bancaria se concilia por separado. |
| `failed_delivery`, `failed_return`, `return_in_store` o `returned` | Con incidencia. Verifica el motivo y la custodia antes de tomar decisiones de inventario o caja. |

Para cerrar la compra por cancelación, BOLT comprueba que la invitación activa, el despacho y la reserva sean los mismos. El historial debe coincidir con `cancelled_at`. Una salida a ruta, una evidencia de cobro o un conflicto de identidad impiden el cierre automático. Cuando falta el motivo o el historial, el sistema conserva el pedido y bloquea la repetición de ese despacho privado. Vuelve a consultar la misma referencia al reiniciar, con reintentos limitados. Una reasignación de repartidor mantiene el pedido activo.

Para investigar un aviso ausente, comprueba por separado la recepción HTTP en Railway, el momento del primer aviso autenticado en BOLT Admin y los campos de callback de la orden en Cargo. El indicador `webhookReceiver` informa si el receptor está habilitado en BOLT. Confirma el registro de producción con Rappi si los campos aparecen vacíos y Railway no registra solicitudes. Evita incluir cabeceras privadas, enlaces de seguimiento y datos del cliente en evidencias de soporte.

El [catálogo de estados de Cargo](https://docs.google.com/spreadsheets/d/1SDb_1y7FQ6fgPkEkXOLVY8gMxOXuMIoiL3VjcN3-JZ8/edit?usp=sharing) describe el código 3 como cierre exitoso del recorrido normal. Para reconocerlo, BOLT comprueba las referencias del despacho, el estado y código, la recogida previa y un evento de cierre correspondiente a la misma orden y hora que `delivered_at`. Un detalle incompatible, una cancelación o un evento diferente igual o posterior impiden ese cierre automático.

El campo `collect_cash` indica una instrucción de cobro. Ni el importe ni la fecha de entrega acreditan recaudo o liquidación bancaria. Si una versión anterior guardó la revisión como fallo o dejó el pedido pendiente, BOLT vuelve a consultar el mismo despacho. Solo recupera la custodia cuando coinciden las referencias, la hora del estado y la evidencia de recogida. El historial conserva la corrección. No se requiere reenviar el pedido.

Cuando el historial de Cargo incluye el evento de salida con hora verificable, BOLT usa esa hora para registrar la recogida y el reloj Turbo. Si Cargo reporta salida con hora pendiente, Pedidos muestra el estado de ruta y Coordinación puede acreditar la hora. Cuando Cargo reporta la entrega, ambas vistas la muestran. BOLT Admin mantiene el recaudo pendiente hasta verificar el importe y el comprobante.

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

Para pedidos en efectivo, BOLT envía como `total_value` el saldo de efectivo ya calculado para ese despacho y deja `user_tip` en cero para evitar sumarlo dos veces. Cada solicitud real usa la referencia estable de BOLT. Si la creación no responde, Despachos consulta esa misma referencia y conserva la solicitud pendiente mientras el resultado siga inconcluyente. Los cambios de custodia y el recaudo requieren conciliación en BOLT. La entrega reportada por Cargo requiere evidencia de recaudo antes de registrar el pago. [Referencia de Cargo v3](https://cargo-docs.dev.rappi.com/api/)

En Despachos, Coordinación puede acreditar una recogida con hora pendiente cuando la presencia. Para una recogida anterior, registra la hora real con zona horaria y la referencia del soporte. También se exige esa evidencia si Cargo ya reporta la entrega al destinatario y la recogida sigue pendiente en BOLT. El cronómetro de Turbo empieza en la hora acreditada de cada recogida y usa el tiempo de trayecto cotizado para esa dirección. Si el tiempo del trayecto no está verificado, solo se muestra el tiempo transcurrido.

Para confirmar una entrega en efectivo, Coordinación verifica la referencia de recaudo y el importe exacto del despacho. La liquidación bancaria registra por separado la línea del comprobante, el neto y las deducciones verificadas. Un retorno libera inventario cuando Coordinación confirma la devolución física y que el despacho no recaudó.
