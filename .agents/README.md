# Skills de BOLT

Abre en Codex la copia de BOLT que contiene esta carpeta. Cada directorio de `.agents/skills/` contiene una guía que Codex puede seleccionar por su descripción. Para elegirla directamente, escribe su nombre con `$`. Por ejemplo, «Usa `$bolt-dependencias` para revisar qué cambiaría al actualizar Playwright» o «Usa `$bolt-reglas-de-pedido` para comprobar qué pasa con el inventario si se cancela una entrega dividida».

Las guías se instalan al obtener esta revisión de Git. Las pruebas descritas utilizan las herramientas habituales del proyecto. El permiso para ejecutar una operación, desplegar o solicitar un despacho depende de la tarea que haya autorizado Harold.

## Elegir una guía

| Cuando necesites… | Skill |
| --- | --- |
| Seguir una compra por sede, reserva, despacho y recaudo | [bolt-reglas-de-pedido](skills/bolt-reglas-de-pedido/SKILL.md) |
| Revisar referencias, reintentos y estados de Rappi Cargo | [bolt-integracion-cargo](skills/bolt-integracion-cargo/SKILL.md) |
| Recibir cambios de estado de Rappi Cargo y conciliarlos con el despacho correcto | [bolt-webhooks-rappi](skills/bolt-webhooks-rappi/SKILL.md) |
| Diseñar y probar un receptor Express frente a avisos repetidos, desordenados o interrumpidos | [webhook-handler-patterns](skills/webhook-handler-patterns/SKILL.md) |
| Comprobar quién puede acceder a un pedido o a su ubicación | [bolt-seguridad-de-acceso](skills/bolt-seguridad-de-acceso/SKILL.md) |
| Diseñar los límites entre módulos y reducir dependencias entre ellos | [codebase-design](skills/codebase-design/SKILL.md) |
| Definir una API, sus errores y la compatibilidad con clientes existentes | [api-and-interface-design](skills/api-and-interface-design/SKILL.md) |
| Implementar una ruta Express con los servicios TypeScript existentes | [nodejs-backend-patterns](skills/nodejs-backend-patterns/SKILL.md) |
| Revisar migraciones y permisos por fila de las cuentas de cliente | [postgresql-code-review](skills/postgresql-code-review/SKILL.md) |
| Simplificar código conservando su comportamiento | [code-simplification](skills/code-simplification/SKILL.md) |
| Diseñar una pantalla con los patrones visuales y estados de BOLT | [frontend-design](skills/frontend-design/SKILL.md) |
| Implementar componentes, efectos y estados de carga en React | [bolt-react](skills/bolt-react/SKILL.md) |
| Verificar formularios, foco, teclado y lectura de estados | [accessibility](skills/accessibility/SKILL.md) |
| Medir carga, respuesta al toque y estabilidad visual en móvil | [core-web-vitals](skills/core-web-vitals/SKILL.md) |
| Aislar una regresión y comprobar la causa | [debugging-and-error-recovery](skills/debugging-and-error-recovery/SKILL.md) |
| Implementar un cambio desde una prueba de comportamiento | [tdd](skills/tdd/SKILL.md) |
| Probar un recorrido de Cliente, Admin o Conductor en navegador | [bolt-pruebas-de-navegador](skills/bolt-pruebas-de-navegador/SKILL.md) |
| Instalar una dependencia y comprobar el archivo de bloqueo de Bun | [bolt-dependencias](skills/bolt-dependencias/SKILL.md) |
| Revisar dependencias, caché y permisos de las etapas del contenedor | [multi-stage-dockerfile](skills/multi-stage-dockerfile/SKILL.md) |
| Medir y reducir la duración de GitHub Actions conservando sus comprobaciones | [github-actions-efficiency](skills/github-actions-efficiency/SKILL.md) |
| Contrastar el commit de GitHub, la versión en Railway y el recorrido probado | [bolt-demo-railway](skills/bolt-demo-railway/SKILL.md) |

## Procedencia y actualización

Las guías que empiezan por `bolt-` se escribieron para este repositorio. Las demás proceden de las revisiones siguientes. `code-simplification` conserva la versión original en inglés. Las otras selecciones están adaptadas para BOLT. Al actualizar una guía externa, revisa en el PR los cambios de contenido, sus referencias y su licencia.

| Guías instaladas | Revisión de origen | Licencia incluida |
| --- | --- | --- |
| api-and-interface-design, debugging-and-error-recovery, code-simplification | [Addy Osmani · agent-skills](https://github.com/addyosmani/agent-skills/tree/57d90c8b288b6d87787e6451f24af6e095ef4488/skills) | [MIT](licenses/addyosmani-agent-skills.txt) |
| accessibility, core-web-vitals | [Addy Osmani · web-quality-skills](https://github.com/addyosmani/web-quality-skills/tree/afa8da942115f2961fdbfa80807ea0b232ff6c00/skills) | [MIT](licenses/addyosmani-web-quality-skills.txt) |
| tdd, codebase-design | [Matt Pocock · engineering](https://github.com/mattpocock/skills/tree/58af1d77d729302e277e034758973e42561a63f8/skills/engineering) | [MIT](licenses/mattpocock-skills.txt) |
| multi-stage-dockerfile, github-actions-efficiency, postgresql-code-review | [GitHub · awesome-copilot](https://github.com/github/awesome-copilot/tree/43a11657b19afaa96568f4736a14f80583b8f583/skills) | [MIT](licenses/github-awesome-copilot.txt) |
| nodejs-backend-patterns | [Seth Hobson · Node.js backend patterns](https://github.com/wshobson/agents/tree/e66c24f24d475dff3d34cc3042038b4003ced44e/plugins/javascript-typescript/skills/nodejs-backend-patterns) | [MIT](licenses/wshobson-agents.txt) |
| frontend-design | [Anthropic · frontend-design](https://github.com/anthropics/skills/tree/6e83444ffacecd38b93d1be8381967de84a427f6/skills/frontend-design) | [Apache-2.0](skills/frontend-design/LICENSE.txt) |
| webhook-handler-patterns | [Hookdeck · webhook-skills](https://github.com/hookdeck/webhook-skills/tree/009fe040789128e4bba69bd5aeac5acc28807fa4/skills/webhook-handler-patterns) | [MIT](licenses/hookdeck-webhook-skills.txt) |

Para estudiar identificadores de evento, reenvíos y firmas al diseñar una integración, consulta también [Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/20230288158cf2161550b5943c10311bff6cd06d/spec/standard-webhooks.md). La autenticación que BOLT puede exigir a Rappi Cargo se determina con el contrato de Cargo y el encabezado acordado con su equipo.
