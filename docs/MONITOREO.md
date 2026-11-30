# Monitoreo de BOLT

## Disponibilidad desde fuera de la aplicación

La ingeniera configura una tarea periódica en un sistema independiente del servicio de BOLT. Necesita Node 22, salida HTTPS, un reloj sincronizado y la URL pública final del piloto. Un monitor en la misma instancia dejaría de ejecutarse precisamente cuando esa instancia se apaga.

1. Configure `BOLT_MONITOR_ORIGIN` con el origen HTTPS canónico de producción. Use sólo el origen, sin ruta, usuario, contraseña ni token. `BOLT_MONITOR_TIMEOUT_MS` admite de 1 a 60.000 milisegundos y usa 5.000 por defecto. El comprobador necesita la verificación TLS activa.
2. Ejecute `node deployment/check-availability.mjs`. Hace en paralelo dos lecturas públicas, `GET /api/v1/health` y `GET /api/v1/stores`. Exige HTTP 200, contenido JSON, la identidad de BOLT, zona horaria, timestamp reciente y un número coherente de sedes activas. Un formulario de acceso o una redirección se considera incidencia. El monitor no necesita credenciales y no consulta pedidos, cotiza ni crea compras.
3. Para enviar cambios de disponibilidad, ejecute `node deployment/notify-availability.mjs` en ese programador. Usa la misma sonda. Configure `BOLT_MONITOR_STATE_FILE` con una ruta absoluta en un directorio privado y persistente del monitor y `BOLT_MONITOR_WEBHOOK_URL` con la URL HTTPS del receptor aprobado. Ejecute una sola tarea a la vez por archivo y use un archivo distinto para cada entorno. El primer resultado saludable establece el punto de partida. Una caída emite `down` y la vuelta al servicio emite `recovered`. Un estado observado repetidamente conserva un solo evento lógico. El receptor debe reconocer `Idempotency-Key`: si se pierde un acuse, el monitor reenvía el mismo identificador. Conserva los avisos pendientes en disco y los entrega en orden. El cuerpo contiene servicio, señal, identificador y fecha.
4. Registre el resultado de cada ejecución. El código 0 indica servicio disponible, 1 servicio caído, 2 configuración o estado local inválido y 3 aviso pendiente de acuse. Un fallo del canal requiere atención del responsable del monitor. Configure una alarma independiente si deja de ejecutarse la tarea y acuerde la frecuencia de las mediciones con el equipo.
5. Harold designa quién recibe la alerta y la persona de respaldo. La ingeniera prueba el canal sobre una instalación independiente de pruebas, ejecuta una lectura exitosa y otra con el servicio detenido y confirma la recepción y el aviso de recuperación. La prueba automatizada `node --test deployment/check-availability.test.mjs` verifica contratos, respuestas intermedias y plazo sin hacer peticiones a proveedores. [Comprobador](../deployment/check-availability.mjs)

La prueba `node --test deployment/notify-availability.test.mjs` usa Node 22, OpenSSL y HTTPS en loopback. Detiene y vuelve a iniciar un servicio con el contrato mínimo de BOLT. Un receptor local independiente registra los dos eventos. También comprueba el reintento después de un acuse perdido y la conservación del mismo identificador entre invocaciones. La activación en el alojamiento requiere designar programador, dominio, guardia y receptor, y validar la recepción en ese canal.

El periodo máximo aceptado del timestamp de salud es de cinco minutos y admite hasta un minuto de adelanto del reloj. La consulta de sedes verifica que el backend entregue datos, incluso cuando una página intermedia devuelve HTTP 200. Verifique por separado, con una instalación aislada, el acceso autenticado y los recorridos de compra antes de habilitarlos.

## Correos de disponibilidad de producción

El monitor se ejecuta fuera de BOLT. Observa el servicio desde la red y envía dos correos por incidente al destinatario configurado, uno al detectar la caída y otro al detectar la recuperación. Ambos incluyen la misma referencia. La hora del aviso corresponde a la observación del programador en la zona de Bogotá.

