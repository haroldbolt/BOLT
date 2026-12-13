# Publicación de BOLT para Álamos, Kennedy y Suba

La instalación original usa un servicio HTTPS para Cliente, Admin, Despachos y Conductor. Las tres apps instalables también se pueden alojar en [servicios propios de Railway](#tres-apps-en-railway). Cada sede conserva sus existencias, reservas, conductores y despachos en el backend compartido.

| Ajuste del servicio en Railway | Valor |
| --- | --- |
| Compilación | `Dockerfile` del repositorio con `BOLT_IMAGE_STAGE=production` |
| Comando de arranque | `node --import tsx deployment/start-pilot.ts` |
| Chequeo de salud | `/api/v1/health`, espera de 120 s |
| Réplicas | 1, sin solapamiento y con 30 s de drenaje |
| Volumen independiente | Montaje en `/data` |
| `BOLT_PILOT_VOLUME` | `/data` |
| `BOLT_REQUIRE_VOLUME_MOUNT` | `1` |
| `BOLT_PILOT_STORE_IDS` | `HUB_ALAMOS,HUB_KENNEDY,HUB_SUBA` |
| `BOLT_ADMIN_INSTALLATION_ID` y `BOLT_ADMIN_CLOSED_RECEIPT` | Para un disco, alta cerrada o adopción fuera de línea según [el procedimiento R1](ADMIN-ALTA-Y-ROTACION.md). El alta web de un uso exige un control externo independiente. |

Configura el arranque en los ajustes del servicio nuevo de Railway. El `railway.json` existente define el arranque de la demo. El volumen operativo guarda sus datos en `/data/bolt-operacion`. El lanzador rechaza los volúmenes de simulación y exige una migración explícita si el volumen contiene una instalación anterior exclusiva de Suba. Retira el bloqueo de escritura solo después de confirmar que la instancia anterior se detuvo. [Configuración de Railway](https://docs.railway.com/config-as-code) · [Healthchecks y volúmenes](https://docs.railway.com/deployments/healthchecks)

## Sede y modalidad

- **Turbo** se ofrece según cobertura, ruta, existencias y capacidad de reparto. Respeta las zonas aprobadas de Kennedy, Engativá y Suba.
- **Programado** usa la sede asignada al destino, con franjas, cupos y capacidad verificada. Soacha conserva Kennedy. Chía y Cajicá usan Suba para Programado.
- Cada sede debe cargar precios, existencias y medidas verificadas de las referencias a vender. Registra la flota propia y sus capacidades en la sede correspondiente. Coordina los cupos y las franjas antes de ofrecer Programado.

## Publicar y verificar sin crear pedidos

1. Conecta una revisión verificada al servicio operativo y arranca sin pedidos de ejemplo. Usa una cuenta real de Coordinación para administrar las tres sedes.
2. Ejecuta `node deployment/check-pilot.mjs https://<origen-operativo>`. Solo usa GET. Comprueba las tres sedes, rutas, manifiesto y archivos de instalación, protección de las API operativas y aislamiento de la simulación. Tras autorizar el recaudo y abrir el checkout, agrega `--checkout-abierto` para comprobar ese estado mediante GET.
3. Abre el mismo origen en iPhone o Android. En Safari usa **Compartir → Añadir a pantalla de inicio**. En Chrome para Android, usa **Instalar aplicación** si está disponible. Admin abre en `/admin/nuevo/`, Despachos en `/admin/nuevo/?view=dispatch` y Conductor en `/conductor`.

## Tres apps en Railway

Crea tres servicios web en el mismo entorno que el backend compartido. En cada uno usa la ruta de configuración `/railway.pwa.json` y un dominio HTTPS propio. Railway entrega HTTPS y cada servicio web conecta con el backend por la red privada del proyecto.

| Variable del servicio web | Valor |
| --- | --- |
| `BOLT_PANEL` | `cliente`, `admin` o `conductor`, según el servicio. Se usa durante la compilación y el arranque. |
| `BOLT_PANEL_ORIGIN` | Origen HTTPS exacto del panel. Al omitirlo se usa `RAILWAY_PUBLIC_DOMAIN`. |
| `BOLT_INTERNAL_API_ORIGIN` | Origen HTTP privado del backend con su puerto, por ejemplo `http://bolt-api.railway.internal:8080`. |
| `VITE_GOOGLE_MAPS_API_KEY` y los IDs de mapa | Configuración pública de los mapas web de ese entorno. |

En el backend habilita `BOLT_FIRST_PARTY_SESSIONS=1` y configura `BOLT_PUBLIC_ORIGIN`, `BOLT_STAFF_ORIGIN` y `BOLT_DRIVER_ORIGIN` con los dominios exactos de Cliente, Admin y Conductor. `BOLT_TRUSTED_PROXY_CIDRS` debe identificar los proxies autorizados en la red privada. Si se habilita el registro con Google, `BOLT_CUSTOMER_ORIGIN` y el callback registrado en Google deben usar el origen de Cliente. Los volúmenes y credenciales de Cargo, Google y correo se configuran en el backend.

Cliente consulta los pedidos de su sesión. Admin consulta los pedidos de las sedes que tiene permitidas. Conductor usa las asignaciones de su cuenta de flota BOLT. Cargo entrega sus eventos al backend mediante el webhook autenticado `/api/v1/webhooks/rappi-cargo`, disponible a través del origen de Cliente. Si se cambia el dominio que recibe ese webhook, comprueba el destino en Cargo durante el cambio de servicio. Las apps consultan el mismo estado de pedido después de cada evento.

Antes de cambiar los enlaces operativos, valida los tres dominios en un entorno aislado con pedidos ficticios. Comprueba el inicio de sesión, el mismo código de compra en Cliente y Admin, el aislamiento entre sedes y las asignaciones de Conductor. `node --test deployment/pwa-railway.test.mjs` verifica el filtrado y reenvío de rutas con un backend local.

## Apertura del checkout real

Para operar exclusivamente con flota propia, configura `BOLT_PILOT_OWN_FLEET_ONLY=1`. Cuando las sedes tengan inventario, vehículos y conductores habilitados para recaudar, abre el checkout con `BOLT_PILOT_CHECKOUT_ENABLED=1`. BOLT comprueba la capacidad propia, los horarios y las existencias al cotizar y confirmar. Este modo omite el adaptador de Rappi y funciona sin su credencial. Para cerrar la recepción de pedidos, desactiva `BOLT_PILOT_CHECKOUT_ENABLED`. Antes de cambiar de un modo con Cargo a flota propia, concilia y cierra los despachos externos que sigan activos.

En Álamos, Kennedy y Suba, al confirmar una compra con existencias suficientes en la sede asignada, BOLT reserva las unidades y pasa cada entrega a **En preparación**. Si una presentación exige fórmula veterinaria, la aprobación sigue siendo requisito para el alistamiento. Cuando termina de alistar la entrega, la sede selecciona **Marcar preparado para recoger**. Durante la espera del repartidor, el seguimiento muestra que la entrega está preparada.

Cuando se confirma que el repartidor recibió físicamente los productos, la entrega pasa a **En camino**. En Turbo, el cronómetro usa el tiempo de trayecto cotizado para la dirección y empieza en la recogida física de cada entrega. Si una compra sale en dos despachos, el primero puede estar en camino mientras el segundo sigue esperando en la sede. En Programado se sigue mostrando la franja reservada.

En el modo con respaldo de Cargo (el predeterminado) el checkout conserva el carrito y responde con `RAPPI_CASH_UNCONFIRMED` mientras esté pendiente el recaudo. El checkout del piloto muestra únicamente **Efectivo contra entrega**.

Confirma con Rappi Cargo la habilitación de efectivo de Agrocentro, credenciales de producción, puntos de recogida de las tres sedes, límites y liquidación. Conecta el adaptador de producción al mismo sistema de cotización y despachos. `POST /v3/order-validate` con `payment_method: "CASH"` valida sin solicitar un envío. La validación de envío y la liquidación bancaria se comprueban por separado. [API oficial de Rappi Cargo](https://cargo-docs.dev.rappi.com/api/)

Consulta la [preparación de AppDeploy](../deployment/appdeploy-pwa.md) y la [configuración operativa de Cargo](RAPPI-CARGO-OPERACION.md).
