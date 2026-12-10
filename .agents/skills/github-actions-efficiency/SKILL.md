---
name: github-actions-efficiency
description: Mide el tiempo de los workflows de BOLT y revisa cambios de caché, concurrencia o compilación que reduzcan la espera de los PR conservando las pruebas.
---

# Medir y verificar cambios de CI en BOLT

Lee los archivos de `.github/workflows/` en la rama de destino y el PR. En `main`, `production-container.yml` ejecuta «Contenedor BOLT» para los PR dirigidos a esa rama. Las ramas de demo pueden incluir otros workflows y disparadores. Identifica cuál se ejecutó para el cambio concreto.

## Medición

1. Selecciona ejecuciones recientes del mismo workflow y evento. En GitHub Actions o con `gh run list --workflow production-container.yml --event pull_request --limit 10`, identifica el SHA, el número de ejecución, el resultado y los reintentos.
2. Consulta los tiempos de trabajos y pasos. Con `gh run view <ID> --json jobs` basta usar los campos de hora de inicio y fin. Anota la duración desde el inicio hasta la finalización, los minutos de ejecutor sumados y, si hubo espera en cola, su duración por separado.
3. Busca el paso repetido o dominante. En BOLT se construyen imágenes y se copian `node_modules` y `dist` de la etapa `build` para las pruebas de navegador. Comprueba primero si Docker ya reutilizó sus capas. Compara ejecuciones con caché fría y caliente bajo condiciones equivalentes. Si solo tienes el YAML, identifica la hipótesis y deja el ahorro pendiente de medición.

## Cambio y validación

- Elige una mejora respaldada por los tiempos obtenidos. Una clave de caché de dependencias debe cubrir el lockfile, las versiones de las herramientas y la plataforma. Mantén datos de prueba, volúmenes, resultados de pruebas y credenciales fuera de esa caché.
- Verifica el alcance de cualquier cancelación o filtro de rutas en el PR de prueba. Un cambio de código compartido, dependencias, Dockerfile o pruebas debe seguir activando los controles que lo cubren.
- Contrasta con el YAML los pasos de revisión de secretos, monitor aislado, arranque y reinicio, pruebas de `test:r1` a `test:r6`, piloto y navegador. Conserva el chequeo de secretos sobre los SHA base y cabeza, los proveedores simulados, los permisos de lectura y el aislamiento de los datos. Comprueba las capturas ficticias que consume la revisión.
- Vuelve a medir en un PR con el mismo destino. Comprueba que las pruebas previstas se ejecutaron y pasaron en el SHA evaluado. Informa el enlace a las ejecuciones anterior y posterior, tiempo transcurrido y minutos de ejecutor, y distingue lo medido de cualquier proyección.

Adaptado para BOLT de [github/awesome-copilot](https://github.com/github/awesome-copilot/blob/43a11657b19afaa96568f4736a14f80583b8f583/skills/github-actions-efficiency/SKILL.md), bajo licencia MIT.
