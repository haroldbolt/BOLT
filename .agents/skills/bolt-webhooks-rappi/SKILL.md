---
name: bolt-webhooks-rappi
description: Usa esta guía al diseñar, implementar o probar el receptor de cambios de estado de Rappi Cargo Colombia en BOLT. Cubre la autenticación del aviso, la conciliación por despacho, los pedidos divididos, la privacidad del mapa y la homologación en el entorno de pruebas.
---

# Recibir cambios de estado de Rappi Cargo

Lee el [adaptador de Cargo](../../../src/lib/rappiCargoProvider.ts), las [reglas de operación](../../../docs/RAPPI-CARGO-OPERACION.md) y la [guía de integración](../bolt-integracion-cargo/SKILL.md) de la rama de trabajo. Busca tanto la consulta saliente como la ruta entrante en esa revisión. Cada una requiere una prueba distinta.

## Qué ofrece Cargo

Cargo documenta un aviso de cambio de estado para el despacho. Rappi envía un `POST` con JSON del tipo `OrderStatusResDTOV3` a la URL acordada con su equipo comercial (KAM) y espera `200 OK`. El contrato está en el apartado **Callbacks** de `POST /v3/order-status`. Ese último es el endpoint de Rappi que BOLT ya consulta para conocer el estado de una referencia. El aviso puede repetir `on_the_route` cuando el repartidor avanza entre paradas. La documentación no fija una frecuencia para recibir coordenadas. [Contrato de Cargo](https://cargo-docs.dev.rappi.com/docs.yaml) · [Consulta y callback](https://cargo-docs.dev.rappi.com/api/#tag/Order-V3/operation/OrderControllerV3_orderStatus)

## Validar el aviso y conciliar el despacho

1. Acuerda con Rappi una URL HTTPS de pruebas y el único encabezado personalizado que Cargo ofrece enviar. Usa un secreto específico de la integración y del entorno. Compruébalo en el servidor antes de aceptar el aviso. El campo `callback_header_value` del JSON puede contener información confidencial y carece de valor como autenticación. El `user-token` corresponde a las solicitudes que BOLT envía a Cargo. [Autenticación de Cargo](https://cargo-docs.dev.rappi.com/getting-started/authentication)
2. Limita el tamaño del JSON y valida los campos utilizados. Busca `external_order_id` entre los despachos Cargo conocidos de esa cuenta y entorno. Contrasta los identificadores del proveedor cuando ya estén vinculados. Una referencia desconocida o contradictoria nunca crea ni reasigna un despacho. Guarda para diagnóstico solo el resultado y una referencia opaca. Excluye de los registros el cuerpo completo, encabezados privados, PIN, teléfonos, coordenadas y enlaces de seguimiento.
3. Para un aviso válido, conserva de forma durable la necesidad de conciliar el despacho antes de responder `200`. Reutiliza la consulta de estado del servidor y el presupuesto de peticiones de Cargo. Agrupa avisos pendientes de la misma referencia y conserva el trabajo que llegue durante una consulta. Si falta un aviso, la conciliación debe poder recuperar el estado. El contrato público no garantiza un identificador único de evento, un orden de llegada ni un calendario de reintentos. No uses `order_status_id` como clave única de un evento ni descartes todas las apariciones posteriores del mismo estado. [Patrones de recepción](../webhook-handler-patterns/SKILL.md)
4. Aplica el estado conciliado a la entrega correspondiente. Coordinación confirma la recogida, el PIN y el recaudo conforme a las reglas de operación. `delivered_to_user` por sí solo no acredita el pago. Para liberar inventario tras un retorno, Coordinación comprueba la devolución física y la ausencia de recaudo. Conserva la flota propia de Programado.
5. El cliente ve únicamente su despacho. Aplica al mapa las mismas comprobaciones de autorización, asignación y vigencia que en la consulta de seguimiento. Con una ubicación antigua o ausente, conserva el estado textual confirmado. El aviso de estado no renueva la hora de la última posición.

## Pruebas antes de conectar el entorno de Rappi

| Caso con datos ficticios | Resultado observable |
| --- | --- |
| Aviso válido, encabezado ausente o incorrecto, referencia desconocida | Solo el aviso autenticado y vinculado genera trabajo para un despacho. Ningún caso crea un servicio de transporte. |
| Dos avisos simultáneos, reinicio después del acuse o evento anterior recibido tarde | El trabajo aceptado se recupera y el despacho converge al estado confirmado. Los efectos de una transición ocurren una sola vez. |
| Dos avances `on_the_route` en un servicio con varias paradas | Se puede reconocer el progreso sin duplicar el cambio de custodia. |
| Dos clientes de Suba y un Turbo Dividido | Cada comprador ve solo sus entregas. Cambiar el estado de un despacho deja intactos el hermano, la caja y el inventario del otro. |
| Pérdida de señal, aviso perdido o entrega reportada por Cargo | El mapa retira la posición caducada. La consulta recupera el estado. El dinero queda pendiente hasta comprobar la evidencia del despacho. |

La prueba del adaptador simulado en `npm run test:pilot` cubre consultas salientes. Para acreditar el receptor, prueba la ruta HTTP con un emisor ficticio y el procesamiento posterior. Para homologarlo, acuerda con Aura o con el KAM de Cargo la URL y el encabezado del entorno de pruebas, los reintentos y un despacho ficticio autorizado de Suba. Verifica que Rappi pueda acceder solo al receptor y que los demás accesos de la demo sigan protegidos. Registra la recepción y el estado del mismo despacho en Cargo y BOLT Admin con datos de prueba.
