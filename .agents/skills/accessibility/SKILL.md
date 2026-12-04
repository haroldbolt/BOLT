---
name: accessibility
description: Diseña y revisa recorridos de BOLT con teclado, VoiceOver, texto ampliado y criterios WCAG 2.2 AA.
---

# Accesibilidad en BOLT

Identifica el recorrido que la persona necesita completar. En seguimiento debe poder saber dónde va su pedido, elegir un despacho si hay varios y entender qué hacer si perdió la conexión. Ofrece esa información en texto aunque el mapa esté cerrado o no cargue.

1. Recorre la pantalla con teclado. El orden de foco debe seguir el de lectura. Usa botones para acciones y enlaces para navegación. Al cerrar un diálogo, devuelve el foco al control que lo abrió.
2. Usa etiquetas que describan la acción. Un selector puede llamarse «Elegir despacho». Un botón que despliega un mapa debe exponer su estado con `aria-expanded`. Da nombre accesible a cada control que solo tenga icono.
3. Revisa que los estados se distingan por texto. «En camino» y «Ubicación sin actualizar» expresan cosas diferentes. Si cambia el estado, anúncialo una vez con una región de estado. Evita que el lector anuncie cada segundo del reloj o cada movimiento del marcador.
4. Comprueba el contraste del texto normal de al menos 4,5:1 y del texto grande de 3:1. Comprueba por separado el contraste de iconos informativos y el foco visible. Respeta el ajuste del sistema para reducir movimiento.
5. Anota el paso exacto, el resultado y el dispositivo o herramienta usados. Un examen automático puede localizar nombres ausentes. La lectura, el orden, los gestos y la salida del diálogo necesitan prueba manual. [Recorrido móvil de revisión](references/recorrido-movil.md)

Usa pedidos y cuentas ficticios de la demo. En evidencias describe el fallo con etiquetas de ejemplo. Omite direcciones reales, coordenadas, teléfonos, URL privadas y códigos de acceso.

Adaptación al español y a los recorridos de BOLT de la guía de Addy Osmani, bajo licencia MIT. [Guía de origen](https://github.com/addyosmani/web-quality-skills/blob/afa8da942115f2961fdbfa80807ea0b232ff6c00/skills/accessibility/SKILL.md) · [WCAG 2.2](https://www.w3.org/TR/WCAG22/)
