# Ensayo de recuperación de Coordinación

El titular, Muse y la ingeniera pueden probar dos formas de recuperar el acceso a BOLT Admin desde la [ficha de la demo](https://bolt-demo-demo.up.railway.app/demo/recuperacion-coordinacion). Cada ejecución utiliza una cuenta ficticia en un almacén temporal. La cuenta habitual de Coordinación y sus sesiones quedan disponibles durante la reunión. Para entrar en la ficha basta con la clave de la reunión.

## Preparar la reunión

- El titular puede abrir la ficha en Safari desde su iPhone y compartir pantalla. La prueba simula la pérdida del dispositivo. Puede probarse también desde otro teléfono o un computador.
- La ingeniera contrasta los resultados con el [procedimiento de segundo factor](SEGUNDO-FACTOR-PERSONAL.md#enrolamiento-y-recuperación-en-instalaciones-gestionadas). En una recuperación real, dos personas designadas deben controlar claves privadas distintas.
- Muse puede registrar los resultados y los pendientes. Los custodios designados y el canal de verificación de identidad constan en el [acta del 29 de noviembre de 2026](#acta-del-29-de-noviembre-de-2026). La participación en la reunión no otorga permisos.

## Probar ambos recorridos

1. En **Conservo un código de respaldo**, pulsa **Probar con código de respaldo**. La cuenta de ensayo presenta su contraseña y canjea un código de un solo uso. Verifica en la ficha que la sesión anterior se revoca, que se requiere vincular un nuevo autenticador y que la cuenta vuelve a entrar con su rol después del reinicio del servicio de ensayo.
2. En **Perdí el iPhone y los códigos**, pulsa **Probar con dos custodios**. La cuenta de ensayo solicita recuperación asistida. Una firma deja intactos la sesión y el factor anterior. Al validar dos firmas independientes para esa solicitud, el servicio revoca el acceso anterior y exige vincular el autenticador de reemplazo. Aquí las claves y las firmas son de ensayo.
3. Anota cada referencia cuando la página indique **Ensayo completado**. Cada ejecución crea una cuenta temporal nueva. Si aparece un error, conserva cuál de los dos escenarios se estaba probando. Repite después de resolverlo y registra la referencia de la ejecución que terminó.

## Ensayar la decisión humana

Harold plantea la pérdida del teléfono a la ingeniera. Junto con Muse, recorren estas preguntas antes de aprobar el procedimiento para el personal.

- ¿Quién recibe el aviso y quién puede verificar al titular usando un canal de contacto conocido antes de la pérdida? ¿Cómo actuarían si el único canal disponible fuera el teléfono perdido?
- ¿Quiénes son los dos custodios autorizados, dónde custodia cada uno su propia clave y cómo revisarían que la solicitud corresponde a la instalación, la cuenta y el incidente correctos?
- ¿Qué harían si faltara uno de los custodios o no pudieran acreditar al titular? En ese caso la recuperación asistida sigue pendiente. Acuerden el canal de escalamiento con la empresa.
- ¿Quién entrega al titular la autorización privada de nueva vinculación y quién verifica después que pudo entrar con su autenticador de reemplazo?

Para el acta bastan la fecha, participantes, referencia y resultado de cada escenario, responsables designados y pendientes. Registra el método de acreditación acordado. Mantén contraseñas, códigos de respaldo, firmas, autorizaciones, semillas, claves privadas y copias de documentos personales fuera del acta.

Las referencias identifican estas ejecuciones de demostración. La aprobación de una recuperación operativa exige verificar la identidad del titular fuera de BOLT y que dos custodios autorizados firmen personalmente la solicitud cuando se hayan perdido todos los factores. La ficha de ensayo no emite autorizaciones para cuentas del personal.

## Acta del 29 de noviembre de 2026

Harold confirmó los resultados que revisó con Muse y la ingeniera en la demo actualizada tras la integración del [PR #56](https://github.com/haroldbolt/BOLT/pull/56). Ambos ensayos terminaron sin fallos reportados.

| Escenario de recuperación | Comprobaciones verificadas | Referencia del ensayo |
| --- | --- | --- |
| Pérdida del iPhone con un código de respaldo disponible | 6 de 6 | `D8E01BFD` |
| Pérdida del iPhone y de los códigos, con dos custodios de ensayo | 7 de 7 | `6A432159` |

### Decisión sobre la recuperación asistida de Coordinación

Los custodios designados son **Juan David Herrera** y **Marisol Jaramillo**. Para verificar la identidad del titular, los tres se comunican por correo electrónico a través de direcciones previamente verificadas.

La recuperación asistida requiere que cada custodio firme la misma solicitud con su propia clave. Si falta cualquiera de las dos firmas, la solicitud queda pendiente hasta reunir ambas, sin excepciones.

**Estado de producción.** La activación del procedimiento sigue pendiente.
