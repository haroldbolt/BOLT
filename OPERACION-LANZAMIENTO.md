# BOLT Operación: preparación del lanzamiento

Esta guía describe el candidato local; no autoriza publicar ni activar pedidos.

## Revisión y arranque

Conservar el volumen operativo y conciliar los despachos abiertos antes de cualquier publicación autorizada. Registrar el commit de la versión y comprobar que la salud del servicio publicado corresponde a ese mismo commit.

La configuración `railway.json` incluida en el repositorio pertenece a la demo: inicia `deployment/start-demo.mjs` y comprueba `/__demo/health`. No reutilizarla como configuración de BOLT Operación. Para Operación, conservar su configuración independiente y el arranque `node --import tsx deployment/start-pilot.ts`, tras `npm run build`. La salud operativa es `/api/v1/health`.

El arranque valida el volumen persistente independiente del código, el alcance de sedes y el almacenamiento administrativo. No inicializar otro volumen para sustituir datos existentes ni cambiar claves administrativas al actualizar. Mantener una sola réplica: la idempotencia verificada cubre concurrencia dentro de una instancia y reinicio, no varias réplicas escritoras.

## Configuración comercial, sin activar desde esta guía

- Usar `BOLT_RELEASE_MODE=commercial` sin invitaciones antiguas `BOLT_KENNEDY_CHECKOUT` o `BOLT_ENGATIVA_TRIAL`; el servidor rechaza esa combinación.
- Conservar el alcance operativo existente. Las tres sedes usan `BOLT_PILOT_STORE_IDS` con `HUB_ALAMOS,HUB_KENNEDY,HUB_SUBA`; no combinarlo con `BOLT_PILOT_STORE_ID` ni cambiar el alcance de un volumen sin una migración revisada.
- El catálogo privado de referencias usa `BOLT_SHOPIFY_CATALOG_FILE` absoluto, Cargo en Operación y sin simulación. Shopify aporta referencias y datos del producto; las existencias operativas se registran en BOLT Admin.
- No habilitar `BOLT_PILOT_CHECKOUT_ENABLED=1` hasta aprobar disponibilidad y lanzamiento. Revisar la configuración existente de Cargo, recaudo, puntos de recogida, presupuesto de la empresa y webhook; no sustituirla por datos de pruebas.
- El envío al cliente cuesta COP 10.000 con subtotal menor a COP 60.000 y COP 0 desde ese valor, una vez por pedido. El envío gratis al cliente no implica que Cargo no cobre a la empresa.

## Datos que habilitan ventas

Las 20 unidades globales por referencia son preliminares, no un conteo físico ni stock por sede. Confirmar existencias desde Admin antes de ofrecerlas al público. Una referencia sin precio válido o sin logística confirmada debe seguir bloqueada para compra automática.

Priorizar comida para perros y gatos, arenas y antipulgas. Registrar perfiles de empaque con evidencia del peso bruto y dimensiones reales. El peso de contenido o la talla terapéutica no sustituyen el peso del paquete cerrado. El límite de 50 kg incluye embalaje y respeta además límites menores de capacidad o volumen. No prometer asignación de conductor al cotizar.

## Wompi reservado para Bancolombia

El punto de integración está documentado en `server.ts`, dentro de la creación de pedidos, antes de validar el medio de pago y reservar inventario. Allí el ingeniero deberá validar el pago confirmado por el proveedor contra la clave de idempotencia, moneda COP y total recalculado por el servidor. Los módulos existentes de Wompi no se modifican ni activan en esta revisión. No usar aprobaciones del navegador ni atajos de transferencia de los pilotos. La versión se prueba con efectivo pendiente.

## Validación posterior a una publicación autorizada

Verificar el flujo desde un iPhone físico, las restricciones de Google Maps para el dominio definitivo y la misma referencia de despacho entre BOLT Admin, Cliente y Cargo. Confirmar recepción de eventos auténticos y conciliación por sondeo, sin confundir cancelación del despacho con devolución de dinero. Una prueba real requiere autorización independiente. Solo después de verificar estos puntos y el stock puede calificarse la versión como lista para venta pública.
