# Diseñar un caso observable

Nombra la condición y lo que puede observar el consumidor. Escoge valores esperados a partir de una regla acordada o un ejemplo calculado de forma independiente. Si el cálculo esperado copia la función que se prueba, ambos pueden contener el mismo error.

| Comportamiento | Preparación y observación |
| --- | --- |
| Un cliente solo puede consultar su compra | Crea dos compras de personas ficticias en la misma sede. Confirma primero que cada cliente puede ver la suya. Consulta la otra compra desde la misma ruta y comprueba la denegación y la ausencia de datos del pedido. |
| Reintentar la misma compra conserva el intento | Inicia dos confirmaciones equivalentes en paralelo. Compara el identificador de intento que observa el cliente. Comprueba que una compra posterior e independiente obtiene otro. |
| Una suma respeta importes y unidades | Usa dos unidades de 5.000 COP y una de 3.000 COP. El subtotal esperado es 13.000 COP antes de otros conceptos. Mantén separados subtotal, envío y saldo que debe recaudar el despacho. |

Al cubrir permisos o privacidad, una respuesta vacía porque falta el recurso tampoco prueba que se comprobó el acceso. El caso permitido y la compra existente dan significado al caso denegado. Para verificar tiempos de espera, usa un reloj controlado o una respuesta pendiente que el test pueda resolver.

El repositorio incluye un ejemplo del caso concurrente en [pruebas del intento de compra](../../../src/tests/checkoutAttempt.test.ts). Se puede ejecutar desde la raíz con `node --import tsx --test src/tests/checkoutAttempt.test.ts`.

Adaptado de la guía de pruebas observables de Matt Pocock (MIT). [Referencia original](https://github.com/mattpocock/skills/blob/58af1d77d729302e277e034758973e42561a63f8/skills/engineering/tdd/tests.md)
