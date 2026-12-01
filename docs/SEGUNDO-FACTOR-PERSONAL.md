# Segundo factor para BOLT Admin

## Probar en la demo

Abre **BOLT Admin** en `/admin/nuevo/`. Entra con la clave de la reunión cuando se solicite y luego con las credenciales personales de **ensayo**. Elige la cuenta de Coordinación o un operador de Álamos, Kennedy o Suba. El servidor conserva el alcance de cada sede.

1. Ingresa el correo y la contraseña de prueba. Hasta completar el reto, el personal solo puede configurar o comprobar su segundo factor.
2. En el primer ingreso introduce la autorización privada entregada para esa cuenta. Caduca a las 24 horas de emitirla. Escanea el QR con una aplicación de autenticación o introduce la clave manual en esa aplicación si estás probando desde el mismo teléfono.
3. Escribe el código de seis dígitos y guarda los ocho códigos de respaldo que aparecen una sola vez. Confirma que los guardaste para continuar. Cierra sesión, entra de nuevo y utiliza el siguiente código de tu autenticador.
4. Con el operador, revisa los pedidos e inventario de su sede. Para revisar los permisos de otra sede, cierra sesión y entra con la cuenta correspondiente.
5. Con Coordinación, espera más de cinco minutos desde la última verificación y trata de guardar un precio de un producto ficticio. La operación pide un código nuevo y conserva la edición para que puedas revisar y pulsar «Guardar» otra vez.
6. En una cuenta de ensayo, prueba el acceso con un código de respaldo. Debes vincular de nuevo un autenticador y guardar los nuevos respaldos antes de entrar. El código de respaldo canjeado se consume en el servidor.

El QR se genera en el navegador. La semilla, los respaldos y las autorizaciones de vinculación son personales. Entrega la autorización al titular por un canal independiente después de acreditar su identidad.

### Ingreso por correo de Coordinación en la demo

El responsable de la demo puede habilitar este método para su cuenta de Coordinación. En Railway, configura `BOLT_DEMO_COORD_EMAIL_LOGIN=1` y `BOLT_DEMO_COORDINATION_EMAIL_TO` con el buzón previamente acreditado. La demo usa su remitente verificado `BOLT_CUSTOMER_MAIL_FROM` y su credencial de servidor `BOLT_RESEND_API_KEY`. Se requieren el volumen marcado de la demo, las cuentas R4 y las sesiones de primera parte.

El titular entra con su usuario y contraseña y escribe los seis dígitos recibidos en el mismo intento de ingreso. El código vence a los cinco minutos. Reenviarlo sustituye al anterior. Hay una espera mínima de treinta segundos entre envíos y límites de envíos e intentos. Si la cuenta ya vinculó un autenticador, en la primera transición BOLT pide ese factor antes de enviar el código por correo. En caso de pérdida del factor se utiliza el procedimiento de recuperación autorizado. Las operaciones que exigen verificación reciente también solicitan un código, a petición del titular.

Tras la primera verificación de correo, el fichero de personal adopta la versión 3.1.0 y vincula el método al buzón configurado. Antes de esa adopción se puede volver al arranque anterior con el almacén 3.0.0. Después, una reversión debe mantener un lector compatible con 3.1.0 y el buzón vinculado. Cambiar el destinatario en Railway no transfiere la titularidad. Conserva el volumen actual y sus movimientos. La configuración de producción y las cuentas de operadores usan sus procedimientos habituales.

## Activación por instalación

La rama admite despliegue progresivo. Para exigir MFA configura `BOLT_ADMIN_MFA_REQUIRED=1` y una clave exclusiva de 32 bytes aleatorios, en Base64, en `BOLT_ADMIN_MFA_KEY` en el gestor de secretos del servidor. Conserva la clave fuera de Git y separada de la copia recuperable del volumen. El lector reconoce las versiones anteriores del almacén de personal. La primera activación conserva usuarios y sedes en el formato 3 e invalida las sesiones del proceso anterior. Un almacén activado exige la misma clave después de reiniciar, aunque se quite la bandera.

