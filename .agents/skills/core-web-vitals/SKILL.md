---
name: core-web-vitals
description: Mide la carga, la respuesta y la estabilidad visual de BOLT en móvil y localiza regresiones en React y Vite.
---

# Rendimiento percibido en BOLT

Define la tarea antes de optimizar. En seguimiento interesa cuánto tarda en verse el estado, cuánto demora el mapa tras tocar «Ver mapa» y qué ocurre con red lenta. La antigüedad de la ubicación del repartidor procede de la hora de la medición y merece un indicador propio.

| Métrica | Umbral «bueno» en el percentil 75 de visitas reales | Primera comprobación |
| --- | --- | --- |
| LCP, aparición del contenido de mayor tamaño | ≤ 2,5 s | Identifica el elemento medido. Revisa el tiempo hasta el primer byte, cuándo comienza su descarga y qué retrasa su renderizado. |
| INP, respuesta visual a interacciones | ≤ 200 ms | Repite una interacción lenta. Comprueba por separado espera, procesamiento del evento y presentación del siguiente cuadro. |
| CLS, desplazamientos inesperados del contenido | ≤ 0,1 | Encuentra qué cambia de tamaño. Reserva el espacio necesario para imágenes, avisos o mapas que se cargan más tarde. |

Mide una línea base antes del cambio. Usa el mismo pedido ficticio, dispositivo y perfil de conexión para comparar revisiones. Si el mapa bloquea el estado inicial, prueba cargar la librería bajo demanda. Si el selector va lento, identifica el trabajo que provoca antes de aplicar memorización. [Protocolo breve de medición](references/medicion.md)

Usa la demo con datos aislados para medir el recorrido privado. Conserva métricas y condiciones de la prueba. Evita subir enlaces de seguimiento, capturas de red, cabeceras o tokens a servicios de medición públicos.

Adaptación de las guías de Addy Osmani, bajo licencia MIT. [Guía de origen](https://github.com/addyosmani/web-quality-skills/blob/afa8da942115f2961fdbfa80807ea0b232ff6c00/skills/core-web-vitals/SKILL.md) · [Guía de medición de origen](https://github.com/addyosmani/web-quality-skills/blob/afa8da942115f2961fdbfa80807ea0b232ff6c00/skills/performance/references/MEASUREMENT.md)
