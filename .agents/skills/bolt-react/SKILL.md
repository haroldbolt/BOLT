---
name: bolt-react
description: Revisa componentes React 19 de BOLT para mantener el estado correcto, el rendimiento móvil y la separación entre sesiones y despachos.
---

# React 19 en BOLT

Parte del punto de entrada que usa la persona. Para el seguimiento del cliente, lee `src/components/customer/OrderTracking.tsx`, `src/components/customer/LiveDeliveryMap.tsx` y el tipo en `src/types/customerTracking.ts`. Comprueba qué componente consulta al servidor, cuál presenta los datos y dónde se invalida la vista anterior. Preserva los contratos de las vistas de Cliente, Admin y Conductor.

## Estado, efectos y datos privados

- Define qué identifica la vista antes de guardar un resultado asíncrono. En un pedido dividido pueden cambiar tanto el pedido como el despacho. Si llega tarde una respuesta anterior, descártala antes de mostrarla. Invalida la vista también al salir de la sesión.
- Conserva una sola fuente para cada valor. Deriva la etiqueta, el color y el estado accesible del mismo estado de negocio. Si la ubicación vence por tiempo, usa la referencia temporal proporcionada por el servidor y recalcula la vigencia al volver de segundo plano, incluso cuando falla la siguiente consulta.
- Reserva los efectos para trabajo externo, como una consulta, una suscripción o un temporizador. Limpia el temporizador o la suscripción al desmontar o cambiar de contexto. Usa cancelación donde el cliente HTTP la admita y comprueba la identidad de la solicitud antes de aceptar su resultado.
- Minimiza las propiedades que cruzan al navegador. Las decisiones de autorización corresponden al servidor. Mantén los secretos del proveedor fuera de la aplicación Vite y los datos privados de seguimiento fuera del almacenamiento persistente y de las cachés compartidas.

## Rendimiento y verificación

Mide una acción concreta antes de optimizar. Si la librería del mapa pesa sobre la carga inicial, difiere su importación hasta que se pida el mapa. Mantén visible el estado textual durante la carga y cuando falle. En listas que admitan selección o reordenación, usa identificadores estables para conservar el estado del elemento correcto.

Para revisar una modificación, prepara un pedido ficticio con dos despachos. Abre A, cambia a B mientras A aún está cargando y deja que la respuesta de A llegue al final. B debe conservar su estado y su marcador. Repite con una posición vencida, desconexión y cierre de sesión. Si corresponde, revisa también el camino de flota propia. Registra resultados sin datos de clientes ni enlaces privados.

Guía original de BOLT. Para profundizar en el rendimiento de componentes React, consulta el material de Vercel y aplica los consejos compatibles con el entorno Vite de este repositorio. [Referencia de Vercel](https://github.com/vercel-labs/agent-skills/blob/5a37a6329fbad3666c3207392a6a7c0110e92efb/skills/react-best-practices/SKILL.md) · [Efectos en React](https://react.dev/learn/synchronizing-with-effects)
