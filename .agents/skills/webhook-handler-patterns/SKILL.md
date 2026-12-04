---
name: webhook-handler-patterns
description: Úsala al recibir webhooks en Express. Ayuda a validar el aviso según el contrato, acusar recibo tras una escritura durable y aplicar cada efecto una sola vez incluso con reintentos, concurrencia o reinicios.
---

# Recibir webhooks en BOLT

Antes de modificar una ruta, identifica en la documentación del emisor cómo acredita el origen, qué identifica de forma estable cada evento, qué respuesta reconoce como recibida y cuándo reintenta. Distingue el identificador del recurso, el del evento y el de cada intento de entrega. Para Rappi Cargo, contrasta las capacidades documentadas y el flujo del proyecto en [Webhooks de Rappi en BOLT](../bolt-webhooks-rappi/SKILL.md).

## Recepción en Express

1. Limita el tamaño del cuerpo y acepta el formato documentado. Si la verificación del proveedor depende de los bytes originales, conserva esos bytes en esta ruta antes del middleware que interpreta JSON. Aplica el mecanismo de autenticación documentado y valida después los campos utilizados por BOLT. Rechaza una petición inválida antes de producir efectos.
2. Relaciona el evento con la integración, el entorno y el despacho que ya conoce el servidor. Comprueba que la referencia corresponde a la entrega vigente. Un aviso de transporte por sí solo no acredita un recaudo.
3. Distingue recepción y procesamiento. Si respondes antes de completar el trabajo, guarda primero el evento válido, su clave y el trabajo pendiente en una operación durable. Acusa recibo con el código y cuerpo que el emisor espera. Cuando el guardado falla, usa la respuesta de fallo prevista en el contrato. Una respuesta de éxito con trabajo solo en memoria pierde eventos si el proceso se reinicia.

## Duplicados y orden

- Usa el identificador que el contrato garantiza que se conserva al reenviar el evento, dentro del ámbito de la cuenta y el entorno del emisor. Si el contrato carece de esa identidad, diseña una transición idempotente sobre una referencia y un estado verificables, o consulta el estado autorizado del recurso. Un mismo despacho puede recibir varios eventos válidos.
- Reclama la clave de forma atómica en el almacenamiento existente. Una consulta seguida de un alta independiente deja una carrera entre procesos. Guarda la transición local y su marca de procesamiento en la misma transacción cuando compartan almacenamiento. Tras un reinicio, reanuda el trabajo pendiente. Para efectos externos, usa una intención de envío durable y una referencia que la contraparte pueda deduplicar o conciliar.
- Trata un duplicado ya aceptado con la respuesta de éxito prevista por el proveedor. Si llegan dos eventos distintos en orden inverso, compara la versión o secuencia garantizada bajo la misma actualización que cambia el estado. Si no hay un orden fiable, aplica las transiciones válidas de BOLT y concilia la referencia al quedar una contradicción. La hora de recepción solo indica cuándo llegó a BOLT.

## Comprobar el comportamiento

Con fixtures ficticios y el proveedor simulado, comprueba una entrega válida, una petición que falla la validación y una referencia de otro entorno. Envía simultáneamente dos copias del mismo evento y comprueba el efecto observable. Simula un reinicio después de guardar el aviso y antes de procesarlo, un reenvío tras completar el trabajo y dos eventos en orden inverso. Verifica que el evento aceptado acaba procesado, que los efectos ocurren una sola vez y que el último estado confirmado se conserva. Registra resultado, duración y referencia opaca cuando ayuden al diagnóstico.

**Origen y adaptación.** Guía de Hookdeck adaptada para Express y la persistencia, los permisos y los fixtures de BOLT. [Fuente fijada en GitHub](https://github.com/hookdeck/webhook-skills/blob/009fe040789128e4bba69bd5aeac5acc28807fa4/skills/webhook-handler-patterns/SKILL.md) · [Licencia MIT](../../licenses/hookdeck-webhook-skills.txt)
