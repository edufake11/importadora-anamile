# Sistema de pedidos de Importadora Anamile

Documento de diagnóstico, plan y puesta en marcha de la Fase 1. La Fase 2 está en `docs/FASE-2.md` y la guía de cuentas en `docs/GUIA-CUENTAS-EMPLEADAS.md`.

## 1. Diagnóstico de la arquitectura actual

| Aspecto | Situación encontrada |
|---|---|
| Tipo de sitio | Web **100 % estática** (HTML, CSS y JavaScript) publicada en **GitHub Pages** con dominio propio (`CNAME` → www.importadoraanamile.com). |
| Framework | Ninguno. JavaScript puro, sin paso de compilación. |
| Catálogo | `productos.js`: 247 productos y 525 variantes con precio por menor, precio por mayor (desde `MIN_MAYOR` = 2 unidades en total), fotos y marca de agotado. Páginas por producto (`producto/`) y por categoría (`categoria/`). |
| Carrito | “Mi selección”, guardado solo en el navegador del cliente (`localStorage`, clave `anamile_sel`). |
| Pedido | Se arma un texto y se abre WhatsApp (`wa.me`) al 906 990 985. También cotización en imagen/PDF. **Nada se guarda** en ningún servidor. |
| Base de datos, login, panel | **No existen.** |
| Herramientas internas | `herramientas/editor-de-productos.html` (edita `productos.js` en la computadora) y optimizador de imágenes. |
| Otros | Service worker de caché (`sw.js`), Google Analytics, datos estructurados para Google. |

Conclusión: para pedidos, pagos, roles y notificaciones persistentes hace falta un **backend**. Se eligió **Supabase (plan gratuito)**: PostgreSQL con permisos por fila (RLS), autenticación, almacenamiento privado de archivos y tiempo real. La web sigue en GitHub Pages sin cambios de hosting.

## 2. Lo que se reutiliza

- Catálogo, precios, regla de precio por mayor, fotos y agotados de `productos.js` (el panel los copia a la base automáticamente; el editor de productos se sigue usando igual).
- “Mi selección” del cliente: el formulario de pedido la lee tal cual.
- Identidad visual: colores, tipografías (Nunito / Playfair Display), logo y estilos de `estilos.css`.
- Los cuatro números de WhatsApp ya publicados en la web.
- El flujo actual por WhatsApp queda como alternativa (y como respaldo si el sistema se desactiva).

## 3. Funcionalidades faltantes (y en qué fase)

| Fase | Funcionalidad | Estado |
|---|---|---|
| 1 | Pedido web sin cuenta, código ANA-000001, comprobante opcional | ✅ Implementado |
| 1 | Panel de Adriana: inicio con indicadores reales, pedidos, ficha, clientes, pagos, productos, empleadas, Centro de WhatsApp, configuración | ✅ Implementado |
| 1 | Pagos parciales/totales, confirmación, rechazo, anulación auditable, reembolsos | ✅ Implementado |
| 1 | Asignación a empleada + mensaje de WhatsApp generado | ✅ Implementado |
| 1 | Plantillas de WhatsApp editables, notificaciones internas con sonido opcional | ✅ Implementado |
| 1 | Exportar pedidos a CSV (Excel) | ✅ Implementado |
| 2 | Panel de empleadas para celular (`/equipo/`): usuario propio, sus pedidos, preparación, listo, llegada del cliente, solicitud de entrega, observaciones | ✅ Implementado (ver `docs/FASE-2.md`) |
| 2 | Solicitudes de videollamada y comunicación interna con avisos en tiempo real | ✅ Implementado (ver `docs/FASE-2.md`) |
| 2 | Consulta de estado por el cliente (código + celular) | Función del servidor lista (`consultar_pedido`); falta la página. |
| 3 | Inventario con reservas transaccionales, alertas de stock, movimientos | Pendiente (requiere que el negocio cargue el stock real) |
| 3 | Reportes (diarios/semanales/mensuales, más vendidos, por empleada) | Pendiente |
| 4 | WhatsApp Business Platform oficial, pasarela de pagos | Evaluación |

