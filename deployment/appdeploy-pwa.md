# BOLT Cliente, Admin y Conductor en AppDeploy

Los tres paquetes usan una sola API HTTPS con el almacenamiento operativo persistente para Álamos, Kennedy y Suba. El proceso Express, inventario, pedidos y el trabajador de despachos se mantienen en ese servidor.

## Preparar las interfaces

Ejecuta en la raíz del repositorio con Node 22.22 y las dependencias instaladas.

```sh
VITE_BOLT_API_ORIGIN=https://<origen-operativo-de-bolt> \
  node deployment/appdeploy-package.mjs <directorio-nuevo>
```

Sustituye el origen por la URL HTTPS operativa real, sin rutas ni parámetros. La compilación no se publica ni envía pedidos. El origen es público y se incorpora al código del navegador. Las credenciales se configuran en el backend.

Ejecuta `node deployment/appdeploy-package.test.mjs` para comprobar los tres paquetes, los manifiestos, los iconos y las rutas estáticas usando un origen reservado sin solicitudes de red.

Cada carpeta resultante contiene una PWA con un manifiesto y punto de entrada propios. Cliente abre en el catálogo y contiene las rutas de cuenta, checkout, recuperación y documentos legales. Admin abre en el panel protegido y conserva `/admin/nuevo/`. Conductor abre con el acceso de conductor y conserva `/conductor`. Usa los enlaces que genera Cliente para abrir una confirmación o el seguimiento en el alojamiento estático. Comprueba una recarga desde esos enlaces en el dominio publicado.

El catálogo, categorías y marcas siguen usando los datos de BOLT. La compilación incluye el directorio de marcas y sus URL públicas. Las fotos cargadas en el catálogo se sirven desde la API HTTPS. AppDeploy recibe los iconos de instalación y el logotipo de BOLT como recursos.

## Cargar en AppDeploy

1. Consulta las instrucciones vigentes de AppDeploy para `frontend-only`, plantilla `html-static`. Comprueba que el plan permita los tres despliegues.
2. Por cada aplicación declara los cuatro recursos binarios indicados en su archivo `*.resources.json`. Los archivos están debajo de `<rol>/public/resources/`. Obtén un ID de carga por aplicación y valida el estado.
3. Usa el archivo `*.deploy.json` correspondiente como origen de los parámetros de despliegue, con los datos de la cuenta conectada, la versión actual del conector y el ID de la carga validada. Los archivos del template se modifican con diffs exactos y los nuevos módulos se envían como fuentes de texto legibles en `files`. La compilación final de cada aplicación minifica esos módulos y el punto de entrada, sin publicar mapas de fuentes. El payload incluye tres verificaciones de interfaz por aplicación, que evitan crear pedidos. En actualizaciones usa el ID de la aplicación existente.
4. Configura en `BOLT_PWA_ORIGINS` los orígenes HTTPS exactos de Cliente, Admin y Conductor. El alojamiento estático con una API de otro origen admite el flujo de invitado de Cliente. Para publicar con sesiones por cookies y cuentas de Cliente, usa la [configuración de Railway](../docs/OPERACION-PWA.md#tres-apps-en-railway).
5. Una vez publicado, comprueba los tres manifiestos, los iconos, el catálogo, el acceso protegido a Admin y Conductor y las rutas de seguimiento. Los escenarios de QA incluidos hacen consultas y navegación.

Los servicios se pueden preparar mientras se verifica Rappi Cargo. El checkout conserva la protección del servidor hasta que el recaudo real esté habilitado.
