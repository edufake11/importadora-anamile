# Fase 2 · Panel de empleadas, videollamadas y comunicación interna

Objetivo: que las empleadas dejen de enviar catálogos PDF uno por uno y trabajen solo con lo que Adriana les asigna, desde su celular, mientras Adriana centraliza la gestión comercial.

## 1. Análisis de la Fase 1 y decisiones

| Encontrado en la Fase 1 | Decisión en la Fase 2 |
|---|---|
| Web estática en GitHub Pages + Supabase (RLS, funciones `security definer` que validan el rol). | Mismo modelo: todo cambio pasa por funciones del servidor; ninguna tabla nueva acepta escritura directa. |
| `empleadas.user_id` y el rol `empleada` ya existían; `mi_empleada_id()` ya restringía los pedidos. | Se reutilizan. Adriana enlaza la cuenta desde el panel (`vincular_cuenta_empleada`), sin SQL. |
| `asignaciones`, `notificaciones` (con Realtime), `auditoria`, `limitar()` y plantillas de WhatsApp. | Se reutilizan para avisos, historial, límite de solicitudes y el primer mensaje de la videollamada. |
| `resumen_panel()` devolvía `videollamadas: 0` y el menú decía «Fase 2». | Se reemplaza `resumen_panel()` (misma firma) con indicadores reales. |
| **Incompatibilidad:** la política de la Fase 1 dejaba a la empleada leer por la API la **fila completa** de sus pedidos (DNI y celular completos, notas internas de Adriana, montos), y una de las 23 pruebas («empleada ve solo su pedido asignado») dependía de esa lectura directa. | **Se eliminó la lectura directa** de `pedidos` y `pedido_items` para las empleadas (y de `videollamadas`). Solo acceden a lo autorizado mediante `empleada_mis_pedidos()` y `empleada_mis_videollamadas()`. La prueba de la Fase 1 se actualizó: si la Fase 2 está aplicada, comprueba que la lectura directa devuelve 0 filas y que la función devuelve su pedido; sin la Fase 2 sigue comprobando lo de antes. |
| **Error encontrado en la Fase 1:** la lista desplegable de la campana del panel de Adriana mostraba enlaces como texto. | Corregido. |

## 2. Funcionalidades implementadas

### Panel de empleadas · `https://www.importadoraanamile.com/equipo/`
- Ingreso con correo y contraseña propios; el panel de Adriana y el de empleadas se rechazan mutuamente según el rol.
- Diseño para celular, rosado Anamile, botones de 48–62 px, estados con color **y** texto, se puede «agregar a la pantalla principal».
- **Mis pedidos**: solo los asignados por Adriana, agrupados en «Nuevos: confirma que los recibiste», «Clientes esperando», «Por preparar», «Listos» y «Entregados recientes».
- **Ficha del pedido**: fotos (toque para ampliar), código y cantidad de cada producto; instrucciones de Adriana; datos para identificar al cliente (nombre, código, últimos 3 dígitos de DNI y celular, fecha de recojo); saldo pendiente **solo lectura**.
- Botones del flujo: **Recibí el encargo → Empecé a preparar → Ya está listo → El cliente llegó → Pedir confirmación de entrega** (con nota opcional). La entrega la confirma solo Adriana.
- **Observaciones internas** por pedido.
- **Videollamadas** asignadas: confirmar, abrir WhatsApp oficial (`wa.me`) con el saludo listo, «Empecé la videollamada», «Finalizar» con resultado, «Reportar inconveniente».
- **Mensajes** con Adriana: responder, reportar inconvenientes y **confirmar instrucciones**.
- **Avisos**: campana con no leídos, sonido, vibración y aviso del navegador.
- **Mi cuenta**: cambiar contraseña, activar avisos, cerrar sesión.

### Videollamadas
- Botón **«🎥 Solicitar videollamada»** en la portada del catálogo y en el menú flotante de WhatsApp (solo aparece si Supabase está configurado; no se tocaron productos, fotos, precios ni diseño).
- Página `videollamada.html`: nombre, WhatsApp, categoría (tomada del catálogo real), motivo, día y franja de preferencia, aceptación de privacidad.
- Servidor: validación, límite (3 por celular y 10 por conexión por hora), sin duplicados (doble envío o misma persona en 30 min), código `VID-000001`.
- Panel de Adriana → **Videollamadas**: filtros por estado, detalle, asignar o reasignar con instrucciones, cambiar estado, escribir al cliente por WhatsApp, historial.
- Estados: **Pendiente, Asignada, En atención, Finalizada, Cancelada** (cancelar exige motivo; se puede reabrir).
- Sin herramientas no oficiales ni llamadas automáticas: la empleada inicia la videollamada en WhatsApp.

