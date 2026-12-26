---
name: bolt-demo-railway
description: Comprueba qué commit de GitHub está activo en la demo privada de BOLT en Railway. Úsala al verificar la demo o al publicar una revisión autorizada de su rama y documentar las pruebas pendientes.
---

# Verificación de la demo privada de BOLT

## Identificar el código y el servicio

1. Consulta en GitHub el repositorio `haroldbolt/BOLT`, el estado del PR, sus ramas de origen y destino y el SHA completo de la revisión que pide Harold. Para un PR entre ramas de demo, comprueba si la revisión solicitada corresponde a la cabeza del PR o al commit resultante de integrarlo en su destino.
2. Localiza en Railway el proyecto `BOLT demo reunión`, entorno `demo`, servicio `bolt-demo` y dominio `bolt-demo-demo.up.railway.app`. Usa los identificadores de esos recursos en cada consulta y contrasta la fuente de GitHub, rama, SHA y último despliegue con `get_service_config` y `list_deployments`. Si no tienes acceso, informa qué verificaste en GitHub y qué dato de Railway falta.
3. Lee `railway.json`, `docs/DEMO-ALOJADA.md` y `docs/MONITOREO.md` en la revisión elegida. La demo usa una réplica, un volumen persistente y el gateway privado. Las pruebas que crean pedidos, reservas o alertas se ejecutan con datos aislados.

## Publicar cuando el encargo incluya desplegar la demo

1. Confirma que la revisión probada existe en la rama de demo indicada y que sigue siendo la solicitada. Registra el ID y el SHA del despliegue activo para poder identificarlo durante la comprobación.
2. Consulta `get_staged_changes` en el entorno `demo`. Si ya hay cambios pendientes de otro trabajo, consérvalos y coordina su aplicación por separado.
3. Para fijar el commit en el servicio existente, prepara `connect_service_source` con los identificadores de proyecto, entorno y servicio, el repositorio, la rama explícita, `commitSha` completo y `staged: true`. Vuelve a leer los cambios preparados de todo el entorno. Aplica con `accept_deploy` únicamente cuando el conjunto corresponda al cambio autorizado. Una fuente fijada a un SHA requiere una nueva selección para publicar un commit posterior.
4. Sigue el nuevo ID en `list_deployments` hasta su estado final. Comprueba que el servicio activo muestra `SUCCESS` y que los metadatos del despliegue coinciden con la rama y el SHA elegidos. La publicación en producción y la fusión a `main` requieren autorización explícita de Harold.

## Comprobar la disponibilidad y el recorrido

Ejecuta el monitor desde la raíz del repositorio. Puede comprobar el gateway sin credenciales de reunión.

```sh
BOLT_MONITOR_PROFILE=private-demo \
BOLT_MONITOR_ORIGIN=https://bolt-demo-demo.up.railway.app \
node deployment/check-availability.mjs
```

El resultado esperado es `/__demo/health` con HTTP 200 y `ready: true`, y la consulta anónima a `/api/v1/stores` con HTTP 401. Para acreditar una vista privada, comprueba un dato visible de la simulación en una sesión de demo autorizada. La pantalla de acceso también puede responder HTTP 200.

En el informe registra el PR y SHA guardados en GitHub, el ID y SHA activos en Railway y el resultado del monitor. Para la prueba personal, registra quién la confirmó, el dispositivo y el resultado comunicado. Si un recorrido todavía no se probó en el dispositivo acordado, márcalo como pendiente. Mantén códigos, claves, cookies y contenido de correos fuera de la evidencia.
