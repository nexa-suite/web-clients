# Nexa Operations

Consola Angular para altas de organizaciones y soporte temporal. Cada operador usa un certificado de cliente individual. El proxy comprueba la CA y la identidad del certificado antes de presentar a la API la credencial de ese operador. El Company Owner concede o revoca el consentimiento en Platform. Otro operador aprueba la solicitud. El solicitante puede leer el resumen del pedido durante el plazo autorizado.

**Empresas y aprovisionamiento** muestra hasta 50 altas y tareas recientes devueltas por la API. Permite buscar por ID de empresa, espacio o alta y filtrar por estado de aprovisionamiento. **Comparación de planes** muestra el alcance previsto de Base, Estándar y Enterprise para consulta.

**Atención operativa** abre la lista filtrada de altas recientes que necesitan revisión
y las solicitudes vigentes que requieren aprobación de otro operador.
Si falla la consulta de aprovisionamiento, la consola muestra el aviso y la
fecha de la última consulta exitosa del operador, cuando exista. Los conteos y
registros vuelven a mostrarse con una nueva respuesta válida de la API. Los
accesos de soporte dependen de su propia consulta autenticada.

**Operación global** muestra las bases vinculadas por su estado de registro y
las incidencias técnicas abiertas ahora, abiertas durante los últimos 30 días
y resueltas en ese mismo periodo. Los valores provienen del registro central
y del historial de incidencias. El panel incluye fecha de consulta, periodo
y estado de carga independiente. La vinculación registrada mide preparación
administrativa. La disponibilidad se comprueba en el panel de servicio.

**Resumen de aprovisionamiento** muestra el total de tareas de la base central
y su distribución entre pendientes, en proceso, listas y por revisar. La API
clasifica cada tarea en un solo estado. Las tareas listas tienen la
vinculación de base confirmada. Las tareas fallidas o completadas sin esa
confirmación aparecen por revisar. El resumen muestra la hora de la consulta
y tiene su propio estado de carga y error.

**Estado del servicio** muestra disponibilidad de la API y de la base central,
además de respuestas HTTP y errores 5xx acumulados de la instancia consultada.
Los datos caducan de la vista si la actualización falla. Este panel usa la
misma identidad mTLS del operador y conserva un estado separado de las altas
y las solicitudes de soporte.

**Incidencias del servicio** registra aperturas y resoluciones para la API, la
base central y el aprovisionamiento. Se admite una incidencia abierta por
componente. La lista trae hasta 50 registros con las abiertas primero y conserva
la fecha y el operador de cada transición. Usa únicamente metadatos técnicos.

## Revalidación de soporte

Mientras el detalle de un pedido está visible, la consola vuelve a consultar
la autorización cada cinco segundos. Al vencer el plazo o perder visibilidad,
cierra el detalle. Si la consulta falla, oculta el pedido y la lista de soporte
hasta que el operador pulse **Actualizar**. Una respuesta 401 o 403 también
retira los datos del operador y las métricas. Después de actualizar la lista,
el operador debe volver a abrir el pedido.

Desde la raíz de web-clients, `npm run test:console` ejecuta las pruebas de
caducidad, pérdida de acceso, recuperación y métricas. También forman parte
de `npm test`.

## Ejecución

Desde la raíz de web-clients, ejecuta `npm run build:console` o `docker build -f apps/console/Dockerfile -t nexa-console:local .`. Monta un directorio privado de configuración en `/run/nexa-console` como solo lectura. Contiene el certificado y la clave HTTPS del servidor (`server.crt`, `server.key`), la CA dedicada a los certificados de operadores (`operator-ca.crt`) y tres archivos de configuración de Nginx.

