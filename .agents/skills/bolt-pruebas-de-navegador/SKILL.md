---
name: bolt-pruebas-de-navegador
description: Comprueba en navegador un recorrido de BOLT Cliente, Admin o Conductor. Úsala para checkout, selección de sede, estados del pedido y diferencias entre móvil y escritorio.
---

# Pruebas de navegador con pedidos aislados

Empieza por una acción que la persona pueda realizar y un resultado que pueda observar. Por ejemplo, tras un checkout en efectivo en Suba, abre con otro contexto de navegador el pedido de esa misma sede en Admin y compara el total y el estado. Usa únicamente los datos y proveedores del fixture.

1. Selecciona el caso existente más cercano. El checkout de las tres sedes está en `src/tests/threeStoreCashBrowser.mjs`. Las sesiones están en `src/tests/firstPartyScreens.browser.mjs`; la selección de ubicación se prueba en `deployment/tests/address-map/run.mjs`. Revisa cómo cada caso crea su instalación temporal.
2. Usa el entorno de navegador definido en `.github/workflows/production-container.yml`. Allí se preparan el build, Chromium y `playwright-core`. Con ese entorno listo, el comando de checkout es `node --import tsx src/tests/threeStoreCashBrowser.mjs`. Ejecuta el caso pertinente. Separa usuarios con contextos independientes y usa datos ficticios en formularios y capturas.
3. Comprueba la interfaz mediante roles, etiquetas y texto que una persona pueda reconocer. Espera el cambio esperado en pantalla. Si el caso afecta al móvil, comprueba que botones y mensajes siguen accesibles al ampliar texto y cambiar orientación.
4. Si falla, anota la última acción, la respuesta de estado y el elemento visible con datos ficticios. Repite el caso tras la corrección y señala qué navegador, tamaño o dispositivo verificaste. Una ejecución con WebKit emulado y una revisión física en el iPhone son dos evidencias distintas.

Guía propia basada en el flujo de pruebas de este repositorio.
