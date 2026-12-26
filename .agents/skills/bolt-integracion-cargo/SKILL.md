---
name: bolt-integracion-cargo
description: Usa esta guía para diseñar, implementar o revisar el adaptador de Rappi Cargo Colombia, la conciliación de solicitudes inciertas y los datos de seguimiento que BOLT entrega al cliente. Aplícala al cambiar el contrato del proveedor, la posición, la ETA o sus límites de consulta.
---

# Integración de Rappi Cargo Colombia

## Delimitar el contrato

1. Comprueba el SHA de la rama y el estado de sus PR en GitHub. Lee [la operación de Cargo](../../../docs/RAPPI-CARGO-OPERACION.md), [el adaptador](../../../src/lib/rappiCargoProvider.ts) y [la vista privada de seguimiento](../../../src/lib/customerTracking.ts). Para retomar trabajo previo, contrasta el [PR de desarrollo #31](https://github.com/haroldbolt/BOLT/pull/31), el [PR de seguimiento #60](https://github.com/haroldbolt/BOLT/pull/60) y el [ensayo de demo #61](https://github.com/haroldbolt/BOLT/pull/61). Comprueba qué contiene la rama elegida antes de atribuirle una función.
2. Determina qué operación necesitas y contrasta sus campos con el [contrato público de Cargo](https://cargo-docs.dev.rappi.com/docs.yaml). La consulta `POST /v3/order-status` es de lectura. `POST /v3/order-create` solicita un servicio. Separa ambos caminos en código y pruebas. Conserva el uso de Cargo como respaldo autorizado de Turbo y Turbo Dividido y la asignación de Programado a flota propia.
3. Usa el adaptador del servidor para autenticar al proveedor. El `user-token` de Cargo tiene entorno propio y en producción también país. Carga la credencial de Colombia desde la configuración privada del backend. Al frontend llega el contrato de seguimiento de BOLT. Controla destino HTTPS, tiempo máximo de espera, cupo de consultas y tratamiento de respuestas incompletas. [Autenticación de Cargo](https://cargo-docs.dev.rappi.com/cargo-docs/getting-started/authentication/)

## Mantener consistente cada despacho

Si el cambio incluye avisos entrantes de estado, aplica también la [guía de webhooks de Cargo](../bolt-webhooks-rappi/SKILL.md).

- Usa una referencia externa estable por despacho. Ante un resultado incierto de creación, conserva el estado pendiente y consulta esa misma referencia para conciliarlo. Trata la repetición del mismo evento como una sola transición. El estado «entregado» del proveedor y la evidencia del recaudo son hechos distintos que se concilian en BOLT.
- Valida referencia, asignación y custodia actuales antes de aceptar una lectura del repartidor. Valida `storeKeeper.lat`, `lng` y `timestamp` según el contrato. Descarta muestras futuras, inválidas, antiguas o de una asignación anterior según las reglas de vigencia de la rama. Conserva la hora medida por el proveedor. La hora de consulta al servidor no renueva la posición.
- Entrega al cliente autorizado únicamente estado, ubicación vigente de su despacho, hora de lectura y `current_eta` cuando proceda. Quita marcador y estimación si caduca la lectura, cambia la custodia, se pierde conexión o se cierra el trayecto. Un fallo en Cargo debe dejar disponible el estado que BOLT ya pueda confirmar. Filtra el identificador, nombre, teléfono y correo del repartidor, junto con los campos privados de la respuesta.
- `tracking_url` identifica el enlace de seguimiento que puede enviar Rappi. Maneja ese enlace como dato privado. Mantén el mapa de BOLT detrás de su acceso por compra y despacho. Cualquier sustitución del enlace que Rappi envía por SMS o correo depende de la modalidad que Rappi confirme para Agrocentro.

## Ensayar y presentar evidencia

Trabaja con almacenamiento temporal, red local y proveedor simulado. Usa dos sesiones de cliente y dos entregas desde la misma sede. Revisa también una sesión administrativa abierta junto a la de cliente para confirmar que el mapa conserva el alcance de Cliente.

| Escenario simulado | Evidencia esperada |
| --- | --- |
| Solicitud aceptada, rechazada o con respuesta tardía, y un reintento | Una referencia estable por despacho. El registro del proveedor simulado y el estado de BOLT permiten comprobar si hubo una sola creación y cómo se concilió el resultado. |
| Lectura reciente, caducada o desordenada | Solo la reciente de la custodia vigente muestra el marcador. Una lectura antigua no reaparece como nueva. El estado textual del pedido sigue siendo legible. |
| Turbo Dividido, cambio de cliente o sesión caducada | Cada entrega muestra su propio estado. La posición y la estimación del primer despacho desaparecen al elegir una entrega sin lectura o una compra sin autorización. |
| Sin red, proveedor lento o cuota agotada | La vista indica la pérdida de actualidad, limita consultas repetidas y permite recuperar el estado sin iniciar otra solicitud de servicio. |

Ejecuta en la copia aislada `npm run test:pilot` y la prueba de seguimiento `node --import tsx src/tests/customerTracking.test.ts`. Si la rama incorpora suites específicas de ubicación de Cargo, identifícalas en `package.json` y úsalas. Cuando cambie la interfaz, comprueba el recorrido en el navegador con datos ficticios y registra qué dispositivo o emulación utilizaste. Mantén separadas la evidencia del proveedor simulado, la homologación acordada con Rappi y la autorización de Harold para producción. Para detalle de permisos de aplicación, consulta [seguridad de acceso](../bolt-seguridad-de-acceso/SKILL.md).
