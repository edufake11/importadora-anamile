/* Solicitud pública de videollamada. El servidor valida y limita las solicitudes;
   la videollamada la hace una asesora desde WhatsApp oficial (no hay llamadas automáticas). */
(function () {
  'use strict';
  const A = window.Anamile, $ = id => document.getElementById(id);
  const KEY = 'anamile_video_clave';
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  function error(msg, campo) {
    const e = $('vErr'); e.textContent = msg || ''; e.hidden = !msg;
    document.querySelectorAll('[aria-invalid]').forEach(x => x.removeAttribute('aria-invalid'));
    if (campo) { campo.setAttribute('aria-invalid', 'true'); campo.focus(); }
  }

  async function iniciar() {
    if (!A.listo || !(window.ANAMILE_CONFIG || {}).VIDEOLLAMADAS_ACTIVAS) { $('vlOff').hidden = false; return; }
    let op;
    try { const r = await A.sb.rpc('opciones_videollamada'); if (r.error) throw r.error; op = r.data; } catch (e) { $('vlOff').hidden = false; return; }
    if (!op || op.activas === false) { $('vlOff').hidden = false; return; }
    const sc = $('vCat');
    sc.append(new Option('Elige una categoría', ''));
    (op.categorias || []).forEach(c => sc.append(new Option(c, c)));
    sc.append(new Option('Varias categorías', 'Varias categorías'));
    const pre = new URLSearchParams(location.search).get('cat');
    if (pre && [...sc.options].some(o => o.value === pre)) sc.value = pre;
    const hoy = A.hoyLima(); $('vFecha').min = hoy; $('vFecha').max = A.sumarDias(hoy, 30);
    try { const d = JSON.parse(localStorage.getItem('anamile_cliente') || 'null'); if (d) { $('vNombre').value = d.n || ''; $('vCel').value = d.c || ''; } } catch (e) { }
    $('vlForm').hidden = false;
  }

  $('vlForm').addEventListener('submit', async e => {
    e.preventDefault(); error('');
    const nombre = $('vNombre').value.trim().replace(/\s+/g, ' ');
    let cel = $('vCel').value.replace(/\D/g, ''); if (cel.length === 11 && cel.startsWith('51')) cel = cel.slice(2);
    if (nombre.length < 3) return error('Escribe tu nombre y apellido.', $('vNombre'));
    if (!/^9\d{8}$/.test(cel)) return error('El número de WhatsApp debe tener 9 dígitos y empezar con 9.', $('vCel'));
    if (!$('vCat').value) return error('Elige qué productos quieres ver.', $('vCat'));
    if ($('vMotivo').value.trim().length < 3) return error('Cuéntanos brevemente qué te gustaría ver.', $('vMotivo'));
    if (!$('vAcepto').checked) return error('Para continuar acepta el uso de tus datos.', $('vAcepto'));
    const b = $('vSend'); b.disabled = true; b.textContent = 'Enviando…';
    let clave = sessionStorage.getItem(KEY); if (!clave) { clave = uuid(); sessionStorage.setItem(KEY, clave); }
    try {
      const r = await A.sb.rpc('solicitar_videollamada', { p: {
        idempotency_key: clave, nombre, celular: cel, categoria: $('vCat').value, motivo: $('vMotivo').value.trim(),
        fecha_preferida: $('vFecha').value || null, franja: $('vFranja').value || null, horario_texto: $('vHorario').value.trim() || null } });
      if (r.error) throw r.error;
      sessionStorage.removeItem(KEY);
      try { localStorage.setItem('anamile_cliente', JSON.stringify({ n: nombre, c: cel })); } catch (x) { }
      $('vOkCode').textContent = r.data.codigo; $('vlForm').hidden = true; $('vlOk').hidden = false; window.scrollTo(0, 0);
      try { if (window.gtag) gtag('event', 'generate_lead', { method: 'videollamada' }); } catch (x) { }
    } catch (er) { error(A.errorTexto(er)); }
    finally { b.disabled = false; b.textContent = 'Solicitar videollamada'; }
  });

  iniciar();
})();
