# Comparar dos interfaces

Usa esta técnica cuando una decisión relevante tenga dos ubicaciones plausibles. Describe primero el consumidor, el comportamiento al fallar, las dependencias que cambian y las garantías que ambos diseños deben conservar.

Por ejemplo, si varias pantallas necesitan el estado de una entrega, una opción consiste en que cada pantalla interprete los estados del proveedor. Otra concentra esa interpretación en el servidor y expone los estados útiles para cada audiencia. Dibuja una llamada para cada diseño y responde:

- ¿Qué debe saber quien llama y qué puede cambiar sin obligarlo a actualizarse?
- ¿Quién decide qué puede ver Cliente, Admin o Conductor?
- ¿Qué ocurre si falta la respuesta del proveedor o llega tarde?
- ¿Cuántos lugares habría que cambiar cuando el proveedor incorpore un estado?
- ¿Qué prueba observable verifica esa decisión?

Escoge la opción que mejor satisfaga el caso actual, considerando compatibilidad y costo de migración. La comparación puede expresarse en dos ejemplos breves dentro de la revisión.

Adaptado de Matt Pocock (MIT). [Referencia original](https://github.com/mattpocock/skills/blob/58af1d77d729302e277e034758973e42561a63f8/skills/engineering/codebase-design/DESIGN-IT-TWICE.md)
