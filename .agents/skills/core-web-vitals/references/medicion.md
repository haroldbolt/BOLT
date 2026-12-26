# Medir una consulta de seguimiento

1. Identifica la revisión desplegada en la demo y documenta el navegador, dispositivo, perfil de red y condiciones de caché. Usa una compilación de producción y datos ficticios equivalentes en las dos revisiones.
2. Entra con caché fría y el mapa cerrado. Registra el LCP y su elemento, el CLS y el tiempo hasta que el estado del pedido sea legible. Comprueba si el paquete del mapa se descargó antes de abrirlo. Repite el recorrido varias veces y compara medianas de laboratorio bajo las mismas condiciones.
3. Abre el mapa y cambia de despacho con red lenta. Mide por separado la respuesta inicial del control y la espera hasta que aparece información útil. Localiza desplazamientos de controles o bloqueos del hilo principal. La descarga pendiente y la antigüedad del GPS tienen causas diferentes.
4. En un iPhone real prueba Safari, el regreso desde segundo plano y la pérdida de red. Comprueba que el estado sigue siendo comprensible y que una posición vencida deja de mostrarse como actual. Identifica expresamente cualquier paso pendiente en ese dispositivo.
5. Para informar cumplimiento de Core Web Vitals usa el percentil 75 de datos de campo con una muestra suficiente, desglosada por móvil o escritorio. Un informe de carga sin interacciones no produce INP. TBT es una pista de diagnóstico de laboratorio. CrUX agrega visitas de Chrome elegibles y una demo privada puede carecer de datos. [Definición de las métricas](https://web.dev/articles/vitals)

Un resumen de laboratorio puede decir «Safari en iPhone, caché fría, pedido ficticio, mediana de cinco cargas», seguido de los tiempos obtenidos. Incluye únicamente medidas que hayas observado.