### Activación al publicar

1. Obtén el origen HTTPS definitivo del backend que usa BOLT Cliente. Comprueba desde fuera del alojamiento que `node deployment/check-availability.mjs` devuelve `ok: true` usando ese origen y el perfil `public`.
2. Prepara un programador independiente con un volumen privado y persistente. Desde la raíz del repositorio, construye la imagen con `docker build -f deployment/production-alert-monitor.Dockerfile -t bolt-monitor .`. La imagen corre como el usuario `node` (UID 1000). Configura el volumen en `/monitor-data` con permisos de escritura para ese usuario. Conserva el disco entre ejecuciones y despliegues.
3. Configura las variables siguientes en el servicio del monitor. Para instalaciones en Railway, el nombre del entorno debe ser `production` y la ruta de montaje debe coincidir con `BOLT_MONITOR_STATE_DIR`.

| Variable | Valor en el monitor |
| --- | --- |
| `NODE_ENV` | `production` |
| `BOLT_MONITOR_ORIGIN` | Origen HTTPS público verificado en el primer paso. |
| `BOLT_MONITOR_STATE_DIR` | Directorio absoluto del volumen dedicado. La imagen usa `/monitor-data`. |
| `BOLT_MONITOR_TO` | Un único correo. Configura en privado el Gmail indicado por Harold. |
| `BOLT_MONITOR_FROM` | Dirección autorizada en el dominio verificado de Resend. |
| `BOLT_MONITOR_RESEND_KEY` | Clave de producción con permiso de envío, guardada como secreto del monitor. |
| `BOLT_MONITOR_ENABLED` | `production` para habilitar la ejecución. |

4. Ejecuta una vez el comando de la imagen y comprueba que alcanza el estado saludable. Si todavía no logra una primera lectura válida, queda a la espera. Programa después una ejecución cada cinco minutos. Usa una sola instancia con el mismo volumen. Supervisa la última ejecución desde el programador para detectar si el propio monitor deja de funcionar.
5. Comprueba el estado del canal en los registros del monitor. Un acuse de Resend acredita la aceptación del correo por el proveedor. La recepción en Gmail se comprueba cuando ocurra una incidencia real. El botón **Avisos por correo** pertenece al despliegue de demo y sus pruebas usan el monitor de ese entorno.

