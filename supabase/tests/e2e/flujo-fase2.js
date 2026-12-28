/* Prueba de punta a punta de la Fase 2 en navegador (Chromium) contra PostgreSQL local
   con las migraciones reales de la Fase 1 y la Fase 2 (mismos permisos y RLS).
   Uso (desde la raíz del repositorio, con la base "anamile_test" recién creada y ambas migraciones aplicadas):
     node supabase/tests/e2e/flujo-fase2.js
   Deja capturas en /tmp/anamile-e2e-fase2/. */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { manejar, sqlAdmin } = require('./supabase-simulado');

const RAIZ = path.resolve(__dirname, '../../..'), OUT = process.env.ANAMILE_E2E_OUT || '/tmp/anamile-e2e-fase2', PORT = 8766, SITIO = 'http://localhost:' + PORT;
fs.mkdirSync(OUT, { recursive: true });
const ADMIN = { email: 'adriana@prueba.local', pass: 'clave-de-prueba-123', id: '00000000-0000-0000-0000-00000000000a' };
const EMP = { email: 'rosa@prueba.local', pass: 'clave-de-prueba-456', id: '00000000-0000-0000-0000-0000000000e1' };
const EMP2 = { email: 'lucia@prueba.local', pass: 'clave-de-prueba-789', id: '00000000-0000-0000-0000-0000000000e2' };
let ok = 0; const paso = t => { ok++; console.log('OK ' + String(ok).padStart(2) + ' ' + t); };
const falla = t => { throw new Error('FALLO: ' + t); };
const espera = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  sqlAdmin(`insert into auth.users(id,email) values ('${ADMIN.id}','${ADMIN.email}'),('${EMP.id}','${EMP.email}'),('${EMP2.id}','${EMP2.email}');
            insert into public.perfiles(id,nombre,rol) values ('${ADMIN.id}','Adriana','admin');
            insert into public.empleadas(nombre,telefono) values ('Rosa Quispe','900000001'),('Lucía Torres','900000002');`);
  const srv = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: RAIZ, stdio: 'ignore' });
  await espera(800);
  const browser = await chromium.launch();
  const estado = { log: [], rpc: [], usuarios: { [ADMIN.email]: ADMIN, [EMP.email]: EMP, [EMP2.email]: EMP2 } };
  const errores = [], paginas = [];
  async function nuevaPagina(w, hgt, escala) {
    const ctx = await browser.newContext({ viewport: { width: w || 1360, height: hgt || 900 }, deviceScaleFactor: escala || 1, locale: 'es-PE', timezoneId: 'America/Lima', hasTouch: w < 500, isMobile: w < 500 });
    await ctx.route('https://prueba.supabase.co/**', r => manejar(r, estado));
    await ctx.route('**/sistema/config.js*', r => r.fulfill({ contentType: 'text/javascript', body: "window.ANAMILE_CONFIG={SUPABASE_URL:'https://prueba.supabase.co',SUPABASE_ANON_KEY:'clave-publica-de-prueba',VIDEOLLAMADAS_ACTIVAS:true};" }));  // en producción están ocultas (config.js); aquí se prueban activadas
    await ctx.route('https://fonts.googleapis.com/**', r => r.abort()); await ctx.route('https://www.googletagmanager.com/**', r => r.abort());
    const page = await ctx.newPage(); paginas.push(page);
    page.on('console', m => { if (m.type() === 'error' && !/realtime|websocket|ERR_NAME_NOT_RESOLVED|fonts|Failed to load resource|ViewTransition|No existe un usuario con ese correo/i.test(m.text())) errores.push(m.text()); });
    page.on('pageerror', e => { if (!/ViewTransition/.test(e.message)) errores.push(e.message); });  // transición CSS del sitio al navegar: no es un error de la app
    await page.addInitScript(() => { window.__abiertos = []; const o = window.open; window.open = (u, ...a) => { window.__abiertos.push(u); return u && String(u).startsWith('https://wa.me') ? null : o.call(window, u, ...a); }; });
    return page;
  }
  try {
    // 1. Adriana entra, se sincroniza el catálogo y da acceso a Rosa desde Empleadas
    const adm = await nuevaPagina(1360, 900);
    await adm.goto(SITIO + '/admin/');
    await adm.fill('#lEmail', ADMIN.email); await adm.fill('#lPass', ADMIN.pass); await adm.click('#lBtn');
    await adm.waitForSelector('.kpis');
    for (let i = 0; i < 40 && Number(sqlAdmin('select count(*) from catalogo_variantes where activo')) < 500; i++) await espera(250);
    if (await adm.isVisible('#menu a:has-text("Fase 2")')) falla('el menú aún dice Fase 2');
    await adm.goto(SITIO + '/admin/#empleadas'); await adm.waitForSelector('td >> text=Rosa Quispe');
    await adm.click('tr:has-text("Rosa Quispe") button:has-text("Dar acceso")');
    await adm.fill('dialog input[type=email]', 'noexiste@prueba.local'); await adm.click('dialog button:has-text("Dar acceso")');
    await adm.waitForSelector('.toast.bad:has-text("No existe un usuario")');
    await adm.fill('dialog input[type=email]', 'ROSA@prueba.local'); await adm.click('dialog button:has-text("Dar acceso")');
    await adm.waitForSelector('td:has-text("rosa@prueba.local")');
    await adm.click('tr:has-text("Lucía Torres") button:has-text("Dar acceso")');
    await adm.fill('dialog input[type=email]', EMP2.email); await adm.click('dialog button:has-text("Dar acceso")');
    await adm.waitForSelector('td:has-text("lucia@prueba.local")');
    await adm.screenshot({ path: OUT + '/1-admin-empleadas-acceso.png' });
    paso('Adriana da acceso al panel a Rosa y Lucía desde Empleadas (correo inexistente rechazado)');

    // 2. Cliente: el catálogo muestra «Solicitar videollamada» y envía la solicitud
    const cli = await nuevaPagina(390, 844);
    await cli.goto(SITIO + '/index.html');
    await cli.waitForSelector('#videoBtn', { state: 'visible' });
    await cli.click('#videoBtn'); await cli.waitForSelector('#vlForm:not([hidden])');
    await cli.click('#vSend'); await cli.waitForSelector('#vErr:not([hidden])');
    await cli.fill('#vNombre', 'Carmen Díaz'); await cli.fill('#vCel', '987 654 321');
    await cli.selectOption('#vCat', 'Joyeros'); await cli.fill('#vMotivo', 'Quiero ver los joyeros de dos pisos y sus colores');
    await cli.selectOption('#vFranja', 'tarde'); await cli.check('#vAcepto');
    await cli.screenshot({ path: OUT + '/2-cliente-videollamada.png', fullPage: true });
    await cli.click('#vSend'); await cli.waitForSelector('#vlOk:not([hidden])');
    const vcod = (await cli.textContent('#vOkCode')).trim();
    if (vcod !== 'VID-000001') falla('código de videollamada ' + vcod);
    paso('Cliente solicita una videollamada desde el catálogo (' + vcod + ')');

    // 3. Pedido web (anónimo) y asignación a Rosa desde la ficha
    sqlAdmin(`begin; set local role anon; select crear_pedido('{"idempotency_key":"cccccccc-0000-4000-8000-000000000001","nombre":"María López","dni":"12345678","celular":"912345678",
      "metodo_pago":"yape","modalidad_pago":"pago_al_recoger","items":[{"variante_id":"DA-10641-1","cantidad":3},{"variante_id":"DA-10680","cantidad":2}]}'::jsonb); commit;`);
    const pid = sqlAdmin("select id from pedidos where codigo='ANA-000001'");
    await adm.goto(SITIO + '/admin/#pedido/' + pid); await adm.waitForSelector('.f-head h1:has-text("ANA-000001")');
    await adm.click('button:has-text("Asignar a empleada")');
    await adm.selectOption('dialog select', { label: 'Rosa Quispe' }); await adm.fill('dialog textarea', 'Envolver para regalo');
    await adm.click('dialog button:has-text("Asignar")'); await adm.waitForSelector('dialog textarea.msg'); await adm.click('dialog button:has-text("Cerrar")');
    await adm.waitForSelector('h2:has-text("Seguimiento de Rosa Quispe")');
    paso('Adriana asigna el pedido ANA-000001 a Rosa; la ficha muestra el seguimiento');

    // 4. Adriana asigna la videollamada
    await adm.goto(SITIO + '/admin/#inicio'); await adm.waitForSelector('.kpi:has-text("Videollamadas pendientes") b');
    if ((await adm.textContent('.kpi:has-text("Videollamadas pendientes") b')).trim() !== '1') falla('KPI videollamadas');
    await adm.goto(SITIO + '/admin/#videollamadas'); await adm.waitForSelector('td.code:has-text("VID-000001")');
    await adm.click('td.code:has-text("VID-000001")'); await adm.waitForSelector('dialog h2:has-text("VID-000001")');
    await adm.click('dialog button:has-text("Asignar a empleada")');
    await adm.selectOption('dialog select', { label: 'Rosa Quispe' }); await adm.fill('dialog textarea', 'Muéstrale también los joyeros nuevos');
    await adm.click('dialog button:has-text("Asignar")');
    await adm.waitForSelector('.toast:has-text("Videollamada asignada")');
    if (sqlAdmin("select estado||'/'||empleada_id from videollamadas") !== 'asignada/' + sqlAdmin("select id from empleadas where nombre='Rosa Quispe'")) falla('videollamada no asignada');
    paso('Adriana ve la videollamada pendiente en el inicio y la asigna a Rosa con instrucciones');

    // 5. Rosa entra desde su celular y ve solo lo suyo
    const emp = await nuevaPagina(390, 844, 2);
    await emp.goto(SITIO + '/equipo/');
    await emp.fill('#lEmail', ADMIN.email); await emp.fill('#lPass', ADMIN.pass); await emp.click('#lBtn');
    await emp.waitForSelector('#lErr:not([hidden])');
    if (!/administración/.test(await emp.textContent('#lErr'))) falla('admin en panel de equipo');
    await emp.fill('#lEmail', EMP.email); await emp.fill('#lPass', EMP.pass); await emp.click('#lBtn');
    await emp.waitForSelector('.ped:has-text("ANA-000001")');
    if (!(await emp.isVisible('.ped.nuevo .tag.nuevo'))) falla('no marca el pedido como nuevo');
    if ((await emp.textContent('#who')).trim() !== 'Hola, Rosa') falla('saludo');
    if (!(await emp.isVisible('#bellN'))) falla('sin contador de avisos');
    await emp.screenshot({ path: OUT + '/3-empleada-pedidos.png' });
    const btnH = await emp.evaluate(() => Math.min(...[...document.querySelectorAll('.tabs a')].map(a => a.getBoundingClientRect().height)));
    if (btnH < 48) falla('pestañas pequeñas ' + btnH);
    paso('Rosa entra al panel del equipo en su celular, ve su pedido nuevo y el aviso (el admin no puede entrar aquí)');

    // 6. Ficha: productos, códigos, cantidades, cliente oculto, saldo de solo lectura
    await emp.click('.ped:has-text("ANA-000001")'); await emp.waitForSelector('h1 .code:has-text("ANA-000001")');
    const ficha = await emp.textContent('#view');
    for (const t of ['DA-10641-1', 'DA-10680', 'Envolver para regalo', 'María López', 'termina en 678', 'termina en 678', 'Falta cobrar', '151.50'])
      if (!ficha.includes(t)) falla('ficha sin "' + t + '"');
    if (/912345678|12345678/.test(ficha)) falla('la ficha muestra datos completos');
    if (!ficha.includes('termina en 678') || !ficha.includes('termina en 678')) falla('datos ocultos');
    if ((await emp.$$('.items img')).length !== 2) falla('fotos de productos');
    await emp.screenshot({ path: OUT + '/4-empleada-ficha.png', fullPage: true });
    paso('Rosa ve fotos, códigos y cantidades, el saldo (solo lectura) y DNI/celular ocultos salvo últimos dígitos');

    // 7. Flujo de la empleada: recibí → preparación → listo → cliente llegó → pedir entrega
    await emp.click('button:has-text("Recibí el encargo")'); await emp.waitForSelector('.toast:has-text("Encargo confirmado")');
    await emp.click('button:has-text("Empecé a preparar")'); await emp.waitForSelector('h1 .est:has-text("En preparación")');
    await emp.click('button:has-text("Ya está listo")'); await emp.click('dialog button:has-text("Sí, está listo")');
    await emp.waitForSelector('h1 .est:has-text("Listo para recoger")');
    await emp.click('button:has-text("El cliente llegó")'); await emp.waitForSelector('.toast:has-text("Aviso enviado")');
    await emp.click('button:has-text("Pedir confirmación de entrega")'); await emp.waitForSelector('dialog:has-text("Falta cobrar")');
    await emp.fill('dialog textarea', 'Pagará el saldo en efectivo'); await emp.click('dialog button:has-text("Pedir confirmación")');
    await emp.waitForSelector('.paso:has-text("Espera a que Adriana la confirme")');
    await emp.waitForSelector('.bub.observacion:has-text("Pagará el saldo en efectivo")');
    await emp.screenshot({ path: OUT + '/5-empleada-entrega-solicitada.png', fullPage: true });
    const avisos = sqlAdmin("select string_agg(tipo, ',' order by id) from notificaciones where destino='admin' and pedido_id=" + pid);
    for (const t of ['asignacion_confirmada', 'pedido_listo', 'cliente_llego', 'entrega_solicitada']) if (!avisos.includes(t)) falla('falta aviso ' + t + ' en ' + avisos);
    paso('Rosa confirma el encargo, lo prepara, lo marca listo, avisa la llegada y pide la entrega (4 avisos a Adriana)');

    // 8. Lo que la empleada NO puede hacer (validado por la base, no por la interfaz)
    const intentos = await emp.evaluate(async pid => {
      const sb = Anamile.sb, r = {};
      r.pago = (await sb.rpc('registrar_pago', { p_pedido_id: pid, p_monto: 151.5, p_metodo: 'efectivo' })).error ? 'rechazado' : 'PERMITIDO';
      r.entrega = (await sb.rpc('cambiar_estado_pedido', { p_pedido_id: pid, p_estado: 'entregado', p_nota: null, p_permitir_saldo: true })).error ? 'rechazado' : 'PERMITIDO';
      r.resumen = (await sb.rpc('resumen_panel')).error ? 'rechazado' : 'PERMITIDO';
      r.precio = (await sb.rpc('fijar_precio_item', { p_item_id: 1, p_precio: 1, p_motivo: null })).error ? 'rechazado' : 'PERMITIDO';
      const pg = await sb.from('pagos').select('*'); r.pagos = pg.error ? 'rechazado' : pg.data.length ? 'VISIBLES' : 'ninguno';
      const pd = await sb.from('pedidos').select('cliente_dni,cliente_celular,notas_internas'); r.tabla_pedidos = pd.error ? 'rechazado' : pd.data.length ? 'VISIBLES' : 'ninguno';
      const it = await sb.from('pedido_items').select('*'); r.tabla_items = it.error ? 'rechazado' : it.data.length ? 'VISIBLES' : 'ninguno';
      const vd = await sb.from('videollamadas').select('celular'); r.tabla_videollamadas = vd.error ? 'rechazado' : vd.data.length ? 'VISIBLES' : 'ninguno';
      const cl = await sb.from('clientes').select('*'); r.clientes = cl.error ? 'rechazado' : cl.data.length ? 'VISIBLES' : 'ninguno';
      const up = await sb.from('pedidos').update({ saldo: 0 }).eq('id', pid); r.editar = up.error ? 'rechazado' : 'PERMITIDO';
      return r;
    }, Number(pid));
    if (Object.values(intentos).some(v => /PERMITIDO|VISIBLES/.test(v))) falla('la empleada pudo: ' + JSON.stringify(intentos));
    if (sqlAdmin('select estado::text||saldo::text from pedidos where id=' + pid) !== 'listo151.50') falla('el pedido cambió');
    paso('La base rechaza a la empleada: pagos, entregas, precios, ventas, clientes, lectura directa de pedidos (DNI, celular, notas) y edición directa ' + JSON.stringify(intentos));

    // 9. Lucía (otra empleada) no ve nada de Rosa
    const emp2 = await nuevaPagina(390, 844);
    await emp2.goto(SITIO + '/equipo/'); await emp2.fill('#lEmail', EMP2.email); await emp2.fill('#lPass', EMP2.pass); await emp2.click('#lBtn');
    await emp2.waitForSelector('.empty:has-text("No tienes pedidos en curso")');
    const ajeno = await emp2.evaluate(async pid => {
      const sb = Anamile.sb;
      const a = await sb.rpc('empleada_accion_pedido', { p_pedido_id: pid, p_accion: 'listo', p_nota: null });
      const p = await sb.from('pedidos').select('id'); const v = await sb.from('videollamadas').select('id'); const m = await sb.from('mensajes_internos').select('id');
      return { accion: !!a.error, pedidos: p.data.length, videos: v.data.length, mensajes: m.data.length };
    }, Number(pid));
    if (!ajeno.accion || ajeno.pedidos || ajeno.videos || ajeno.mensajes) falla('Lucía accede a lo de Rosa ' + JSON.stringify(ajeno));
    await emp2.click('.tabs a[data-k=videollamadas]'); await emp2.waitForSelector('.empty:has-text("No tienes videollamadas")');
    paso('Lucía no ve ni puede tocar pedidos, videollamadas ni mensajes de Rosa');

    // 10. Videollamada desde el celular de Rosa (WhatsApp oficial, sin llamadas automáticas)
    await emp.click('.tabs a[data-k=videollamadas]'); await emp.waitForSelector('.card:has-text("VID-000001")');
    const href = await emp.getAttribute('a:has-text("Abrir WhatsApp del cliente")', 'href');
    const txt = decodeURIComponent(href.split('text=')[1] || '');
    if (!href.startsWith('https://wa.me/51987654321?text=') || !/Soy Rosa Quispe/.test(txt) || !/Joyeros/.test(txt)) falla('enlace WhatsApp ' + href);
    await emp.click('button:has-text("Recibí la solicitud")'); await emp.waitForSelector('.toast:has-text("Videollamada confirmada")');
    await emp.click('button:has-text("Empecé la videollamada")'); await emp.waitForSelector('.est:has-text("En atención")');
    await emp.screenshot({ path: OUT + '/6-empleada-videollamada.png', fullPage: true });
    await emp.click('button:has-text("Finalizar videollamada")'); await emp.fill('dialog textarea', 'Le gustaron los joyeros dobles; hará su pedido por la web');
    await emp.click('dialog button:has-text("Finalizar")'); await emp.waitForSelector('.est:has-text("Finalizada")');
    if (sqlAdmin("select estado from videollamadas") !== 'finalizada') falla('videollamada no finalizada');
    paso('Rosa abre WhatsApp oficial con el saludo listo (wa.me), atiende y finaliza la videollamada con resultado');

    // 11. Comunicación: Rosa reporta un inconveniente; Adriana responde con una instrucción
    await emp.click('.tabs a[data-k=mensajes]'); await emp.waitForSelector('.bub.instruccion:has-text("joyeros nuevos")');
    await emp.selectOption('.composer select', 'inconveniente'); await emp.fill('.composer textarea', 'Falta una cajita dorada en almacén');
    await emp.click('.composer button:has-text("Enviar")'); await emp.waitForSelector('.bub.yo.inconveniente:has-text("cajita dorada")');
    await adm.goto(SITIO + '/admin/#inicio'); await adm.waitForSelector('.kpi:has-text("Mensajes sin leer") b');
    if ((await adm.textContent('.kpi:has-text("Mensajes sin leer") b')).trim() === '0') falla('KPI mensajes');
    await adm.waitForSelector('.card:has-text("Requieren tu confirmación ahora") >> text=ANA-000001');
    await adm.screenshot({ path: OUT + '/7-admin-inicio.png', fullPage: true });
    await adm.click('#bell'); await adm.waitForSelector('#notif a:has-text("Inconveniente reportado por Rosa")');
    await adm.click('#notif a:has-text("Inconveniente reportado por Rosa")'); await adm.waitForSelector('.com-r h2:has-text("Rosa Quispe")');
    await adm.waitForSelector('.bub.inconveniente:has-text("cajita dorada")');
    await adm.selectOption('.composer-a select', 'instruccion'); await adm.check('.composer-a input[type=checkbox]');
    await adm.fill('.composer-a input[maxlength="12"]', 'ana-000001');
    await adm.fill('.composer-a textarea', 'Usa la cajita rosada y avísame cuando la cambies');
    await adm.click('.composer-a button:has-text("Enviar")'); await adm.waitForSelector('.bub.yo.instruccion:has-text("cajita rosada")');
    if (sqlAdmin("select count(*) from mensajes_internos where not de_admin and leido_at is null") !== '0') falla('no marcó como leídos');
    await adm.screenshot({ path: OUT + '/8-admin-comunicacion.png' });
    paso('Adriana recibe el aviso, abre la conversación (queda leída) y envía una instrucción con confirmación');

    // 12. Rosa recibe el aviso (respaldo periódico) y confirma la instrucción
    await emp.click('.tabs a[data-k=pedidos]'); await emp.waitForSelector('.ped');
    await emp.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await emp.waitForSelector('.toast:has-text("Nueva instrucción")');
    await emp.click('.tabs a[data-k=mensajes]'); await emp.waitForSelector('.bub.instruccion:has-text("cajita rosada")');
    await emp.click('.bub:has-text("cajita rosada") button:has-text("Entendido, confirmo")');
    await emp.waitForSelector('.bub:has-text("cajita rosada") >> text=Confirmaste');
    await emp.screenshot({ path: OUT + '/9-empleada-mensajes.png' });
    if (sqlAdmin("select count(*) from notificaciones where destino='admin' and tipo='instruccion_confirmada'") !== '1') falla('aviso de confirmación');
    paso('Rosa recibe el aviso de la nueva instrucción y la confirma; Adriana es notificada');

    // 13. Adriana confirma la entrega (con saldo autorizado) y la empleada lo ve como entregado
    await adm.goto(SITIO + '/admin/#pedido/' + pid); await adm.waitForSelector('.card.alerta:has-text("pidió confirmar la entrega")');
    await adm.click('button:has-text("Confirmar entrega")'); await adm.waitForSelector('dialog h2:has-text("Falta cobrar")');
    await adm.click('dialog button:has-text("Registrar cobro")'); await adm.waitForSelector('dialog h2:has-text("Registrar cobro pendiente")');
    await adm.click('dialog button:has-text("Guardar")'); await adm.waitForSelector('.saldo.cero');
    await adm.click('button:has-text("Confirmar entrega")'); await adm.click('dialog button:has-text("Confirmar entrega")');
    await adm.waitForSelector('.f-head .badge:has-text("Entregado")');
    const hist = await adm.textContent('.hist');
    for (const t of ['confirmó que recibió el encargo', 'marcado por Rosa Quispe', 'avisó que el cliente llegó', 'pidió confirmar la entrega']) if (!hist.includes(t)) falla('historial sin "' + t + '"');
    await adm.screenshot({ path: OUT + '/10-admin-ficha-seguimiento.png', fullPage: true });
    await emp.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await emp.waitForSelector('.toast:has-text("entregado")');
    await emp.click('.tabs a[data-k=pedidos]'); await emp.click('.chip:has-text("Entregados recientes")');
    await emp.waitForSelector('.ped:has-text("ANA-000001") .est:has-text("Entregado")');
    paso('Adriana cobra y confirma la entrega; el historial registra cada paso de Rosa; Rosa recibe el aviso');

    // 14. Retirar el acceso funciona al instante
    await adm.goto(SITIO + '/admin/#empleadas'); await adm.click('tr:has-text("Lucía Torres") button:has-text("Quitar acceso")');
    await adm.click('dialog button:has-text("Quitar acceso")'); await adm.waitForSelector('tr:has-text("Lucía Torres") button:has-text("Dar acceso")');
    await emp2.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await emp2.waitForSelector('#login:not([hidden])', { timeout: 8000 });
    paso('Al quitarle el acceso a Lucía, su sesión se cierra en la siguiente comprobación');

    if (errores.length) falla('errores en consola:\n' + errores.join('\n'));
    paso('Sin errores de JavaScript en el panel de Adriana, el panel del equipo ni la web');
    console.log('\nRESULTADO: ' + ok + ' pasos OK. Capturas en ' + OUT);
  } catch (e) {
    console.error(e.message);
    for (const [i, pg] of paginas.entries()) await pg.screenshot({ path: OUT + '/fallo-' + i + '.png', fullPage: true }).catch(() => { });
    process.exitCode = 1;
  } finally { await browser.close(); srv.kill(); }
})();
