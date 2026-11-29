# R5 · Sesiones por panel y seguimiento privado

## Revisar en la demo

En el mismo navegador abre BOLT Admin en `/admin/nuevo/`, BOLT Cliente en `/cuenta` y BOLT Conductor en `/conductor`. La puerta privada de Railway tiene su propia clave. Al pasar de R4 a R5 vuelve a entrar en Admin con la contraseña de Coordinación y el código del autenticador previamente vinculado. Recarga Admin, cierra la sesión y comprueba que vuelve al formulario. Verifica por separado que la sesión de cliente siga abierta. Un operador debe ver solo su sede. Un conductor de ensayo debe recuperar únicamente su perfil y sus asignaciones. Las acciones sensibles de Admin conservan la verificación reciente de R4.

En Cliente, abre el historial de pedidos en un navegador donde hayas hecho una compra como invitado. En la ventana de transición BOLT intenta canjear el acceso guardado y confirma que el pedido figura en el historial antes de retirar la credencial anterior. Un navegador privado nuevo debe pedir acreditar el acceso. Puedes usar la recuperación asistida para una compra anterior o una entrega programada más allá del vencimiento de tu sesión. Las compras con titular ya vinculado se consultan desde su cuenta.

## Reglas de vigencia en esta prueba

| Sesión o permiso | Vigencia y efecto |
| --- | --- |
| Personal | Veinte minutos de inactividad y ocho horas desde el ingreso. Las actualizaciones automáticas del panel no prolongan la sesión. MFA reciente para cambios sensibles. |
| Conductor | Doce horas desde el ingreso. Al volver a autenticarse, el servidor recupera el despacho y la custodia existentes. |
| Cuenta de cliente | Siete días con las reglas de renovación y revocación de Better Auth. El registro sigue sujeto a la aprobación jurídica de la versión vigente. |
| Invitado | Un día de inactividad y siete días desde la emisión, con permisos por compra de hasta treinta días. Al cerrar el pedido, la consulta ordinaria termina como máximo a las 48 horas. La recuperación aprobada de un pedido cerrado concede lectura durante 48 horas desde la verificación. |

Los plazos se aplican en el servidor. Son los plazos propuestos para revisión por Harold y la ingeniera antes de activar en operación. La autorización de una cuenta para un pedido revoca los permisos del invitado sobre esa compra.

## Orígenes y transporte

En la demo los tres paneles comparten un origen HTTPS protegido. Las sesiones de personal, conductor e invitado usan cookies independientes por actor y entorno, `HttpOnly`, `Secure`, sin `Domain`. El proxy solo reenvía las cookies que corresponden a cada ruta. Una lectura de pedido desde el contexto de cliente usa sus propias credenciales aunque haya una sesión de personal en el mismo teléfono. Las escrituras internas usan origen exacto y `X-Bolt-CSRF: 1`. Better Auth mantiene sus propias cookies y la validación de los retornos oficiales OAuth.

Para servir paneles desde hosts separados, el alojamiento debe enviar las rutas relativas `/api/` al mismo backend, preservar el `Host` público y fijar HTTPS únicamente en saltos de proxy de confianza. Configura el host de Cliente en `BOLT_PUBLIC_ORIGIN` y el de las cuentas en `BOLT_CUSTOMER_ORIGIN`. Declara los hosts HTTPS exactos de operación en `BOLT_STAFF_ORIGIN` y `BOLT_DRIVER_ORIGIN`. Si se separan, el servidor filtra sus APIs por host. Sin estas dos variables el host principal sirve los tres paneles. La URL de retorno de Google debe seguir en el host de Cliente. Un paquete estático de otro dominio necesita ese proxy antes de utilizar R5; CORS por sí solo no lo sustituye. Para una distribución que requiera R5 explícitamente, compila con `VITE_BOLT_FIRST_PARTY_SESSIONS=1`. `GET /api/v1/session-policy` publica el modo sin datos de usuarios.

## Activación y recuperación por instalación

1. Comprueba la rama, el volumen, su copia recuperable, la configuración MFA y las URLs de retorno. Mantén un único escritor. En la demo, el launcher guarda un respaldo del estado v2 bajo el bloqueo del escritor antes de publicar v3.
2. Activa `BOLT_FIRST_PARTY_SESSIONS=1` en la instalación de prueba. Conserva el mismo `BOLT_SESSION_ENV` una vez habilitado. Autoriza el canje de credenciales de invitado antiguas fijando `BOLT_GUEST_LEGACY_EXCHANGE_UNTIL` a una fecha UTC absoluta. Sin fecha configurada el canje está cerrado. Al llegar al límite, el cliente puede solicitar recuperación asistida. Las claves o autorizaciones nunca deben formar parte de un enlace de revisión.
3. En la demo con el personal de revisión R4, añade una clave privada aleatoria de 32 bytes en Base64 en `BOLT_DEMO_R5_DRIVER_KEY` antes del arranque. La instalación reemplaza una sola vez las contraseñas de los dos conductores ficticios de Suba que aún coincidan con las antiguas credenciales del simulador. La verificación de identidad y la custodia continúan asociadas al mismo conductor. Entrega a los revisores solo la contraseña individual de ensayo.
4. Arranca con el mismo volumen. El servidor mantiene los pedidos y registra los permisos en el almacenamiento de fulfillment v3. Los tokens de personal y de conductores de la generación anterior requieren un nuevo ingreso. La pertenencia al pedido, la sede, el conductor y la verificación reciente siguen comprobándose en backend.
5. Verifica la política activa, registro cerrado, hashes legales, acceso individual de cada actor, recarga y cierre de sesión; revisa dos compras de un invitado, otro navegador, canje y recuperación. Registra por separado las pruebas en Safari en pestaña, Safari en pantalla de inicio y Android físico.
6. Ante una incidencia con el canje, retira el plazo de canje y reinicia con el mismo volumen y R5 activo. Para volver de versión usa una revisión que lea y escriba v3 y reconozca las revocaciones ya guardadas. Un lector v2 o desactivar la protección sobre v3 causa rechazo de arranque. El respaldo antes de la transición sirve para diagnóstico y recuperación controlada. Sustituir la base actual por ese respaldo perdería los movimientos posteriores.

En esta etapa no se ha habilitado ningún dominio nuevo de producción ni se han aprobado documentos legales.
