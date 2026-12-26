---
name: api-and-interface-design
description: Úsala al diseñar o modificar rutas Express, contratos TypeScript o integraciones con proveedores. Cubre compatibilidad, autorización por recurso, validación y reintentos seguros.
---

# Diseño de API e interfaces

Antes de cambiar una interfaz, sigue una operación desde quien la solicita hasta quien responde. En BOLT un mismo despacho puede tener una vista para Cliente, otra para Admin y otra para Conductor. Identifica los consumidores existentes, su autorización y el comportamiento del que dependen, incluidos los datos anteriores al cambio.

## Definir el contrato

1. Describe una petición válida y su resultado observable. Especifica identificadores, unidades, moneda, zona horaria y significado de los campos opcionales que intervienen. Si la ruta pertenece a una compra dividida, establece cómo se selecciona la entrega.
2. Delimita qué puede consultar o cambiar el actor. Usa la autorización del servidor para la compra, la sede o la asignación correspondiente. Construye la respuesta con los campos permitidos para esa audiencia. Un identificador recibido del navegador solo identifica un recurso.
3. Lee las entradas HTTP y las respuestas del proveedor como datos sin verificar. Valida forma, rangos y coherencia en el punto de entrada. Los tipos de TypeScript ayudan al código compilado, pero el JSON recibido aún requiere validación. Conserva los tiempos de espera y límites de respuesta del adaptador.
4. Define el resultado cuando falta un dato, vence la información, se agota el tiempo de espera o el usuario pierde acceso. Usa los códigos y formatos de error de la ruta existente. Devuelve al cliente un mensaje que le permita actuar y registra en el servidor solo el contexto necesario para diagnosticar.
5. Comprueba el contrato contra los consumidores actuales. Para ampliarlo, favorece campos opcionales compatibles y casos explícitos. Una variante nueva de un enum también puede romper una pantalla con un selector exhaustivo. En listados que puedan crecer, define un límite y una forma estable de recorrerlos.

Un ejemplo de contrato TypeScript para una posición permite que el compilador distinga los estados. Es ilustrativo. Para aplicarlo a una ruta, abre primero el tipo que ya utiliza BOLT.

```ts
type Posicion =
  | { estado: 'vigente'; lat: number; lng: number; medidaEn: string }
  | { estado: 'vencida'; medidaEn: string }
  | { estado: 'sin_datos' }
```

## Operaciones con efectos

Antes de reintentar una creación, un cobro o una reserva, averigua qué ocurrió si el proveedor recibió la primera solicitud pero BOLT perdió la respuesta. Comprueba las garantías del proveedor en su contrato oficial. Si admite consulta por referencia, concilia la referencia inicial antes de solicitar de nuevo el servicio.

Para las operaciones que BOLT haga idempotentes, asocia una clave estable al actor y a la operación lógica. Reclámala de forma atómica en el almacenamiento existente. Define qué devuelve una segunda petición mientras la primera sigue en curso, conserva el resultado durante la ventana de reintento y rechaza una clave reutilizada con datos distintos. Dos teléfonos o dos procesos deben observar el mismo efecto. Un encabezado por sí solo no resuelve una carrera.

## Comprobar el cambio

Prueba por la interfaz que usaría el consumidor. Incluye, según el cambio, un dato de la versión anterior, un actor ajeno al recurso, una respuesta parcial y dos solicitudes simultáneas. Para un transporte externo, usa el proveedor simulado y datos aislados. Contrasta el JSON real de prueba con los campos que puede ver cada audiencia.

**Origen y adaptación.** Adaptación de Addy Osmani (MIT) para las rutas, los clientes y la custodia de BOLT. Los ejemplos de transporte y persistencia se sustituyeron por decisiones compatibles con el repositorio. [Fuente fijada en GitHub](https://github.com/addyosmani/agent-skills/blob/57d90c8b288b6d87787e6451f24af6e095ef4488/skills/api-and-interface-design/SKILL.md)
