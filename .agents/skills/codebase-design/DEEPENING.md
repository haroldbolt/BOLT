# Agrupar comportamiento y dependencias

Identifica qué detalle se repite, quién debería conocerlo y qué interfaz pública seguirán usando los consumidores después del cambio. La forma de probar esa interfaz depende de la naturaleza de sus dependencias.

| Dependencia | Estrategia |
| --- | --- |
| Cálculo en el proceso | Ejecuta el cálculo real con entradas conocidas y comprueba un resultado del dominio. |
| Almacenamiento local | Usa el fixture que ejerza las propiedades necesarias, como reinicio, transacción o concurrencia. |
| Otro servicio de BOLT | Estabiliza la interfaz donde realmente cambia el transporte y prueba el contrato desde ambos extremos si su compatibilidad puede romperse. |
| Proveedor de terceros | Traduce respuestas y errores en el adaptador. Simula ese proveedor en pruebas de dominio y prueba aparte que el adaptador entiende el contrato documentado. |

Antes de crear otra clase o interfaz, busca una variación real entre consumidores, almacenamiento, transporte o entornos de prueba. Tras reagrupar, compara las garantías con los casos existentes. Una prueba del resultado global puede sustituir aserciones de llamadas internas cuando siga cubriendo los fallos que esas pruebas detectaban.

Adaptado de Matt Pocock (MIT). [Referencia original](https://github.com/mattpocock/skills/blob/58af1d77d729302e277e034758973e42561a63f8/skills/engineering/codebase-design/DEEPENING.md)