## 4. Archivos

**Nuevos**
- `supabase/migrations/20261208000100_fase1_pedidos.sql` — base de datos, funciones del servidor, permisos y datos iniciales.
- `sistema/config.js` — URL y clave pública de Supabase (vacías: mientras lo estén, la web funciona como antes).
- `sistema/comun.js`, `sistema/vendor/supabase-2.120.0.js` — utilidades y cliente oficial de Supabase (copiado al proyecto, sin depender de CDN).
- `pedido.html`, `sistema/pedido.js`, `sistema/pedido.css` — formulario de pedido.
- `privacidad.html` — política de privacidad (Ley N.º 29733).
- `admin/index.html`, `admin/admin.js`, `admin/admin.css` — panel de Adriana.
- `supabase/tests/` — pruebas de base de datos y de punta a punta.

**Modificados (mínimo)**
- `index.html` — botón “Hacer mi pedido en línea” en “Mi selección” (solo aparece cuando Supabase está configurado) y carga de `sistema/config.js`.
- `robots.txt` — no indexar `/admin/`, `/supabase/` y `pedido.html`.

No se modificó `productos.js`, ningún producto ni ninguna foto.

## 5. Base de datos

Tablas: `perfiles` (rol de cada usuario), `empleadas`, `clientes`, `catalogo_variantes` (copia del catálogo publicado), `pedidos`, `pedido_items`, `pagos`, `asignaciones`, `whatsapp_numeros`, `plantillas_whatsapp`, `metodos_pago`, `configuracion`, `notificaciones`, `auditoria`, `limites_solicitudes`. Archivos de comprobantes en el bucket privado `comprobantes`.

Decisiones clave:
- **Dinero en `numeric(12,2)`**, nunca decimales binarios.
- **El servidor calcula los precios** con el catálogo; lo que mande el navegador se ignora.
- **Saldo = total − pagos confirmados** (menos reembolsos confirmados). Un comprobante enviado por el cliente queda “por verificar” y no cuenta hasta que Adriana lo confirma.
- **Pagos inmutables**: no se pueden borrar ni cambiar su monto; se rechazan o anulan con motivo, usuario y fecha. Un número de operación no puede repetirse y un pago mayor que el saldo se bloquea (probable duplicado).
- **Pedidos duplicados**: clave única por envío (doble clic/reintento) y bloqueo del mismo celular con los mismos productos en 10 minutos.
- **Estados del pedido** con transiciones válidas (no se entrega con saldo salvo autorización explícita, que queda registrada).
- **Auditoría** de solo inserción para pedidos, pagos, asignaciones, precios, configuración, plantillas, números y empleadas.
- **Permisos en el servidor**: RLS en todas las tablas; el público solo puede llamar a `crear_pedido`, `opciones_pedido` y `consultar_pedido`; las acciones del panel verifican el rol dentro de cada función. Las empleadas solo pueden leer los pedidos asignados a ellas y no ven pagos, clientes ni finanzas.
- **Límite de solicitudes**: 5 pedidos por celular y 15 por conexión por hora (configurable).

## 6. Riesgos técnicos

1. **Catálogo duplicado**: los precios viven en `productos.js` y se copian a la base al abrir el panel. Si se publica un cambio de precios y nadie abre el panel, un pedido podría tomar el precio anterior. Mitigación: Adriana abre el panel a diario; botón “Sincronizar con la web” en Productos. En una fase posterior el catálogo puede administrarse desde la base.
2. **Plan gratuito de Supabase**: un proyecto sin actividad por 7 días se pausa. Con pedidos diarios no ocurre; si pasa, se reactiva desde el panel de Supabase. Las copias de seguridad automáticas diarias son del plan de pago: hacer una exportación semanal (ver §8).
3. **Subidas anónimas de comprobantes**: cualquiera puede subir un archivo de hasta 5 MB a la carpeta pública de subida (no puede leerlo ni listarlo). Riesgo bajo; se puede limpiar periódicamente lo que no tenga pedido.
4. **WhatsApp Web**: el panel no envía ni lee mensajes; abre WhatsApp con el texto listo. Abrir `wa.me` usa el WhatsApp del perfil de Chrome donde esté el panel: hay que verificar el número antes de enviar.
5. **Registro de alta de usuarios**: hay que desactivar el registro público en Supabase (paso 3 abajo). Aunque alguien se registrara, sin perfil no ve nada, pero es mejor cerrarlo.
6. **Ley N.º 29733**: la política de privacidad es un borrador; conviene revisarla con un asesor y completar la razón social/RUC del titular, y evaluar la inscripción del banco de datos de clientes ante la ANPD.