El monitor guarda la cola y las referencias para continuar tras un reinicio. Si un envío queda pendiente, vuelve a intentarlo con la misma clave de idempotencia. Ante un resultado ambiguo que ya requiere conciliación, consulta el historial privado del proveedor antes de volver a enviar. Para pausar, suspende el programador y conserva el volumen. Retoma con el mismo destino, versión y estado. [Idempotencia de envíos en Resend](https://resend.com/docs/dashboard/emails/idempotency-keys)

## Errores y notificaciones del servidor

El backend emite incidentes JSON en `stderr` cuando observa una respuesta 5xx, una ráfaga de al menos diez respuestas 429 en un minuto para la misma área, o un fallo de los trabajadores de despacho o correo. Agrupa repeticiones por área y señal. El evento puede incluir un `requestId` generado por el servidor, método y estado HTTP. El nuevo registro omite cuerpos, parámetros de consulta, direcciones, identificadores de compra, PIN y credenciales.

El monitor también notifica las incidencias y búsquedas agotadas que Despachos añade a su registro durante la ejecución. Al reiniciar toma el historial como punto de partida. La simulación conserva los contadores locales y omite el envío al webhook operativo.

La ingeniera configura en el hosting la captura de salida, rotación, retención, acceso y, si corresponde, exportación al sistema de logs acordado. Harold acuerda el período de conservación y el canal de atención con el equipo. Los contadores HTTP y el estado de envío de alertas viven en memoria y comienzan de nuevo al reiniciar. Si se necesitan tendencias entre despliegues, el sistema externo debe guardar las mediciones con la hora y revisión del despliegue.

Para enviar avisos desde el proceso, configure `BOLT_ALERT_WEBHOOK_URL` como secreto del entorno con el destino HTTPS autorizado que recibirá JSON. El enfriamiento `BOLT_ALERT_COOLDOWN_SECONDS` tiene un valor inicial de 300 segundos y admite de 60 a 86.400. El servidor intenta hasta doce notificaciones en una hora, con un máximo de una en vuelo. Un fallo al avisar queda en los contadores del servicio. El monitor externo cubre las caídas completas en las que el proceso ya no puede emitir.

Para validar ese canal, use un receptor controlado de pruebas y la suite del servidor con un incidente sintético. Compruebe formato, agrupación y contadores de envíos recibidos y fallidos. Antes de activar el canal de producción, acuerde con su destinatario un aviso controlado y verifique la entrega. El repositorio no instala una suscripción de pago, un receptor ni un canal de guardia.

## Pedidos, entregas y efectivo

Con sesión del rol administrador, `GET /api/v1/admin/observability` devuelve indicadores agregados. Los contadores del servicio incluyen estado HTTP por área, intervalos de latencia, fallos de trabajadores y una ventana reciente de cinco minutos. Las métricas operativas se calculan al consultar los pedidos y despachos persistidos. Evite un sondeo agresivo de este endpoint.

| Indicador | Interpretación |
| --- | --- |
| Ventas confirmadas del día | Importe conocido en COP de pedidos admitidos por el informe de ventas de BOLT Admin para el día de Bogotá. Los importes faltantes se señalan. |
| Estados de pago | Conteos según los registros de pago. Un pedido confirmado o un pago pendiente puede seguir pendiente de recaudo. |
| Efectivo verificado | Suma sólo con evidencia consistente del despacho entregado, importe esperado y recibido, y relación con la compra. Sin evidencia, el importe puede ser `null`. Un cero representa recaudo cero verificado cuando existe evidencia. |
| Entregas y pruebas | Despachos pendientes, asignados, recogidos, entregados, cancelados, con incidencia o búsqueda agotada. Se informan compras parcialmente entregadas y resultados desconocidos del proveedor. Las pruebas identificadas tienen conteos separados y quedan fuera del importe real. |

Para una incidencia, contraste hora, área, estado y `requestId` con el registro del hosting. Para diferencias de dinero, revise la compra y las evidencias del despacho mediante el panel con permisos. Este endpoint es de lectura. Su consulta no registra pagos, libera reservas ni solicita envíos. [Métricas operativas](../src/lib/operationalMetrics.ts)

## R6 · Ensayo privado de alertas y recuperación

En BOLT Admin, entra con **Coordinación**, abre **Inicio → Estado del servicio → Consultar** y pulsa **Probar alertas**. El resultado muestra la hora de Bogotá y las cinco comprobaciones. El botón requiere una instalación de simulación con sesiones de primera parte, personal con doble factor y la variable de demo `BOLT_DEMO_R6_DRILL=1`. Admite un ensayo a la vez y una nueva ejecución cada 30 segundos.

La primera lectura comprueba el servicio de ensayo disponible. La segunda provoca una caída en ese servicio y registra el aviso en un receptor de ensayo. El receptor pierde el primer acuse: el monitor debe releer su estado en disco, reenviar el mismo evento y obtener un único aviso lógico. Al recuperarse, debe llegar un segundo evento distinto. La quinta comprobación registra un aviso agregado de rechazos de autenticación en un receptor de prueba. Cada ejecución utiliza un directorio temporal privado. Los pedidos, las cuentas y las alertas de guardia siguen su recorrido habitual.

### Comprobación independiente de Railway

Desde un equipo con Node 22 y acceso HTTPS, comprueba la demo desde fuera:

```sh
BOLT_MONITOR_PROFILE=private-demo \
BOLT_MONITOR_ORIGIN=https://bolt-demo-demo.up.railway.app \
node deployment/check-availability.mjs
```

Este perfil comprueba dos hechos: el gateway puede alcanzar el endpoint de salud del backend (`/__demo/health`, 200 y `ready: true`), y una consulta anónima a `/api/v1/stores` recibe el 401 de la puerta privada. El monitor puede ejecutarse sin credenciales. La disponibilidad de las tres sedes, la base de cuentas y los flujos autenticados se verifican por separado. El perfil público original conserva las comprobaciones completas de salud y sedes del piloto.

Para ensayar una caída desde un proceso externo y recibir los avisos por HTTPS en otro proceso controlado, ejecuta `npm run test:r6` con Node 22 y OpenSSL. La suite inicia un servicio aislado, lo detiene y lo reinicia; comprueba el acuse perdido, el reintento y las recepciones de caída y recuperación. El botón en Admin también prueba el aviso de seguridad, con transporte local al proceso de ensayo. Una marca verde en el panel acredita ese ensayo. El equipo de guardia debe confirmar por separado la recepción en su propio canal.

### Puesta en servicio y reversión

#### Recepción automática en la demo privada

Abre `/demo/avisos` en Safari con la clave de la reunión. Pulsa **Enviar los dos avisos de prueba**. La próxima ejecución del monitor ensaya una caída y una recuperación con datos aislados. Ambos correos llevan el prefijo **[PRUEBA BOLT DEMO]** y la referencia que se muestra en la página. Actualiza el estado para ver si el proveedor aceptó ambos. La recepción en el teléfono se confirma en Gmail. Volver a cargar la página conserva la solicitud y se puede iniciar otra diez minutos después de la anterior si ya fue atendida.

El servicio `monitor-avisos-demo` de Railway comprueba la demo cada cinco minutos desde un proceso separado y termina tras cada ejecución. Los avisos automáticos por cambios reales de la sonda llevan **[BOLT DEMO]**. Una caída completa del proyecto o de su región también puede detener este monitor. La web de la demo vigila la señal del monitor como se describe más abajo. Para detectar una caída de toda la región se necesita un observador alojado fuera de ella.

| Configuración de la demo | Valor o procedencia |
| --- | --- |
| Servicio web | `BOLT_DEMO_EMAIL_ALERTS=1` y `BOLT_DEMO_MONITOR_TOKEN` privado. El token autoriza únicamente consultar la solicitud del ensayo y acusar su envío. |
| Servicio del monitor | Mismo entorno de demo. Dockerfile `deployment/monitor/Dockerfile`, comando `node demo-alert-monitor.mjs`, cron UTC `*/5 * * * *`, política de reinicio `NEVER`. Una réplica, sin dominio público. |
| Origen y persistencia | `BOLT_MONITOR_ENABLED=demo`, `BOLT_MONITOR_ORIGIN` con el origen HTTPS exacto de la demo y `BOLT_MONITOR_STATE_DIR=/monitor-data` en volumen propio. |
| Correo | `BOLT_MONITOR_TO` contiene un único destinatario autorizado. `BOLT_MONITOR_FROM`, `BOLT_MONITOR_RESEND_KEY` y `BOLT_DEMO_MONITOR_TOKEN` usan referencias privadas al remitente, credencial de envío y token respectivos de la demo. |

El monitor guarda la cola y el acuse del proveedor en el volumen. Cada reintento usa el mismo identificador y cuerpo de correo. Si el resultado queda incierto hasta agotar la ventana de idempotencia, aparece `RECONCILE` en el registro del monitor. La ingeniera debe cotejar el envío con Resend y conservar el estado antes de intervenir. Los errores de consulta de la página del ensayo se registran por separado de la disponibilidad de BOLT.

Para pausar los avisos, desactiva el cron del monitor y el indicador de correo de prueba del servicio web en la demo. Conserva el volumen hasta resolver envíos pendientes. El ensayo se verifica con `npm run test:r6` usando transportes aislados. [Programación en Railway](https://docs.railway.com/cron-jobs) · [Ventana de idempotencia de Resend](https://resend.com/docs/dashboard/emails/idempotency-keys)

- **Harold** designa la persona de guardia, su suplente, el canal autorizado, la frecuencia esperada y quién debe responder ante un aviso o ante silencio del monitor. Contrata y programa la evaluación de seguridad independiente y su repetición antes de Google Play.
- **La ingeniera** configura el programador fuera de BOLT y su alarma de falta de ejecuciones. Guarda receptor y archivo de estado en el gestor privado, uno por entorno y perfil. El receptor conserva las claves de idempotencia entre reinicios. Ante una caída contrasta salud del alojamiento, acceso a las sedes y último despliegue, y deja constancia privada de la recepción y recuperación con hora, entorno y responsable. Ante un aviso de autenticación revisa los registros de acceso autorizados y el estado del factor. Consulta el procedimiento de recuperación de personal R4 si alguien pierde el acceso.
- **Muse e ingeniería** planifican la migración de pedidos, reservas y auditoría a PostgreSQL y validan conciliación y restauración en copias aisladas. Este ensayo de disponibilidad cubre el reinicio del servicio de prueba. La recuperación desde una copia de los datos operativos requiere un ejercicio específico.
- Para retirar el botón, desactiva `BOLT_DEMO_R6_DRILL` en la **demo** y redespliega conservando el volumen y R5. Si se retira el código, vuelve al despliegue compatible de R5. Un monitor que integre el perfil privado requiere una versión que lea su estado v2; conserva ese archivo y su cola hasta obtener el acuse de todos los avisos.


### Ensayar el silencio del monitor con Muse y la ingeniera

Abre [Silencio del monitor](https://bolt-demo-demo.up.railway.app/demo/avisos#silencio) con la clave de la demo. Pulsa **Probar silencio del monitor** una vez y conserva la referencia que aparece. Puedes cerrar Safari. Tras 12 minutos de silencio en el canal de ensayo, la web comprueba el plazo en su siguiente revisión, cada 30 segundos. Busca el asunto **[PRUEBA BOLT DEMO] Monitor sin señal** en el Gmail configurado y compara la referencia con la pantalla. El tiempo de entrega en Gmail depende del proveedor. Consultar el resultado es de solo lectura.

La señal real es la consulta autenticada que hace el proceso programado después de comprobar BOLT. La web guarda la hora de recepción en su volumen y evalúa los intervalos incluso sin navegadores conectados. El botón se habilita tras una primera señal reciente. El ensayo cuenta el tiempo desde su inicio en un canal separado. Las consultas reales del monitor siguen llegando durante esos 12 minutos. Un intervalo de 12 minutos sin señal real produce su propio aviso **[BOLT DEMO] Monitor sin señal**. Una señal recibida con retraso también deja constancia del intervalo.

La aceptación del correo se guarda con su referencia para deduplicar reintentos. Si el resultado del proveedor continúa siendo incierto tras la ventana de reintento, la pantalla solicita revisión. Conserva el volumen, contrasta el historial privado de Resend y comprueba la recepción en Gmail antes de intervenir. El montaje es exclusivo de un escritor.

La vigilancia se habilita en el servicio web de la demo mediante `BOLT_DEMO_SILENCE_TO`, con un único destinatario privado. Utiliza el remitente y la credencial de correo que ya tiene ese servicio. Comprueba la identidad del proyecto, del entorno, del servicio y del volumen de la demo. Para pausarla, retira esa variable y redespliega únicamente la web conservando el volumen. El monitor de la tienda, su programación y el ensayo anterior continúan funcionando.

La web y el monitor son procesos independientes alojados en la misma región. Si ambos están caídos, el correo tendrá que esperar a que vuelva la web y pueda evaluar el último dato persistido. Antes de abrir producción, prueba por separado un observador fuera de ese dominio de fallo.