Los retos de acceso caducan a los cinco minutos. El servidor limita los intentos por reto, cuenta y origen de red. El TOTP usa seis dígitos, periodos de 30 segundos y tolerancia de un periodo adyacente. Cada paso aceptado queda consumido. Para operaciones sensibles, el servidor exige una sesión con verificación dentro de los últimos cinco minutos.

Antes de activar en una sede operativa, Harold y la ingeniera deben acreditar a los titulares, identificar dos custodios de recuperación, ensayar su relevo y probar los dispositivos del personal. El segundo factor de Admin es independiente de Google y del registro de clientes.

## Enrolamiento y recuperación en instalaciones gestionadas

Con la instalación detenida, conserva las variables del volumen, la instalación, el control privado y el recibo de cierre que utiliza el servidor. Configura el correo del titular en `BOLT_ADMIN_MAINTENANCE_EMAIL`. Utiliza un directorio privado 0700 fuera del volumen y del runtime para las salidas. Cada archivo de salida debe ser nuevo. Los comandos usan los bloqueos de escritura del servidor.

- **Primera autorización.** Ejecuta `node --import tsx scripts/admin-mfa.ts issue /ruta/runtime /privado/autorizacion`. Entrega el contenido personalmente al titular acreditado.
- **Pérdida de todos los factores.** Configura `BOLT_ADMIN_MFA_CUSTODIANS` como objeto JSON que asocia identificadores distintos con las claves públicas Ed25519 PEM de los custodios. Sus claves privadas permanecen con ellos. Genera la solicitud mediante `node --import tsx scripts/admin-mfa.ts request-reset /ruta/runtime /privado/solicitud`.
- **Doble autorización.** Ambos custodios revisan la identidad, la instalación y el motivo. Cada uno firma los bytes exactos del archivo de solicitud, incluido el salto de línea final, usando Ed25519. Envía por la entrada estándar de `node --import tsx scripts/admin-mfa.ts approve-reset /ruta/runtime /privado/nueva-autorizacion` un objeto JSON con los identificadores y las dos firmas en Base64. El servidor verifica que sean dos claves distintas para esta solicitud, cuenta y versión. La aprobación revoca el factor y sus sesiones y emite una nueva autorización de vinculación. Reinicia el servicio y entrégala al titular acreditado.
- **Auditoría.** Los registros operativos identifican la operación, el resultado, el actor cuando esté identificado y las huellas de los custodios cuando corresponda. Preserva estos registros y el motivo/documentación de la acreditación fuera del expediente de credenciales.

## Reversión

Para detener una prueba conserva el volumen, el almacén de personal actualizado y su clave. En operación, suspende el acceso afectado o utiliza una revisión que entienda la versión 3 y exija el segundo factor. Los lectores anteriores rechazan esa versión. Restaurar un archivo antiguo podría reactivar respaldos o factores ya revocados. No se ha implementado rotación automática de la clave de cifrado. Requiere un procedimiento de recifrado y una prueba de restauración antes de cambiarla.

La demo privada conserva el personal de ensayo de R4 en un directorio independiente del personal anterior. Una vez inicializado, los reinicios deben reutilizar ese directorio. La clave y la autorización de una cuenta de ensayo nunca se incorporan al catálogo ni a los listados públicos.

## Cuentas de ensayo para revisión

Desde esta versión, ejecuta `node --import tsx scripts/admin-mfa-review.ts generate /directorio/privado` en un directorio vacío de modo 0700 y fuera de Git. Para la demo configura únicamente el contenido de `review-seed.json` en `BOLT_ADMIN_MFA_REVIEW_SEED`, el de `mfa-key.txt` en `BOLT_ADMIN_MFA_KEY` y la exigencia de MFA. Conserva por separado los archivos de contraseñas y autorizaciones personales. Utiliza la cuenta técnica `probe` para comprobar el despliegue sin consumir la autorización del revisor.

Para renovar una autorización caducada de una cuenta de ensayo que aún espera vinculación, detén la demo y ejecuta con su clave de instalación `node --import tsx scripts/admin-mfa-review.ts reissue /ruta/runtime coordinacion /directorio/privado/autorizacion-nueva.json`. Reemplaza `coordinacion` por el identificador del titular cuando corresponda. Conserva el volumen y reinicia la misma versión.