## 7. Puesta en marcha (lo que falta configurar)

El proyecto Supabase ya existe y `sistema/config.js` ya tiene su URL y su clave pública. Falta (en este orden):

1. **Migración** · Supabase → *SQL Editor* → *New query* → pegar todo `supabase/migrations/20261208000100_fase1_pedidos.sql` → *Run*. Debe terminar en "Success. No rows returned". Ejecutarla **una sola vez**.
2. **Verificación** · *New query* → pegar `supabase/verificar-seguridad.sql` → *Run*. Muestra un mensaje rojo que empieza con `RESULTADO: 23 OK, 0 FALLOS` (el rojo es intencional: así se deshacen los datos de prueba).
3. **Autenticación** · *Authentication → Sign In / Providers*: desactivar **"Allow new users to sign up"**; en *Email*, dejar activo el correo. En *Authentication → URL Configuration*: *Site URL* = `https://www.importadoraanamile.com`.
4. **Usuario de Adriana** · *Authentication → Users → Add user → Create new user*: su correo y una contraseña de al menos 10 caracteres, con *Auto Confirm User*. Luego en SQL Editor, `supabase/crear-usuario-adriana.sql` con su correo.
5. **Publicar** · unir el PR a `main`. En ese momento aparece "Hacer mi pedido en línea" en la web, así que hazlo **después** de los pasos 1 a 4.
6. **Primer ingreso** · https://www.importadoraanamile.com/admin/ :
   - **Empleadas**: registrar a las cuatro con su celular.
   - **Centro de WhatsApp**: asignar la responsable de cada número.
   - **Configuración**: escribir los datos de pago de Yape, Plin y transferencia (número y titular).

Integración de GitHub en Supabase: la migración se ejecuta a mano (paso 1). Mantener desactivado el despliegue automático de migraciones a producción para que no se intente aplicar dos veces.

## 8. Copias de seguridad y conservación de datos

- Semanal: Supabase → Database → Backups (si el plan lo ofrece) o `Table Editor → Export to CSV` de `pedidos`, `pedido_items`, `pagos`, `clientes`.
- Conservación sugerida: datos de pedidos y pagos el tiempo que exija la normativa tributaria; los comprobantes de pago pueden borrarse del almacenamiento a los 12 meses. DNI: solo se pide de forma opcional.

## 9. Pruebas

- `supabase/tests/01_fase1_flujo.sql` (base de datos): 15 escenarios — pedido correcto con precio por mayor calculado en el servidor, reenvíos y duplicados, validaciones, accesos sin permiso, adelanto y saldo, pago duplicado, inmutabilidad, asignación, visibilidad de cada empleada, entrega con cobro de saldo, resumen, comprobante sin confirmar, consulta segura, límite de solicitudes y persistencia.
- `supabase/tests/e2e/flujo-completo.js` (navegador Chromium): 17 pasos del flujo real, de la web al panel, contra PostgreSQL local con las mismas migraciones y permisos.

Cómo ejecutarlas en una máquina con PostgreSQL 16 y Node + Playwright:
```bash
createdb anamile_test
psql -d anamile_test -f supabase/tests/00_stub_supabase.sql -f supabase/migrations/20261208000100_fase1_pedidos.sql
psql -d anamile_test -v catalogo="$(node supabase/tests/catalogo-json.js)" -f supabase/tests/01_fase1_flujo.sql
node supabase/tests/e2e/flujo-completo.js
```
`00_stub_supabase.sql` imita lo mínimo de Supabase y **no debe ejecutarse en Supabase**.
