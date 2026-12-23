# Catálogo comercial de BOLT Operación

La versión comercial reutiliza las vistas de Cliente del piloto 6. El selector de dirección y el seguimiento pueden cargar Google Maps al iniciar la app. El servidor sigue a cargo del territorio, el inventario, la tarifa y la confirmación del pedido.

## Datos privados

El archivo de entrada es una lectura puntual de Shopify Admin de Agrocentro Pets. No contiene claves ni datos de clientes. Guardarlo fuera de los archivos públicos y del repositorio, con acceso de lectura para el proceso de BOLT. Usar una ruta absoluta en `BOLT_SHOPIFY_CATALOG_FILE`.

Shopify identifica las referencias y presentaciones. BOLT Admin administra precios, existencias físicas y reservas por sede. La importación de referencias conserva los ajustes locales. Las cantidades preliminares permanecen separadas de la disponibilidad para la venta.

El archivo privado requiere `shop`, `source`, `checkedAt` en UTC, `currency`, `weightSource`, `locations` e `items`. Revisar el formato con `src/lib/shopifyCommercial.ts` y el ejemplo ficticio de `src/tests/commercialCatalogHttp.test.ts`. Cada fila debe corresponder al producto, ID de variante, SKU y presentación que figuran en el catálogo local. Un peso declarado permite filtrar el catálogo, pero habilitar entregas requiere datos logísticos verificados. Ver [perfiles de empaque](../EMPAQUES-QA.md).

Verificar el archivo antes de instalarlo. El segundo argumento es opcional cuando las medidas están incluidas en cada presentación.

```sh
node --import tsx scripts/check-shopify-catalog.ts /ruta/privada/catalog.json /ruta/privada/packages.json
```

Revisar la fecha, los desfases de identidad, el total de presentaciones y las sedes. Los conteos por sede pueden incluir la misma presentación. Las reservas de BOLT, la cobertura, el peso, el presupuesto y el recaudo se evalúan por separado al confirmar la venta.

## Activación y reversión

1. Preparar un respaldo del volumen y conservar la revisión y la configuración previas. Revisar pedidos abiertos y conciliaciones antes de cambiar el modo de venta.
2. Usar la imagen de producción y `deployment/start-pilot.ts`, con el mismo volumen de Operación. El archivo railway.json de la reunión arranca la demo y se debe excluir del paquete de Operación. Mantener la simulación desactivada y BOLT_PILOT_CARGO_ONLY activo. Retirar BOLT_KENNEDY_CHECKOUT en la misma actualización. El catálogo comercial rechaza la invitación antigua, las instalaciones de demo y los lotes de inventario ficticio.
3. Configurar VITE_GOOGLE_MAPS_API_KEY restringida al dominio de Cliente, VITE_GOOGLE_MAPS_ADDRESS_MAP_ID y VITE_GOOGLE_MAPS_TRACKING_MAP_ID. Configurar GOOGLE_MAPS_SERVER_API_KEY por separado para geocodificación. No introducir esta última en el build. Verificar el dominio autorizado, las cuotas y facturación en Google Cloud.
4. Validar la revisión, `catalogSource` igual a `BOLT_ADMIN`, `referenceSource` igual a `SHOPIFY`, `referencesImportedAt` y `pilot.checkoutHold` en `/api/v1/health`. Revisar el dominio sin enviar pedidos. El interruptor `BOLT_PILOT_CHECKOUT_ENABLED` controla la apertura y el modo comercial rechaza las invitaciones de prueba.
5. Actualizar la referencia al cambiar el catálogo de presentaciones. La fecha de importación sirve para trazabilidad y no cierra la tienda a las 24 horas. Revisar las existencias operativas desde BOLT Admin.
6. Para revertir, pausar nuevas compras, conciliar primero los envíos abiertos y restaurar la imagen y configuración previas conservando los pedidos y las reservas vigentes. Nunca restaurar un volumen antiguo sobre pedidos posteriores ni recrear despachos.