### Comunicación interna
- Panel de Adriana → **Comunicación**: una conversación por empleada, contador de no leídos, mensajes o **instrucciones** (con «pedir confirmación»), opcionalmente ligadas a un pedido (`ANA-…`).
- Desde la ficha del pedido y de la videollamada: «📌 Enviar instrucción».
- Fecha y hora en cada mensaje, «leído», «esperando confirmación» y «confirmada».
- Los mensajes no se pueden editar ni borrar.

### Notificaciones
- **Supabase Realtime** (tablas `notificaciones` y `mensajes_internos`) y, como respaldo, consulta cada 20 s y al volver a la pestaña.
- Avisos a Adriana:
  - nuevo pedido (Fase 1);
  - empleada confirma una asignación;
  - pedido listo;
  - cliente llegó;
  - entrega solicitada;
  - videollamada solicitada, confirmada y finalizada;
  - mensaje, observación o inconveniente;
  - instrucción confirmada.
- Avisos a las empleadas: pedido asignado (Fase 1), cambios de estado (Fase 1), instrucciones, mensajes y videollamadas asignadas o canceladas.
- Inicio de Adriana: nuevos indicadores (clientes esperando, entregas por confirmar, encargos sin confirmar, videollamadas pendientes y en curso, mensajes sin leer) y el recuadro «Requieren tu confirmación ahora».
- La ficha del pedido muestra el **seguimiento** de la empleada paso a paso.

### Seguridad
- Registro público: sigue desactivado (es un ajuste de Supabase; la verificación lo recuerda).
- RLS en las 2 tablas nuevas (17 en total). Sin `insert`, `update` ni `delete` directos; todo por funciones que validan rol y asignación **en la base**.
- Una empleada **no puede**:
  - cambiar precios;
  - registrar, confirmar o anular pagos;
  - entregar, cancelar o eliminar pedidos;
  - ver ventas, clientes o pagos;
  - ver pedidos, mensajes o videollamadas de otra;
  - dar instrucciones;
  - editar mensajes.
- Datos mínimos: las empleadas **no pueden leer las tablas** `pedidos`, `pedido_items`, `videollamadas`, `pagos`, `clientes` ni `asignaciones` por la API. Solo usan funciones que devuelven lo autorizado: sin DNI ni celular completos (solo los 3 últimos dígitos), sin notas internas y sin pagos. La excepción es el WhatsApp del cliente de una videollamada que tienen asignada, porque lo necesitan para llamar.
- Desactivar a una empleada o quitarle el acceso la deja fuera de inmediato; su sesión abierta se cierra en la siguiente comprobación.
- Historial (`auditoria`, solo se agrega) de cada acción: confirmar, preparar, listo, llegada, entrega solicitada, mensajes, instrucciones confirmadas, videollamadas, enlace y retiro de cuentas.
- Sin claves secretas: el navegador solo usa la clave pública (ya existente).

## 3. Pruebas

| Prueba | Resultado (PostgreSQL 16 local con las migraciones reales) |
|---|---|
| `supabase/verificar-seguridad.sql` (las 23 de la Fase 1, prueba de visibilidad actualizada) | **23 OK** sin la Fase 2 y **23 OK** con la Fase 2 |
| `supabase/verificar-seguridad-fase2.sql` (nueva, para el SQL Editor de Supabase; incluye 3 pruebas de lectura directa bloqueada) | **31 OK, 0 fallos** |
| `supabase/tests/01_fase1_flujo.sql` sin y con la Fase 2 | **14/14 OK** en ambos casos |
| `supabase/tests/02_fase2_flujo.sql` (nueva) | **11/11 OK** |
| `supabase/tests/e2e/flujo-completo.js` (Fase 1 en navegador) | **17/17 OK** sin y con la Fase 2 |
| `supabase/tests/e2e/flujo-fase2.js` (nueva, navegador; celular 390×844 y escritorio; incluye intentos de lectura directa por la API) | **15/15 OK** |

Cómo ejecutarlas:
```bash
createdb anamile_test
psql -d anamile_test -f supabase/tests/00_stub_supabase.sql -f supabase/migrations/20261208000100_fase1_pedidos.sql -f supabase/migrations/20261209000100_fase2_empleadas_videollamadas.sql
psql -d anamile_test -f supabase/verificar-seguridad.sql ; psql -d anamile_test -f supabase/verificar-seguridad-fase2.sql
psql -d anamile_test -v catalogo="$(node supabase/tests/catalogo-json.js)" -f supabase/tests/02_fase2_flujo.sql
node supabase/tests/e2e/flujo-fase2.js      # con la base recién creada
```

**No se ejecutó nada en el Supabase real.** Desde este entorno de trabajo la red hacia `*.supabase.co` está bloqueada, y además aplicar la migración en el proyecto real es un cambio de producción que requiere tu autorización.

