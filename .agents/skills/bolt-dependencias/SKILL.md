---
name: bolt-dependencias
description: Usa esta habilidad al preparar una copia de BOLT, instalar o actualizar una dependencia o herramienta solicitada, o reproducir un fallo de instalación o compilación con el mismo entorno que el contenedor.
---

# Dependencias y herramientas de BOLT

## Reproducir una instalación

1. Identifica la rama y el commit con `git status -sb` y `git rev-parse HEAD`. Lee el `Dockerfile`, `package.json` y `bun.lock` de esa revisión. En la base de producto, el contenedor instala con Bun 1.4.4 y compila y ejecuta con Node 22.22.0. Contrasta con `bun --version` y `node --version` si vas a trabajar fuera del contenedor.
2. Desde la raíz, en una copia de trabajo aislada, ejecuta `bun install --frozen-lockfile`. Así se reproducen las versiones guardadas en `bun.lock`. Si falla, conserva el error y contrasta la versión de Bun, la correspondencia con `package.json` y el acceso al registro antes de cambiar dependencias.
3. Ejecuta los scripts del proyecto con npm. `npm run lint` comprueba TypeScript, `npm run build` compila el cliente y el servidor y comprueba los archivos públicos, y `npm test` ejecuta la suite general. Consulta las suites específicas en `package.json`. Por ejemplo, `npm run test:pilot` cubre el respaldo Cargo y `npm run test:bolt-admin` cubre el panel. Usa datos temporales para los ensayos.

## Cuando se pide cambiar una dependencia

- Identifica el import, script o etapa de imagen que la necesita. Para incorporar una dependencia de ejecución usa `bun add <paquete>@<versión>`. Para una de desarrollo, usa `bun add --dev <paquete>@<versión>`. Sustituye ambos marcadores por el paquete y la versión acordados. Para actualizar una dependencia existente, conserva su sección y limita la operación al paquete solicitado. Revisa el origen y la compatibilidad con el Node del contenedor.
- Revisa juntos el cambio de `package.json` y el de `bun.lock`, incluidas las transitivas que arrastra. En una copia limpia del cambio comprueba que sigue funcionando la instalación congelada. Si solo se necesita una herramienta puntual para una prueba, sigue la colocación temporal que ya usa ese flujo. Por ejemplo, `.github/workflows/production-container.yml` instala Playwright en un prefijo temporal del runner.
- Prepara para el commit solo las rutas que forman parte de la actualización. Examina `git diff --cached --stat` y `git diff --cached --name-only`. Los módulos instalados, secretos, datos de instancia, cachés y resultados de compilación quedan fuera del PR. Consulta `.gitignore` y `.dockerignore` para comprobar qué recibe Git y qué entra al contexto de imagen.

## Contenedor y demo

El `Dockerfile` distingue instalación, compilación, ejecución, demo y producción. Para reproducir solo la compilación usa `docker build --target build -t bolt-build-local .`. Para un cambio de dependencia del sistema, ubica su uso en la etapa correspondiente y valida esa imagen. El flujo de PR a `main` usa `deployment/check-container.sh` y pruebas de arranque con recursos aislados.

Comprueba la revisión candidata en la demo privada antes de integrarla. `railway.json` define el arranque de demo con `deployment/start-demo.mjs`. La etapa `production` arranca por `deployment/start-pilot.ts`. Conserva en el PR la rama, el commit, las versiones utilizadas, los comandos ejecutados y el resultado. Distingue una imagen compilada del commit que Railway confirma como desplegado. La integración a `main` y la publicación en producción requieren autorización expresa de Harold.
