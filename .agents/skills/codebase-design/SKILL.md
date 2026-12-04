---
name: codebase-design
description: Úsala para diseñar o revisar una interfaz de módulo, ubicar reglas de dominio y separar adaptadores externos. Ayuda a simplificar cambios entre React, Express y servicios existentes de BOLT sin perder contratos.
---

# Diseño de módulos

Un módulo merece su lugar cuando ofrece una interfaz que permite a sus consumidores resolver una tarea sin tener que repetir sus reglas. La interfaz incluye tipos, permisos, orden de las operaciones, errores y garantías de persistencia o tiempo que el consumidor necesita conocer.

## Encontrar dónde vive una regla

1. Sigue un caso real desde su entrada hasta el efecto observable. Identifica quién posee la decisión y quién solo la presenta o la transporta. Anota los nombres que ya usa el código para compra, entrega, despacho, custodia y recaudo.
2. Busca las decisiones que deben cambiar juntas. Si varias pantallas reconstruyen el permiso o la disponibilidad de una operación a partir de estados técnicos, comprueba si el módulo dueño de la regla puede exponer un resultado común. La ejecución en servidor conserva su propia autorización.
3. Define la interfaz con un ejemplo de uso. Explica qué datos necesita el llamador, qué puede observar y qué sucede en caso de error o información incompleta. Si el consumidor debe conocer cada fase interna, sigue simplificando.
4. Haz la prueba mental de eliminar el módulo. Si sus reglas reaparecen en varios consumidores, concentra conocimiento útil. Si desaparece una capa de llamadas sin redistribuir ninguna regla, considera reutilizar la pieza que ya existe.
5. Comprueba la regla a través de su punto público. Para servicios externos, la implementación de producción y el proveedor simulado pueden compartir un contrato. Las diferencias de formato, autenticación o transporte pertenecen al adaptador que las conoce.

En BOLT, `DispatchProvider` ilustra esta separación. El consumidor solicita operaciones de transporte. El adaptador Cargo entiende el formato del proveedor y el simulado permite probar sin crear servicios externos. Una política de prioridad entre flota propia y proveedor externo pertenece al flujo que elige el transporte. [Contrato y simulador](../../../src/lib/dispatchProviders.ts) · [Adaptador Cargo](../../../src/lib/rappiCargoProvider.ts)

Consulta [Agrupar comportamiento y dependencias](DEEPENING.md) si una regla está dispersa en varios módulos. Usa [Comparar dos interfaces](DESIGN-IT-TWICE.md) cuando dos diseños plausibles cambien significativamente el costo o el riesgo.

**Origen y adaptación.** Adaptación de Matt Pocock (MIT). Conserva el diseño de módulos con una interfaz pequeña, la prueba desde el punto de uso y la evaluación de alternativas. Los ejemplos y las referencias corresponden al modelo y a los nombres de BOLT. [Fuente fijada en GitHub](https://github.com/mattpocock/skills/blob/58af1d77d729302e277e034758973e42561a63f8/skills/engineering/codebase-design/SKILL.md)
