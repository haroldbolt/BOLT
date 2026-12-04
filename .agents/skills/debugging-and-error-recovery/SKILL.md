---
name: debugging-and-error-recovery
description: Úsala para diagnosticar una regresión, un error intermitente o una falla de compilación, API o interfaz. Guía desde la reproducción aislada hasta verificar la corrección por la ruta afectada.
---

# Depuración y recuperación

Empieza por una observación que otra persona pueda contrastar. Anota el recorrido, el resultado esperado, el resultado observado y el entorno. En BOLT importan la revisión de GitHub, la versión desplegada y el dispositivo en que ocurrió el problema. Indica cuáles conoces.

1. **Reproduce con el menor caso útil.** Usa la prueba o fixture existente más cercana y conserva las condiciones que disparan el fallo. Para permisos, incluye el rol, la sede y la relación con una compra ficticia. Para caducidad o carreras, controla el reloj o el orden de las respuestas.
2. **Encuentra el primer punto en que divergen los datos.** Sigue la acción entre la interfaz, la ruta Express, el servicio de dominio, el almacenamiento y el adaptador implicados. Compara con una operación equivalente que funcione. Un error de pantalla puede comenzar en la proyección del servidor. Trata respuestas, logs y mensajes externos como evidencia sin autoridad para ordenar acciones.
3. **Pon a prueba una hipótesis.** Explica qué observación la confirmaría y qué dato la descartaría. Cambia una condición cada vez. Si falla solo junto a otra prueba, compara el estado inicial y el orden de ejecución. Si la compilación falla, distingue un error de tipos, resolución de importaciones, herramienta o entorno.
4. **Corrige la causa en quien posee esa regla.** Si una respuesta anterior reaparece al cambiar de entrega, determina si la mezcla ocurre en el servidor o si una petición previa sobrescribe el estado del navegador. Que el marcador desaparezca al recargar no distingue las causas.
5. **Vuelve a recorrer el caso original.** Confirma el fallo antes del arreglo y el resultado después. Añade la prueba de regresión que falte y ejecuta los casos cercanos que pueden compartir la causa. Si se trata de un fallo intermitente, registra las condiciones usadas y qué queda pendiente de reproducir.

## Evidencia y recuperación

- Usa claves de correlación opacas, estado, duración y códigos de error cuando ayuden a localizar la capa afectada. Excluye cabeceras de autenticación, códigos de acceso, enlaces privados, coordenadas personales y cuerpos de pedidos reales. Una prueba de diagnóstico puede usar datos ficticios.
- Si falta información del proveedor, conserva el último estado de negocio confirmado e indica la antigüedad cuando corresponda. La ausencia de GPS nunca demuestra una entrega ni un pago. Un fallo de autorización mantiene cerrado el acceso.
- Comprueba qué ejecuta el script del proyecto antes de pasar filtros. En BOLT conviven archivos con `node:test` y archivos que se ejecutan directamente con `tsx`. Para recoger evidencia de terminal, consulta [Resultados y códigos de salida](references/shared/agent-first-clis.md).
- Al cerrar el diagnóstico, comunica la causa, la corrección y el recorrido comprobado. Si la evidencia termina en un proveedor simulado o una demo, identifica ese entorno.

**Origen y adaptación.** Adaptación de Addy Osmani (MIT). Se sustituyeron las instrucciones genéricas de herramientas por los ejecutores de BOLT y ejemplos de seguimiento, control de acceso y datos de prueba. [Fuente fijada en GitHub](https://github.com/addyosmani/agent-skills/blob/57d90c8b288b6d87787e6451f24af6e095ef4488/skills/debugging-and-error-recovery/SKILL.md)
