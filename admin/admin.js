/* Panel de ventas de Importadora Anamile (Adriana y superadministrador).
   Toda acción importante pasa por funciones del servidor que validan el rol:
   ocultar un botón aquí NO es la protección; la base de datos rechaza lo no permitido. */
(function () {
  'use strict';
  const A = window.Anamile, sb = A.sb, $ = id => document.getElementById(id);
  const S = { yo: null, empleadas: [], metodos: [], plantillas: [], config: {}, numeros: [], notifN: -1, sonido: localStorage.getItem('anamile_sonido') === '1' };

  // ---------- DOM seguro (sin innerHTML con datos) ----------
  function h(tag, props, ...kids) {
    const e = document.createElement(tag);
    if (props) for (const k in props) {
      const v = props[k]; if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'disabled' || k === 'hidden') e[k] = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false) e.append(c instanceof Node ? c : String(c));
    return e;
  }
  const badge = (txt, cls) => h('span', { class: 'badge ' + cls }, txt);
  const bEstado = e => badge(...(A.ESTADOS[e] || [e, '']));
  const bPago = e => badge(...(A.ESTADOS_PAGO[e] || [e, '']));
  const PG = { reportado: 'Por verificar', confirmado: 'Confirmado', rechazado: 'Rechazado', anulado: 'Anulado' };
  const img = p => '../' + String(p || '').replace(/^img\//, 'img/t/').replace(/\.jpg$/, '.webp');
  function toast(m, bad) { const t = $('toast'); t.textContent = m; t.className = 'toast show' + (bad ? ' bad' : ''); clearTimeout(toast.t); toast.t = setTimeout(() => t.className = 'toast', bad ? 4500 : 2400); }
  const fallo = e => { console.error(e); toast(A.errorTexto(e), true); };
  async function q(p) { const r = await p; if (r.error) throw r.error; return r.data; }
  const rpc = (fn, args) => q(sb.rpc(fn, args));
  // Los bloques opcionales llegan como null: se omiten (si no, el navegador escribe la palabra «null»).
  const V = $('view'), poner = V.replaceChildren.bind(V);
  V.replaceChildren = (...kids) => poner(...kids.flat(Infinity).filter(x => x != null && x !== false));
  const view = () => V;
  const cargando = () => view().replaceChildren(h('div', { class: 'loading' }, 'Cargando…'));
  const copiar = async t => { try { await navigator.clipboard.writeText(t); toast('Copiado ✓'); } catch (e) { toast('No se pudo copiar. Selecciónalo y copia manualmente.', true); } };

  // ---------- Diálogos ----------
  function dialogo(titulo, cuerpo, botones) {
    const d = $('dlg');
    return new Promise(res => {
      const cerrar = v => { d.close(); res(v); };
      d.replaceChildren(h('form', { class: 'dlg', method: 'dialog', onsubmit: e => e.preventDefault() },
        h('h2', null, titulo), cuerpo,
        h('div', { class: 'acts' }, (botones || [['Cerrar', null]]).map(([t, v, cls]) =>
          h('button', { class: 'b ' + (cls || ''), type: v && cls && cls.includes('b-pri') ? 'submit' : 'button', onclick: async ev => {
            if (typeof v === 'function') { const btn = ev.currentTarget; btn.disabled = true; try { const r = await v(); if (r !== false) cerrar(r); } catch (e) { fallo(e); } finally { btn.disabled = false; } }
            else cerrar(v);
          } }, t)))));
      d.onclose = () => { if (!d.open) res(undefined); };  // ignora el cierre atrasado de un diálogo anterior
      d.showModal();
      const f = d.querySelector('input,select,textarea'); if (f) f.focus();
    });
  }
  const confirmar = (titulo, texto, si, cls) => dialogo(titulo, h('p', null, texto), [['Volver', false], [si || 'Sí, continuar', true, cls || 'b-pri']]);

  // ---------- Sesión ----------
  async function arrancar() {
    if (!A.listo) { $('noconfig').hidden = false; return; }
    const { data } = await sb.auth.getSession();
    if (data.session) await entrar(); else mostrarLogin();
    sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT' && S.yo) location.reload(); });
  }
  function mostrarLogin(msg) { $('app').hidden = true; $('login').hidden = false; if (msg) { $('lErr').textContent = msg; $('lErr').hidden = false; } }
  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault(); const b = $('lBtn'); b.disabled = true; b.textContent = 'Ingresando…'; $('lErr').hidden = true;
    try {
      const r = await sb.auth.signInWithPassword({ email: $('lEmail').value.trim(), password: $('lPass').value });
      if (r.error) throw r.error; $('lPass').value = ''; await entrar();
    } catch (er) { $('lErr').textContent = A.errorTexto(er); $('lErr').hidden = false; }
    finally { b.disabled = false; b.textContent = 'Ingresar'; }
  });
  $('logout').onclick = async () => { await sb.auth.signOut(); location.reload(); };

  async function entrar() {
    const { data: { user } } = await sb.auth.getUser();
    const perfil = user && await q(sb.from('perfiles').select('nombre,rol,activo').eq('id', user.id).maybeSingle()).catch(() => null);
    if (!perfil || !perfil.activo || !['admin', 'superadmin'].includes(perfil.rol)) {
      await sb.auth.signOut(); return mostrarLogin(perfil && perfil.rol === 'empleada' ? 'Tu usuario es de empleada: ingresa por el panel del equipo en /equipo/.' : 'Tu usuario no tiene acceso al panel de ventas.');
    }
    S.yo = { id: user.id, ...perfil };
    $('login').hidden = true; $('app').hidden = false; $('who').textContent = perfil.nombre + ' · ' + (perfil.rol === 'superadmin' ? 'Superadministrador' : 'Administradora');
    await cargarBase();
    sincronizarCatalogo(false);
    pintarMenu(); ruta(); vigilarNotificaciones();
  }
  async function cargarBase() {
    const [emp, met, pl, cfg, num] = await Promise.all([
      q(sb.from('empleadas').select('*').order('nombre')), q(sb.from('metodos_pago').select('*').order('orden')),
      q(sb.from('plantillas_whatsapp').select('*').order('orden')), q(sb.from('configuracion').select('clave,valor')),
      q(sb.from('whatsapp_numeros').select('*').order('orden'))]);
    S.empleadas = emp; S.metodos = met; S.plantillas = pl; S.numeros = num;
    S.config = Object.fromEntries(cfg.map(c => [c.clave, c.valor]));
  }

  // El catálogo se publica con productos.js; aquí se copia a la base para que el servidor valide precios.
  async function sincronizarCatalogo(avisar) {
    try {
      const src = await (await fetch('../productos.js?nc=' + Date.now(), { cache: 'no-store' })).text();
      const i = src.indexOf('const PRODUCTS='); if (i < 0) throw new Error('No se encontró el catálogo en productos.js');
      const PRODUCTS = JSON.parse(src.slice(i + 15).trim().replace(/;\s*$/, '').replace(/;\s*\n[\s\S]*$/, ''));
      const m = src.match(/const MIN_MAYOR=(\d+)/);
      const r = await rpc('sincronizar_catalogo', { p_variantes: A.filasCatalogo(PRODUCTS) });
      if (m && String(S.config.min_mayor) !== m[1]) { await q(sb.from('configuracion').update({ valor: Number(m[1]) }).eq('clave', 'min_mayor')); S.config.min_mayor = Number(m[1]); }
      if (avisar) toast('Catálogo al día: ' + r.nuevas + ' nuevas, ' + r.actualizadas + ' actualizadas, ' + r.retiradas + ' retiradas');
      return r;
    } catch (e) { if (avisar) fallo(e); else console.warn('Sincronización de catálogo', e); }
  }

  // ---------- Menú y rutas ----------
  const MENU = [
    ['inicio', '🏠', 'Inicio'], ['pedidos', '📦', 'Pedidos'], ['clientes', '👥', 'Clientes'], ['pagos', '💳', 'Pagos'],
    ['productos', '🛍️', 'Productos'], ['inventario', '📊', 'Inventario', 'Fase 3'], ['empleadas', '👩', 'Empleadas'],
    ['videollamadas', '🎥', 'Videollamadas'], ['comunicacion', '✉️', 'Comunicación'], ['whatsapp', '💬', 'Centro de WhatsApp'], ['reportes', '📈', 'Reportes', 'Fase 3'],
    ['configuracion', '⚙️', 'Configuración']];
  function pintarMenu() {
    $('menu').replaceChildren(...MENU.map(([k, ic, t, fase]) => h('a', { href: '#' + k, 'data-k': k }, h('span', { 'aria-hidden': 'true' }, ic), t, fase ? h('span', { class: 'ph' }, fase) : null, ['videollamadas', 'comunicacion'].includes(k) ? h('b', { class: 'mcnt', id: 'mcnt-' + k, hidden: true }) : null)));
  }
  $('menuBtn').onclick = e => { e.stopPropagation(); $('side').classList.toggle('open'); };
  document.addEventListener('click', e => { if (!e.target.closest('#side')) $('side').classList.remove('open'); });
  // En celular las tablas se muestran como tarjetas: cada celda lleva el nombre de su columna.
  const rotular = () => document.querySelectorAll('#view .tbl-w table').forEach(t => {
    const cab = [...t.querySelectorAll('thead th')].map(x => x.textContent);
    t.querySelectorAll('tbody tr').forEach(f => [...f.children].forEach((c, i) => { if (c.dataset.t === undefined) c.dataset.t = cab[i] || ''; }));
  });
  new MutationObserver(rotular).observe($('view'), { childList: true, subtree: true });
  window.addEventListener('hashchange', ruta);
  $('qForm').addEventListener('submit', e => { e.preventDefault(); const v = $('q').value.trim(); location.hash = '#pedidos' + (v ? '?q=' + encodeURIComponent(v) : ''); });

  function ruta() {
    $('side').classList.remove('open');
    const [path, qs] = (location.hash.slice(1) || 'inicio').split('?');
    const [sec, id] = path.split('/'), params = new URLSearchParams(qs || '');
    document.querySelectorAll('#menu a').forEach(a => a.classList.toggle('on', a.dataset.k === (sec === 'pedido' ? 'pedidos' : sec)));
    const fn = { inicio: vInicio, pedidos: () => vPedidos(params), pedido: () => vFicha(Number(id)), clientes: () => vClientes(params), pagos: () => vPagos(params),
      productos: vProductos, empleadas: vEmpleadas, whatsapp: vWhatsapp, configuracion: vConfig,
      videollamadas: () => vVideollamadas(params), comunicacion: () => vComunicacion(Number(id) || null),
      inventario: () => vFase('Inventario', 3, ['Stock disponible por producto y variante', 'Reserva al confirmar pedidos y liberación al cancelar', 'Bloqueo de ventas sin stock (transaccional)', 'Alertas de stock bajo y movimientos de inventario']),
      reportes: () => vFase('Reportes', 3, ['Ventas diarias, semanales y mensuales', 'Pedidos recibidos, entregados y cancelados', 'Pagos confirmados y saldos pendientes', 'Productos más vendidos y pedidos por empleada', 'Exportación a CSV / Excel (en Pedidos ya puedes exportar a CSV)']) }[sec] || vInicio;
    cargando(); Promise.resolve(fn()).catch(fallo).finally(() => view().focus({ preventScroll: true }));
  }
  function vFase(t, n, lista) {
    view().replaceChildren(h('div', { class: 'ph-head' }, h('h1', null, t)), h('div', { class: 'card' },
      h('h2', null, 'Llega en la Fase ' + n), h('p', { class: 'muted' }, 'Esta sección todavía no está activa. Incluirá:'), h('ul', null, lista.map(x => h('li', null, x)))));
  }

  // ---------- Inicio ----------
  async function vInicio() {
    const [r, atencion, porVerificar, atenderYa] = await Promise.all([
      rpc('resumen_panel'),
      q(sb.from('pedidos').select('id,codigo,created_at,cliente_nombre,estado,estado_pago,total').in('estado', ['nuevo', 'en_revision']).order('created_at', { ascending: true }).limit(12)),
      q(sb.from('pagos').select('id,monto,metodo,created_at,pedidos(id,codigo,cliente_nombre)').eq('estado', 'reportado').order('created_at').limit(12)),
      q(sb.from('pedidos').select('id,codigo,cliente_nombre,empleada_id,saldo,cliente_llego_at,entrega_solicitada_at').eq('estado', 'listo').not('cliente_llego_at', 'is', null).order('cliente_llego_at').limit(20)).catch(() => [])]);  // sin la migración de la Fase 2: vacío
    const k = (n, t, href, c, hot, money) => h('a', { class: 'kpi' + (hot && Number(n) > 0 ? ' hot' : '') + (money ? ' money' : ''), href, style: c ? '--c:' + c : null }, h('b', null, money ? A.soles(n) : String(n)), h('span', null, t));
    view().replaceChildren(
      h('div', { class: 'ph-head' }, h('h1', null, 'Hola, ' + S.yo.nombre.split(' ')[0]), h('span', { class: 'muted' }, new Date().toLocaleDateString('es-PE', { timeZone: A.TZ, weekday: 'long', day: 'numeric', month: 'long' }))),
      h('div', { class: 'sec-t' }, 'Pedidos'),
      h('div', { class: 'kpis' },
        k(r.nuevos, 'Nuevos', '#pedidos?estado=nuevo', '#d6125f', true), k(r.hoy, 'Recibidos hoy', '#pedidos?desde=' + A.hoyLima()),
        k(r.en_revision, 'Pendientes de revisión', '#pedidos?estado=en_revision', '#a15c00', true), k(r.pendientes_pago, 'Pendientes de pago', '#pedidos?pago=pendiente', '#b3261e'),
        k(r.pagados, 'Pagados', '#pedidos?pago=pagado', '#1f8a4c'), k(r.en_preparacion + r.asignados, 'Asignados / en preparación', '#pedidos?estado=en_preparacion,asignado', '#6b3fa0'),
        k(r.listos, 'Listos para recoger', '#pedidos?estado=listo', '#1f8a4c', true), k(r.entregados_hoy, 'Entregados hoy', '#pedidos?estado=entregado', '#5f5f6b')),
      h('div', { class: 'sec-t' }, 'Dinero'),
      h('div', { class: 'kpis' },
        k(r.ventas_dia, 'Ventas del día (valor de pedidos)', '#pedidos?desde=' + A.hoyLima(), '#c79a3b', false, true), k(r.ventas_mes, 'Ventas del mes (valor de pedidos)', '#pedidos?desde=' + A.hoyLima().slice(0, 8) + '01', '#c79a3b', false, true),
        k(r.cobrado_dia, 'Cobrado hoy (pagos confirmados)', '#pagos?estado=confirmado', '#1f8a4c', false, true), k(r.cobrado_mes, 'Cobrado en el mes', '#pagos?estado=confirmado', '#1f8a4c', false, true),
        k(r.por_cobrar, 'Pendiente de cobro', '#pedidos?pago=pendiente', '#b3261e', false, true),
        k(r.pagos_por_verificar, 'Pagos por verificar', '#pagos?estado=reportado', '#a15c00', true)),
      h('div', { class: 'sec-t' }, 'Equipo y videollamadas'),
      h('div', { class: 'kpis' },
        k(r.clientes_esperando || 0, 'Clientes esperando en tienda', '#pedidos?estado=listo', '#1f8a4c', true), k(r.entregas_por_confirmar || 0, 'Entregas por confirmar', '#pedidos?estado=listo', '#d6125f', true),
        k(r.sin_confirmar_empleada || 0, 'Encargos sin confirmar por la empleada', '#pedidos?estado=asignado,en_preparacion', '#6b3fa0', true),
        k(r.videollamadas || 0, 'Videollamadas pendientes', '#videollamadas', '#a15c00', true), k(r.videollamadas_activas || 0, 'Videollamadas en curso', '#videollamadas?estado=asignada,en_atencion', '#1d5fa8'),
        k(r.mensajes_sin_leer || 0, 'Mensajes sin leer', '#comunicacion', '#d6125f', true)),
      atenderYa.length ? h('div', { class: 'card', style: 'border:2px solid #1f8a4c' }, h('h2', null, '🙋 Requieren tu confirmación ahora'),
        atenderYa.map(p => h('a', { class: 'pago', href: '#pedido/' + p.id, style: 'text-decoration:none;color:inherit' }, h('span', { class: 'code' }, p.codigo), h('span', null, p.cliente_nombre),
          p.entrega_solicitada_at ? badge('Entrega solicitada ' + horaCorta(p.entrega_solicitada_at), 'listo') : badge('Cliente llegó ' + horaCorta(p.cliente_llego_at), 'asignado'),
          h('span', { class: 'small muted' }, nombreEmp(p.empleada_id)), Number(p.saldo) > 0 ? h('span', { class: 'num', style: 'color:#b3261e;font-weight:800' }, 'Saldo ' + A.soles(p.saldo)) : badge('Pagado', 'p-pagado')))) : null,
      h('div', { class: 'grid2' },
        h('div', { class: 'card' }, h('h2', null, 'Pedidos por revisar'), atencion.length ? tablaPedidos(atencion, true) : h('div', { class: 'empty' }, h('b', null, 'Todo al día ✓'), 'No hay pedidos nuevos por revisar.')),
        h('div', { class: 'card' }, h('h2', null, 'Pagos por verificar'), porVerificar.length ? h('div', null, porVerificar.map(p => h('div', { class: 'pago' },
          h('a', { class: 'code', href: '#pedido/' + p.pedidos.id }, p.pedidos.codigo), h('span', null, p.pedidos.cliente_nombre), h('span', { class: 'num' }, A.soles(p.monto)), h('span', { class: 'muted small' }, nombreMetodo(p.metodo))))) :
          h('div', { class: 'empty' }, h('b', null, 'Sin pagos pendientes ✓'), 'Los comprobantes que envíen los clientes aparecerán aquí.'))));
  }
  const horaCorta = t => t ? new Date(t).toLocaleTimeString('es-PE', { timeZone: A.TZ, hour: '2-digit', minute: '2-digit' }) : '';
  const nombreMetodo = c => (S.metodos.find(m => m.clave === c) || {}).nombre || c;
  const nombreEmp = id => (S.empleadas.find(e => e.id === id) || {}).nombre || '';

  function tablaPedidos(rows, corta) {
    return h('div', { class: 'tbl-w' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'Pedido'), h('th', null, 'Fecha'), h('th', null, 'Cliente'), corta ? null : h('th', null, 'Celular'),
        h('th', null, 'Estado'), h('th', null, 'Pago'), h('th', { class: 'right' }, 'Total'), corta ? null : h('th', { class: 'right' }, 'Saldo'), corta ? null : h('th', null, 'Empleada'), corta ? null : h('th', null, 'Recojo'))),
      h('tbody', null, rows.map(p => h('tr', { class: 'click', tabindex: 0, onclick: () => location.hash = '#pedido/' + p.id, onkeydown: e => { if (e.key === 'Enter') location.hash = '#pedido/' + p.id; } },
        h('td', { class: 'code' }, p.codigo), h('td', { class: 'small' }, A.fechaHora(p.created_at)), h('td', null, p.cliente_nombre), corta ? null : h('td', { class: 'num' }, p.cliente_celular),
        h('td', null, bEstado(p.estado)), h('td', null, bPago(p.estado_pago)), h('td', { class: 'num right' }, A.soles(p.total), p.precio_por_confirmar ? h('div', { class: 'small muted' }, '+ por confirmar') : null),
        corta ? null : h('td', { class: 'num right' }, A.soles(p.saldo)), corta ? null : h('td', null, nombreEmp(p.empleada_id)), corta ? null : h('td', { class: 'small' }, p.fecha_recojo ? A.fechaDia(p.fecha_recojo) : '—'))))));
  }

  // ---------- Pedidos ----------
  const limpiarBusqueda = s => s.replace(/[^\p{L}\p{N}\s-]/gu, '').trim().slice(0, 40);
  async function vPedidos(P) {
    const f = { estado: P.get('estado') || 'activos', pago: P.get('pago') || '', emp: P.get('emp') || '', desde: P.get('desde') || '', hasta: P.get('hasta') || '', q: P.get('q') || '' };
    $('q').value = f.q;
    let qb = sb.from('pedidos').select('id,codigo,created_at,cliente_nombre,cliente_celular,cliente_dni,estado,estado_pago,total,total_pagado,saldo,fecha_recojo,franja_recojo,empleada_id,precio_por_confirmar,metodo_pago').order('created_at', { ascending: false }).limit(300);
    if (f.estado === 'activos') qb = qb.not('estado', 'in', '(entregado,cancelado)'); else if (f.estado !== 'todos') qb = qb.in('estado', f.estado.split(','));
    if (f.pago === 'pendiente') qb = qb.in('estado_pago', ['sin_pagar', 'pago_parcial']).not('estado', 'in', '(cancelado)'); else if (f.pago) qb = qb.eq('estado_pago', f.pago);
    if (f.emp) qb = qb.eq('empleada_id', Number(f.emp));
    if (f.desde) qb = qb.gte('created_at', f.desde + 'T00:00:00-05:00');
    if (f.hasta) qb = qb.lte('created_at', f.hasta + 'T23:59:59.999-05:00');
    const qq = limpiarBusqueda(f.q);
    if (qq) { const d = qq.replace(/\s/g, ''); qb = qb.or(['codigo.ilike.*' + qq + '*', 'cliente_nombre.ilike.*' + qq + '*', /^\d+$/.test(d) ? 'cliente_dni.ilike.*' + d + '*' : null, /^\d+$/.test(d) ? 'cliente_celular.ilike.*' + d + '*' : null].filter(Boolean).join(',')); }
    const rows = await q(qb);
    const ir = cambios => { const n = { ...f, ...cambios }; const u = new URLSearchParams(); for (const k in n) if (n[k] && !(k === 'estado' && n[k] === 'activos')) u.set(k, n[k]); location.hash = '#pedidos' + (u.toString() ? '?' + u : ''); };
    const chip = (v, t) => h('button', { class: 'chip' + (f.estado === v ? ' on' : ''), onclick: () => ir({ estado: v }) }, t);
    view().replaceChildren(
      h('div', { class: 'ph-head' }, h('h1', null, 'Pedidos'), h('span', { class: 'muted' }, rows.length + (rows.length === 300 ? '+ ' : ' ') + 'pedidos'),
        h('button', { class: 'b', onclick: () => exportarCSV(rows) }, '⬇ Exportar CSV')),
      h('div', { class: 'chips' }, chip('activos', 'En curso'), Object.entries(A.ESTADOS).map(([k, [t]]) => chip(k, t)), chip('todos', 'Todos')),
      h('div', { class: 'filters' },
        h('label', null, 'Pago', h('select', { onchange: e => ir({ pago: e.target.value }) }, h('option', { value: '' }, 'Todos'), h('option', { value: 'pendiente', selected: f.pago === 'pendiente' }, 'Pendientes de pago'),
          Object.entries(A.ESTADOS_PAGO).map(([k, [t]]) => h('option', { value: k, selected: f.pago === k }, t)))),
        h('label', null, 'Empleada', h('select', { onchange: e => ir({ emp: e.target.value }) }, h('option', { value: '' }, 'Todas'), S.empleadas.map(e => h('option', { value: e.id, selected: String(e.id) === f.emp }, e.nombre)))),
        h('label', null, 'Desde', h('input', { type: 'date', value: f.desde, onchange: e => ir({ desde: e.target.value }) })),
        h('label', null, 'Hasta', h('input', { type: 'date', value: f.hasta, onchange: e => ir({ hasta: e.target.value }) })),
        (f.q || f.pago || f.emp || f.desde || f.hasta) ? h('button', { class: 'b b-link', onclick: () => location.hash = '#pedidos' }, 'Quitar filtros') : null),
      f.q ? h('p', { class: 'muted' }, 'Resultados para “' + f.q + '”') : null,
      rows.length ? tablaPedidos(rows) : h('div', { class: 'card empty' }, h('b', null, 'No hay pedidos con estos filtros'), 'Prueba con otro estado o quita los filtros.'));
  }

  function exportarCSV(rows) {
    const cel = v => { let s = v == null ? '' : String(v); if (/^[=+\-@]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    const head = ['Código', 'Fecha', 'Cliente', 'DNI', 'Celular', 'Estado', 'Estado de pago', 'Total', 'Pagado', 'Saldo', 'Método', 'Empleada', 'Fecha de recojo'];
    const lines = rows.map(p => [p.codigo, A.fechaHora(p.created_at), p.cliente_nombre, p.cliente_dni || '', p.cliente_celular, (A.ESTADOS[p.estado] || [p.estado])[0], (A.ESTADOS_PAGO[p.estado_pago] || [''])[0],
      Number(p.total).toFixed(2), Number(p.total_pagado).toFixed(2), Number(p.saldo).toFixed(2), nombreMetodo(p.metodo_pago), nombreEmp(p.empleada_id), p.fecha_recojo || ''].map(cel).join(';'));
    const blob = new Blob(['﻿' + [head.map(cel).join(';'), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = h('a', { href: URL.createObjectURL(blob), download: 'pedidos-anamile-' + A.hoyLima() + '.csv' }); document.body.append(a); a.click(); a.remove();
    toast('Archivo descargado (' + rows.length + ' pedidos)');
  }

  // ---------- Ficha del pedido ----------
  const SIGUIENTES = {
    nuevo: [['en_revision', 'Pasar a revisión'], ['confirmado', 'Confirmar pedido', 'b-pri']],
    en_revision: [['confirmado', 'Confirmar pedido', 'b-pri']],
    confirmado: [['en_preparacion', 'En preparación']],
    asignado: [['en_preparacion', 'En preparación'], ['listo', 'Marcar como listo', 'b-ok']],
    en_preparacion: [['listo', 'Marcar como listo', 'b-ok']],
    listo: [['entregado', 'Confirmar entrega', 'b-pri']],
    cancelado: [['en_revision', 'Reabrir pedido']]
  };
  async function vFicha(id) {
    const [p, items, pagos, hist, obs] = await Promise.all([
      q(sb.from('pedidos').select('*').eq('id', id).maybeSingle()), q(sb.from('pedido_items').select('*').eq('pedido_id', id).order('id')),
      q(sb.from('pagos').select('*').eq('pedido_id', id).order('created_at')), q(sb.from('auditoria').select('created_at,actor_nombre,detalle,accion').eq('pedido_id', id).order('created_at', { ascending: false }).limit(100)),
      q(sb.from('mensajes_internos').select('*').eq('pedido_id', id).order('created_at')).catch(() => [])]);
    if (!p) { view().replaceChildren(h('div', { class: 'card empty' }, h('b', null, 'Pedido no encontrado'), h('a', { href: '#pedidos' }, 'Volver a pedidos'))); return; }
    S.ficha = { p, items, pagos };
    const cerrado = ['entregado', 'cancelado'].includes(p.estado);
    const recargar = () => vFicha(id);
    const cambiar = async (estado, texto) => {
      let nota = null, permitir = false;
      if (estado === 'cancelado') {
        const t = h('textarea', { rows: 3, maxlength: 300, placeholder: 'Ejemplo: el cliente ya no lo necesita' });
        const ok = await dialogo('Cancelar ' + p.codigo, h('div', null, h('label', null, 'Motivo de la cancelación *', t),
          Number(p.total_pagado) > 0 ? h('p', { class: 'note warn' }, 'Este pedido tiene ' + A.soles(p.total_pagado) + ' cobrados. Si devuelves el dinero, registra un reembolso en Pagos.') : null),
          [['Volver', false], ['Cancelar pedido', () => { if (!t.value.trim()) { toast('Escribe el motivo', true); return false; } return true; }, 'b-pri b-bad solid']]);
        if (!ok) return; nota = t.value.trim();
      } else if (estado === 'entregado' && (Number(p.saldo) > 0 || p.precio_por_confirmar)) {
        if (p.precio_por_confirmar) return toast('Hay productos sin precio. Fija el precio antes de entregar.', true);
        const r = await dialogo('Falta cobrar ' + A.soles(p.saldo), h('p', null, 'Antes de entregar, registra el cobro del saldo pendiente.'),
          [['Volver', false], ['Entregar con saldo pendiente (autorizado)', 'forzar', 'b-bad'], ['Registrar cobro', 'cobrar', 'b-pri']]);
        if (r === 'cobrar') return dlgPago(p, recargar, true);
        if (r !== 'forzar') return; permitir = true; nota = 'Entrega autorizada con saldo pendiente';
      } else if (!(await confirmar(texto, '¿Confirmas el cambio de estado del pedido ' + p.codigo + '?', texto))) return;
      try { await rpc('cambiar_estado_pedido', { p_pedido_id: id, p_estado: estado, p_nota: nota, p_permitir_saldo: permitir }); toast('Pedido actualizado ✓'); recargar(); } catch (e) { fallo(e); }
    };

    const acciones = h('div', null,
      h('div', { class: 'acts' },
        !cerrado ? h('button', { class: 'b b-pri b-xl', onclick: () => dlgAsignar(p, recargar) }, p.empleada_id ? '👩 Reasignar pedido' : '👩 Asignar a empleada') : null,
        (SIGUIENTES[p.estado] || []).map(([e, t, c]) => h('button', { class: 'b ' + (c || ''), onclick: () => cambiar(e, t) }, t))),
      h('div', { class: 'acts' },
        p.empleada_id ? h('button', { class: 'b', onclick: () => dlgMensajeEmpleada(p, items, true) }, '📋 Mensaje para la empleada') : null,
        !cerrado && Number(p.saldo) > 0 ? h('button', { class: 'b', onclick: () => dlgPago(p, recargar, true) }, '💵 Registrar cobro pendiente') : null,
        !cerrado ? h('button', { class: 'b b-bad', onclick: () => cambiar('cancelado') }, 'Cancelar pedido') : null));

    view().replaceChildren(
      h('div', { class: 'f-head' }, h('a', { class: 'b b-sm', href: '#pedidos' }, '← Pedidos'), h('h1', null, p.codigo), bEstado(p.estado), bPago(p.estado_pago),
        p.precio_por_confirmar ? badge('Precio por confirmar', 'revision') : null, h('span', { class: 'muted small' }, 'Recibido ' + A.fechaHora(p.created_at))),
      h('div', { class: 'grid2' },
        h('div', null,
          h('div', { class: 'card' }, h('h2', null, 'Acciones'), acciones),
          p.empleada_id ? tarjetaSeguimiento(p, obs, recargar) : null,
          h('div', { class: 'card' }, h('h2', null, 'Productos (' + items.reduce((a, i) => a + i.cantidad, 0) + ' unidades)'),
            h('ul', { class: 'items' }, items.map(i => h('li', null, h('img', { src: img(i.img), alt: '', loading: 'lazy', width: 64, height: 64 }),
              h('div', null, h('strong', null, i.descripcion), h('div', { class: 'small muted' }, i.variante_id + ' · ' + i.cantidad + (i.unidad === 'docena' ? ' docena(s)' : ' unidad(es)') + (i.es_mayor ? ' · precio por mayor' : ''))),
              h('div', { class: 'right' }, i.precio_unitario ? h('div', { class: 'num' }, A.soles(i.precio_unitario) + ' c/u') : badge('Sin precio', 'revision'),
                i.subtotal ? h('b', { class: 'num' }, A.soles(i.subtotal)) : null,
                !cerrado ? h('div', null, h('button', { class: 'b-link b small', onclick: () => dlgPrecio(i, recargar) }, i.precio_unitario ? 'Corregir precio' : 'Fijar precio')) : null))))),
          h('div', { class: 'card' }, h('h2', null, 'Historial de modificaciones'),
            hist.length ? h('ul', { class: 'hist' }, hist.map(x => h('li', null, h('time', null, A.fechaHora(x.created_at) + ' · ' + (x.actor_nombre || 'Sistema')), String(x.detalle || x.accion).replace(/^Estado: ([a-z_]+)/, (m, e) => 'Estado: ' + (A.ESTADOS[e] || [e])[0])))) : h('p', { class: 'muted' }, 'Sin cambios todavía.'))),
        h('div', null,
          h('div', { class: 'card' }, h('h2', null, 'Dinero'),
            h('div', { class: 'money3' }, h('div', null, h('span', null, 'Total'), h('b', null, A.soles(p.total))), h('div', null, h('span', null, 'Pagado (confirmado)'), h('b', null, A.soles(p.total_pagado))),
              h('div', { class: 'saldo' + (Number(p.saldo) === 0 ? ' cero' : '') }, h('span', null, 'Saldo pendiente'), h('b', null, A.soles(p.saldo)))),
            h('dl', { class: 'kv' }, h('dt', null, 'Método elegido'), h('dd', null, nombreMetodo(p.metodo_pago) || '—'), h('dt', null, 'Modalidad'), h('dd', null, A.MOD_PAGO[p.modalidad_pago] || '')),
            h('h3', { class: 'sec-t', style: 'margin-top:14px' }, 'Pagos'),
            pagos.length ? pagos.map(g => filaPago(g, recargar)) : h('p', { class: 'muted' }, 'Aún no hay pagos registrados.'),
            !cerrado || p.estado === 'cancelado' ? h('div', { class: 'acts', style: 'margin-top:12px' }, h('button', { class: 'b b-pri', onclick: () => dlgPago(p, recargar) }, '+ Registrar pago'),
              Number(p.total_pagado) > 0 ? h('button', { class: 'b', onclick: () => dlgPago(p, recargar, false, 'reembolso') }, 'Registrar reembolso') : null) : null),
          h('div', { class: 'card' }, h('h2', null, 'Cliente'),
            h('dl', { class: 'kv' }, h('dt', null, 'Nombre'), h('dd', null, p.cliente_nombre), h('dt', null, 'DNI'), h('dd', null, p.cliente_dni || '—'),
              h('dt', null, 'Celular'), h('dd', { class: 'num' }, p.cliente_celular), h('dt', null, 'Observaciones'), h('dd', null, p.observaciones || '—')),
            h('div', { class: 'acts', style: 'margin-top:12px' }, h('button', { class: 'b b-wa', onclick: () => dlgMensajeCliente(p, items, pagos) }, '💬 Escribir al cliente'),
              h('a', { class: 'b', href: '#pedidos?q=' + p.cliente_celular }, 'Ver sus pedidos'))),
          h('div', { class: 'card' }, h('h2', null, 'Entrega'),
            h('dl', { class: 'kv' }, h('dt', null, 'Modalidad'), h('dd', null, A.MOD_ENTREGA[p.modalidad_entrega] || ''),
              h('dt', null, 'Fecha de recojo'), h('dd', null, p.fecha_recojo ? A.fechaDia(p.fecha_recojo) + (p.franja_recojo ? ' ' + A.FRANJA[p.franja_recojo] : '') : 'Por coordinar'),
              h('dt', null, 'Empleada'), h('dd', null, nombreEmp(p.empleada_id) || 'Sin asignar'), h('dt', null, 'Notas internas'), h('dd', null, p.notas_internas || '—'),
              p.entregado_at ? [h('dt', null, 'Entregado'), h('dd', null, A.fechaHora(p.entregado_at))] : null, p.cancelado_motivo ? [h('dt', null, 'Motivo cancelación'), h('dd', null, p.cancelado_motivo)] : null),
            !cerrado ? h('button', { class: 'b', style: 'margin-top:12px', onclick: () => dlgRecojo(p, recargar) }, 'Editar recojo / notas') : null))));
  }

  // Seguimiento que hace la empleada desde su panel (/equipo/).
  function tarjetaSeguimiento(p, obs, recargar) {
    const paso = (ok, t, f) => h('li', { class: ok ? 'ok' : '' }, h('span', { 'aria-hidden': 'true' }, ok ? '✓' : '○'), t, f ? h('span', { class: 'small muted' }, ' · ' + A.fechaHora(f)) : null);
    return h('div', { class: 'card' + (p.entrega_solicitada_at && p.estado === 'listo' ? ' alerta' : '') }, h('h2', null, 'Seguimiento de ' + (nombreEmp(p.empleada_id) || 'la empleada')),
      p.entrega_solicitada_at && p.estado === 'listo' ? h('p', { class: 'note warn' }, '🤝 ' + nombreEmp(p.empleada_id) + ' pidió confirmar la entrega. ' + (Number(p.saldo) > 0 ? 'Falta cobrar ' + A.soles(p.saldo) + ': registra el cobro y luego confirma la entrega.' : 'El pedido está pagado: puedes confirmar la entrega.')) : null,
      h('ul', { class: 'segui' },
        paso(!!p.asignacion_confirmada_at, 'Encargo recibido', p.asignacion_confirmada_at),
        paso(['en_preparacion', 'listo', 'entregado'].includes(p.estado), 'En preparación'),
        paso(!!p.listo_at || ['listo', 'entregado'].includes(p.estado), 'Listo para recoger', p.listo_at),
        paso(!!p.cliente_llego_at, 'Cliente llegó a la tienda', p.cliente_llego_at),
        paso(!!p.entrega_solicitada_at, 'Entrega solicitada a Adriana', p.entrega_solicitada_at),
        paso(p.estado === 'entregado', 'Entrega confirmada', p.entregado_at)),
      obs.length ? h('div', { class: 'chat' }, obs.map(m => burbujaAdmin(m))) : null,
      p.estado !== 'entregado' && p.estado !== 'cancelado' ? h('button', { class: 'b', style: 'margin-top:10px', onclick: () => dlgInstruccion(p.empleada_id, { pedido: p }, recargar) }, '📌 Enviar instrucción sobre este pedido') : null);
  }

  function filaPago(g, recargar) {
    return h('div', { class: 'pago' },
      h('span', { class: 'num' }, (g.tipo === 'reembolso' ? '− ' : '') + A.soles(g.monto)), badge(PG[g.estado] + (g.tipo === 'reembolso' ? ' (reembolso)' : ''), 'pg-' + g.estado),
      h('span', { class: 'small' }, nombreMetodo(g.metodo) + (g.referencia ? ' · Op. ' + g.referencia : '')),
      h('span', { class: 'small muted' }, A.fechaHora(g.created_at) + (g.origen === 'cliente_web' ? ' · enviado por el cliente' : '')),
      g.confirmado_at ? h('span', { class: 'small muted' }, 'Confirmado ' + A.fechaHora(g.confirmado_at)) : null,
      g.motivo_anulacion ? h('span', { class: 'small muted' }, 'Motivo: ' + g.motivo_anulacion) : null,
      g.nota ? h('span', { class: 'small muted' }, g.nota) : null,
      h('span', { class: 'acts', style: 'margin-left:auto' },
        g.comprobante_path ? h('button', { class: 'b b-sm', onclick: () => verComprobante(g.comprobante_path) }, 'Ver comprobante') : null,
        g.estado === 'reportado' ? h('button', { class: 'b b-sm b-ok', onclick: async () => {
          if (!(await confirmar('Confirmar pago', 'Confirma solo si ya verificaste que ' + A.soles(g.monto) + ' llegaron a tu cuenta (' + nombreMetodo(g.metodo) + ').', 'Sí, el dinero llegó', 'b-ok'))) return;
          try { await rpc('confirmar_pago', { p_pago_id: g.id, p_monto_verificado: g.monto }); toast('Pago confirmado ✓'); recargar(); } catch (e) { fallo(e); } } }, 'Confirmar') : null,
        ['reportado', 'confirmado'].includes(g.estado) ? h('button', { class: 'b b-sm b-bad', onclick: async () => {
          const t = h('textarea', { rows: 2, maxlength: 200 });
          const ok = await dialogo(g.estado === 'reportado' ? 'Rechazar pago' : 'Anular pago confirmado', h('div', null,
            h('p', { class: 'note warn' }, 'El registro no se borra: queda en el historial como ' + (g.estado === 'reportado' ? 'rechazado' : 'anulado') + ', con tu nombre, la fecha y el motivo.'), h('label', null, 'Motivo *', t)),
            [['Volver', false], [g.estado === 'reportado' ? 'Rechazar' : 'Anular', () => { if (!t.value.trim()) { toast('Escribe el motivo', true); return false; } return true; }, 'b-pri b-bad solid']]);
          if (!ok) return;
          try { await rpc('rechazar_o_anular_pago', { p_pago_id: g.id, p_motivo: t.value.trim() }); toast('Registro actualizado'); recargar(); } catch (e) { fallo(e); } } }, g.estado === 'reportado' ? 'Rechazar' : 'Anular') : null));
  }
  async function verComprobante(path) {
    const w = window.open('', '_blank');   // se abre antes para que el navegador no lo bloquee
    if (w) w.opener = null;
    try { const r = await q(sb.storage.from('comprobantes').createSignedUrl(path, 120)); if (w) w.location = r.signedUrl; else toast('Permite las ventanas emergentes para ver el comprobante', true); }
    catch (e) { if (w) w.close(); fallo(e); }
  }

  async function dlgPago(p, recargar, esSaldo, tipo) {
    tipo = tipo || 'pago';
    const monto = h('input', { inputmode: 'decimal', value: tipo === 'pago' && Number(p.saldo) > 0 ? Number(p.saldo).toFixed(2) : '', required: true });
    const met = h('select', null, S.metodos.map(m => h('option', { value: m.clave, selected: esSaldo ? m.clave === 'efectivo' : m.clave === p.metodo_pago }, m.nombre + (m.activo ? '' : ' (inactivo)'))));
    const ref = h('input', { maxlength: 60, placeholder: 'Opcional, evita duplicados' }), nota = h('input', { maxlength: 300, placeholder: tipo === 'pago' ? (esSaldo ? 'Saldo cobrado al recoger' : 'Adelanto') : 'Motivo del reembolso' });
    const file = h('input', { type: 'file', accept: 'image/*,application/pdf' }), conf = h('input', { type: 'checkbox', checked: true });
    const ok = await dialogo(tipo === 'reembolso' ? 'Registrar reembolso · ' + p.codigo : (esSaldo ? 'Registrar cobro pendiente · ' : 'Registrar pago · ') + p.codigo, h('div', null,
      h('p', { class: 'muted small' }, 'Total ' + A.soles(p.total) + ' · Pagado ' + A.soles(p.total_pagado) + ' · Saldo ' + A.soles(p.saldo)),
      h('div', { class: 'row2' }, h('label', null, 'Monto (S/) *', monto), h('label', null, 'Método *', met)),
      h('div', { class: 'row2' }, h('label', null, 'N.º de operación', ref), h('label', null, 'Comprobante', file)),
      h('label', null, 'Nota', nota),
      h('label', { class: 'chk' }, conf, tipo === 'reembolso' ? 'Reembolso ya realizado' : 'Ya verifiqué que el dinero llegó (confirmar ahora)'),
      h('p', { class: 'note' }, 'Solo los pagos confirmados descuentan el saldo. Si no lo verificaste aún, desmarca la casilla y confírmalo después.')),
      [['Volver', false], ['Guardar', async () => {
        const m = A.montoTexto(monto.value); if (!m) { toast('Monto no válido', true); monto.focus(); return false; }
        let path = null;
        if (file.files[0]) {
          if (file.files[0].size > 5242880) { toast('El comprobante pesa más de 5 MB', true); return false; }
          path = 'admin/' + p.id + '/' + Date.now() + '.' + ((file.files[0].name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'jpg');
          await q(sb.storage.from('comprobantes').upload(path, file.files[0], { upsert: false }));
        }
        await rpc('registrar_pago', { p_pedido_id: p.id, p_monto: m, p_metodo: met.value, p_referencia: ref.value.trim() || null, p_nota: nota.value.trim() || null, p_comprobante_path: path, p_confirmar: conf.checked, p_tipo: tipo });
        return true;
      }, 'b-pri']]);
    if (ok) { toast('Pago registrado ✓'); recargar(); }
  }

  async function dlgPrecio(i, recargar) {
    const v = h('input', { inputmode: 'decimal', value: i.precio_unitario ? Number(i.precio_unitario).toFixed(2) : '' }), m = h('input', { maxlength: 200, placeholder: 'Ejemplo: precio acordado con el cliente' });
    const ok = await dialogo((i.precio_unitario ? 'Corregir precio · ' : 'Fijar precio · ') + i.variante_id, h('div', null, h('p', null, i.descripcion + ' × ' + i.cantidad),
      h('div', { class: 'row2' }, h('label', null, 'Precio unitario (S/) *', v), h('label', null, 'Motivo', m)), h('p', { class: 'note' }, 'El cambio queda registrado en el historial del pedido.')),
      [['Volver', false], ['Guardar', async () => { const x = A.montoTexto(v.value); if (!x) { toast('Precio no válido', true); return false; } await rpc('fijar_precio_item', { p_item_id: i.id, p_precio: x, p_motivo: m.value.trim() || null }); return true; }, 'b-pri']]);
    if (ok) { toast('Precio guardado ✓'); recargar(); }
  }

  async function dlgRecojo(p, recargar) {
    const f = h('input', { type: 'date', value: p.fecha_recojo || '' }), fr = h('select', null, h('option', { value: '' }, 'Cualquiera'), Object.entries(A.FRANJA).map(([k, t]) => h('option', { value: k, selected: p.franja_recojo === k }, t)));
    const n = h('textarea', { rows: 3, maxlength: 2000, value: p.notas_internas || '' });
    const ok = await dialogo('Recojo y notas · ' + p.codigo, h('div', null, h('div', { class: 'row2' }, h('label', null, 'Fecha de recojo', f), h('label', null, 'Horario', fr)), h('label', null, 'Notas internas (no las ve el cliente)', n)),
      [['Volver', false], ['Guardar', async () => { await rpc('actualizar_pedido', { p_pedido_id: p.id, p_fecha_recojo: f.value || null, p_franja: fr.value || null, p_notas_internas: n.value }); return true; }, 'b-pri']]);
    if (ok) { toast('Guardado ✓'); recargar(); }
  }

  // ---------- Asignación y mensajes ----------
  async function dlgAsignar(p, recargar) {
    const activas = S.empleadas.filter(e => e.activo);
    if (!activas.length) { toast('Primero registra a las empleadas en la sección Empleadas', true); location.hash = '#empleadas'; return; }
    const sel = h('select', null, activas.map(e => h('option', { value: e.id, selected: e.id === p.empleada_id }, e.nombre + (e.telefono ? '' : ' (sin número)'))));
    const nota = h('textarea', { rows: 2, maxlength: 300, placeholder: 'Instrucciones adicionales (opcional)' });
    const ok = await dialogo((p.empleada_id ? 'Reasignar ' : 'Asignar ') + p.codigo, h('div', null, h('label', null, 'Empleada responsable *', sel), h('label', null, 'Instrucciones', nota)),
      [['Volver', false], [p.empleada_id ? 'Reasignar' : 'Asignar', async () => { await rpc('asignar_pedido', { p_pedido_id: p.id, p_empleada_id: Number(sel.value), p_nota: nota.value.trim() || null }); return true; }, 'b-pri']]);
    if (!ok) return;
    toast('Asignación guardada ✓');
    const fresco = await q(sb.from('pedidos').select('*').eq('id', p.id).single());
    await dlgMensajeEmpleada(fresco, S.ficha.items, false, nota.value.trim());
    recargar();
  }

  function textoProductos(items, conPrecio) {
    return items.map(i => '• ' + i.cantidad + ' ' + (i.unidad === 'docena' ? (i.cantidad === 1 ? 'docena' : 'docenas') : (i.cantidad === 1 ? 'unidad' : 'unidades')) + ' de ' + i.descripcion + ' (' + i.variante_id + ')' + (conPrecio && i.subtotal ? ' = ' + A.soles(i.subtotal) : '')).join('\n');
  }
  function datosMensaje(p, items, extra) {
    const metodos = S.metodos.filter(m => m.activo && m.clave !== 'efectivo').map(m => m.nombre + (m.instrucciones ? ' (' + m.instrucciones + ')' : '')).join(' o ') || 'los medios que te indicaremos';
    return Object.assign({
      codigo: p.codigo, cliente: p.cliente_nombre, total: A.soles(p.total) + (p.precio_por_confirmar ? ' (+ productos por confirmar)' : ''), pagado: A.soles(p.total_pagado), saldo: A.soles(p.saldo),
      fecha_recojo: p.fecha_recojo ? A.fechaDia(p.fecha_recojo) + (p.franja_recojo ? ' ' + A.FRANJA[p.franja_recojo] : '') : 'por coordinar',
      empleada: nombreEmp(p.empleada_id) || 'por asignar', productos: textoProductos(items, false), web: S.config.url_web || 'https://www.importadoraanamile.com',
      direccion: S.config.direccion_recojo || '', dni_aviso: p.cliente_dni ? 'disponible en el panel autorizado' : 'no registrado', nota: '',
      metodos_pago: metodos, linea_saldo: Number(p.saldo) > 0 ? '⚠️ Saldo a pagar al recoger: ' + A.soles(p.saldo) + '\n' : '', ultimo_pago: ''
    }, extra || {});
  }
  const plantilla = k => (S.plantillas.find(t => t.clave === k) || {}).cuerpo || '';

  async function dlgMensajeEmpleada(p, items, desdeBoton, nota) {
    const emp = S.empleadas.find(e => e.id === p.empleada_id) || {};
    const ta = h('textarea', { class: 'msg', value: A.llenar(plantilla('asignacion_empleada'), datosMensaje(p, items, { nota: nota ? '📝 ' + nota + '\n' : '' })) });
    await dialogo(desdeBoton ? 'Mensaje para ' + (emp.nombre || 'la empleada') : '✓ ' + p.codigo + ' asignado a ' + (emp.nombre || ''), h('div', null,
      h('p', { class: 'muted small' }, 'Puedes revisar o ajustar el texto antes de enviarlo.'), ta,
      emp.telefono ? h('p', { class: 'note' }, 'Al presionar “Enviar por WhatsApp” se abrirá WhatsApp con el mensaje listo para ' + emp.nombre + ' (' + emp.telefono + '). El mensaje se envía solo cuando presionas Enviar en WhatsApp.')
        : h('p', { class: 'note warn' }, (emp.nombre || 'Esta empleada') + ' no tiene número registrado. Agrégalo en Empleadas para enviar por WhatsApp.')),
      [['Cerrar', null], ['📋 Copiar mensaje', async () => { await copiar(ta.value); return false; }], emp.telefono ? ['Enviar por WhatsApp ↗', () => { window.open(A.waLink(emp.telefono, ta.value), '_blank', 'noopener'); return true; }, 'b-wa'] : null].filter(Boolean));
  }

  async function dlgMensajeCliente(p, items, pagos) {
    const ult = [...(pagos || [])].reverse().find(g => g.estado === 'confirmado' && g.tipo === 'pago');
    const datos = datosMensaje(p, items, { productos: textoProductos(items, true), ultimo_pago: ult ? A.soles(ult.monto) : A.soles(p.total_pagado) });
    const sugerida = { nuevo: 'confirmacion_pedido', en_revision: 'confirmacion_pedido', confirmado: 'solicitud_pago', asignado: 'confirmacion_adelanto', en_preparacion: 'confirmacion_adelanto', listo: 'pedido_listo', entregado: 'pedido_entregado' }[p.estado] || 'confirmacion_pedido';
    const opts = S.plantillas.filter(t => t.destinatario === 'cliente' && t.uso === 'envio_manual');
    const ta = h('textarea', { class: 'msg' });
    const sel = h('select', { onchange: () => { ta.value = A.llenar(plantilla(sel.value), datos); } }, opts.map(t => h('option', { value: t.clave, selected: t.clave === (Number(p.saldo) > 0 && p.estado === 'listo' ? 'pedido_listo' : sugerida) }, t.titulo)));
    ta.value = A.llenar(plantilla(sel.value), datos);
    await dialogo('Escribir a ' + p.cliente_nombre, h('div', null, h('label', null, 'Plantilla', sel), ta,
      h('p', { class: 'note' }, 'Se abrirá WhatsApp Web en este perfil de Chrome con el texto listo para ' + p.cliente_celular + '. Revisa que estés en el número correcto y presiona Enviar en WhatsApp.')),
      [['Cerrar', null], ['📋 Copiar', async () => { await copiar(ta.value); return false; }], ['Abrir WhatsApp ↗', () => { window.open(A.waLink(p.cliente_celular, ta.value), '_blank', 'noopener'); return true; }, 'b-wa']]);
  }

  // ---------- Clientes ----------
  async function vClientes(P) {
    const s = limpiarBusqueda(P.get('q') || '');
    let qb = sb.from('clientes').select('id,nombre,dni,celular,created_at,pedidos(count)').order('created_at', { ascending: false }).limit(300);
    if (s) { const d = s.replace(/\s/g, ''); qb = qb.or(['nombre.ilike.*' + s + '*', /^\d+$/.test(d) ? 'celular.ilike.*' + d + '*' : null, /^\d+$/.test(d) ? 'dni.ilike.*' + d + '*' : null].filter(Boolean).join(',')); }
    const rows = await q(qb);
    const inp = h('input', { type: 'search', value: s, placeholder: 'Buscar por nombre, DNI o celular' });
    view().replaceChildren(h('div', { class: 'ph-head' }, h('h1', null, 'Clientes'), h('span', { class: 'muted' }, rows.length + ' clientes')),
      h('form', { class: 'filters', onsubmit: e => { e.preventDefault(); location.hash = '#clientes' + (inp.value.trim() ? '?q=' + encodeURIComponent(inp.value.trim()) : ''); } }, h('label', { style: 'flex:1;max-width:420px' }, 'Buscar', inp), h('button', { class: 'b' }, 'Buscar')),
      rows.length ? h('div', { class: 'tbl-w' }, h('table', null, h('thead', null, h('tr', null, ['Nombre', 'DNI', 'Celular', 'Pedidos', 'Cliente desde', ''].map(t => h('th', null, t)))),
        h('tbody', null, rows.map(c => h('tr', { class: 'click', onclick: () => location.hash = '#pedidos?estado=todos&q=' + c.celular },
          h('td', null, c.nombre), h('td', null, c.dni || '—'), h('td', { class: 'num' }, c.celular), h('td', null, String((c.pedidos[0] || {}).count || 0)), h('td', { class: 'small' }, A.fechaCorta(c.created_at)),
          h('td', null, h('a', { class: 'b b-sm b-wa', href: A.waLink(c.celular), target: '_blank', rel: 'noopener', onclick: e => e.stopPropagation() }, 'WhatsApp'))))))) :
        h('div', { class: 'card empty' }, h('b', null, 'Aún no hay clientes'), 'Se registran automáticamente con su primer pedido en la web.'));
  }

  // ---------- Pagos ----------
  async function vPagos(P) {
    const est = P.get('estado') || 'reportado';
    let qb = sb.from('pagos').select('*,pedidos(id,codigo,cliente_nombre,saldo)').order('created_at', { ascending: false }).limit(300);
    if (est !== 'todos') qb = qb.eq('estado', est);
    const rows = await q(qb);
    const chip = (v, t) => h('a', { class: 'chip' + (est === v ? ' on' : ''), href: '#pagos?estado=' + v }, t);
    view().replaceChildren(h('div', { class: 'ph-head' }, h('h1', null, 'Pagos'), h('span', { class: 'muted' }, rows.length + ' registros')),
      h('div', { class: 'chips' }, chip('reportado', 'Por verificar'), chip('confirmado', 'Confirmados'), chip('rechazado', 'Rechazados'), chip('anulado', 'Anulados'), chip('todos', 'Todos')),
      h('p', { class: 'note' }, 'Para confirmar, rechazar o anular un pago, abre el pedido: ahí ves el comprobante, el total y el saldo. Ningún pago se borra; las correcciones quedan en el historial.'),
      rows.length ? h('div', { class: 'tbl-w' }, h('table', null, h('thead', null, h('tr', null, ['Fecha', 'Pedido', 'Cliente', 'Monto', 'Método', 'Operación', 'Estado', 'Origen'].map(t => h('th', null, t)))),
        h('tbody', null, rows.map(g => h('tr', { class: 'click', onclick: () => location.hash = '#pedido/' + g.pedidos.id },
          h('td', { class: 'small' }, A.fechaHora(g.created_at)), h('td', { class: 'code' }, g.pedidos.codigo), h('td', null, g.pedidos.cliente_nombre),
          h('td', { class: 'num' }, (g.tipo === 'reembolso' ? '− ' : '') + A.soles(g.monto)), h('td', null, nombreMetodo(g.metodo)), h('td', null, g.referencia || '—'),
          h('td', null, badge(PG[g.estado], 'pg-' + g.estado)), h('td', { class: 'small' }, g.origen === 'cliente_web' ? 'Cliente (web)' : 'Panel')))))) :
        h('div', { class: 'card empty' }, h('b', null, 'Nada por aquí'), est === 'reportado' ? 'No hay pagos pendientes de verificar.' : 'No hay pagos en este estado.'));
  }

  // ---------- Productos ----------
  async function vProductos() {
    const rows = await q(sb.from('catalogo_variantes').select('*').order('categoria').order('producto_id').limit(2000));
    const inp = h('input', { type: 'search', placeholder: 'Filtrar por código o nombre' }), tb = h('tbody');
    const pintar = () => { const s = inp.value.trim().toLowerCase(); tb.replaceChildren(...rows.filter(r => !s || (r.variante_id + ' ' + r.nombre + ' ' + r.etiqueta).toLowerCase().includes(s)).slice(0, 400).map(r => h('tr', null,
      h('td', null, h('img', { src: img(r.img), alt: '', width: 40, height: 40, loading: 'lazy', style: 'border-radius:8px;object-fit:cover' })), h('td', { class: 'code' }, r.variante_id),
      h('td', null, r.nombre + (r.etiqueta ? ' · ' + r.etiqueta : '')), h('td', null, r.categoria), h('td', { class: 'num' }, r.precio ? A.soles(r.precio) : '—'), h('td', { class: 'num' }, r.precio_mayor ? A.soles(r.precio_mayor) : '—'),
      h('td', null, !r.activo ? badge('Retirado', 'entregado') : r.agotado ? badge('Agotado', 'cancelado') : badge('Disponible', 'listo'))))); };
    inp.oninput = pintar;
    view().replaceChildren(h('div', { class: 'ph-head' }, h('h1', null, 'Productos'), h('span', { class: 'muted' }, rows.filter(r => r.activo).length + ' variantes activas'),
      h('button', { class: 'b b-pri', onclick: async () => { await sincronizarCatalogo(true); vProductos(); } }, '↻ Sincronizar con la web')),
      h('p', { class: 'note' }, 'Los productos, precios y agotados se editan como siempre con el Editor de productos y se publican en la web. Este panel copia ese catálogo automáticamente cada vez que ingresas, para que el servidor calcule los precios de los pedidos. Nunca borra productos: los que salen de la web quedan como “Retirado” para conservar los pedidos antiguos.'),
      h('div', { class: 'filters' }, h('label', { style: 'flex:1;max-width:420px' }, 'Buscar', inp)),
      h('div', { class: 'tbl-w' }, h('table', null, h('thead', null, h('tr', null, ['', 'Código', 'Producto', 'Categoría', 'Precio', 'Por mayor', 'Estado'].map(t => h('th', null, t)))), tb)));
    pintar();
  }

  // ---------- Empleadas ----------
  async function vEmpleadas() {
    const [emps, cuentas] = await Promise.all([q(sb.from('empleadas').select('*').order('nombre')), rpc('cuentas_empleadas').catch(() => [])]);
    S.empleadas = emps; const cta = {}; (cuentas || []).forEach(c => { cta[c.empleada_id] = c; });
    const darAcceso = async e => {
      const em = h('input', { type: 'email', autocomplete: 'off', placeholder: 'correo de ' + e.nombre });
      const ok = await dialogo('Acceso al panel del equipo · ' + e.nombre, h('div', null,
        h('ol', { class: 'small' }, h('li', null, 'En Supabase → Authentication → Users → Add user → Create new user: escribe el correo de ' + e.nombre + ', una contraseña temporal de al menos 10 caracteres y marca «Auto Confirm User».'),
          h('li', null, 'Escribe aquí ese mismo correo y presiona «Dar acceso».'), h('li', null, 'Entrégale a ' + e.nombre + ' su correo y contraseña temporal en persona. Ella ingresa en importadoraanamile.com/equipo/ y la cambia en «Mi cuenta».')),
        h('label', null, 'Correo de la cuenta *', em)),
        [['Volver', false], ['Dar acceso', async () => { if (!/^\S+@\S+\.\S+$/.test(em.value.trim())) { toast('Escribe un correo válido', true); return false; } await rpc('vincular_cuenta_empleada', { p_empleada_id: e.id, p_email: em.value.trim() }); return true; }, 'b-pri']]);
      if (ok) { toast('Acceso activado para ' + e.nombre + ' ✓'); vEmpleadas(); }
    };
    const quitarAcceso = async e => {
      if (!(await confirmar('Quitar acceso a ' + e.nombre, e.nombre + ' ya no podrá ingresar al panel del equipo. Sus pedidos, mensajes e historial se conservan.', 'Quitar acceso', 'b-pri b-bad solid'))) return;
      try { await rpc('desvincular_cuenta_empleada', { p_empleada_id: e.id }); toast('Acceso retirado'); vEmpleadas(); } catch (er) { fallo(er); }
    };
    const editar = async e => {
      e = e || {}; const n = h('input', { value: e.nombre || '', maxlength: 80 }), t = h('input', { value: e.telefono || '', inputmode: 'tel', placeholder: '9XX XXX XXX' }), a = h('input', { type: 'checkbox', checked: e.id ? e.activo : true });
      const ok = await dialogo(e.id ? 'Editar empleada' : 'Nueva empleada', h('div', null, h('label', null, 'Nombre *', n), h('label', null, 'Celular (WhatsApp)', t), h('label', { class: 'chk' }, a, 'Activa (puede recibir pedidos)')),
        [['Volver', false], ['Guardar', async () => {
          const tel = t.value.replace(/\D/g, '').replace(/^51(?=9\d{8}$)/, '');
          if (n.value.trim().length < 2) { toast('Escribe el nombre', true); return false; }
          if (tel && !/^9\d{8}$/.test(tel)) { toast('El celular debe tener 9 dígitos y empezar con 9', true); return false; }
          const row = { nombre: n.value.trim(), telefono: tel || null, activo: a.checked };
          await q(e.id ? sb.from('empleadas').update(row).eq('id', e.id) : sb.from('empleadas').insert(row)); return true;
        }, 'b-pri']]);
      if (ok) { toast('Guardado ✓'); vEmpleadas(); }
    };
    view().replaceChildren(h('div', { class: 'ph-head' }, h('h1', null, 'Empleadas'), h('button', { class: 'b b-pri', onclick: () => editar() }, '+ Agregar empleada')),
      S.empleadas.length ? h('div', { class: 'tbl-w' }, h('table', null, h('thead', null, h('tr', null, ['Nombre', 'Celular', 'Estado', 'Usuario del panel', ''].map(x => h('th', null, x)))),
        h('tbody', null, S.empleadas.map(e => h('tr', null, h('td', null, h('b', null, e.nombre)), h('td', { class: 'num' }, e.telefono || '—'), h('td', null, e.activo ? badge('Activa', 'listo') : badge('Inactiva', 'entregado')),
          h('td', { class: 'small' }, e.user_id ? [h('div', null, '✓ ' + ((cta[e.id] || {}).email || 'Enlazado')), h('button', { class: 'b-link b small', onclick: () => quitarAcceso(e) }, 'Quitar acceso')]
            : h('button', { class: 'b b-sm', onclick: () => darAcceso(e) }, '🔑 Dar acceso al panel')),
          h('td', { class: 'right' }, h('button', { class: 'b b-sm', onclick: () => editar(e) }, 'Editar'), ' ', e.telefono ? h('a', { class: 'b b-sm b-wa', href: A.waLink(e.telefono), target: '_blank', rel: 'noopener' }, 'WhatsApp') : null)))))) :
        h('div', { class: 'card empty' }, h('b', null, 'Registra a las cuatro empleadas'), 'Con su nombre y celular podrás asignarles pedidos y enviarles las instrucciones por WhatsApp.'),
      h('p', { class: 'note' }, 'Cada empleada ingresa desde su celular en importadoraanamile.com/equipo/ con su propio correo y contraseña. Solo ve los pedidos y videollamadas que tú le asignes, el saldo sin poder cambiarlo y tus mensajes. No puede cambiar precios, confirmar pagos, entregar, eliminar pedidos ni ver ventas. Si desactivas a una empleada o le quitas el acceso, deja de entrar al instante.'));
  }

  // ---------- Centro de WhatsApp ----------
  async function vWhatsapp() {
    await cargarBase();
    const web = S.config.url_web || 'https://www.importadoraanamile.com';
    const editarNum = async n => {
      const et = h('input', { value: n.etiqueta, maxlength: 60 }), tel = h('input', { value: n.telefono, inputmode: 'tel' }), pc = h('input', { value: n.perfil_chrome || '', maxlength: 60, placeholder: 'Ejemplo: Anamile 1 – Exhibidores' });
      const emp = h('select', null, h('option', { value: '' }, 'Sin asignar'), S.empleadas.map(e => h('option', { value: e.id, selected: e.id === n.empleada_id }, e.nombre)));
      const ok = await dialogo('Número de WhatsApp', h('div', null, h('label', null, 'Área / etiqueta *', et), h('label', null, 'Número *', tel), h('label', null, 'Empleada responsable', emp), h('label', null, 'Nombre del perfil de Chrome', pc)),
        [['Volver', false], ['Guardar', async () => {
          const t = tel.value.replace(/\D/g, '').replace(/^51(?=9\d{8}$)/, ''); if (!/^9\d{8}$/.test(t)) { toast('Número no válido (9 dígitos, empieza con 9)', true); return false; }
          await q(sb.from('whatsapp_numeros').update({ etiqueta: et.value.trim(), telefono: t, empleada_id: emp.value ? Number(emp.value) : null, perfil_chrome: pc.value.trim() || null }).eq('id', n.id)); return true;
        }, 'b-pri']]);
      if (ok) { toast('Guardado ✓'); vWhatsapp(); }
    };
    const tarjetas = S.numeros.map(n => h('div', { class: 'card' },
      h('h2', null, n.etiqueta), h('p', { class: 'num', style: 'font-size:20px;font-weight:800;margin:0' }, n.telefono.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3')),
      h('p', { class: 'small muted' }, 'Responsable: ' + (nombreEmp(n.empleada_id) || 'sin asignar') + (n.perfil_chrome ? ' · Perfil Chrome: ' + n.perfil_chrome : '')),
      h('div', { class: 'acts' }, h('a', { class: 'b b-wa b-sm', href: 'https://web.whatsapp.com/', target: '_blank', rel: 'noopener' }, 'Abrir WhatsApp Web'),
        h('button', { class: 'b b-sm', onclick: () => copiar(A.waLink(n.telefono)) }, 'Copiar enlace wa.me'), h('button', { class: 'b b-sm', onclick: () => editarNum(n) }, 'Editar'))));
    const plantillas = S.plantillas.map(t => {
      const ta = h('textarea', { rows: Math.min(12, t.cuerpo.split('\n').length + 1), value: t.cuerpo, maxlength: 3000 });
      return h('div', { class: 'tpl' }, h('h3', null, t.titulo, h('span', { class: 'tag ' + (t.uso === 'envio_manual' ? 'man' : 'auto') }, t.uso === 'envio_manual' ? 'Envío manual desde el panel' : 'Respuesta automática de WhatsApp Business'),
        h('span', { class: 'tag man' }, 'Para: ' + t.destinatario)), ta,
        h('div', { class: 'acts', style: 'margin-top:8px' },
          h('button', { class: 'b b-sm b-pri', onclick: async () => { try { await q(sb.from('plantillas_whatsapp').update({ cuerpo: ta.value, updated_at: new Date().toISOString() }).eq('clave', t.clave)); t.cuerpo = ta.value; toast('Plantilla guardada ✓'); } catch (e) { fallo(e); } } }, 'Guardar'),
          h('button', { class: 'b b-sm', onclick: () => copiar(A.llenar(ta.value, { web, direccion: S.config.direccion_recojo || '' })) }, 'Copiar texto')));
    });
    view().replaceChildren(
      h('div', { class: 'ph-head' }, h('h1', null, 'Centro de WhatsApp'),
        h('button', { class: 'b', onclick: () => copiar(web) }, '🔗 Copiar enlace del catálogo'),
        h('button', { class: 'b', onclick: () => copiar(A.llenar(plantilla('bienvenida'), { web })) }, '📋 Copiar bienvenida')),
      h('div', { class: 'note' }, h('b', null, 'Cómo funciona hoy: '), 'cada número se abre en su propio perfil de Google Chrome con WhatsApp Web (dispositivo vinculado), así las empleadas siguen usando el mismo número en su celular. ',
        'Este panel no lee ni envía mensajes por su cuenta: prepara los textos y abre WhatsApp con el mensaje listo; el envío lo confirmas tú presionando Enviar. ',
        'No usamos herramientas no oficiales para no arriesgar el bloqueo de los números. Una bandeja unificada real requiere la API oficial de WhatsApp Business Platform (de pago por conversación), que evaluaremos en la Fase 4.'),
      h('h2', { class: 'sec-t' }, 'Los cuatro números'), h('div', { class: 'wa-grid' }, tarjetas),
      h('div', { class: 'card', style: 'margin-top:16px' }, h('h2', null, 'Configurar perfiles de Chrome (una sola vez)'),
        h('ol', null, h('li', null, 'En Chrome, haz clic en tu foto (arriba a la derecha) → “Agregar” → crea un perfil por número, por ejemplo “Anamile 1 – Exhibidores”.'),
          h('li', null, 'En cada perfil abre web.whatsapp.com y escanea el código QR desde el celular de ese número (WhatsApp Business → Dispositivos vinculados → Vincular un dispositivo).'),
          h('li', null, 'Abre este panel en el perfil que prefieras. Los botones “Abrir WhatsApp” abren el chat en el perfil donde estás: verifica que sea el número correcto antes de enviar.'),
          h('li', null, 'Respuestas automáticas: en la app WhatsApp Business del celular → Herramientas para la empresa → “Mensaje de bienvenida” y “Mensaje de ausencia”. Pega ahí las plantillas marcadas como automáticas.'))),
      h('div', { class: 'card' }, h('h2', null, 'Plantillas de mensajes'),
        h('p', { class: 'muted small' }, 'Variables disponibles: {cliente} {codigo} {productos} {total} {pagado} {saldo} {fecha_recojo} {empleada} {direccion} {web} {metodos_pago} {linea_saldo} {ultimo_pago} {dni_aviso} {nota}. Se completan solas con los datos del pedido.'),
        plantillas));
  }

  // ---------- Videollamadas ----------
  const EST_V = { pendiente: ['Pendiente', 'revision'], asignada: ['Asignada', 'asignado'], en_atencion: ['En atención', 'confirmado'], finalizada: ['Finalizada', 'entregado'], cancelada: ['Cancelada', 'cancelado'] };
  const bVid = e => badge(...(EST_V[e] || [e, '']));
  const horarioVid = v => [v.fecha_preferida ? A.fechaDia(v.fecha_preferida) : null, v.franja ? A.FRANJA[v.franja] : null, v.horario_texto].filter(Boolean).join(' · ') || 'Cualquier horario';
  async function vVideollamadas(P) {
    const est = P.get('estado') || 'pendiente';
    let qb = sb.from('videollamadas').select('*').order('created_at', { ascending: false }).limit(300);
    if (est !== 'todos') qb = qb.in('estado', est.split(','));
    const rows = await q(qb);
    const chip = (v, t) => h('a', { class: 'chip' + (est === v ? ' on' : ''), href: '#videollamadas?estado=' + v }, t);
    view().replaceChildren(h('div', { class: 'ph-head' }, h('h1', null, 'Videollamadas'), h('span', { class: 'muted' }, rows.length + ' solicitudes')),
      h('div', { class: 'chips' }, chip('pendiente', 'Pendientes'), chip('asignada,en_atencion', 'Asignadas / en atención'), chip('finalizada', 'Finalizadas'), chip('cancelada', 'Canceladas'), chip('todos', 'Todas')),
      h('p', { class: 'note' }, 'Los clientes las piden con el botón «Solicitar videollamada» del catálogo. Asígnalas a una empleada disponible: ella las verá en su celular y llamará al cliente por videollamada de WhatsApp desde el número oficial. Nada se llama ni se envía automáticamente.'),
      rows.length ? h('div', { class: 'tbl-w' }, h('table', null, h('thead', null, h('tr', null, ['Código', 'Recibida', 'Cliente', 'WhatsApp', 'Quiere ver', 'Horario', 'Estado', 'Empleada'].map(t => h('th', null, t)))),
        h('tbody', null, rows.map(v => h('tr', { class: 'click', tabindex: 0, onclick: () => dlgVideo(v), onkeydown: e => { if (e.key === 'Enter') dlgVideo(v); } },
          h('td', { class: 'code' }, v.codigo), h('td', { class: 'small' }, A.fechaHora(v.created_at)), h('td', null, v.nombre), h('td', { class: 'num' }, v.celular),
          h('td', null, v.categoria), h('td', { class: 'small' }, horarioVid(v)), h('td', null, bVid(v.estado), v.estado === 'asignada' && !v.recepcion_confirmada_at ? h('div', { class: 'small muted' }, 'sin confirmar') : null),
          h('td', null, nombreEmp(v.empleada_id) || '—')))))) :
        h('div', { class: 'card empty' }, h('b', null, est === 'pendiente' ? 'No hay videollamadas pendientes ✓' : 'Nada por aquí'), 'Las solicitudes de la web aparecerán aquí y te llegará un aviso.'));
  }
  async function dlgVideo(v) {
    const [hist, msgs] = await Promise.all([
      q(sb.from('auditoria').select('created_at,actor_nombre,detalle').eq('entidad', 'videollamada').eq('entidad_id', String(v.id)).order('created_at', { ascending: false }).limit(50)).catch(() => []),
      q(sb.from('mensajes_internos').select('*').eq('videollamada_id', v.id).order('created_at')).catch(() => [])]);
    const recargar = () => ruta();
    const otro = async fn => { $('dlg').close(); await fn(); };
    const activas = S.empleadas.filter(e => e.activo);
    const acciones = [];
    if (['pendiente', 'asignada'].includes(v.estado)) acciones.push(h('button', { class: 'b b-pri', type: 'button', onclick: () => otro(async () => {
      if (!activas.length) return toast('Primero registra a las empleadas', true);
      const sel = h('select', null, activas.map(e => h('option', { value: e.id, selected: e.id === v.empleada_id }, e.nombre + (e.user_id ? '' : ' (sin acceso al panel)'))));
      const nota = h('textarea', { rows: 2, maxlength: 500, placeholder: 'Instrucciones para la empleada (opcional)' });
      const ok = await dialogo((v.empleada_id ? 'Reasignar ' : 'Asignar ') + v.codigo, h('div', null, h('label', null, 'Empleada *', sel), h('label', null, 'Instrucciones', nota)),
        [['Volver', false], ['Asignar', async () => { await rpc('asignar_videollamada', { p_id: v.id, p_empleada_id: Number(sel.value), p_nota: nota.value.trim() || null }); return true; }, 'b-pri']]);
      if (ok) { toast('Videollamada asignada ✓'); recargar(); }
    }) }, v.empleada_id ? '👩 Reasignar' : '👩 Asignar a empleada'));
    const cambiar = (estado, txt, cls, pideNota) => h('button', { class: 'b ' + (cls || ''), type: 'button', onclick: () => otro(async () => {
      const t = h('textarea', { rows: 2, maxlength: 300 });
      const ok = await dialogo(txt + ' · ' + v.codigo, h('div', null, h('label', null, (estado === 'cancelada' ? 'Motivo *' : 'Nota (opcional)'), t)),
        [['Volver', false], [txt, async () => { if (estado === 'cancelada' && !t.value.trim()) { toast('Escribe el motivo', true); return false; } await rpc('cambiar_estado_videollamada', { p_id: v.id, p_estado: estado, p_nota: t.value.trim() || null }); return true; }, 'b-pri']]);
      if (ok) { toast('Videollamada actualizada ✓'); recargar(); }
    }) }, txt);
    if (v.estado === 'asignada') acciones.push(cambiar('en_atencion', 'Marcar en atención'), cambiar('pendiente', 'Quitar asignación'));
    if (['asignada', 'en_atencion'].includes(v.estado)) acciones.push(cambiar('finalizada', 'Finalizar', 'b-ok'));
    if (v.estado === 'en_atencion') acciones.push(cambiar('asignada', 'Volver a asignada'));
    if (['pendiente', 'asignada', 'en_atencion'].includes(v.estado)) acciones.push(cambiar('cancelada', 'Cancelar', 'b-bad'));
    if (v.estado === 'cancelada') acciones.push(cambiar('pendiente', 'Reabrir'));
    if (v.empleada_id && ['asignada', 'en_atencion'].includes(v.estado)) acciones.push(h('button', { class: 'b', type: 'button', onclick: () => otro(() => dlgInstruccion(v.empleada_id, { video: v }, recargar)) }, '📌 Instrucción a la empleada'));
    const txtCliente = A.llenar(plantilla('solicitud_videollamada'), { cliente: v.nombre.split(' ')[0] });
    acciones.push(h('a', { class: 'b b-wa', href: A.waLink(v.celular, txtCliente), target: '_blank', rel: 'noopener' }, '💬 Escribir al cliente'));
    await dialogo('🎥 ' + v.codigo + ' · ' + v.nombre, h('div', null,
      h('p', null, bVid(v.estado), ' ', v.empleada_id ? 'Responsable: ' + nombreEmp(v.empleada_id) + (v.recepcion_confirmada_at ? ' (confirmó ' + A.fechaHora(v.recepcion_confirmada_at) + ')' : ' (aún no confirma)') : 'Sin asignar'),
      h('dl', { class: 'kv' }, h('dt', null, 'WhatsApp'), h('dd', { class: 'num' }, v.celular), h('dt', null, 'Quiere ver'), h('dd', null, v.categoria), h('dt', null, 'Motivo'), h('dd', null, v.motivo),
        h('dt', null, 'Horario'), h('dd', null, horarioVid(v)), h('dt', null, 'Recibida'), h('dd', null, A.fechaHora(v.created_at)),
        v.resultado ? [h('dt', null, 'Resultado'), h('dd', null, v.resultado)] : null, v.motivo_cancelacion ? [h('dt', null, 'Motivo cancelación'), h('dd', null, v.motivo_cancelacion)] : null),
      h('div', { class: 'acts', style: 'margin:12px 0' }, acciones),
      msgs.length ? [h('h3', { class: 'sec-t' }, 'Mensajes sobre esta videollamada'), h('div', { class: 'chat' }, msgs.map(burbujaAdmin))] : null,
      hist.length ? [h('h3', { class: 'sec-t' }, 'Historial'), h('ul', { class: 'hist' }, hist.map(x => h('li', null, h('time', null, A.fechaHora(x.created_at) + ' · ' + (x.actor_nombre || 'Sistema')), x.detalle)))] : null),
      [['Cerrar', null]]);
  }

  // ---------- Comunicación interna ----------
  const KIND = { instruccion: '📌 Instrucción', inconveniente: '⚠️ Inconveniente', observacion: '🗒️ Observación', respuesta: '↩︎ Respuesta' };
  function burbujaAdmin(m) {
    return h('div', { class: 'bub ' + m.tipo + (m.de_admin ? ' yo' : '') },
      KIND[m.tipo] ? h('span', { class: 'kind' }, KIND[m.tipo]) : null,
      m.pedido_id ? h('a', { class: 'ref', href: '#pedido/' + m.pedido_id }, m.pedido_codigo || 'Pedido') : null,
      m.videollamada_id ? h('span', { class: 'ref' }, 'Videollamada') : null, m.pedido_id || m.videollamada_id ? ' ' : null,
      m.texto,
      h('small', null, (m.autor_nombre || (m.de_admin ? 'Adriana' : nombreEmp(m.empleada_id))) + ' · ' + A.fechaHora(m.created_at) + (m.de_admin ? (m.leido_at ? ' · leído ✓' : ' · no leído') : '')),
      m.requiere_confirmacion ? h('small', null, m.confirmado_at ? '✅ Confirmada ' + A.fechaHora(m.confirmado_at) : '⏳ Esperando confirmación') : null);
  }
  async function dlgInstruccion(empId, ctx, recargar) {
    const t = h('textarea', { rows: 3, maxlength: 1000, placeholder: 'Ejemplo: revisa que el joyero sea el color rosado antes de entregar' });
    const c = h('input', { type: 'checkbox', checked: true });
    const ref = ctx.pedido ? ' · ' + ctx.pedido.codigo : ctx.video ? ' · ' + ctx.video.codigo : '';
    const ok = await dialogo('Instrucción para ' + nombreEmp(empId) + ref, h('div', null, h('label', null, 'Instrucción *', t), h('label', { class: 'chk' }, c, 'Pedir que confirme que la leyó'),
      h('p', { class: 'note' }, 'Le llegará un aviso en su panel. Queda guardada en Comunicación y en el historial.')),
      [['Volver', false], ['Enviar', async () => { if (!t.value.trim()) { toast('Escribe la instrucción', true); return false; }
        await rpc('enviar_mensaje_interno', { p_empleada_id: empId, p_texto: t.value.trim(), p_tipo: 'instruccion', p_pedido_id: ctx.pedido ? ctx.pedido.id : null, p_videollamada_id: ctx.video ? ctx.video.id : null, p_requiere_confirmacion: c.checked }); return true; }, 'b-pri']]);
    if (ok) { toast('Instrucción enviada ✓'); if (recargar) recargar(); }
  }
  async function vComunicacion(empId) {
    S.empleadas = await q(sb.from('empleadas').select('*').order('nombre'));
    const noLeidos = await q(sb.from('mensajes_internos').select('empleada_id').eq('de_admin', false).is('leido_at', null).limit(1000));
    const cuenta = {}; noLeidos.forEach(m => { cuenta[m.empleada_id] = (cuenta[m.empleada_id] || 0) + 1; });
    const lista = S.empleadas.filter(e => e.activo || cuenta[e.id]);
    if (!lista.length) { view().replaceChildren(h('div', { class: 'ph-head' }, h('h1', null, 'Comunicación')), h('div', { class: 'card empty' }, h('b', null, 'Registra primero a las empleadas'), h('a', { href: '#empleadas' }, 'Ir a Empleadas'))); return; }
    const sel = lista.find(e => e.id === empId) || lista.find(e => cuenta[e.id]) || lista[0];
    const msgs = (await q(sb.from('mensajes_internos').select('*').eq('empleada_id', sel.id).order('created_at', { ascending: false }).limit(200))).reverse();
    const codigos = {};
    const ids = [...new Set(msgs.filter(m => m.pedido_id).map(m => m.pedido_id))];
    if (ids.length) (await q(sb.from('pedidos').select('id,codigo').in('id', ids)).catch(() => [])).forEach(p => { codigos[p.id] = p.codigo; });
    msgs.forEach(m => { m.pedido_codigo = codigos[m.pedido_id]; });
    if (cuenta[sel.id]) rpc('marcar_mensajes_leidos', { p_empleada_id: sel.id }).then(revisarNotificaciones).catch(() => { });
    const ta = h('textarea', { rows: 3, maxlength: 1000, placeholder: 'Escribe a ' + sel.nombre + '…' });
    const tipo = h('select', null, h('option', { value: 'mensaje' }, '💬 Mensaje'), h('option', { value: 'instruccion' }, '📌 Instrucción'));
    const conf = h('input', { type: 'checkbox' }), cod = h('input', { maxlength: 12, placeholder: 'ANA-000123 (opcional)' });
    const enviar = h('button', { class: 'b b-pri', onclick: async () => {
      if (!ta.value.trim()) return toast('Escribe el mensaje', true);
      enviar.disabled = true;
      try {
        let pid = null;
        if (cod.value.trim()) { const p = await q(sb.from('pedidos').select('id').eq('codigo', cod.value.trim().toUpperCase()).maybeSingle()); if (!p) { toast('No existe el pedido ' + cod.value.trim(), true); return; } pid = p.id; }
        await rpc('enviar_mensaje_interno', { p_empleada_id: sel.id, p_texto: ta.value.trim(), p_tipo: tipo.value, p_pedido_id: pid, p_videollamada_id: null, p_requiere_confirmacion: tipo.value === 'instruccion' && conf.checked });
        toast('Enviado ✓'); vComunicacion(sel.id);
      } catch (e) { fallo(e); } finally { enviar.disabled = false; }
    } }, 'Enviar');
    view().replaceChildren(h('div', { class: 'ph-head' }, h('h1', null, 'Comunicación con el equipo')),
      h('div', { class: 'com' },
        h('div', { class: 'com-l' }, lista.map(e => h('a', { class: 'com-e' + (e.id === sel.id ? ' on' : ''), href: '#comunicacion/' + e.id }, h('b', null, e.nombre),
          cuenta[e.id] ? h('span', { class: 'mcnt' }, String(cuenta[e.id])) : null, e.user_id ? null : h('small', { class: 'muted' }, 'sin acceso al panel')))),
        h('div', { class: 'card com-r' }, h('h2', null, sel.nombre),
          !sel.user_id ? h('p', { class: 'note warn' }, sel.nombre + ' todavía no tiene acceso al panel del equipo: dale acceso en Empleadas para que vea tus mensajes.') : null,
          h('div', { class: 'chat', id: 'chat' }, msgs.length ? msgs.map(burbujaAdmin) : h('p', { class: 'muted' }, 'Aún no hay mensajes. Escribe una instrucción o un mensaje.')),
          h('div', { class: 'composer-a' }, ta, h('div', { class: 'acts' }, tipo, h('label', { class: 'chk', style: 'margin:0' }, conf, 'Pedir confirmación'), h('label', { style: 'margin:0;flex:1;min-width:160px' }, cod), enviar)))));
    const ch = $('chat'); if (ch) ch.scrollTop = ch.scrollHeight;
  }

  // ---------- Configuración ----------
  async function vConfig() {
    await cargarBase();
    const metodos = S.metodos.map(m => {
      const a = h('input', { type: 'checkbox', checked: m.activo }), rc = h('input', { type: 'checkbox', checked: m.requiere_comprobante }), ins = h('input', { value: m.instrucciones, maxlength: 600, placeholder: 'Ejemplo: Yape al 9XX XXX XXX a nombre de …' });
      return h('div', { class: 'tpl' }, h('h3', null, m.nombre), h('label', null, 'Datos para pagar (se muestran al cliente)', ins),
        h('div', { class: 'acts' }, h('label', { class: 'chk' }, a, 'Activo en la web'), h('label', { class: 'chk' }, rc, 'Pide comprobante'),
          h('button', { class: 'b b-sm b-pri', onclick: async () => { try { await q(sb.from('metodos_pago').update({ activo: a.checked, requiere_comprobante: rc.checked, instrucciones: ins.value.trim() }).eq('clave', m.clave)); toast('Guardado ✓'); } catch (e) { fallo(e); } } }, 'Guardar')));
    });
    const act = h('input', { type: 'checkbox', checked: S.config.pedidos_web_activos !== false });
    const son = h('input', { type: 'checkbox', checked: S.sonido, onchange: e => { S.sonido = e.target.checked; localStorage.setItem('anamile_sonido', S.sonido ? '1' : '0'); if (S.sonido) beep(); } });
    const p1 = h('input', { type: 'password', autocomplete: 'new-password', minlength: 10 }), p2 = h('input', { type: 'password', autocomplete: 'new-password' });
    view().replaceChildren(h('div', { class: 'ph-head' }, h('h1', null, 'Configuración')),
      h('div', { class: 'grid2' },
        h('div', null, h('div', { class: 'card' }, h('h2', null, 'Métodos de pago'), h('p', { class: 'muted small' }, 'Los pagos de Yape, Plin y transferencias los confirmas tú al verificar tu cuenta: la web nunca marca un pedido como pagado por sí sola.'), metodos)),
        h('div', null,
          h('div', { class: 'card' }, h('h2', null, 'Pedidos en la web'),
            h('label', { class: 'chk' }, act, 'Aceptar pedidos en línea'),
            h('p', { class: 'muted small' }, 'Si lo desactivas, la web deriva a los clientes a WhatsApp como antes.'),
            h('button', { class: 'b b-sm b-pri', onclick: async () => { try { await q(sb.from('configuracion').update({ valor: act.checked }).eq('clave', 'pedidos_web_activos')); toast('Guardado ✓'); } catch (e) { fallo(e); } } }, 'Guardar'),
            h('p', { class: 'muted small' }, 'Precio por mayor desde ' + (S.config.min_mayor || 2) + ' unidades en total (se toma automáticamente de productos.js).')),
          h('div', { class: 'card' }, h('h2', null, 'Notificaciones'), h('label', { class: 'chk' }, son, 'Sonido al llegar un pedido nuevo (en esta computadora)')),
          h('div', { class: 'card' }, h('h2', null, 'Mi contraseña'), h('label', null, 'Nueva contraseña (mínimo 10 caracteres)', p1), h('label', null, 'Repite la contraseña', p2),
            h('button', { class: 'b b-sm b-pri', onclick: async () => {
              if (p1.value.length < 10) return toast('Usa al menos 10 caracteres', true); if (p1.value !== p2.value) return toast('Las contraseñas no coinciden', true);
              try { const r = await sb.auth.updateUser({ password: p1.value }); if (r.error) throw r.error; p1.value = p2.value = ''; toast('Contraseña actualizada ✓'); } catch (e) { fallo(e); } } }, 'Cambiar contraseña')))));
  }

  // ---------- Notificaciones ----------
  function beep() {
    try { const c = new (window.AudioContext || window.webkitAudioContext)(), o = c.createOscillator(), g = c.createGain(); o.connect(g); g.connect(c.destination); o.frequency.value = 880; g.gain.setValueAtTime(.001, c.currentTime); g.gain.exponentialRampToValueAtTime(.25, c.currentTime + .02); g.gain.exponentialRampToValueAtTime(.001, c.currentTime + .5); o.start(); o.stop(c.currentTime + .5); } catch (e) { }
  }
  async function revisarNotificaciones() {
    try {
      const r = await sb.from('notificaciones').select('id', { count: 'exact', head: true }).eq('destino', 'admin').eq('leida', false);
      if (r.error) throw r.error;
      const n = r.count || 0, b = $('bellN');
      b.hidden = !n; b.textContent = n > 99 ? '99+' : n;
      if (S.notifN >= 0 && n > S.notifN) {
        toast('🔔 Tienes ' + (n - S.notifN) + ' notificación(es) nueva(s)'); if (S.sonido) beep();
        const sec = (location.hash.slice(1) || 'inicio').split(/[/?]/)[0];
        const escribiendo = document.activeElement && /TEXTAREA|INPUT|SELECT/.test(document.activeElement.tagName);
        if (!$('dlg').open && !escribiendo && ['inicio', 'pedidos', 'pedido', 'videollamadas', 'comunicacion'].includes(sec)) ruta();
      }
      S.notifN = n; document.title = (n ? '(' + n + ') ' : '') + 'Panel Anamile';
      const [cv, cm] = await Promise.all([
        sb.from('videollamadas').select('id', { count: 'exact', head: true }).eq('estado', 'pendiente'),
        sb.from('mensajes_internos').select('id', { count: 'exact', head: true }).eq('de_admin', false).is('leido_at', null)]);
      for (const [k, r2] of [['videollamadas', cv], ['comunicacion', cm]]) { const b2 = $('mcnt-' + k); if (b2 && !r2.error) { b2.hidden = !r2.count; b2.textContent = r2.count; } }
    } catch (e) { console.warn(e); }
  }
  function vigilarNotificaciones() {
    revisarNotificaciones(); setInterval(revisarNotificaciones, 20000);
    try { sb.channel('notif-admin').on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notificaciones' }, revisarNotificaciones).subscribe(); } catch (e) { }
  }
  const enlaceNotif = n => n.pedido_id ? '#pedido/' + n.pedido_id : n.videollamada_id ? '#videollamadas?estado=todos' :
    ['mensaje_empleada', 'inconveniente', 'instruccion_confirmada'].includes(n.tipo) && n.empleada_id ? '#comunicacion/' + n.empleada_id : '#inicio';
  $('bell').onclick = async () => {
    const box = $('notif'); if (!box.hidden) { box.hidden = true; return; }
    box.replaceChildren(h('div', { class: 'loading' }, 'Cargando…')); box.hidden = false;
    try {
      const rows = await q(sb.from('notificaciones').select('*').eq('destino', 'admin').order('created_at', { ascending: false }).limit(25));
      box.replaceChildren(h('div', { class: 'hd' }, h('b', null, 'Notificaciones'), h('button', { class: 'b b-link small', onclick: async () => { await rpc('marcar_notificaciones_leidas', { p_ids: null }); box.hidden = true; revisarNotificaciones(); } }, 'Marcar todas como leídas')),
        ...(rows.length ? rows : [null]).map(n => !n ? h('div', { class: 'empty' }, 'Sin notificaciones') : h('a', { class: n.leida ? '' : 'unread', href: enlaceNotif(n), onclick: async () => { box.hidden = true; if (!n.leida) { await rpc('marcar_notificaciones_leidas', { p_ids: [n.id] }); revisarNotificaciones(); } } },
          h('div', null, n.titulo), n.cuerpo ? h('div', { class: 'small muted' }, n.cuerpo) : null, h('div', { class: 'small muted' }, A.fechaHora(n.created_at)))));
    } catch (e) { box.hidden = true; fallo(e); }
  };
  document.addEventListener('click', e => { if (!e.target.closest('#notif,#bell')) $('notif').hidden = true; });

  arrancar();
})();
