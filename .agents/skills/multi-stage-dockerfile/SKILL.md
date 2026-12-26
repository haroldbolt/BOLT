---
name: multi-stage-dockerfile
description: Revisa el Dockerfile de BOLT y sus imágenes de demo y producción cuando cambien las etapas, las dependencias del contenedor, la caché o el arranque.
---

# Dockerfile de BOLT

Empieza por `Dockerfile`, `.dockerignore`, `railway.json` y `deployment/check-container.sh`. Comprueba sus versiones en el commit bajo revisión antes de aplicar las recomendaciones generales.

- La etapa `installer` resuelve las dependencias desde `package.json` y `bun.lock`. La etapa `build` usa la versión de Node declarada en la imagen, ejecuta lint y compilación y suministra los artefactos del navegador en CI. Comprueba qué etapa consume cada artefacto antes de mover un `COPY`.
- El runtime necesita Tesseract con inglés y español. Producción ejecuta TypeScript con `tsx`, arranca como el usuario `node` y necesita escritura en sus dos volúmenes. Conserva los módulos, binarios y permisos que usan también los launchers.
- La etapa por defecto es `demo`. Railway arranca `deployment/start-demo.mjs` y comprueba `/__demo/health`. Producción selecciona `BOLT_IMAGE_STAGE=production`, ejecuta `deployment/start-pilot.ts` y comprueba `/api/v1/health`.
- Verifica las exclusiones de `.dockerignore`, en particular archivos de entorno, datos persistentes y fotos privadas. Usa los argumentos `VITE_*` únicamente para configuración pública que pueda incorporarse al navegador.
- Valida un cambio de empaquetado construyendo la imagen de demo con `docker build -t bolt-demo-review .` y ejecutando `bash deployment/check-container.sh` para producción. Este script usa volúmenes efímeros y comprueba el arranque y el reinicio. Registra qué destino construiste o ejercitaste.

La guía general procede de [github/awesome-copilot](https://github.com/github/awesome-copilot/blob/43a11657b19afaa96568f4736a14f80583b8f583/skills/multi-stage-dockerfile/SKILL.md), bajo licencia MIT.

## General Dockerfile guidance

Your goal is to help me create efficient multi-stage Dockerfiles that follow best practices, resulting in smaller, more secure container images.

## Multi-Stage Structure

- Use a builder stage for compilation, dependency installation, and other build-time operations
- Use a separate runtime stage that only includes what's needed to run the application
- Copy only the necessary artifacts from the builder stage to the runtime stage
- Use meaningful stage names with the `AS` keyword (e.g., `FROM node:18 AS builder`)
- Place stages in logical order: dependencies → build → test → runtime

## Base Images

- Start with official, minimal base images when possible
- Specify exact version tags to ensure reproducible builds (e.g., `python:3.11-slim` not just `python`)
- Consider distroless images for runtime stages where appropriate
- Use Alpine-based images for smaller footprints when compatible with your application
- Ensure the runtime image has the minimal necessary dependencies

## Layer Optimization

- Organize commands to maximize layer caching
- Place commands that change frequently (like code changes) after commands that change less frequently (like dependency installation)
- Use `.dockerignore` to prevent unnecessary files from being included in the build context
- Combine related RUN commands with `&&` to reduce layer count
- Consider using COPY --chown to set permissions in one step

## Security Practices

- Avoid running containers as root - use `USER` instruction to specify a non-root user
- Remove build tools and unnecessary packages from the final image
- Scan the final image for vulnerabilities
- Set restrictive file permissions
- Use multi-stage builds to avoid including build secrets in the final image

## Performance Considerations

- Use build arguments for configuration that might change between environments
- Leverage build cache efficiently by ordering layers from least to most frequently changing
- Consider parallelization in build steps when possible
- Set appropriate environment variables like NODE_ENV=production to optimize runtime behavior
- Use appropriate healthchecks for the application type with the HEALTHCHECK instruction
