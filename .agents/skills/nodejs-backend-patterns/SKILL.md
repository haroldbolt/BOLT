---
name: nodejs-backend-patterns
description: Implementa o revisa rutas Express y servicios TypeScript de BOLT cuando cambien la validación, el manejo de errores o la comunicación entre frontend y backend.
---

# Rutas Node.js de BOLT

Localiza la ruta en `server.ts`, el servicio que decide el resultado y un consumidor de la respuesta. Anota el actor, los campos admitidos y qué debe ocurrir si el navegador repite la petición. Comprueba también el caso de una versión anterior del cliente cuando cambien los campos.

1. **Entrada.** Trata el JSON, los parámetros de ruta y la sesión como entradas distintas. Valida tipos, cantidades y valores admitidos antes de tocar el almacenamiento. Obtén actor y sede con los mecanismos de la ruta vecina. Para una lectura privada aplica los permisos antes de construir la respuesta.
2. **Ejecución.** Deja las reglas de negocio en el servicio existente. Ante una llamada a un proveedor, conserva el identificador estable de BOLT y distingue una respuesta negativa de una espera agotada. Si ya existe una operación en curso para la misma referencia, reutiliza el comportamiento de conciliación.
3. **Respuesta.** Conserva los códigos HTTP y de error que consume la interfaz. Proyecta los campos necesarios para ese actor. Para peticiones desde otro origen de BOLT, revisa la construcción de URL y cabeceras en `src/lib/backendRequest.ts`. Si cambia la frecuencia de consultas, verifica los límites de `src/lib/apiRateLimit.ts`.
4. **Comprobación.** Recorre la ruta HTTP con el fixture correspondiente. Según el cambio, cubre el camino válido, un dato mal formado, otra sede y un reintento. Para cambios en la comunicación de orígenes, ejecuta `node --import tsx --test src/tests/backendRequest.test.ts`. Para el contrato del backend consulta `docs/API-V1.md`.

Adaptación de los patrones de middleware, validación y manejo de errores de Seth Hobson al servidor Express y al cliente HTTP de BOLT. [Fuente y revisión](https://github.com/wshobson/agents/tree/e66c24f24d475dff3d34cc3042038b4003ced44e/plugins/javascript-typescript/skills/nodejs-backend-patterns) · [Licencia MIT](../../licenses/wshobson-agents.txt)
