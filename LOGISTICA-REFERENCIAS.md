# BOLT Pets · Referencias de logística

Corte de pruebas del 18 de diciembre de 2026 en Colombia. El conjunto contiene únicamente las 5.075 variantes con precio de BOLT y logística pendiente en el inventario preliminar. Quedan fuera las 19 fichas anteriores y las 186 variantes sin precio positivo. Las 20 unidades preliminares por variante se mantienen sin asignar a sedes, con cero unidades publicables.

## Resultado y uso

| Fuente disponible | Variantes | Trabajo pendiente |
| --- | ---: | --- |
| Peso positivo en Shopify | 1.155 | Verificar el peso y medir el paquete cerrado |
| Solo contenido explícito en la presentación | 1.514 | Verificar la unidad vendible, pesar y medir el paquete |
| Sin peso fiable | 2.406 | Pesar y medir la unidad y su embalaje |

Una unidad identifica la presentación completa que se vende, incluso cuando contiene varias piezas. Se conservaron presentaciones, tallas y capacidades útiles. En las 393 etiquetas genéricas se muestra «1 unidad». En 225 variantes hay tres dimensiones comerciales del producto. Esta cifra se solapa con la tabla.

En BOLT Admin, en Existencias, selecciona «Solo pendientes de revisión de entrega» y busca el ID numérico del Excel. Es la clave de búsqueda más fiable cuando falta el SKU. Revisa las fuentes antes de completar la medición. En la hoja Referencias, usa las columnas verdes para el peso del producto, el embalaje adicional, las medidas del paquete cerrado y las observaciones. El peso del producto junto con el embalaje debe respetar 50.000 g por conductor.

El archivo parcial de prueba solo permite revisar la información. Carece de autorizaciones de manipulación y de fichas de transporte para estas variantes. Para habilitar una referencia en el catálogo completo, verifica las restricciones de receta y cadena de frío, registra la medición física de la variante exacta en BOLT y confirma existencias por sede. La hoja de cálculo no activa disponibilidad.

## Fuentes y reproducción

El peso comercial procede de [InventoryItemMeasurement de Shopify](https://shopify.dev/docs/api/admin-graphql/latest/objects/InventoryItemMeasurement). Un cero o un dato ausente deja el campo vacío. El contenido explícito de la etiqueta se guarda por separado. Las conversiones a gramos se redondean hacia arriba. Las dosis, los rangos de peso del animal y los volúmenes no se convierten en masa de envío.

El cruce usa ID de variante, ID de producto, SKU y presentación del catálogo local. El archivo shop-pendientes.ndjson contiene una lista por línea con ambos IDs numéricos como texto, SKU, presentación, estado, valor original y unidad Shopify. La base preliminar se abre en modo de lectura. Para repetir el informe con el repositorio completo, las dependencias instaladas y Node 24, ejecuta el siguiente comando desde la raíz del repositorio.

```sh
node --import tsx scripts/variant-references.mjs /ruta/shop-pendientes.ndjson /ruta/preliminar.sqlite /ruta/salida
```

El proceso vuelve a abrir el catálogo parcial comprimido con los componentes comerciales de BOLT y contrasta las vistas de catálogo y Admin. Comprueba los precios originales, una unidad de venta por presentación, disponibilidad cero y ausencia de despachos habilitados. El CSV del corte se reprodujo con igual SHA-256. Los archivos de pruebas de navegador usan datos ficticios en Chromium con tamaños de móvil y escritorio. La prueba de compra usa efectivo pendiente y transporte local.

La copia catalogo-parcial-qa.json.gz sirve para reproducir las comprobaciones en aislamiento. Nunca debe sustituir el catálogo completo en Operación. El parche corresponde al cambio posterior a b0e7e95. El paquete Git incluye también el trabajo de preparación anterior y requiere la base 270c89f.

## Alcance prioritario solicitado

La preparación logística se concentra en comida para perro y gato, arenas y antipulgas. Se seleccionaron 2.335 variantes entre las 5.075 pendientes. Las otras 2.740 quedan para una etapa posterior. Este cambio organiza el trabajo local y no retira productos de la tienda operativa.

| Familia | Variantes | Peso Shopify | Solo contenido declarado | Sin peso físico registrado |
| --- | ---: | ---: | ---: | ---: |
| Comida para perro y gato | 2.086 | 873 | 1.120 | 93 |
| Arenas | 134 | 0 | 133 | 1 |
| Antipulgas | 115 | 0 | 0 | 115 |

Se incluyen tipos de alimento seco, húmedo, medicado, líquido y leche maternizada identificados para perros o gatos en el catálogo. Los snacks y suplementos se posponen junto con accesorios y otras especies. La selección de antipulgas reutiliza las categorías y excepciones por ID verificadas previamente por BOLT. La clasificación logística no autoriza la dispensación de medicamentos ni elimina restricciones existentes.

Los datos conocidos de 2.126 variantes permiten preparar perfiles de empaque por familia y presentación. Los 209 casos restantes necesitan una fuente de peso físico o un máximo comprobado para su perfil. En antipulgas, conservar la talla terapéutica de la presentación y tratar el peso de transporte como un dato independiente. En arenas, los litros tampoco se convierten en kilogramos.

La siguiente etapa es registrar perfiles de empaque reutilizables, con su peso adicional y dimensiones comprobadas. Asignarlos por compatibilidad real de envase y presentación, conservar las excepciones y verificar que cada envío tenga un peso bruto máximo de 50.000 g. Los valores de esos perfiles siguen pendientes de medición o documentación del proveedor. El inventario preliminar permanece igual.

Para reproducir el listado prioritario usando el catálogo completo del repositorio, ejecutar desde su raíz el siguiente comando.

```sh
node scripts/logistics-priority.mjs /ruta/referencias.json.gz /ruta/salida < src/data/catalogo-local/productos.json
```
