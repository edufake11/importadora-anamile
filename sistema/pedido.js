/* Formulario de pedido en línea. Los precios mostrados son estimados:
   el servidor vuelve a calcularlos con el catálogo y es el único que decide el total. */
(function () {
  'use strict';
  const A = window.Anamile, $ = id => document.getElementById(id);
  const KEY = 'anamile_sel', KEY_PEDIDO = 'anamile_pedido_clave';
  const MINM = (typeof MIN_MAYOR !== 'undefined' && MIN_MAYOR) || 2;
  const byV = {};
  (typeof PRODUCTS !== 'undefined' ? PRODUCTS : []).forEach(g => g.variants.forEach(v => { byV[v.id] = { g, v }; }));
  const DZ = g => g.unit === 'docena' || /llavero/i.test(g.name);
  const title = (g, v) => g.name + (g.variants.length > 1 && v.label ? ' · ' + v.label : '');
  const TH = s => s.replace(/^img\//, 'img/t/').replace(/\.jpg$/, '.webp');
  const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };

  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  let sel = {};
  try { const o = JSON.parse(localStorage.getItem(KEY) || '{}'); for (const id in o) if (byV[id] && o[id] > 0 && !byV[id].v.agotado) sel[id] = Math.min(+o[id] || 0, 999); } catch (e) { }
  const totalQty = () => Object.values(sel).reduce((a, b) => a + b, 0);

  function pintarItems() {
    const ul = $('pdItems'); ul.replaceChildren();
    const n = totalQty(); let total = 0, sinPrecio = 0;
    for (const id in sel) {
      const { g, v } = byV[id], q = sel[id];
      const usaMayor = v.wholesale && (n >= MINM || !v.price), p = usaMayor ? v.wholesale : v.price;
      const li = el('li'), im = el('img'); im.src = TH(v.img); im.alt = ''; im.loading = 'lazy'; im.width = 56; im.height = 56;
      const w = el('div'); w.append(el('strong', null, title(g, v)), el('small', null, v.id + (p ? ' · ' + A.soles(p) + (DZ(g) ? ' la docena' : ' c/u') + (usaMayor ? ' (por mayor)' : '') : ' · precio por confirmar')));
      const qd = el('div', 'q', q + (DZ(g) ? (q === 1 ? ' doc.' : ' doc.') : ' u.'));
      if (p) { total += Math.round(p * 100) * q; qd.append(el('div', null, A.soles(Math.round(p * 100) * q / 100))); } else sinPrecio++;
      li.append(im, w, qd); ul.append(li);
    }
    $('pdTotal').textContent = total ? A.soles(total / 100) + (sinPrecio ? ' + ' + sinPrecio + ' por confirmar' : '') : 'Por confirmar';
    $('pdNote').textContent = n >= MINM ? '✓ Se aplica el precio por mayor (desde ' + MINM + ' unidades en total).' : 'Con ' + MINM + ' unidades en total se aplica el precio por mayor.';
  }

  async function iniciar() {
    if (!totalQty()) { $('pdEmpty').hidden = false; return; }
    if (!A.listo) { $('pdOff').hidden = false; return; }
    let op;
    try { const r = await A.sb.rpc('opciones_pedido'); if (r.error) throw r.error; op = r.data; } catch (e) { $('pdOff').hidden = false; return; }
    if (!op || op.pedidos_activos === false || !op.metodos.length) { $('pdOff').hidden = false; return; }
    const sm = $('fMetodo');
    sm.append(new Option('Elige un método', ''));
    op.metodos.forEach(m => { const o = new Option(m.nombre, m.clave); o.dataset.info = m.instrucciones || ''; sm.append(o); });
    sm.onchange = () => { const i = sm.selectedOptions[0] && sm.selectedOptions[0].dataset.info; $('fMetodoInfo').hidden = !i; $('fMetodoInfo').textContent = i || ''; };
    const hoy = A.hoyLima(); $('fFecha').min = hoy; $('fFecha').max = A.sumarDias(hoy, 60);
    try { const d = JSON.parse(localStorage.getItem('anamile_cliente') || 'null'); if (d) { $('fNombre').value = d.n || ''; $('fCel').value = d.c || ''; } } catch (e) { }
    pintarItems();
    $('pdForm').hidden = false;
  }

  function error(msg, campo) {
    const e = $('pdErr'); e.textContent = msg; e.hidden = !msg;
    document.querySelectorAll('[aria-invalid]').forEach(x => x.removeAttribute('aria-invalid'));
    if (campo) { campo.setAttribute('aria-invalid', 'true'); campo.focus(); }
    return false;
  }

  function validar() {
    const nombre = $('fNombre').value.trim().replace(/\s+/g, ' ');
    let cel = $('fCel').value.replace(/\D/g, ''); if (cel.length === 11 && cel.startsWith('51')) cel = cel.slice(2);
    const dni = $('fDni').value.replace(/\D/g, '');
    if (nombre.length < 3 || !/\s/.test(nombre)) return error('Escribe tu nombre y apellido.', $('fNombre'));
    if (!/^9\d{8}$/.test(cel)) return error('El celular debe tener 9 dígitos y empezar con 9.', $('fCel'));
    if (dni && !/^\d{8}$/.test(dni)) return error('El DNI debe tener 8 dígitos.', $('fDni'));
    if (!$('fMetodo').value) return error('Elige un método de pago.', $('fMetodo'));
    const f = $('fComp').files[0], montoRaw = $('fMonto').value.trim();
    let monto = null;
    if (f || montoRaw) {
      monto = A.montoTexto(montoRaw);
      if (!monto) return error('Escribe el monto que pagaste (por ejemplo 200.00).', $('fMonto'));
      if (f && f.size > 5 * 1024 * 1024) return error('El comprobante pesa más de 5 MB. Envía una foto más liviana.', $('fComp'));
    }
    if (!$('fAcepto').checked) return error('Debes aceptar el uso de tus datos para atender el pedido.', $('fAcepto'));
    error('');
    return { nombre, cel, dni, monto, f };
  }

  $('pdForm').addEventListener('submit', async ev => {
    ev.preventDefault();
    const d = validar(); if (!d) return;
    const btn = $('pdSend'); btn.disabled = true; btn.textContent = 'Enviando tu pedido…';
    // La misma clave se reutiliza si hay que reintentar: el servidor no crea el pedido dos veces.
    let clave = sessionStorage.getItem(KEY_PEDIDO);
    if (!clave) { clave = uuid(); sessionStorage.setItem(KEY_PEDIDO, clave); }
    try {
      let comprobante_path = null;
      if (d.f) {
        const ext = ((d.f.name.split('.').pop() || '').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg').slice(0, 5);
        comprobante_path = 'web/' + clave + '/comprobante-' + Date.now() + '.' + ext;
        const up = await A.sb.storage.from('comprobantes').upload(comprobante_path, d.f, { upsert: false, contentType: d.f.type || undefined });
        if (up.error) throw new Error('No se pudo subir el comprobante. Intenta con una foto JPG o PNG.');
      }
      const r = await A.sb.rpc('crear_pedido', { p: {
        idempotency_key: clave, nombre: d.nombre, dni: d.dni || null, celular: d.cel,
        metodo_pago: $('fMetodo').value,
        modalidad_pago: document.querySelector('input[name=modPago]:checked').value,
        modalidad_entrega: document.querySelector('input[name=modEntrega]:checked').value,
        fecha_recojo: $('fFecha').value || null, franja_recojo: $('fFranja').value || null,
        observaciones: $('fObs').value.trim() || null,
        comprobante_path, monto_pagado: d.monto, referencia: $('fRef').value.trim() || null,
        items: Object.entries(sel).map(([variante_id, cantidad]) => ({ variante_id, cantidad }))
      } });
      if (r.error) throw r.error;
      sessionStorage.removeItem(KEY_PEDIDO);
      try { localStorage.removeItem(KEY); localStorage.setItem('anamile_cliente', JSON.stringify({ n: d.nombre, c: d.cel })); } catch (e) { }
      $('pdForm').hidden = true; $('pdOk').hidden = false;
      $('okCode').textContent = r.data.codigo;
      $('okExtra').textContent = (r.data.precio_por_confirmar ? 'Algunos productos tienen precio por confirmar. ' : 'Total registrado: ' + A.soles(r.data.total) + '. ') + (d.monto ? 'Tu pago de ' + A.soles(d.monto) + ' quedó pendiente de verificación.' : '');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      try { if (window.gtag) gtag('event', 'purchase', { transaction_id: r.data.codigo, currency: 'PEN', value: Number(r.data.total) }); } catch (e) { }
    } catch (e) {
      error(A.errorTexto(e));
    } finally { btn.disabled = false; btn.textContent = 'Confirmar pedido'; }
  });

  $('pdForm').addEventListener('input', () => { if (!$('pdErr').hidden) error(''); });
  iniciar();
})();
