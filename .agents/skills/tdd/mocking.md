# Simular dependencias

Mantén reales las piezas cuya interacción debe verificar la prueba. Para comprobar que Express aplica el permiso de compra, usa su autorización real con una sesión y datos de prueba. Si reemplazas esa autorización por una respuesta fija, dejas sin ejercer la regla.

- **Servicios externos.** Sustituye en el punto existente de integración al proveedor de transporte, pagos o correo. Un correo simulado puede confirmar cuántos avisos se habrían producido sin entregar mensajes. Un proveedor de transporte simulado puede aceptar, rechazar, exceder el plazo o devolver una respuesta incompleta.
- **Almacenamiento.** Si pruebas persistencia, transacciones o aislamiento, utiliza la base del fixture o un directorio temporal por caso. Un mapa en memoria puede servir en una prueba de cálculo y ocultar un problema de concurrencia en una prueba de persistencia.
- **Reloj y aleatoriedad.** Inyecta una hora o secuencia conocida cuando el resultado dependa del vencimiento o del orden. Restaura cualquier sustitución al terminar cada caso.
- **Interacciones.** Cuenta las solicitudes al proveedor si el número afecta al usuario, por ejemplo duplicar una reserva o un cobro. Para decisiones internas suele bastar el resultado que publica la interfaz.

Reutiliza el adaptador existente y prepara la respuesta de la operación concreta. Una solicitud inesperada en el fixture debe fallar localmente para que nunca llegue al proveedor real.

Adaptado de la guía de simulación de Matt Pocock (MIT). [Referencia original](https://github.com/mattpocock/skills/blob/58af1d77d729302e277e034758973e42561a63f8/skills/engineering/tdd/mocking.md)
