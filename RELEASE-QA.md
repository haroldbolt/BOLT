# Bolt Pets · Base de pruebas comerciales

Revisión local del 18 de diciembre de 2026, hora de Colombia. El punto de partida es el piloto 7 en `270c89f10f5f328f7baca3faf094663d36bfee73`. Esta revisión no autoriza publicar ni activar entregas.

## Reglas que se verificaron

- El servidor calcula la tarifa sobre los precios de BOLT y las cantidades de la compra. En Turbo, Turbo Dividido y Programado son $10.000 COP hasta $59.999 y $0 desde $60.000. La propina comienza en cero. Los costos externos se evalúan en el presupuesto de la empresa.
- El límite de 50.000 g considera producto y embalaje, con los límites inferiores propios del vehículo, el volumen y la capacidad disponible. Las unidades se mantienen enteras. Un pedido puede tener varios envíos. Una unidad sin ficha, con sobrepeso o con restricciones de manejo pendientes queda fuera de la confirmación automática. Se conserva la asignación real separada de la cotización.
- El efectivo se distribuye en pesos enteros por subtotales acumulados. La suma de los importes por entrega coincide con el total. En el ejemplo de Álamos el cliente ve $23.332, $23.332 y $23.335. Suman $69.999. La reserva de dos unidades de una variante y una de otra sucede una sola vez.
- La repetición de la confirmación se serializa por clave en el proceso y se verifica de nuevo contra la sesión, la huella de la compra y los datos persistidos. El alcance probado es una instancia y reinicio. Exigir una misma clave para reintentos de la misma intención de compra. No se comprobó coordinación entre varias réplicas.
- Las mediciones de Admin se vinculan al ID de la variante, el producto, el nombre de la presentación y el SKU. El editor exige confirmar la medición, rechaza una versión desactualizada y mantiene separados stock y precio. En Inventario se puede filtrar por pendientes de revisión de entrega.

## Reproducción aislada

Usar una copia desechable completa con dependencias instaladas, sin archivos de entorno, volúmenes de tiendas ni secretos reales. Ejecutar las pruebas con la zona `America/Bogota`. Las pruebas HTTP crean sus propios datos, usuarios ficticios y proveedores locales. Usar únicamente los escenarios de efectivo. La suite histórica completa incluye otros medios y pilotos que quedan fuera de este alcance.

```sh
npm run lint
npm run build
npm run test:inventory-manual
node --import tsx src/tests/transport.test.ts
node --import tsx src/tests/turboPricing.test.tsx
node --import tsx src/tests/releaseSplitHttp.test.ts
node --import tsx src/tests/rappiCargoSplitHttp.test.ts
node --import tsx src/tests/threeStoreCashCheckoutHttp.test.ts
node --import tsx src/tests/checkoutAttemptHttp.test.ts
node --import tsx src/tests/threeStoreCargoOnlyHttp.test.ts
node --import tsx src/tests/rappiCargoPollingHttp.test.ts
```

Con Playwright Core y Chromium locales, configurar las rutas con `BOLT_BROWSER_MODULE` y `BOLT_TEST_CHROME`. Usar una carpeta temporal en `BOLT_TEST_SCREENSHOTS` si se desean capturas. Para WebKit móvil, ejecutar también la última prueba con `BOLT_TEST_WEBKIT` apuntando al ejecutable de WebKit.

```sh
node --import tsx src/tests/releaseSplitHttp.test.ts --browser
node --import tsx src/tests/threeStoreCashBrowser.mjs
node --import tsx src/tests/catalogQuantity.browser.mjs
```

La verificación de catálogo comercial denominada `commercialCash` en el registro se limitó al primer bloque de `commercialCatalogHttp.test.ts` anterior al piloto de transferencia. Los registros de las suites seleccionadas identifican cada ejecución con 0 cuando finaliza correctamente. Los archivos de capturas incluyen datos ficticios. Los mapas de calles externos están bloqueados. Se probaron configuración, direcciones, pin, posición de prueba y estados del seguimiento.

## Inventario sin publicación

Para reproducir la carga, usar una instantánea JSON del catálogo comercial de BOLT. Mantener la salida fuera del directorio público, del volumen de Operación y del repositorio.

```sh
python3 -I scripts/preliminary-stock.py /ruta/local/preliminar < catalogo-bolt.json
```

La tabla SQLite `preliminar` contiene una fila por variante comercial activa del catálogo. Una variante con precio entero positivo recibe 20 unidades globales y queda bloqueada para publicación. Las 186 filas sin precio positivo tienen cero. Reprocesar la misma entrada sustituye la instantánea. La tabla no alimenta existencias por sede, reservas ni disponibilidad del checkout. Es independiente de los datos ficticios de las pruebas y del inventario operativo.

## Antes de abrir al público

1. Confirmar conteos físicos y asignación por sede desde BOLT Admin. Verificar la ficha de transporte de cada referencia que se quiera vender. Corregir precios pendientes o mantener esas referencias fuera de venta.
2. Revisar la configuración de Operación. El arranque comercial debe usar `deployment/start-pilot.ts` según [OPERACION-LANZAMIENTO.md](OPERACION-LANZAMIENTO.md). El archivo `railway.json` de la reunión inicia la demo. Con `BOLT_RELEASE_MODE=commercial` el servicio rechaza las invitaciones antiguas de Kennedy y Engativá. No importar las cifras preliminares como stock físico.
3. En un entorno autorizado, validar la disponibilidad del proveedor, presupuesto, topes de efectivo, mapa externo y recepción de eventos de Cargo. Verificar el proceso en un teléfono físico. Mantener los pagos bancarios fuera de la oferta hasta completar la integración y su propia validación.
4. Obtener aprobación explícita antes de publicar o efectuar cualquier compra o envío real. Conservar copia del volumen previo y conciliar despachos abiertos antes de cambiar de versión.