| Archivo | Contenido de una línea por asignación |
| --- | --- |
| operators.map | `"<issuer RFC2253>\|<serial hexadecimal>" <UUID-del-operador>;` con el emisor y el serial tal como los presenta Nginx |
| tokens.map | `<UUID-del-operador> "<secreto-individual>";` cuyo SHA-256 está registrado para ese mismo UUID en `NEXA_INTERNAL_OPERATOR_ALLOWLIST` de la API |
| api-upstream.conf | `proxy_pass https://api.interna.example;` con el origen del servicio, certificado válido y CA de confianza. En una demo local aislada también se admite HTTP hacia la API de prueba. |

Usa UUID y secretos independientes por persona. Guarda las claves y mapas fuera del repositorio, accesibles solo al administrador del proxy. Configura el origen HTTPS exacto de la consola en los orígenes admitidos por la API para los comandos de soporte e incidencias. Inicia el contenedor con `docker run --rm -p 127.0.0.1:8443:8443 --mount type=bind,src="$NEXA_CONSOLE_CONFIG_DIR",dst=/run/nexa-console,readonly nexa-console:local`. Abre la consola con el certificado personal instalado en el navegador. Para revocar el acceso de un operador, retira su digest de la API y su asignación del proxy y recarga ambos servicios.

## Prueba local de consentimiento y revocación

### Recorrido automático en Docker Desktop

Inicia el [staging local](../../../api/ops/staging-and-capacity.md#staging-local-reproducible)
y conserva la variable `NEXA_FIXTURE_DIR` en esa terminal. Desde `web-clients`
con Python 3.10+, OpenSSL, Chromium de Playwright y la imagen Nginx del
Dockerfile disponible en Docker Desktop, ejecuta lo siguiente.

```sh
npm run build:console
python3 tooling/playwright/run-console-local.py "$NEXA_FIXTURE_DIR"
```

El comando usa los puertos de loopback 8000 y 8443. Genera certificados
temporales distintos para solicitante y revisor. Solo monta en el proxy la
configuración de servidor, la CA pública, los mapas de los operadores sintéticos
y el build de Console. Las claves de cliente y de la CA quedan fuera del
contenedor. Comprueba métricas, incidencias, reintentos, aprobación y retirada
del acceso. Al salir cierra Platform y Nginx y elimina los certificados.
El staging permanece disponible hasta detenerlo con su propio comando.

### Configuración manual

1. Desde la API, ejecuta `python3 scripts/disposable-http-fixture.py start --console --dispatch`. En web-clients, exporta `NEXA_WEB_DISPOSABLE_FIXTURE` con la ruta del archivo `fixture.properties` que imprime el comando.
2. Asigna los dos operadores creados en el archivo privado `operators.json` a
   dos certificados de prueba distintos. Monta la configuración del proxy
   descrita arriba y apunta su upstream a la API desechable. Exporta
   `NEXA_CONSOLE_TEST_CERT_DIR` con el directorio privado que contiene
   `requester.crt`, `requester.key`, `approver.crt` y `approver.key`.

   Si el contenedor de Docker Desktop usa una red IPv4, ejecuta
   `nslookup -type=A host.docker.internal` desde esa misma red. Usa la dirección
   obtenida y el puerto del fixture en `api-upstream.conf` con
   `proxy_pass http://<IPv4>:<puerto>;`. Con el nombre de Docker, Nginx puede
   seleccionar una dirección IPv6 sin ruta y devolver HTTP 502.
3. Arranca Platform en otra terminal con el proxy hacia la misma API.

   ```sh
   export NEXA_DISPOSABLE_WEB_API_ORIGIN="$(node -p "require('./tooling/playwright/disposable-fixture.cjs').disposableFixture().origin")"
   npm run ng -- serve platform --host 127.0.0.1 --port 8000 --proxy-config tooling/http/disposable-api-proxy.conf.cjs
   ```

4. Con la consola en `https://localhost:8443`, ejecuta `npm run test:e2e:console`. Chromium comprueba la recuperación del resumen de aprovisionamiento tras un error, la salud del servicio y las incidencias. También comprueba el consentimiento del Company Owner, la aprobación independiente y la retirada del resumen del pedido después de revocar el acceso.
