# Perfiles de empaque y entregas divididas

Implementación local sobre el catálogo revisado del piloto 7. Disponible para revisión en la rama release/bolt-logistica-v1. No publicada en Railway.

## Operación en Admin

En Herramientas operativas, seleccionar Flota y transporte y abrir Perfiles de empaque por lote.

1. Elegir una de las cinco plantillas. Hay alimento seco en bolsa o bulto, alimento húmedo en lata, alimento húmedo en sobre, arena en bolsa y antipulgas en caja o blíster.
2. Registrar el máximo comprobado del producto con su envase, el embalaje adicional por unidad y las dimensiones exteriores del paquete. Documentar la fuente. Los perfiles quedan guardados como versiones independientes para conservar la trazabilidad.
3. Elegir un perfil guardado, filtrar las presentaciones y seleccionar las compatibles. La selección masiva incluye todas las compatibles del filtro, aunque la vista muestre solo las primeras 100.
4. Confirmar documentalmente que la fuente de peso cubre la unidad completa con su envase y que la selección cabe físicamente en el perfil. Aplicar el lote.

El contenido declarado se conserva como referencia. Si el valor representa solo contenido neto, requiere completar el peso de su envase antes de usarlo como peso confirmado. Los kilos de dosificación por peso del animal nunca se utilizan como masa de los antipulgas. El volumen en litros tampoco se convierte en kilogramos.

Las referencias sin peso, con datos contradictorios, con condiciones de manejo sin confirmar o fuera de la capacidad del perfil quedan pendientes. Se preservan las fichas individuales existentes. La operación no modifica inventario, precios, reservas, pagos ni pedidos.

## Cálculo de los envíos

El cálculo existente recibe la ficha de cada variante aprobada mediante el perfil. Suma el peso de cada unidad, su embalaje y el adicional del vehículo. Divide el pedido por unidades completas cuando un envío no cabe. Cada conductor debe respetar 50.000 g y cualquier límite inferior de peso o espacio del vehículo. Una unidad que excede el límite queda en revisión. Continúan la tarifa única por pedido y el aviso previo al cliente de la división.

Un reintento idéntico de aplicación de perfiles no añade otra modificación. Una selección obsoleta se rechaza antes de guardar cualquier cambio. Las fichas persisten al reiniciar. Si cambia el peso de la fuente o la familia del producto, se requiere revisión del perfil aplicado. Los pedidos existentes conservan su información original.

## Verificación

Las pruebas usan datos ficticios y un servidor Cargo local. Cubren 50 kg exactos, más de 50 kg, embalaje adicional de vehículo, unidades demasiado pesadas, peso desconocido, familia incompatible, selección obsoleta y reaplicación. Comprueban persistencia y conservación de precios y existencias.

En Chromium móvil y escritorio se crea un perfil desde Admin y se aplica a una referencia conocida. La referencia sin peso permanece pendiente. Este recorrido realiza cero llamadas a Cargo. En la prueba de compra dividida, tres cargas de 50 kg forman un solo pedido, con tres reservas unitarias y tres referencias Cargo locales. La doble confirmación concurrente, el reintento y el reinicio conservan esas cantidades. Se verifican los subtotales de $59.999 y $60.000. El pago en efectivo sigue pendiente.

## Datos que siguen pendientes

Las cinco plantillas no incluyen pesos ni dimensiones inventados. Para activar lotes reales falta registrar medidas verificadas de los empaques compatibles y confirmar las fuentes de peso. Las 2.335 referencias prioritarias conservan su información anterior. De ellas, 209 carecen de peso físico registrado y 2.126 tienen un valor de Shopify o contenido declarado, sujeto a comprobar el envase. No se ha convertido ese contenido automáticamente en un peso bruto confirmado.

El inventario de 20 unidades globales por referencia sigue siendo preliminar. La apertura al público y cualquier pedido o despacho real requieren la autorización de lanzamiento ya indicada por el usuario. Wompi no se modificó.
