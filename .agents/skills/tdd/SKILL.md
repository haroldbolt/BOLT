---
name: tdd
description: Úsala para desarrollar una función mediante pruebas o corregir un fallo con una prueba de regresión. Elige un comportamiento observable y recorre el ciclo con el ejecutor de pruebas que ya usa BOLT.
---

# Desarrollo guiado por pruebas

Expresa el siguiente comportamiento en términos de quien usa la interfaz. Por ejemplo, «dos confirmaciones concurrentes del mismo carrito conservan el mismo intento» dice qué debe ocurrir aunque cambie la implementación. Si ya hay una prueba que demuestra el comportamiento, parte de ella.

1. Elige la entrada pública más pequeña que ejerza la regla completa. Para una decisión de dominio puede ser una función. Para un permiso por compra, usa la ruta HTTP con la sesión correspondiente. Para una interacción en el teléfono, el punto de entrada es la pantalla. Revisa el caso vecino y su comando en `package.json`.
2. Escribe un caso con datos sintéticos y un resultado esperado independiente. Ejecútalo y comprueba por qué falla. Un error de importación o un fixture inválido impide observar la regla que se quiere cambiar.
3. Implementa lo necesario para ese comportamiento. Ejecuta el mismo caso y los cercanos que usan la interfaz. Continúa con el siguiente escenario que aporte evidencia distinta.
4. Con la cobertura en verde, simplifica el código si el cambio lo requiere y vuelve a ejecutar esas pruebas. Conserva las aserciones que describen contratos vigentes.

Usa el vocabulario del producto, los fixtures aislados y el ejecutor del archivo. El proyecto contiene suites con `node:test` y `node:assert/strict`, además de scripts de prueba directos. Elige una prueba de integración cuando el fallo pueda aparecer al conectar dos componentes que por separado ya pasan.

Consulta [Diseñar un caso observable](tests.md) para elegir entradas y aserciones. Para servicios de correo, pagos o transporte, consulta [Simular dependencias](mocking.md).

**Origen y adaptación.** Adaptación de Matt Pocock (MIT). BOLT selecciona el punto de prueba según el contrato y los casos existentes. El ciclo es autónomo y aprovecha los ejecutores del repositorio. [Fuente fijada en GitHub](https://github.com/mattpocock/skills/blob/58af1d77d729302e277e034758973e42561a63f8/skills/engineering/tdd/SKILL.md)
