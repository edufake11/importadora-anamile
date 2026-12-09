/* Utilidades compartidas por la web de pedidos y los paneles (Anamile). */
(function () {
  'use strict';
  const TZ = 'America/Lima';
  const C = window.ANAMILE_CONFIG || {};
  const listo = !!(C.SUPABASE_URL && C.SUPABASE_ANON_KEY && window.supabase);
  const sb = listo ? window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'anamile_auth' }
  }) : null;

  // Montos: el servidor guarda numeric(12,2); aquí solo se muestran.
  const soles = n => 'S/ ' + Number(n || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // Convierte "1.234,50" / "1234.5" / "200" en texto "1234.50" sin pasar por decimales binarios.
  function montoTexto(v) {
    let s = String(v == null ? '' : v).trim().replace(/\s|S\/?/gi, '');
    if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(',', '.');
    if (!/^\d{1,6}(\.\d{1,2})?$/.test(s)) return null;
    const [e, d = ''] = s.split('.');
    const t = String(parseInt(e, 10)) + '.' + (d + '00').slice(0, 2);
    return Number(t) > 0 ? t : null;
  }
  const fechaHora = t => t ? new Date(t).toLocaleString('es-PE', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  const fechaCorta = t => t ? new Date(t).toLocaleDateString('es-PE', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' }) : '';
  // Fechas sin hora ("2026-12-09"): se muestran tal cual, sin desfase de zona horaria.
  function fechaDia(d) {
    if (!d) return '';
    const [y, m, dd] = d.split('-').map(Number);
    const f = new Date(Date.UTC(y, m - 1, dd, 12));
    const s = f.toLocaleDateString('es-PE', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
    const hoy = hoyLima();
    if (d === hoy) return 'hoy (' + s + ')';
    if (d === sumarDias(hoy, 1)) return 'mañana (' + s + ')';
    return s;
  }
  function hoyLima() { return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
  function sumarDias(d, n) { const [y, m, dd] = d.split('-').map(Number); const f = new Date(Date.UTC(y, m - 1, dd + n)); return f.toISOString().slice(0, 10); }
  const FRANJA = { manana: 'por la mañana', tarde: 'por la tarde', noche: 'por la noche' };

  const ESTADOS = {
    nuevo: ['Nuevo', 'nuevo'], en_revision: ['En revisión', 'revision'], confirmado: ['Confirmado', 'confirmado'],
    asignado: ['Asignado', 'asignado'], en_preparacion: ['En preparación', 'preparacion'], listo: ['Listo para recoger', 'listo'],
    entregado: ['Entregado', 'entregado'], cancelado: ['Cancelado', 'cancelado']
  };
  const ESTADOS_PAGO = { sin_pagar: ['Sin pagar', 'p-sin'], pago_parcial: ['Pago parcial', 'p-parcial'], pagado: ['Pagado', 'p-pagado'], reembolsado: ['Reembolsado', 'p-reem'] };
  const MOD_PAGO = { pago_total: 'Pago total', adelanto: 'Adelanto parcial', pago_al_recoger: 'Pago al recoger' };
  const MOD_ENTREGA = { recojo_tienda: 'Recojo en tienda', envio_a_coordinar: 'Envío (a coordinar)' };

  // Enlace wa.me con texto correctamente codificado. Solo ABRE WhatsApp: la persona debe presionar Enviar.
  function waLink(celular, texto) {
    let n = String(celular || '').replace(/\D/g, '');
    if (n.length === 9) n = '51' + n;
    return 'https://wa.me/' + n + (texto ? '?text=' + encodeURIComponent(texto) : '');
  }
  // Reemplaza {clave} por su valor. Las claves desconocidas se dejan visibles para que se note.
  const llenar = (tpl, datos) => String(tpl || '').replace(/\{([a-z_]+)\}/g, (m, k) => (datos[k] != null ? String(datos[k]) : m));

  // Lee productos.js (catálogo publicado) y lo convierte en filas para la base de datos.
  function filasCatalogo(PRODUCTS) {
    const out = [];
    for (const g of PRODUCTS) for (const v of g.variants) out.push({
      variante_id: v.id, producto_id: g.id, nombre: g.name, etiqueta: g.variants.length > 1 ? (v.label || '') : '',
      categoria: g.cat || '', img: v.img || '', precio: v.price || null, precio_mayor: v.wholesale || null,
      unidad: (g.unit === 'docena' || /llavero/i.test(g.name)) ? 'docena' : (g.unit || 'unidad'), agotado: !!v.agotado
    });
    return out;
  }

  // Texto de error comprensible (sin detalles técnicos).
  function errorTexto(e) {
    const m = (e && (e.message || e.error_description || e.msg)) || String(e || '');
    if (/Failed to fetch|NetworkError|network/i.test(m)) return 'No hay conexión. Revisa tu internet e inténtalo de nuevo.';
    if (/JWT|token|session/i.test(m)) return 'Tu sesión venció. Vuelve a ingresar.';
    if (/Invalid login credentials/i.test(m)) return 'Correo o contraseña incorrectos.';
    if (/permission|permiso|42501|row-level/i.test(m)) return 'No tienes permiso para esta acción.';
    return m.replace(/^.*?ERROR:\s*/, '') || 'Ocurrió un error inesperado.';
  }

  window.Anamile = { sb, listo, TZ, soles, montoTexto, fechaHora, fechaCorta, fechaDia, hoyLima, sumarDias, FRANJA,
    ESTADOS, ESTADOS_PAGO, MOD_PAGO, MOD_ENTREGA, waLink, llenar, filasCatalogo, errorTexto };
})();
