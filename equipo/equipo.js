/* Panel de empleadas de Importadora Anamile (celular).
   Todo pasa por funciones del servidor que validan que la empleada tenga sesión activa y que el
   pedido o la videollamada estén asignados a ella. Ocultar un botón aquí NO es la protección:
   la base de datos rechaza lo no permitido (precios, pagos, entregas, pedidos ajenos). */
(function () {
  'use strict';
  const A = window.Anamile, sb = A.sb, $ = id => document.getElementById(id);
  const S = { yo: null, pedidos: [], videos: [], mensajes: [], resumen: null, notifN: -1, cargado: false,
    sonido: localStorage.getItem('anamile_eq_sonido') !== '0', filtro: 'activos' };

  // ---------- DOM seguro (sin innerHTML con datos) ----------
  function h(tag, props, ...kids) {
    const e = document.createElement(tag);
    if (props) for (const k in props) {
      const v = props[k]; if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'hidden') e[k] = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false) e.append(c instanceof Node ? c : String(c));
    return e;
  }
  const EST = { asignado: '🟣 Asignado', confirmado: '🟣 Asignado', en_preparacion: '🟠 En preparación', listo: '🟢 Listo para recoger', entregado: '⚪ Entregado', cancelado: '🔴 Cancelado',
    nuevo: 'Nuevo', en_revision: 'En revisión' };
  const EST_V = { pendiente: '🟠 Pendiente', asignada: '🟣 Asignada', en_atencion: '🔵 En atención', finalizada: '⚪ Finalizada', cancelada: '🔴 Cancelada' };
  const bEst = e => h('span', { class: 'est est-' + e }, EST[e] || e);
  const bVid = e => h('span', { class: 'est est-' + e }, EST_V[e] || e);
  const thumb = p => '../' + String(p || '').replace(/^img\//, 'img/t/').replace(/\.jpg$/, '.webp');
  const foto = p => '../' + String(p || '');
  const hora = t => t ? new Date(t).toLocaleTimeString('es-PE', { timeZone: A.TZ, hour: '2-digit', minute: '2-digit' }) : '';
  const unidades = i => i.cantidad + ' ' + (i.unidad === 'docena' ? (i.cantidad === 1 ? 'docena' : 'docenas') : (i.cantidad === 1 ? 'unidad' : 'unidades'));
  function toast(m, bad) { const t = $('toast'); t.textContent = m; t.className = 'toast show' + (bad ? ' bad' : ''); clearTimeout(toast.t); toast.t = setTimeout(() => t.className = 'toast', bad ? 4500 : 2600); }
  const fallo = e => { console.error(e); toast(A.errorTexto(e), true); };
  async function q(p) { const r = await p; if (r.error) throw r.error; return r.data; }
  const rpc = (fn, args) => q(sb.rpc(fn, args));
  const view = () => $('view');

  // ---------- Diálogos ----------
  function dialogo(titulo, cuerpo, botones) {
    const d = $('dlg');
    return new Promise(res => {
      const cerrar = v => { d.close(); res(v); };
      d.replaceChildren(h('form', { class: 'dlg', method: 'dialog', onsubmit: e => e.preventDefault() },
        h('h2', null, titulo), cuerpo,
        h('div', { class: 'acts' }, botones.map(([t, v, cls]) => h('button', { class: 'b ' + (cls || ''), type: 'button', onclick: async ev => {
          if (typeof v === 'function') { const b = ev.currentTarget; b.disabled = true; try { const r = await v(); if (r !== false) cerrar(r); } catch (e) { fallo(e); } finally { b.disabled = false; } }
          else cerrar(v);
        } }, t)))));
      d.onclose = () => { if (!d.open) res(undefined); };
      d.showModal();
    });
  }
  async function pedirTexto(titulo, explicacion, opts) {
    opts = opts || {};
    const t = h('textarea', { rows: 3, maxlength: opts.max || 500, placeholder: opts.placeholder || '' });
    const ok = await dialogo(titulo, h('div', null, explicacion ? h('p', { class: 'muted' }, explicacion) : null, h('label', null, opts.label || 'Nota' + (opts.requerido ? ' *' : ' (opcional)'), t)),
      [[opts.boton || 'Enviar', () => { if (opts.requerido && !t.value.trim()) { toast('Escribe el texto', true); return false; } return true; }, 'b-pri b-big'], ['Volver', false, 'b-full']]);
    return ok ? t.value.trim() : null;
  }
  const confirmar = (titulo, texto, si) => dialogo(titulo, h('p', null, texto), [[si, true, 'b-pri b-big'], ['Volver', false, 'b-full']]);

  // ---------- Sesión ----------
  async function arrancar() {
    if (!A.listo) { $('noconfig').hidden = false; return; }
    const { data } = await sb.auth.getSession();
    if (data.session) await entrar(); else mostrarLogin();
    sb.auth.onAuthStateChange(ev => { if (ev === 'SIGNED_OUT' && S.yo) location.reload(); });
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

  async function entrar() {
    const { data: { user } } = await sb.auth.getUser();
    let resumen = null;
    try { resumen = user && await rpc('empleada_resumen'); } catch (e) { resumen = null; }
    if (!resumen) {
      const perfil = user && await q(sb.from('perfiles').select('rol,activo').eq('id', user.id).maybeSingle()).catch(() => null);
      await sb.auth.signOut();
      return mostrarLogin(perfil && ['admin', 'superadmin'].includes(perfil.rol) ? 'Tu usuario es de administración: ingresa por el Panel de ventas (/admin/).' : 'Tu usuario no tiene acceso al panel de empleadas o fue desactivado. Habla con Adriana.');
    }
    S.yo = { id: user.id, nombre: resumen.empleada };
    $('login').hidden = true; $('app').hidden = false;
    $('who').textContent = 'Hola, ' + String(resumen.empleada || '').split(' ')[0];
    pintarContadores(resumen); S.notifN = resumen.notificaciones;
    await cargarTodo(); pintarContadores(resumen);
    ruta(); vigilar();
  }

  async function cargarTodo() {
    const [p, v, m] = await Promise.all([rpc('empleada_mis_pedidos'), rpc('empleada_mis_videollamadas'), rpc('empleada_mis_mensajes', { p_limite: 150 })]);
    S.pedidos = p || []; S.videos = v || []; S.mensajes = m || []; S.cargado = true;
  }

  // ---------- Rutas ----------
  window.addEventListener('hashchange', ruta);
  function ruta() {
    if (!S.cargado) return;
    const [path] = (location.hash.slice(1) || 'pedidos').split('?');
    const [sec, id] = path.split('/');
    const tab = sec === 'pedido' ? 'pedidos' : sec;
    document.querySelectorAll('.tabs a').forEach(a => a.classList.toggle('on', a.dataset.k === tab));
    const fn = { pedidos: vPedidos, pedido: () => vPedido(Number(id)), videollamadas: vVideos, mensajes: vMensajes, cuenta: vCuenta, avisos: vAvisos }[sec] || vPedidos;
    try { fn(); } catch (e) { fallo(e); }
    if (S.ultimaRuta !== path) { window.scrollTo(0, 0); S.ultimaRuta = path; }
  }
  const pintar = (...kids) => view().replaceChildren(...kids.flat(Infinity).filter(x => x != null && x !== false));

  // ---------- Pedidos ----------
  const cerrado = p => ['entregado', 'cancelado'].includes(p.estado);
  function vPedidos() {
    const act = S.pedidos.filter(p => !cerrado(p)), fin = S.pedidos.filter(cerrado);
    const nuevos = act.filter(p => !p.asignacion_confirmada_at);
    const llegaron = act.filter(p => p.asignacion_confirmada_at && p.estado === 'listo' && p.cliente_llego_at);
    const prep = act.filter(p => p.asignacion_confirmada_at && p.estado !== 'listo');
    const listos = act.filter(p => p.asignacion_confirmada_at && p.estado === 'listo' && !p.cliente_llego_at);
    const grupo = (t, rows) => rows.length ? [h('div', { class: 'sec' }, t + ' (' + rows.length + ')'), rows.map(tarjetaPedido)] : null;
    const chip = (k, t) => h('button', { class: 'chip' + (S.filtro === k ? ' on' : ''), onclick: () => { S.filtro = k; vPedidos(); } }, t);
    pintar(h('h1', { class: 'h1' }, 'Mis pedidos'),
      h('div', { class: 'chips' }, chip('activos', 'En curso (' + act.length + ')'), chip('cerrados', 'Entregados recientes (' + fin.length + ')')),
      S.filtro === 'activos' ? (act.length ? [grupo('🔔 Nuevos: confirma que los recibiste', nuevos), grupo('🙋 Clientes esperando', llegaron), grupo('🧺 Por preparar', prep), grupo('📦 Listos para recoger', listos)]
        : h('div', { class: 'card empty' }, h('b', null, 'No tienes pedidos en curso'), 'Cuando Adriana te asigne uno, te llegará un aviso aquí.'))
        : (fin.length ? fin.map(tarjetaPedido) : h('div', { class: 'card empty' }, h('b', null, 'Sin pedidos cerrados recientes'), 'Aquí se ven los pedidos entregados de los últimos 3 días.')));
  }
  function tarjetaPedido(p) {
    const n = p.items.reduce((a, i) => a + i.cantidad, 0);
    return h('a', { class: 'ped' + (!p.asignacion_confirmada_at && !cerrado(p) ? ' nuevo' : '') + (p.cliente_llego_at && p.estado === 'listo' ? ' llego' : ''), href: '#pedido/' + p.id },
      h('div', { class: 'ped-h' }, h('span', { class: 'code' }, p.codigo), bEst(p.estado)),
      h('div', { class: 'ped-c' }, p.cliente_nombre),
      h('div', { class: 'ped-m' }, p.items.length + (p.items.length === 1 ? ' producto' : ' productos') + ' · ' + n + ' en total · recojo ' + (p.fecha_recojo ? A.fechaDia(p.fecha_recojo) : 'por coordinar')),
      h('div', null, !p.asignacion_confirmada_at && !cerrado(p) ? h('span', { class: 'tag nuevo' }, 'NUEVO · confirmar') : null,
        p.cliente_llego_at && p.estado === 'listo' ? h('span', { class: 'tag info' }, '🙋 Cliente en tienda') : null,
        p.entrega_solicitada_at && p.estado === 'listo' ? h('span', { class: 'tag info' }, '⏳ Esperando a Adriana') : null,
        cerrado(p) ? null : Number(p.saldo) > 0 ? h('span', { class: 'tag debe' }, 'Saldo ' + A.soles(p.saldo)) : h('span', { class: 'tag pagado' }, 'Pagado ✓')));
  }

  async function accionPedido(p, accion, texto, nota) {
    try {
      await rpc('empleada_accion_pedido', { p_pedido_id: p.id, p_accion: accion, p_nota: nota || null });
      toast(texto + ' ✓'); vibrar(); await refrescar();
    } catch (e) { fallo(e); }
  }

  function vPedido(id) {
    const p = S.pedidos.find(x => x.id === id);
    if (!p) return pintar(h('a', { class: 'back', href: '#pedidos' }, '← Mis pedidos'), h('div', { class: 'card empty' }, h('b', null, 'Pedido no disponible'), 'Puede que Adriana lo haya reasignado o que ya no esté en curso.'));
    const orden = ['asignado', 'en_preparacion', 'listo', 'entregado'];
    const nivel = p.estado === 'confirmado' ? 0 : orden.indexOf(p.estado);
    const obs = S.mensajes.filter(m => m.pedido_id === p.id);
    let paso;
    if (cerrado(p)) paso = h('div', { class: 'card' }, h('p', { class: 'note ' + (p.estado === 'entregado' ? 'ok' : 'warn') }, p.estado === 'entregado' ? '✓ Adriana confirmó la entrega ' + (p.entregado_at ? A.fechaHora(p.entregado_at) : '') : 'Este pedido fue cancelado.'));
    else {
      const bs = [];
      let txt;
      if (!p.asignacion_confirmada_at) { txt = 'Adriana te asignó este pedido. Confirma que lo recibiste.'; bs.push(h('button', { class: 'b b-pri b-big', onclick: () => accionPedido(p, 'confirmar_asignacion', 'Encargo confirmado') }, '✅ Recibí el encargo')); }
      if (['asignado', 'confirmado'].includes(p.estado)) {
        txt = txt || 'Cuando empieces a juntar los productos, márcalo en preparación.';
        bs.push(h('button', { class: 'b b-warn b-big', onclick: () => accionPedido(p, 'en_preparacion', 'En preparación') }, '🧺 Empecé a preparar'));
        bs.push(h('button', { class: 'b b-ok b-big', onclick: async () => { if (await confirmar('¿Pedido listo?', 'Confirma que ' + p.codigo + ' tiene todos los productos y está listo para recoger.', 'Sí, está listo')) accionPedido(p, 'listo', 'Listo para recoger'); } }, '📦 Ya está listo para recoger'));
      } else if (p.estado === 'en_preparacion') {
        txt = txt || 'Cuando tengas todos los productos, márcalo como listo.';
        bs.push(h('button', { class: 'b b-ok b-big', onclick: async () => { if (await confirmar('¿Pedido listo?', 'Confirma que ' + p.codigo + ' tiene todos los productos y está listo para recoger.', 'Sí, está listo')) accionPedido(p, 'listo', 'Listo para recoger'); } }, '📦 Ya está listo para recoger'));
      } else if (p.estado === 'listo') {
        if (!p.cliente_llego_at) { txt = txt || 'Cuando el cliente llegue a la tienda, avísale a Adriana.'; bs.push(h('button', { class: 'b b-pri b-big', onclick: () => accionPedido(p, 'cliente_llego', 'Aviso enviado a Adriana') }, '🙋 El cliente llegó')); }
        if (!p.entrega_solicitada_at) {
          txt = txt || 'Verifica al cliente y pide a Adriana que confirme la entrega.';
          bs.push(h('button', { class: 'b ' + (p.cliente_llego_at ? 'b-pri' : '') + ' b-big', onclick: async () => {
            const nota = await pedirTexto('Pedir confirmación de entrega', Number(p.saldo) > 0 ? '⚠️ Falta cobrar ' + A.soles(p.saldo) + '. Adriana debe registrar y confirmar el pago antes de entregar.' : 'Adriana recibirá el aviso para confirmar la entrega.',
              { placeholder: 'Ejemplo: pagará el saldo en efectivo', boton: 'Pedir confirmación' });
            if (nota !== null) accionPedido(p, 'solicitar_entrega', 'Solicitud enviada a Adriana', nota);
          } }, '🤝 Pedir confirmación de entrega'));
        } else txt = '⏳ Pediste la confirmación de entrega a las ' + hora(p.entrega_solicitada_at) + '. Espera a que Adriana la confirme antes de entregar.';
      }
      paso = h('div', { class: 'card paso' }, h('h2', null, 'Siguiente paso'), h('p', null, txt || ''), bs);
    }
    pintar(
      h('a', { class: 'back', href: '#pedidos' }, '← Mis pedidos'),
      h('h1', { class: 'h1' }, h('span', { class: 'code' }, p.codigo), bEst(p.estado)),
      h('div', { class: 'pasos', 'aria-hidden': 'true' }, orden.map((e, i) => h('span', { class: i <= nivel ? 'on' : '' }))),
      h('div', { class: 'pasos-t', 'aria-hidden': 'true' }, h('span', null, 'Asignado'), h('span', null, 'Preparación'), h('span', null, 'Listo'), h('span', null, 'Entregado')),
      paso,
      p.instrucciones ? h('div', { class: 'card' }, h('h2', null, '📝 Instrucciones de Adriana'), h('div', { class: 'instr' }, p.instrucciones)) : null,
      h('div', { class: 'card' }, h('h2', null, '🪪 Para identificar al cliente'),
        h('dl', { class: 'kv' }, h('dt', null, 'Cliente'), h('dd', null, p.cliente_nombre), h('dt', null, 'Código'), h('dd', { class: 'big' }, p.codigo),
          h('dt', null, 'DNI'), h('dd', { class: 'num' }, p.cliente_dni_ultimos ? 'termina en ' + p.cliente_dni_ultimos.replace(/•/g, '') : 'no registrado'),
          h('dt', null, 'Celular'), h('dd', { class: 'num' }, 'termina en ' + String(p.cliente_celular_ultimos || '').replace(/•/g, '')),
          h('dt', null, 'Recojo'), h('dd', null, p.fecha_recojo ? A.fechaDia(p.fecha_recojo) + (p.franja_recojo ? ' ' + A.FRANJA[p.franja_recojo] : '') : 'Por coordinar')),
        h('p', { class: 'note' }, 'Pide al cliente su código de pedido y los últimos dígitos de su DNI o celular. Deben coincidir con los de arriba.'),
        p.observaciones_cliente ? h('p', { class: 'note warn' }, 'El cliente escribió: ' + p.observaciones_cliente) : null),
      h('div', { class: 'card' }, h('h2', null, '💰 Saldo'),
        p.precio_por_confirmar ? h('p', { class: 'note warn' }, 'Hay productos con precio por confirmar. Adriana te avisará el monto final.') : null,
        Number(p.saldo) > 0 ? h('div', { class: 'saldo debe' }, h('span', null, 'Falta cobrar'), h('b', { class: 'num' }, A.soles(p.saldo)))
          : h('div', { class: 'saldo ok' }, h('span', null, 'Pagado'), h('b', null, '✓')),
        h('p', { class: 'muted small' }, 'Solo lectura. Si el cliente paga en tienda, avísale a Adriana: ella registra y confirma los pagos.')),
      h('div', { class: 'card' }, h('h2', null, '🛍️ Productos (' + p.items.reduce((a, i) => a + i.cantidad, 0) + ')'),
        h('ul', { class: 'items' }, p.items.map(i => h('li', null,
          h('img', { src: thumb(i.img), alt: i.descripcion, width: 84, height: 84, loading: 'lazy', onclick: () => dialogo(i.descripcion, h('img', { class: 'zoom', src: foto(i.img), alt: i.descripcion }), [['Cerrar', null, 'b-full']]) }),
          h('div', null, h('strong', null, i.descripcion), h('span', { class: 'cod' }, i.variante_id)),
          h('div', { class: 'qty' }, h('b', null, String(i.cantidad)), h('small', null, i.unidad === 'docena' ? (i.cantidad === 1 ? 'docena' : 'docenas') : (i.cantidad === 1 ? 'unidad' : 'unid.'))))))),
      h('div', { class: 'card' }, h('h2', null, '🗒️ Observaciones internas'),
        obs.length ? h('div', { class: 'chat' }, obs.map(burbuja)) : h('p', { class: 'muted small' }, 'Aún no hay observaciones sobre este pedido.'),
        !cerrado(p) ? h('button', { class: 'b b-full', style: 'margin-top:10px', onclick: async () => {
          const t = await pedirTexto('Observación sobre ' + p.codigo, 'Solo la ven Adriana y tú. Por ejemplo: falta un color, el cliente pidió cambiar algo.', { requerido: true, label: 'Observación', boton: 'Enviar a Adriana' });
          if (t) enviarMensaje(t, 'observacion', p.id, null);
        } }, '📝 Enviar observación a Adriana') : null));
  }

  // ---------- Videollamadas ----------
  function vVideos() {
    const act = S.videos.filter(v => ['asignada', 'en_atencion'].includes(v.estado)), fin = S.videos.filter(v => !['asignada', 'en_atencion'].includes(v.estado));
    pintar(h('h1', { class: 'h1' }, 'Videollamadas'),
      h('p', { class: 'note' }, 'La videollamada se hace por WhatsApp. Toca «Abrir WhatsApp», envía el saludo y luego toca el ícono de la cámara 🎥 en el chat del cliente.'),
      act.length ? act.map(tarjetaVideo) : h('div', { class: 'card empty' }, h('b', null, 'No tienes videollamadas pendientes'), 'Cuando Adriana te asigne una, te llegará un aviso.'),
      fin.length ? [h('div', { class: 'sec' }, 'Atendidas recientemente'), fin.map(tarjetaVideo)] : null);
  }
  function tarjetaVideo(v) {
    const activa = ['asignada', 'en_atencion'].includes(v.estado);
    const hacer = async (acc, txt, nota) => { try { await rpc('empleada_accion_videollamada', { p_id: v.id, p_accion: acc, p_nota: nota || null }); toast(txt + ' ✓'); vibrar(); await refrescar(); } catch (e) { fallo(e); } };
    const horario = [v.fecha_preferida ? A.fechaDia(v.fecha_preferida) : null, v.franja ? A.FRANJA[v.franja] : null, v.horario_texto].filter(Boolean).join(' · ') || 'Cuando pueda';
    return h('div', { class: 'card' + (activa && !v.recepcion_confirmada_at ? ' paso' : '') },
      h('div', { class: 'ped-h' }, h('span', { class: 'code' }, v.codigo), bVid(v.estado)),
      h('dl', { class: 'kv' }, h('dt', null, 'Cliente'), h('dd', null, v.nombre), h('dt', null, 'WhatsApp'), h('dd', { class: 'num' }, v.celular.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3')),
        h('dt', null, 'Quiere ver'), h('dd', null, v.categoria), h('dt', null, 'Horario'), h('dd', null, horario)),
      h('p', { class: 'instr', style: 'margin-top:10px' }, v.motivo),
      v.resultado ? h('p', { class: 'note ok' }, 'Resultado: ' + v.resultado) : null,
      activa ? h('div', { style: 'display:grid;gap:10px;margin-top:12px' },
        !v.recepcion_confirmada_at ? h('button', { class: 'b b-pri b-big', onclick: () => hacer('confirmar', 'Videollamada confirmada') }, '✅ Recibí la solicitud') : null,
        h('a', { class: 'b b-wa b-big', href: A.waLink(v.celular, v.mensaje_whatsapp), target: '_blank', rel: 'noopener', onclick: () => { if (v.estado === 'asignada' && v.recepcion_confirmada_at) setTimeout(() => toast('Cuando empieces la llamada, toca «Empecé la videollamada»'), 600); } }, '💬 Abrir WhatsApp del cliente'),
        v.estado === 'asignada' ? h('button', { class: 'b b-big', onclick: () => hacer('iniciar', 'En atención') }, '🎥 Empecé la videollamada') : null,
        h('button', { class: 'b b-ok b-big', onclick: async () => { const t = await pedirTexto('Finalizar ' + v.codigo, '¿Cómo te fue? Adriana verá este resumen.', { placeholder: 'Ejemplo: le interesaron los joyeros dobles, hará pedido por la web', boton: 'Finalizar', max: 1000 }); if (t !== null) hacer('finalizar', 'Videollamada finalizada', t); } }, '✔️ Finalizar videollamada'),
        h('button', { class: 'b b-bad b-full', onclick: async () => { const t = await pedirTexto('Reportar inconveniente', 'Por ejemplo: el cliente no contesta o pidió otro día.', { requerido: true, label: 'Inconveniente', boton: 'Avisar a Adriana' }); if (t) enviarMensaje(t, 'inconveniente', null, v.id); } }, '⚠️ Reportar inconveniente')) : null);
  }

  // ---------- Mensajes ----------
  function burbuja(m) {
    const yo = !m.de_admin;
    const KIND = { instruccion: '📌 Instrucción', inconveniente: '⚠️ Inconveniente', observacion: '🗒️ Observación', respuesta: '↩︎ Respuesta' };
    return h('div', { class: 'bub ' + m.tipo + (yo ? ' yo' : '') },
      KIND[m.tipo] ? h('span', { class: 'kind' }, KIND[m.tipo]) : null,
      m.pedido_codigo ? h('a', { class: 'ref', href: '#pedido/' + m.pedido_id, style: yo ? 'color:#fff' : null }, m.pedido_codigo) : null,
      m.videollamada_codigo ? h('span', { class: 'ref' }, m.videollamada_codigo) : null,
      m.pedido_codigo || m.videollamada_codigo ? ' ' : null,
      m.texto,
      h('small', null, (yo ? 'Tú' : (m.autor_nombre || 'Adriana')) + ' · ' + A.fechaHora(m.created_at)),
      !yo && m.requiere_confirmacion ? (m.confirmado_at ? h('small', null, '✓ Confirmaste ' + A.fechaHora(m.confirmado_at))
        : h('button', { class: 'b b-pri b-full', style: 'margin-top:8px', onclick: async () => { try { await rpc('confirmar_instruccion', { p_mensaje_id: m.id }); toast('Instrucción confirmada ✓'); await refrescar(); } catch (e) { fallo(e); } } }, '✅ Entendido, confirmo')) : null);
  }
  async function enviarMensaje(texto, tipo, pedidoId, videoId) {
    try {
      await rpc('enviar_mensaje_interno', { p_empleada_id: null, p_texto: texto, p_tipo: tipo, p_pedido_id: pedidoId, p_videollamada_id: videoId, p_requiere_confirmacion: false });
      toast('Enviado a Adriana ✓'); await refrescar(); return true;
    } catch (e) { fallo(e); return false; }
  }
  function vMensajes() {
    const ta = h('textarea', { rows: 2, maxlength: 1000, placeholder: 'Escribe a Adriana…', 'aria-label': 'Mensaje para Adriana' });
    const tipo = h('select', { 'aria-label': 'Tipo de mensaje' }, h('option', { value: 'mensaje' }, '💬 Mensaje'), h('option', { value: 'respuesta' }, '↩︎ Respuesta'), h('option', { value: 'inconveniente' }, '⚠️ Inconveniente'));
    const enviar = h('button', { class: 'b b-pri', onclick: async () => { if (!ta.value.trim()) return toast('Escribe el mensaje', true); enviar.disabled = true; if (await enviarMensaje(ta.value.trim(), tipo.value, null, null)) ta.value = ''; enviar.disabled = false; } }, 'Enviar');
    const chat = h('div', { class: 'chat' }, S.mensajes.length ? S.mensajes.map(burbuja) : h('div', { class: 'empty' }, h('b', null, 'Sin mensajes todavía'), 'Aquí verás las instrucciones de Adriana y podrás responderle.'));
    pintar(h('h1', { class: 'h1' }, 'Mensajes con Adriana'), chat,
      h('div', { class: 'composer' }, ta, h('div', { class: 'row', style: 'margin-top:8px' }, tipo, enviar)));
    requestAnimationFrame(() => window.scrollTo(0, document.body.scrollHeight));
    if (S.mensajes.some(m => m.de_admin && !m.leido_at)) rpc('marcar_mensajes_leidos', { p_empleada_id: null }).then(() => { S.mensajes.forEach(m => { if (m.de_admin) m.leido_at = m.leido_at || new Date().toISOString(); }); revisar(); }).catch(() => { });
  }

  // ---------- Avisos ----------
  async function vAvisos() {
    pintar(h('div', { class: 'loading' }, 'Cargando…'));
    let rows = [];
    try { rows = await q(sb.from('notificaciones').select('id,tipo,titulo,cuerpo,pedido_id,videollamada_id,leida,created_at').eq('destino', 'empleada').order('created_at', { ascending: false }).limit(40)); } catch (e) { fallo(e); }
    const destino = n => n.pedido_id && S.pedidos.some(p => p.id === n.pedido_id) ? '#pedido/' + n.pedido_id : n.videollamada_id ? '#videollamadas' : ['instruccion', 'mensaje'].includes(n.tipo) ? '#mensajes' : '#pedidos';
    pintar(h('h1', { class: 'h1' }, 'Avisos', rows.some(n => !n.leida) ? h('button', { class: 'b b-sm', onclick: async () => { await rpc('marcar_mis_notificaciones_leidas', { p_ids: null }); await revisar(); vAvisos(); } }, 'Marcar todo como leído') : null),
      rows.length ? rows.map(n => h('a', { class: 'av' + (n.leida ? '' : ' unread'), href: destino(n), onclick: () => { if (!n.leida) rpc('marcar_mis_notificaciones_leidas', { p_ids: [n.id] }).then(revisar).catch(() => { }); } },
        h('b', null, n.titulo), n.cuerpo ? h('div', { class: 'small' }, n.cuerpo) : null, h('small', null, A.fechaHora(n.created_at))))
        : h('div', { class: 'card empty' }, h('b', null, 'Sin avisos'), 'Aquí aparecerán tus nuevos pedidos, instrucciones y videollamadas.'));
  }

  // ---------- Mi cuenta ----------
  function vCuenta() {
    const son = h('input', { type: 'checkbox', checked: S.sonido, onchange: e => { S.sonido = e.target.checked; localStorage.setItem('anamile_eq_sonido', S.sonido ? '1' : '0'); if (S.sonido) beep(); } });
    const permiso = 'Notification' in window ? Notification.permission : 'no';
    const p1 = h('input', { type: 'password', autocomplete: 'new-password', minlength: 10 }), p2 = h('input', { type: 'password', autocomplete: 'new-password' });
    pintar(h('h1', { class: 'h1' }, 'Mi cuenta'),
      h('div', { class: 'card' }, h('h2', null, S.yo.nombre), h('p', { class: 'muted small' }, 'Solo ves los pedidos y videollamadas que Adriana te asigna.')),
      h('div', { class: 'card' }, h('h2', null, 'Avisos en este celular'),
        h('label', { class: 'chk' }, son, 'Sonido y vibración al recibir un aviso'),
        permiso === 'granted' ? h('p', { class: 'note ok' }, '✓ Avisos del navegador activados.')
          : permiso === 'no' ? h('p', { class: 'note warn' }, 'Este navegador no permite avisos. Mantén el panel abierto para ver los avisos.')
          : h('button', { class: 'b b-pri b-full', onclick: async () => { try { const r = await Notification.requestPermission(); toast(r === 'granted' ? 'Avisos activados ✓' : 'No se activaron los avisos', r !== 'granted'); vCuenta(); } catch (e) { fallo(e); } } }, '🔔 Activar avisos del navegador'),
        h('p', { class: 'muted small' }, 'Los avisos llegan mientras el panel esté abierto (aunque esté en segundo plano). Consejo: en Chrome toca ⋮ → «Agregar a la pantalla principal» para abrirlo como una app.')),
      h('div', { class: 'card' }, h('h2', null, 'Cambiar mi contraseña'),
        h('label', null, 'Nueva contraseña (mínimo 10 caracteres)', p1), h('label', null, 'Repite la contraseña', p2),
        h('button', { class: 'b b-pri b-full', onclick: async () => {
          if (p1.value.length < 10) return toast('Usa al menos 10 caracteres', true); if (p1.value !== p2.value) return toast('Las contraseñas no coinciden', true);
          try { const r = await sb.auth.updateUser({ password: p1.value }); if (r.error) throw r.error; p1.value = p2.value = ''; toast('Contraseña actualizada ✓'); } catch (e) { fallo(e); } } }, 'Guardar contraseña')),
      h('button', { class: 'b b-bad b-full', onclick: async () => { await sb.auth.signOut(); location.reload(); } }, 'Cerrar sesión'));
  }

  // ---------- Notificaciones: tiempo real + respaldo cada 20 s ----------
  function beep() {
    try { const c = new (window.AudioContext || window.webkitAudioContext)(), o = c.createOscillator(), g = c.createGain(); o.connect(g); g.connect(c.destination); o.frequency.value = 880; g.gain.setValueAtTime(.001, c.currentTime); g.gain.exponentialRampToValueAtTime(.3, c.currentTime + .02); g.gain.exponentialRampToValueAtTime(.001, c.currentTime + .6); o.start(); o.stop(c.currentTime + .6); } catch (e) { }
  }
  function vibrar() { try { if (S.sonido && navigator.vibrate) navigator.vibrate([120, 60, 120]); } catch (e) { } }
  function pintarContadores(r) {
    const set = (id, n) => { const b = $(id); b.hidden = !n; b.textContent = n > 99 ? '99+' : n; };
    set('bellN', r.notificaciones);
    set('nPed', S.cargado ? S.pedidos.filter(p => !cerrado(p) && !p.asignacion_confirmada_at).length : 0);
    set('nVid', S.cargado ? S.videos.filter(v => v.estado === 'asignada' && !v.recepcion_confirmada_at).length : 0);
    set('nMsg', r.mensajes);
    $('sub').textContent = r.pedidos_activos + (r.pedidos_activos === 1 ? ' pedido en curso' : ' pedidos en curso') + (r.videollamadas_activas ? ' · ' + r.videollamadas_activas + ' videollamada(s)' : '');
    document.title = (r.notificaciones ? '(' + r.notificaciones + ') ' : '') + 'Equipo Anamile';
  }
  async function avisoSistema(titulo, cuerpo) {
    if (!('Notification' in window) || Notification.permission !== 'granted' || !document.hidden) return;
    const op = { body: cuerpo || '', icon: '../icon-192.png', badge: '../favicon-32.png', tag: 'anamile-equipo', renotify: true, data: { url: location.href.split('#')[0] } };
    try { const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration(); if (reg) return reg.showNotification(titulo, op); } catch (e) { }
    try { new Notification(titulo, op); } catch (e) { }
  }
  async function refrescar() { await cargarTodo(); await revisar(true); ruta(); }
  async function revisar(sinRecargar) {
    try {
      const r = await rpc('empleada_resumen');
      $('offline').hidden = true;
      if (S.notifN >= 0 && r.notificaciones > S.notifN && !sinRecargar) {
        const nuevas = await q(sb.from('notificaciones').select('titulo,cuerpo').eq('destino', 'empleada').eq('leida', false).order('created_at', { ascending: false }).limit(1)).catch(() => []);
        const t = (nuevas[0] && nuevas[0].titulo) || 'Tienes un aviso nuevo';
        toast('🔔 ' + t); if (S.sonido) beep(); vibrar(); avisoSistema(t, nuevas[0] && nuevas[0].cuerpo);
        S.notifN = r.notificaciones; await cargarTodo(); pintarContadores(r);
        if (!document.querySelector('dialog[open]') && !(document.activeElement && /TEXTAREA|INPUT|SELECT/.test(document.activeElement.tagName))) ruta();
        return;
      }
      S.notifN = r.notificaciones; pintarContadores(r);
    } catch (e) {
      if (/permiso|42501/i.test(String(e.message || e.code))) { await sb.auth.signOut(); location.reload(); return; }
      if (!navigator.onLine) $('offline').hidden = false;
      console.warn(e);
    }
  }
  function vigilar() {
    setInterval(revisar, 20000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) revisar(); });
    window.addEventListener('online', () => revisar()); window.addEventListener('offline', () => { $('offline').hidden = false; });
    try {
      sb.channel('equipo-' + S.yo.id)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notificaciones' }, () => revisar())
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'mensajes_internos' }, () => revisar())
        .subscribe();
    } catch (e) { }
    if ('serviceWorker' in navigator && /^https?:/.test(location.protocol)) navigator.serviceWorker.register('../sw.js').catch(() => { });
  }

  if (!(window.ANAMILE_CONFIG || {}).VIDEOLLAMADAS_ACTIVAS) {  // videollamadas ocultas por ahora (sistema/config.js)
    const t = document.querySelector('.tabs a[data-k=videollamadas]'); if (t) t.remove();
    document.querySelector('.tabs').style.gridTemplateColumns = 'repeat(3,1fr)';
  }
  arrancar();
})();
