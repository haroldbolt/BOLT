---
name: bolt-seguridad-de-acceso
description: Usa esta guía para diseñar o revisar autenticación, segundo factor, sesiones, permisos por sede y acceso privado a pedidos, fotos o seguimiento en BOLT. Aplícala también si un cambio comparte datos entre Cliente, Admin o Conductor.
---

# Seguridad de acceso de BOLT

La pregunta de revisión es «¿qué actor puede leer o cambiar qué recurso, desde qué panel y durante cuánto tiempo?». Contéstala para el mismo pedido en el navegador y en el servidor.

## Diseñar y revisar el cambio

1. Localiza la ruta de Express, su validación de sesión, la consulta que carga el recurso y el componente de React que consume la respuesta. Revisa cómo se vinculan la compra, el despacho y la sede. Anota qué campos salen del servidor y a qué actor corresponden. Parte de los contratos de [acceso a pedidos](../../../docs/SEGURIDAD-ACCESO-PEDIDOS.md) y [sesiones por panel](../../../docs/SESIONES-PRIMERA-PARTE.md).
2. Comprueba la titularidad en el servidor antes de devolver datos. Para Cliente usa su identidad verificada o el acceso privado de invitado de esa compra. Para el operador aplica su sede y para el conductor su asignación y custodia vigentes. Con dos sesiones abiertas en el mismo teléfono, cada ruta debe usar las credenciales de su propio panel. El selector de la interfaz y el número visible del pedido sirven para navegar.
3. Para una escritura autenticada por cookie, conserva la comprobación de origen y la protección CSRF que prescribe la ruta. Mantén separadas las cookies por actor y entorno, con los atributos del contrato de sesión. Comprueba la revocación al cerrar sesión. En acceso de personal, revisa el factor previo, la recuperación y la caducidad conforme al [procedimiento de segundo factor](../../../docs/SEGUNDO-FACTOR-PERSONAL.md). Conserva el alta administrativa y el registro de clientes cerrados según su configuración aprobada.
4. Construye la respuesta con una lista explícita de campos por actor. En respuestas privadas aplica `Cache-Control: private, no-store`. Revisa también lo que la PWA guarda en el dispositivo y borra el estado visible al cambiar de cuenta o despacho. Mantén fuera de las URL, analítica, registros y capturas compartidas las contraseñas, sesiones, códigos, enlaces privados y coordenadas de personas. Para auditar un rechazo basta con tipo de operación, resultado y una referencia interna autorizada.

## Comprobar con datos aislados

Prepara dos compras ficticias, dos despachos de una compra dividida y sesiones separadas. Usa directorios temporales, correo simulado y servicios locales. Ejecuta los casos que correspondan al cambio.

| Caso | Qué comprobar en la respuesta y en la pantalla |
| --- | --- |
| Cliente A o invitado autorizado abre su compra y selecciona después la de B | La compra propia carga. La consulta ajena devuelve la denegación genérica del contrato y la pantalla limpia el contenido anterior. |
| Cliente y personal tienen sesiones simultáneas en el mismo navegador | La ruta de cliente conserva sus permisos. Cerrar una sesión respeta el contrato de las demás. |
| Operador de Álamos y conductor asignado al primer despacho | El operador permanece limitado a Álamos. El segundo despacho y sus datos privados quedan fuera del alcance del conductor. |
| Sesión expirada, segundo factor pendiente o cierre durante una consulta | Se solicita autenticación según la ruta. Una respuesta tardía no vuelve a mostrar datos del actor anterior. |

En la raíz del checkout aislado, usa `npm run test:r2` para titularidad, `npm run test:r5` para sesiones y `npm run test:r4` cuando cambie MFA. Para cambios al alta de personal usa `npm run test:r1`. Registra el commit, los casos propios y ajenos, sus resultados y los pendientes de verificación humana. Los ensayos locales y las capturas con datos ficticios son evidencia de ese entorno.

## Referencias de diseño

Usa OWASP ASVS para seleccionar requisitos comprobables de autorización, sesión y protección de datos. La revisión de Express y React de OpenAI sirve como lectura complementaria fijada a una revisión concreta. La colección original está marcada como deprecada. [OWASP ASVS](https://asvs.owasp.org/) · [Guía de OpenAI](https://github.com/openai/skills/blob/49f948faa9258a0c61caceaf225e179651397431/skills/.curated/security-best-practices/SKILL.md)
