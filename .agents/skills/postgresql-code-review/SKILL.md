---
name: postgresql-code-review
description: Revisa SQL, migraciones, políticas de acceso por fila y reutilización de conexiones de las cuentas de cliente PostgreSQL de BOLT.
---

# Revisión de PostgreSQL para cuentas de cliente

Sigue la consulta desde el método de cuentas que la ejecuta hasta el esquema de `src/customer/migration.ts`. Identifica qué rol la ejecuta y a qué cliente pertenecen las filas. El repositorio también utiliza almacenamiento operativo en archivos. Comprueba qué componente es dueño del dato antes de proponer una migración.

- **Permisos.** Para cada operación modificada revisa privilegios de tabla y política RLS (seguridad por fila). Comprueba los filtros de lectura y las condiciones de escritura. Verifica con dos clientes de prueba que reutilizar una conexión deja el contexto de la primera cuenta fuera de la segunda.
- **Integridad.** Revisa restricciones, claves, nulos y transacciones con datos previos. Comprueba que una interrupción a mitad de la migración revierte el cambio y que repetir una migración aplicada conserva los registros. Si el esquema instalado es desconocido, comprueba cómo lo comunica el proceso antes de escribir.
- **Consultas.** Para un problema de rendimiento, reproduce la consulta con datos sintéticos representativos y compara el plan con `EXPLAIN`. Elige índices por sus operadores, filtros y cardinalidad. Mide también su coste en las escrituras afectadas.
- **Verificación local.** Con las dependencias del repositorio instaladas, `node --import tsx src/tests/customerMigration.test.ts` comprueba migración, reanudación y RLS con la base temporal del fixture. Para cambios en el flujo completo usa `npm run test:customer`. Registra la operación, el rol de prueba y el resultado observado.

Adaptación de la revisión de esquemas, índices, privilegios y RLS a las migraciones y fixtures de BOLT. [Fuente y revisión](https://github.com/github/awesome-copilot/tree/43a11657b19afaa96568f4736a14f80583b8f583/skills/postgresql-code-review) · [Licencia MIT](../../licenses/github-awesome-copilot.txt)
