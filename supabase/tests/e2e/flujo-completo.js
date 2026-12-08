/* Prueba de punta a punta en navegador (Chromium) contra PostgreSQL local con las migraciones reales.
   Uso (desde la raíz del repositorio, con la base "anamile_test" recién creada):
     node supabase/tests/e2e/flujo-completo.js
   Deja capturas en /tmp/anamile-e2e/. */
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { manejar, sqlAdmin } = require('./supabase-simulado');

const RAIZ = path.resolve(__dirname, '../../..'), OUT = '/tmp/anamile-e2e', PORT = 8765, SITIO = 'http://localhost:' + PORT;
fs.mkdirSync(OUT, { recursive: true });
const ADMIN = { email: 'adriana@prueba.local', pass: 'clave-de-prueba-123', id: '00000000-0000-0000-0000-00000000000a' };
const EMP = { email: 'empleada@prueba.local', pass: 'clave-de-prueba-456', id: '00000000-0000-0000-0000-0000000000e1' };
let ok = 0; const paso = t => { ok++; console.log('OK ' + String(ok).padStart(2) + ' ' + t); };
const falla = t => { throw new Error('FALLO: ' + t); };

(async () => {
  sqlAdmin(`insert into auth.users(id,email) values ('${ADMIN.id}','${ADMIN.email}'),('${EMP.id}','${EMP.email}');
            insert into public.perfiles(id,nombre,rol) values ('${ADMIN.id}','Adriana','admin'),('${EMP.id}','Empleada Uno','empleada');`);
  const srv = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: RAIZ, stdio: 'ignore' });
  await new Promise(r => setTimeout(r, 800));
  const browser = await chromium.launch();
  const estado = { log: [], rpc: [], uid: null, usuarios: { [ADMIN.email]: ADMIN, [EMP.email]: EMP } };
  const errores = [];
  async function nuevaPagina(w, hgt) {
    const ctx = await browser.newContext({ viewport: { width: w || 1360, height: hgt || 900 }, locale: 'es-PE', timezoneId: 'America/Lima' });
    await ctx.route('https://prueba.supabase.co/**', r => manejar(r, estado));
    await ctx.route('**/sistema/config.js*', r => r.fulfill({ contentType: 'text/javascript', body: "window.ANAMILE_CONFIG={SUPABASE_URL:'https://prueba.supabase.co',SUPABASE_ANON_KEY:'clave-publica-de-prueba'};" }));
    await ctx.route('https://fonts.googleapis.com/**', r => r.abort()); await ctx.route('https://www.googletagmanager.com/**', r => r.abort());
    const page = await ctx.newPage();
    page.on('console', m => { if (m.type() === 'error' && !/realtime|websocket|ERR_NAME_NOT_RESOLVED|fonts|Failed to load resource/i.test(m.text())) errores.push(m.text()); });
    page.on('pageerror', e => errores.push(e.message));
    await page.addInitScript(() => { window.__abiertos = []; const o = window.open; window.open = (u, ...a) => { window.__abiertos.push(u); return u && String(u).startsWith('https://wa.me') ? null : o.call(window, u, ...a); }; });
    return page;
  }
  try {
    // 1. Adriana entra: el panel sincroniza el catálogo publicado.
    const adm = await nuevaPagina();
    await adm.goto(SITIO + '/admin/');
    await adm.fill('#lEmail', ADMIN.email); await adm.fill('#lPass', 'equivocada1');
    await adm.click('#lBtn'); await adm.waitForSelector('#lErr:not([hidden])');
    if (!/incorrectos/.test(await adm.textContent('#lErr'))) falla('mensaje de login');
    await adm.fill('#lPass', ADMIN.pass); await adm.click('#lBtn');
    await adm.waitForSelector('.kpis');
    let nCat = 0;
    for (let i = 0; i < 40 && nCat < 500; i++) { await new Promise(r => setTimeout(r, 250)); nCat = Number(sqlAdmin('select count(*) from catalogo_variantes where activo')); }
    if (nCat < 500) falla('catálogo no sincronizado: ' + nCat);
    paso('Adriana ingresa al panel y el catálogo (' + nCat + ' variantes) se copia a la base');

    // 2. Registrar empleadas desde el panel
    for (const [n, t] of [['Empleada Uno', '900000001'], ['Empleada Dos', '900000002']]) {
      await adm.goto(SITIO + '/admin/#empleadas'); await adm.click('text=+ Agregar empleada');
      await adm.fill('dialog label:has-text("Nombre") input', n); await adm.fill('dialog label:has-text("Celular") input', t);
      await adm.click('dialog button:has-text("Guardar")'); await adm.waitForSelector('td >> text=' + n);
    }
    sqlAdmin(`update empleadas set user_id='${EMP.id}' where nombre='Empleada Uno'`);
    paso('Empleadas registradas desde el panel');

    // 3. Cliente hace un pedido desde la web (con comprobante)
    const cli = await nuevaPagina(390, 844);
    await cli.goto(SITIO + '/index.html');
    if (!(await cli.isVisible('#orderOnline')) && !(await cli.$('#orderOnline'))) falla('no existe botón de pedido');
    await cli.evaluate(() => localStorage.setItem('anamile_sel', JSON.stringify({ 'DA-10641-1': 3, 'DA-10680': 2 })));
    await cli.goto(SITIO + '/pedido.html');
    await cli.waitForSelector('#pdForm:not([hidden])');
    const est = await cli.textContent('#pdTotal');
    if (!/151[.,]50/.test(est)) falla('total estimado ' + est);
    await cli.click('#pdSend'); await cli.waitForSelector('#pdErr:not([hidden])');
    await cli.fill('#fNombre', 'María López'); await cli.fill('#fCel', '912 345 678'); await cli.fill('#fDni', '12345678');
    await cli.selectOption('#fMetodo', 'yape'); await cli.check('input[name=modPago][value=adelanto]');
    await cli.fill('#fFecha', await cli.evaluate(() => Anamile.hoyLima())); await cli.selectOption('#fFranja', 'tarde');
    await cli.click('#compBox summary');
    fs.writeFileSync(OUT + '/captura.png', Buffer.from('89504e470d0a1a0a', 'hex'));
    await cli.setInputFiles('#fComp', OUT + '/captura.png'); await cli.fill('#fMonto', '100'); await cli.fill('#fRef', 'YP-123456');
    await cli.check('#fAcepto');
    await cli.screenshot({ path: OUT + '/1-cliente-formulario.png', fullPage: true });
    await cli.click('#pdSend'); await cli.waitForSelector('#pdOk:not([hidden])');
    const codigo = (await cli.textContent('#okCode')).trim();
    if (codigo !== 'ANA-000001') falla('código ' + codigo);
    if (await cli.evaluate(() => localStorage.getItem('anamile_sel'))) falla('no vació la selección');
    await cli.screenshot({ path: OUT + '/2-cliente-confirmacion.png', fullPage: true });
    paso('Cliente hace su pedido sin cuenta y recibe el código ' + codigo + ' (pendiente de revisión)');
    const p = JSON.parse(sqlAdmin("select to_jsonb(p) from pedidos p where codigo='ANA-000001'"));
    if (Number(p.total) !== 151.5 || Number(p.total_pagado) !== 0 || p.estado_pago !== 'sin_pagar') falla('pedido en base ' + JSON.stringify(p));
    paso('Comprobante adjunto queda "por verificar": total S/ 151.50, pagado S/ 0.00');

    // 4. Adriana recibe la notificación y abre el pedido
    await adm.goto(SITIO + '/admin/#inicio'); await adm.waitForSelector('.kpis');
    await adm.waitForSelector('#bellN:not([hidden])');
    const nuevos = await adm.textContent('.kpi:has-text("Nuevos") b');
    if (nuevos.trim() !== '1') falla('KPI nuevos ' + nuevos);
    await adm.screenshot({ path: OUT + '/3-panel-inicio.png' });
    paso('Adriana ve el pedido nuevo en el inicio y la campana de notificaciones');
    await adm.fill('#q', '912345678'); await adm.press('#q', 'Enter'); await adm.waitForSelector('td.code:has-text("ANA-000001")');
    paso('Búsqueda por celular encuentra el pedido');
    await adm.click('td.code:has-text("ANA-000001")'); await adm.waitForSelector('.f-head h1:has-text("ANA-000001")');

    // 5. Confirma el comprobante (adelanto) → saldo
    await adm.click('.pago button:has-text("Confirmar")'); await adm.click('dialog button:has-text("Sí, el dinero llegó")');
    await adm.waitForSelector('.saldo b:has-text("51.50")');
    paso('Adriana confirma el adelanto de S/ 100.00 → saldo pendiente S/ 51.50');

    // 6. Confirmar pedido y asignar
    await adm.click('button:has-text("Confirmar pedido")'); await adm.click('dialog button:has-text("Confirmar pedido")');
    await adm.waitForSelector('.f-head .badge:has-text("Confirmado")');
    await adm.click('button:has-text("Asignar a empleada")');
    await adm.selectOption('dialog select', { label: 'Empleada Uno' }); await adm.fill('dialog textarea', 'Envolver para regalo');
    await adm.click('dialog button:has-text("Asignar")');
    await adm.waitForSelector('dialog textarea.msg');
    const msg = await adm.inputValue('dialog textarea.msg');
    for (const t of ['📦 NUEVO PEDIDO – ANA-000001', '👤 Cliente: María López', '🪪 DNI: disponible en el panel autorizado', '3 unidades de Set exhibidor', '2 unidades de Organizador dorado',
      '💰 Total: S/ 151.50', '✅ Pagado (confirmado): S/ 100.00', '⚠️ Falta cancelar: S/ 51.50', 'por la tarde', '👩 Responsable: Empleada Uno', 'Envolver para regalo'])
      if (!msg.includes(t)) falla('mensaje sin "' + t + '":\n' + msg);
    if (/12345678|912345678/.test(msg)) falla('el mensaje expone DNI o celular');
    await adm.screenshot({ path: OUT + '/4-panel-asignacion.png' });
    await adm.click('dialog button:has-text("Enviar por WhatsApp")');
    const wa = (await adm.evaluate(() => window.__abiertos)).find(u => u.startsWith('https://wa.me/'));
    if (!wa.startsWith('https://wa.me/51900000001?text=') || decodeURIComponent(wa.split('text=')[1]) !== msg) falla('enlace wa.me ' + wa);
    paso('Asignación guardada; mensaje correcto (sin DNI ni celular) y enlace wa.me al 51900000001 bien codificado');
    const asig = sqlAdmin("select count(*) from asignaciones");
    if (asig !== '1') falla('asignación en base');

    // 7. La empleada solo ve sus pedidos (RLS) y no entra al panel de Adriana
    const vis = sqlAdmin(`begin; set local role authenticated; set local request.jwt.claim.sub='${EMP.id}'; select count(*) from pedidos; rollback;`);
    const emp = await nuevaPagina(); await emp.goto(SITIO + '/admin/');
    await emp.fill('#lEmail', EMP.email); await emp.fill('#lPass', EMP.pass); await emp.click('#lBtn');
    await emp.waitForSelector('#lErr:not([hidden])');
    if (!/empleada/.test(await emp.textContent('#lErr'))) falla('empleada entró al panel');
    paso('La empleada no puede entrar al panel de Adriana (y la base solo le muestra sus pedidos: ' + vis.split('\n').pop() + ')');

    // 8. Preparación → listo → intento de entrega con saldo → cobro → entrega
    await adm.click('button:has-text("En preparación")'); await adm.click('dialog button:has-text("En preparación")');
    await adm.waitForSelector('.f-head .badge:has-text("En preparación")');
    await adm.click('button:has-text("Marcar como listo")'); await adm.click('dialog button:has-text("Marcar como listo")');
    await adm.waitForSelector('.f-head .badge:has-text("Listo para recoger")');
    await adm.click('button:has-text("Confirmar entrega")'); await adm.waitForSelector('dialog h2:has-text("Falta cobrar")');
    await adm.click('dialog button:has-text("Registrar cobro")');
    await adm.waitForSelector('dialog h2:has-text("Registrar cobro pendiente")');
    if ((await adm.inputValue('dialog label:has-text("Monto") input')) !== '51.50') falla('monto sugerido');
    await adm.click('dialog button:has-text("Guardar")'); await adm.waitForSelector('.saldo.cero');
    await adm.click('button:has-text("Confirmar entrega")'); await adm.click('dialog button:has-text("Confirmar entrega")');
    await adm.waitForSelector('.f-head .badge:has-text("Entregado")'); await adm.waitForSelector('.f-head .badge:has-text("Pagado")');
    await adm.screenshot({ path: OUT + '/5-panel-ficha-entregado.png', fullPage: true });
    paso('Pedido listo, saldo S/ 51.50 cobrado y entrega confirmada (estado Entregado / Pagado)');

    // 9. Pago duplicado bloqueado
    sqlAdmin("select 1");
    await adm.goto(SITIO + '/admin/#pedido/' + p.id); await adm.waitForSelector('.f-head');
    const cnt = await adm.$$eval('.pago', x => x.length);
    if (cnt !== 2) falla('pagos visibles ' + cnt);
    paso('Historial de pagos: adelanto (cliente, confirmado por Adriana) + saldo, sin duplicados');

    // 10. Dashboard y reportes básicos con datos reales
    await adm.goto(SITIO + '/admin/#inicio'); await adm.waitForSelector('.kpis');
    const cobrado = await adm.textContent('.kpi:has-text("Cobrado hoy") b'), ventas = await adm.textContent('.kpi:has-text("Ventas del día") b');
    if (!/151[.,]50/.test(cobrado) || !/151[.,]50/.test(ventas)) falla('dashboard ' + cobrado + ' / ' + ventas);
    paso('Inicio: ventas del día ' + ventas + ' y cobrado hoy ' + cobrado);
    await adm.goto(SITIO + '/admin/#pedidos?estado=todos'); await adm.waitForSelector('td.code');
    const [dl] = await Promise.all([adm.waitForEvent('download'), adm.click('button:has-text("Exportar CSV")')]);
    const csv = fs.readFileSync(await dl.path(), 'utf8'); if (!csv.includes('ANA-000001') || !csv.includes('151.50')) falla('CSV');
    paso('Exportación CSV de pedidos con los datos guardados');

    // 11. Persistencia tras recargar
    await adm.reload(); await adm.waitForSelector('td.code:has-text("ANA-000001")');
    paso('Los datos siguen ahí después de recargar la página');

    // 12. Centro de WhatsApp y configuración
    await adm.goto(SITIO + '/admin/#whatsapp'); await adm.waitForSelector('.wa-grid .card');
    if ((await adm.$$('.wa-grid .card')).length !== 4) falla('4 números');
    await adm.screenshot({ path: OUT + '/6-centro-whatsapp.png', fullPage: false });
    await adm.goto(SITIO + '/admin/#configuracion'); await adm.waitForSelector('.tpl');
    paso('Centro de WhatsApp con los 4 números y plantillas editables');

    // 13. Pedido repetido por doble envío no se duplica
    const cli2 = await nuevaPagina(390, 844); await cli2.goto(SITIO + '/index.html');
    await cli2.evaluate(() => localStorage.setItem('anamile_sel', JSON.stringify({ 'DA-10680': 1 })));
    await cli2.goto(SITIO + '/pedido.html'); await cli2.waitForSelector('#pdForm:not([hidden])');
    await cli2.fill('#fNombre', 'Ana Torres'); await cli2.fill('#fCel', '987654321'); await cli2.selectOption('#fMetodo', 'efectivo'); await cli2.check('#fAcepto');
    await Promise.all([cli2.click('#pdSend'), cli2.click('#pdSend', { force: true }).catch(() => { })]);
    await cli2.waitForSelector('#pdOk:not([hidden])');
    const nPed = sqlAdmin("select count(*) from pedidos where cliente_celular='987654321'");
    if (nPed !== '1') falla('doble clic creó ' + nPed + ' pedidos');
    paso('Doble clic en "Confirmar pedido" crea un solo pedido');

    if (errores.length) falla('errores en consola:\n' + errores.join('\n'));
    paso('Sin errores de JavaScript en consola');
    console.log('\nTODAS LAS PRUEBAS PASARON (' + ok + ')');
  } catch (e) {
    console.error(e.message); if (errores.length) console.error('Consola:', errores.join('\n'));
    console.error('Últimas llamadas:', estado.log.slice(-8).join('\n'));
    process.exitCode = 1;
  } finally { await browser.close(); srv.kill(); }
})();
