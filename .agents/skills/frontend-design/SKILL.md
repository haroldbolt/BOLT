---
name: frontend-design
description: Diseña pantallas móviles de BOLT con su identidad visual, acciones claras y estados comprensibles con o sin mapa.
license: Apache-2.0
---

# Diseño de interfaz en BOLT

Empieza por la decisión que necesita tomar la persona. El cliente pregunta «¿Cómo va mi pedido?». Un operador puede necesitar seleccionar una sede. Un conductor necesita ver la próxima acción de su despacho. Respeta el vocabulario y el ámbito de cada pantalla al proponer su composición.

## Componer una pantalla

1. Revisa una pantalla existente de la misma aplicación y conserva su tipografía, colores de marca, iconos y patrones de navegación. Usa el énfasis visual para destacar la información más importante para esa persona.
2. Ordena título, estado, detalle y acción según la tarea. En seguimiento, presenta primero el estado y la última actualización. Si el pedido tiene dos despachos, identifica el que se está mostrando antes de presentar su ubicación.
3. Usa verbos corrientes en las acciones, por ejemplo «Ver mapa», «Ocultar mapa» o «Reintentar». Conserva el texto de los estados junto a sus iconos. Anima una transición solo cuando ayude a entender el cambio y respeta la preferencia de movimiento reducido.
4. Prueba el diseño a 320 píxeles CSS de ancho, con texto ampliado y con un nombre largo de sede. Coloca los controles en orden de lectura y conserva espacio para el contenido que llega después. En escritorio, amplía el mapa manteniendo el resumen legible.

## Ejemplo de seguimiento

| Información disponible | Qué ve el cliente |
| --- | --- |
| El pedido va en camino y hay una posición vigente | «En camino», la hora de actualización y «Ver mapa». La estimación de llegada aparece solo si está disponible y vigente. |
| El repartidor sigue en camino y la última posición venció | «En camino» y «Ubicación sin actualizar». Se retiran el marcador del repartidor y la estimación vencida. |
| La conexión se pierde | «Sin conexión». El texto explica cómo volver a consultar el estado. |
| La entrega terminó | El estado final y, si se conoce, la hora de entrega. |

Diseña con pedidos sintéticos y posiciones de prueba. Si un prototipo muestra un esquema con puntos de referencia, identifícalo como tal. Dibuja trayectos y publica posiciones solo cuando los datos disponibles y sus permisos lo permitan.

## Procedencia y modificaciones

BOLT adaptó la guía de diseño de Anthropic. Esta versión en español sustituye las orientaciones genéricas de marca por criterios para Cliente, Admin y Conductor e incorpora estados de seguimiento, accesibilidad móvil y datos ficticios. [Guía original](https://github.com/anthropics/skills/blob/6e83444ffacecd38b93d1be8381967de84a427f6/skills/frontend-design/SKILL.md) · [Licencia Apache 2.0 completa](LICENSE.txt)
