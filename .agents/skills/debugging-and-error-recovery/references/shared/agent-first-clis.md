# Resultados y códigos de salida

En un diagnóstico, conserva el comando, la revisión, el código de salida y el fragmento de error relevante después de sanearlo. Un resultado vacío, una prueba que falló y una herramienta que no llegó a ejecutarse requieren acciones distintas.

- Para buscar algo, limita la consulta a las rutas relacionadas. En `rg`, 0 significa que encontró coincidencias, 1 que no encontró y 2 que hubo un error. Si necesitas procesar resultados automáticamente, `rg --json` distingue tipos de eventos.
- Para comparar revisiones, `git status --porcelain=v1` y `git diff --numstat` ofrecen salidas estables. Una vista parcial del historial puede explicar que falte una revisión.
- Para una prueba de Node que ya declara casos con `node:test`, usa la invocación local del proyecto. Por ejemplo, `node --import tsx --test src/tests/backendOrderIntegrity.test.ts` ejercita esa suite desde la raíz. Un filtro que descarta todos los casos no constituye una prueba del arreglo.
- Si filtras la salida de una compilación o prueba, recoge también su código de salida original y el error estándar. Una tubería que solo conserva el código del último comando puede convertir una falla en aparente éxito.

Adaptado del criterio de Addy Osmani para herramientas de diagnóstico (MIT). [Referencia original](https://github.com/addyosmani/agent-skills/blob/57d90c8b288b6d87787e6451f24af6e095ef4488/skills/debugging-and-error-recovery/references/shared/agent-first-clis.md)
