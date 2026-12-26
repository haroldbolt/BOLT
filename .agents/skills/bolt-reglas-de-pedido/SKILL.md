---
name: bolt-reglas-de-pedido
description: Usa esta habilidad de BOLT al cambiar o revisar cotización, checkout, asignación de sede, inventario, entregas divididas, seguimiento o efectivo. Sirve para identificar qué debe conservar un pedido desde Cliente hasta la entrega.
---

# Reglas de pedido de BOLT

Traza una compra desde su cotización hasta el cierre. Anota su sede, presentación, modalidad e identificadores de compra y despacho. Úsalos para contrastar lo que muestran Cliente, Admin y Conductor con los movimientos que registra el servidor.

## Cotización, sede y modalidad

- Las sedes del piloto son Álamos (`HUB_ALAMOS`), Kennedy (`HUB_KENNEDY`) y Suba (`HUB_SUBA`). El servidor resuelve el destino por coordenadas y valida cobertura, sede, stock de la presentación, precio y capacidad al confirmar. Si cambian las condiciones de la cotización, se vuelve a cotizar. Cambiar el carrito o consultar una tarifa no reserva unidades. Consulta `src/data/coverageConfig.ts` y `docs/COBERTURA-MUNICIPAL.md`.
- Para Turbo, respeta la cobertura y capacidad de la sede asignada. Durante el alistamiento el cliente ve «Preparando tu pedido». El reloj de esa entrega arranca cuando Admin marca «Listo». Programado conserva la sede territorial, la fecha y la franja con cupo de flota propia. Por ejemplo, Usaquén corresponde a Suba y la zona urbana habilitada de Soacha a Kennedy. Comprueba las reglas vigentes en `docs/OPERACION-PWA.md` y `docs/SEDES-Y-AVISOS.md`.
- En Turbo Dividido, reparte unidades cerradas entre despachos de **la misma sede**. Comprueba peso, dimensiones con embalaje, volumen y capacidad del vehículo por presentación. La base de producto es 50 kg por despacho. El margen adicional de hasta 3 kg se comparte entre extras elegibles. Comida y arena quedan fuera del margen. Conserva una compra, sus hijos, el total de unidades y un solo cargo de transporte y servicio por compra. Consulta `src/lib/transportPlanner.ts` y `docs/TURBO-DESPACHOS.md`.

## Reserva, entrega y efectivo

1. Confirma con la clave de idempotencia del intento. Verifica que repetir el mismo contenido devuelve la misma compra y deja una sola reserva de la variante en su sede. Los saldos de otras sedes y presentaciones deben conservarse.
2. Sigue cada despacho por su identificador. La entrega de un hijo descuenta sus unidades una sola vez. Los demás conservan su estado. Al cancelar antes de la salida, libera la reserva correspondiente. Si la mercancía ya salió, espera la confirmación de devolución física. Comprueba las cantidades antes y después en `src/lib/ordersRepository.ts` y `docs/TURBO-DESPACHOS.md`.
3. El piloto habilita efectivo. Los demás medios figuran como «No disponible» mientras esté pendiente Wompi. El saldo por cobrar corresponde al despacho. Distingue el efectivo pendiente, la entrega física con su PIN, el recaudo registrado y la liquidación bancaria. BOLT Despachos prioriza flota propia y BOLT Conductor atiende esa flota. Cargo puede respaldar Turbo o Turbo Dividido según presupuesto, capacidad y autorización. Un estado de entrega de Cargo deja pendiente comprobar el recaudo. Consulta `docs/REVISION-PILOTO-EFECTIVO.md` y `docs/RAPPI-CARGO-OPERACION.md`.

## Privacidad y comprobación

El titular o invitado necesita acceso privado a la compra. El operador consulta su sede y el conductor su asignación. La lectura de ubicación requiere custodia vigente y una muestra admisible del despacho seleccionado. Al cambiar de hijo o caducar la muestra, comprueba que no aparezca la posición del recorrido anterior. Protege el PIN, las credenciales y los datos de contacto al documentar resultados. Consulta `docs/SEGURIDAD-ACCESO-PEDIDOS.md` y `src/lib/customerTracking.ts`.

Usa datos aislados. Para cambios en el recorrido completo, cubre Turbo y Programado en las tres sedes, el reintento, la cancelación y la entrega parcial. En la demo, verifica que los pedidos de prueba tengan $0 de recaudo y queden fuera de ventas reales. Reproduce las regresiones con `npm run test:pilot`. Existen también `npm run test:bolt-admin`, `npm run test:inventory-manual` y `npm run test:r2` para los aspectos que toque el cambio. En la entrega distingue el resultado automático, lo observado en la demo y cualquier recorrido pendiente en un dispositivo.