## 4. Puesta en marcha (pasos pendientes, en este orden)

1. **Migración** · Supabase → *SQL Editor* → *New query* → pega todo `supabase/migrations/20261209000100_fase2_empleadas_videollamadas.sql` → *Run*. Debe decir «Success». Ejecútala **una sola vez**: si la repites, se detiene sola con «ya fue aplicada» sin tocar nada. **No vuelvas a ejecutar la de la Fase 1.**
2. **Verificación** · *New query* → `supabase/verificar-seguridad-fase2.sql` → *Run* → debe decir `RESULTADO FASE 2: 31 OK, 0 FALLOS`. Luego `supabase/verificar-seguridad.sql` → `23 OK, 0 FALLOS`. El mensaje en rojo es intencional: así se deshacen los datos de prueba.
3. **Autenticación** · *Authentication → Sign In / Providers*: confirma que **«Allow new users to sign up» está apagado**.
4. **Realtime** (opcional, recomendado) · *Database → Publications → supabase_realtime*: verifica que estén `notificaciones`, `mensajes_internos` y `videollamadas` (la migración las agrega si la publicación existe). Sin Realtime los avisos llegan igual cada 20 s.
5. **Publicar** · unir el Pull Request a `main` (si por error se publica antes de migrar, el panel de Adriana sigue funcionando, pero el botón de videollamada dirá «no disponible» y `/equipo/` no dejará entrar). En ese momento aparecen el botón «Solicitar videollamada» y el panel `/equipo/`. Hazlo **después** de los pasos 1 a 3: si publicas antes de migrar, el botón llevará a una página que dirá «no disponible por ahora».
6. **Cuentas de las cuatro empleadas** · sigue `docs/GUIA-CUENTAS-EMPLEADAS.md`.
7. **Plantilla** (opcional) · Centro de WhatsApp → «Videollamada: primer mensaje de la empleada»: ajusta el saludo que usan las empleadas.

## 5. Limitaciones

- **Avisos con el panel cerrado:** las notificaciones push con el navegador cerrado requieren claves VAPID y una función del servidor con una clave secreta, así que no se implementaron. Los avisos llegan con el panel abierto, aunque esté en segundo plano. Recomendación: instalar el panel en la pantalla principal.
- **Contraseña olvidada:** no hay un flujo de «olvidé mi contraseña» en el panel. Se restablece desde Supabase (ver la guía).
- **WhatsApp:** el panel abre WhatsApp con el texto listo, pero el envío y la videollamada los hace la persona. La bandeja unificada o el envío automático requieren la API oficial de WhatsApp Business (Fase 4).
- **Horario del público:** la fecha y la franja son preferencias; la hora exacta se coordina por WhatsApp.

## 6. Archivos

**Nuevos**
- `supabase/migrations/20261209000100_fase2_empleadas_videollamadas.sql`: migración incremental.
- `supabase/verificar-seguridad-fase2.sql`: 31 comprobaciones para el SQL Editor.
- `supabase/crear-usuario-empleada.sql`: alternativa por SQL para dar acceso.
- `supabase/tests/02_fase2_flujo.sql`, `supabase/tests/e2e/flujo-fase2.js`: pruebas.
- `equipo/index.html`, `equipo/equipo.js`, `equipo/equipo.css`, `equipo/equipo.webmanifest`: panel de empleadas.
- `videollamada.html`, `sistema/videollamada.js`: solicitud pública.
- `docs/FASE-2.md`, `docs/GUIA-CUENTAS-EMPLEADAS.md`.

**Modificados**
- `admin/admin.js`, `admin/admin.css`, `admin/index.html`:
  - secciones Videollamadas y Comunicación;
  - seguimiento en la ficha;
  - acceso de empleadas;
  - indicadores;
  - enlaces de la campana (y la corrección de la lista).
- `index.html`: botón «Solicitar videollamada», en la portada y en el menú de WhatsApp. Solo aparece con Supabase configurado.
- `sw.js`: al tocar un aviso del navegador se abre el panel (nada más cambia en la caché).
- `robots.txt`: no indexar `/equipo/` ni `videollamada.html`.
- `supabase/verificar-seguridad.sql`: la prueba «empleada ve solo su pedido asignado» comprueba, con la Fase 2 aplicada, que no hay lectura directa y que se usa `empleada_mis_pedidos()`. Siguen siendo 23 pruebas.
- `supabase/tests/01_fase1_flujo.sql`: el mismo ajuste en la prueba 9.
- `supabase/tests/e2e/supabase-simulado.js`: admite el filtro `not.is.null`.
- `docs/SISTEMA-PEDIDOS.md`: estado de las fases.

No se modificó `productos.js` ni ningún producto, foto o precio.
