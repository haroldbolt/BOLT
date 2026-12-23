# Adaptar BOLT a otra cadena

La base cubre catálogo por presentación, carrito, entrega por sede, inventario, preparación, despacho y seguimiento. Hoy la aplicación conserva marca, datos y reglas de BOLT Pets. Para una primera cadena conviene aislar la instalación y sus datos sin mezclar pedidos, credenciales ni inventario entre empresas.

| Área | Qué revisar antes de una adaptación |
| --- | --- |
| Marca y catálogo | Sustituir imágenes, textos legales, categorías, unidades, buscador y referencias. Revisar los datos incluidos en el código, los archivos públicos y el manifiesto de instalación. |
| Sedes | Adaptar los identificadores admitidos en `src/lib/pilotScope.ts`, la configuración de bodegas, los permisos, los horarios y la cobertura. |
| Inventario | Acordar la fuente de precios, stock y reservas. El importador actual valida una tienda y tres ubicaciones concretas. Ver [catálogo de Operación](CATALOGO-OPERACION.md). |
| Entrega | Verificar tarifas, límites por vehículo, empaques y recaudo de cada empresa. Comprobar cadena de frío y manipulación antes de habilitar productos refrigerados o congelados. |
| Integraciones | Usar cuentas de mapas, notificaciones, transporte y pagos propias de cada instalación. Revisar los puntos de recogida y la autenticación de eventos. |
| Prueba | Usar referencias ficticias, probar la compra repetida y la división de envíos, y cotejar los estados de Cliente y Admin. Revisar [la guía de operación](../OPERACION-LANZAMIENTO.md) antes de habilitar ventas. |

La adaptación a varias cadenas requiere trabajo adicional. Hoy las reglas específicas de BOLT Pets y las comprobaciones de la tienda siguen presentes en el servidor. Para una demostración comercial, usar un catálogo de ejemplo y mantener las integraciones reales desactivadas.
