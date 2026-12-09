-- =====================================================================
-- Importadora Anamile · Fase 2: panel de empleadas, videollamadas,
-- comunicación interna y notificaciones.
-- Migración INCREMENTAL: se ejecuta una sola vez DESPUÉS de la Fase 1.
-- No vuelve a crear ni borra nada de la Fase 1 y no elimina datos:
--   · agrega columnas opcionales (vacías) al pedido y a las notificaciones,
--   · crea tablas nuevas (videollamadas, mensajes_internos),
--   · crea funciones nuevas y reemplaza solo resumen_panel() (misma firma),
--   · quita a las empleadas la lectura directa de pedidos y productos de pedidos
--     (desde ahora solo leen lo autorizado mediante empleada_mis_pedidos()).
-- Toda la migración ocurre en una transacción: si algo falla, no queda nada a medias.
-- =====================================================================
begin;

-- Protección: exige que la Fase 1 esté aplicada y que la Fase 2 no lo esté.
do $$ begin
  if to_regclass('public.pedidos') is null or to_regprocedure('public.crear_pedido(jsonb)') is null then
    raise exception 'Primero ejecuta la migración de la Fase 1 (20261208000100_fase1_pedidos.sql).';
  end if;
  if to_regclass('public.videollamadas') is not null then
    raise exception 'La migración de la Fase 2 ya fue aplicada. No la ejecutes de nuevo.';
  end if;
end $$;

-- ---------- Tipos ----------
create type public.estado_videollamada as enum ('pendiente','asignada','en_atencion','finalizada','cancelada');

-- ---------- Seguimiento del pedido por la empleada (columnas nuevas, vacías) ----------
alter table public.pedidos
  add column asignacion_confirmada_at timestamptz,   -- la empleada confirmó que recibió el encargo
  add column listo_at timestamptz,                   -- cuándo quedó listo para recoger
  add column cliente_llego_at timestamptz,           -- la empleada avisó que el cliente llegó
  add column entrega_solicitada_at timestamptz;      -- la empleada pidió a Adriana confirmar la entrega

-- Si el pedido cambia de empleada o deja de estar listo, el seguimiento se reinicia.
create or replace function public.seguimiento_pedido() returns trigger language plpgsql as $$
begin
  if new.empleada_id is distinct from old.empleada_id then
    new.asignacion_confirmada_at := null; new.cliente_llego_at := null; new.entrega_solicitada_at := null;
  end if;
  if new.estado is distinct from old.estado then
    if new.estado = 'listo' then new.listo_at := coalesce(new.listo_at, now()); end if;
    if new.estado not in ('listo','entregado') then
      new.listo_at := null; new.cliente_llego_at := null; new.entrega_solicitada_at := null;
    end if;
  end if;
  return new;
end $$;
create trigger pedidos_seguimiento before update on public.pedidos for each row execute function public.seguimiento_pedido();

-- ---------- Videollamadas ----------
create table public.videollamadas (
  id bigint generated always as identity primary key,
  codigo text unique,
  nombre text not null check (length(btrim(nombre)) between 3 and 100),
  celular text not null check (celular ~ '^9[0-9]{8}$'),
  categoria text not null check (length(btrim(categoria)) between 2 and 60),
  motivo text not null check (length(btrim(motivo)) between 3 and 500),
  fecha_preferida date,
  franja text check (franja in ('manana','tarde','noche')),
  horario_texto text check (length(horario_texto) <= 120),
  estado public.estado_videollamada not null default 'pendiente',
  empleada_id bigint references public.empleadas(id),
  asignada_at timestamptz,
  recepcion_confirmada_at timestamptz,
  atencion_at timestamptz,
  finalizada_at timestamptz,
  cancelada_at timestamptz,
  motivo_cancelacion text check (length(motivo_cancelacion) <= 300),
  resultado text check (length(resultado) <= 1000),
  idempotency_key uuid not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.videollamadas (estado, created_at);
create index on public.videollamadas (empleada_id);
create index on public.videollamadas (celular);

create or replace function public.poner_codigo_videollamada() returns trigger language plpgsql as $$
begin new.codigo := 'VID-' || lpad(new.id::text, 6, '0'); return new; end $$;
create trigger videollamadas_codigo before insert on public.videollamadas for each row execute function public.poner_codigo_videollamada();
create trigger videollamadas_updated before update on public.videollamadas for each row execute function public.tocar_updated_at();
create trigger videollamadas_sin_borrar before delete on public.videollamadas for each row execute function public.bloquear_cambios();

-- ---------- Comunicación interna (una conversación por empleada con Adriana) ----------
create table public.mensajes_internos (
  id bigint generated always as identity primary key,
  empleada_id bigint not null references public.empleadas(id),     -- conversación
  de_admin boolean not null,                                      -- true: Adriana → empleada; false: empleada → Adriana
  autor_id uuid references auth.users(id) on delete set null,   -- el nombre queda en autor_nombre
  autor_nombre text,
  tipo text not null default 'mensaje' check (tipo in ('mensaje','instruccion','respuesta','inconveniente','observacion')),
  texto text not null check (length(btrim(texto)) between 1 and 1000),
  pedido_id bigint references public.pedidos(id),
  videollamada_id bigint references public.videollamadas(id),
  requiere_confirmacion boolean not null default false,
  confirmado_at timestamptz,
  leido_at timestamptz,                                           -- leído por quien lo recibe
  created_at timestamptz not null default now()
);
create index on public.mensajes_internos (empleada_id, created_at desc);
create index on public.mensajes_internos (pedido_id);
create index on public.mensajes_internos (videollamada_id);
create trigger mensajes_sin_borrar before delete on public.mensajes_internos for each row execute function public.bloquear_cambios();

-- El texto, autor y destinatario de un mensaje no se pueden cambiar (solo leído / confirmado).
create or replace function public.proteger_mensaje() returns trigger language plpgsql as $$
begin
  if (new.empleada_id, new.de_admin, new.tipo, new.texto, new.pedido_id, new.videollamada_id, new.created_at, new.autor_nombre)
     is distinct from (old.empleada_id, old.de_admin, old.tipo, old.texto, old.pedido_id, old.videollamada_id, old.created_at, old.autor_nombre)
     or (new.autor_id is not null and new.autor_id is distinct from old.autor_id) then
    raise exception 'Un mensaje enviado no se puede modificar.';
  end if;   -- (autor_id solo puede quedar vacío si se elimina el usuario; el nombre se conserva)
  return new;
end $$;
create trigger mensajes_protegidos before update on public.mensajes_internos for each row execute function public.proteger_mensaje();

-- ---------- Notificaciones: enlace opcional a una videollamada ----------
alter table public.notificaciones add column videollamada_id bigint references public.videollamadas(id);
create index on public.notificaciones (empleada_id, leida, created_at desc);

create or replace function public.notificar_empleada(p_empleada_id bigint, p_tipo text, p_titulo text, p_cuerpo text,
  p_pedido_id bigint default null, p_videollamada_id bigint default null) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into public.notificaciones(destino, empleada_id, tipo, titulo, cuerpo, pedido_id, videollamada_id)
  values ('empleada', p_empleada_id, p_tipo, p_titulo, p_cuerpo, p_pedido_id, p_videollamada_id)
$$;

-- Aviso para Adriana originado por una empleada (empleada_id = quién lo generó; destino sigue siendo 'admin').
create or replace function public.notificar_admin_de(p_empleada_id bigint, p_tipo text, p_titulo text, p_cuerpo text,
  p_pedido_id bigint default null, p_videollamada_id bigint default null) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into public.notificaciones(destino, empleada_id, tipo, titulo, cuerpo, pedido_id, videollamada_id)
  values ('admin', p_empleada_id, p_tipo, p_titulo, p_cuerpo, p_pedido_id, p_videollamada_id)
$$;

-- Exige una empleada con usuario activo y devuelve su id.
create or replace function public.exigir_empleada() returns bigint
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v bigint;
begin
  v := public.mi_empleada_id();
  if v is null then raise exception 'No tienes permiso para esta acción' using errcode = '42501'; end if;
  return v;
end $$;

-- Muestra solo los últimos dígitos (para identificar al cliente sin exponer el dato completo).
create or replace function public.ocultar_digitos(p text, p_visibles int default 3) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when p is null or p = '' then null else repeat('•', greatest(length(p) - p_visibles, 0)) || right(p, p_visibles) end
$$;

-- =====================================================================
-- Panel de empleadas: lectura (solo lo mínimo necesario)
-- =====================================================================
-- Pedidos asignados a la empleada que inició sesión: en curso y los cerrados en los últimos 3 días.
-- No incluye celular ni DNI completos, ni pagos, ni notas internas de Adriana.
create or replace function public.empleada_mis_pedidos() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_emp bigint := public.exigir_empleada();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', p.id, 'codigo', p.codigo, 'estado', p.estado, 'created_at', p.created_at,
      'fecha_recojo', p.fecha_recojo, 'franja_recojo', p.franja_recojo, 'modalidad_entrega', p.modalidad_entrega,
      'cliente_nombre', p.cliente_nombre, 'cliente_dni_ultimos', public.ocultar_digitos(p.cliente_dni),
      'cliente_celular_ultimos', public.ocultar_digitos(p.cliente_celular),
      'observaciones_cliente', p.observaciones,
      'total', p.total, 'saldo', p.saldo, 'pagado', p.estado_pago = 'pagado', 'precio_por_confirmar', p.precio_por_confirmar,
      'asignacion_confirmada_at', p.asignacion_confirmada_at, 'listo_at', p.listo_at,
      'cliente_llego_at', p.cliente_llego_at, 'entrega_solicitada_at', p.entrega_solicitada_at, 'entregado_at', p.entregado_at,
      'instrucciones', (select a.nota from public.asignaciones a where a.pedido_id = p.id and a.empleada_id = v_emp order by a.id desc limit 1),
      'asignado_at', (select a.created_at from public.asignaciones a where a.pedido_id = p.id and a.empleada_id = v_emp order by a.id desc limit 1),
      'items', (select coalesce(jsonb_agg(jsonb_build_object('variante_id', i.variante_id, 'descripcion', i.descripcion, 'img', i.img,
                  'cantidad', i.cantidad, 'unidad', i.unidad) order by i.id), '[]') from public.pedido_items i where i.pedido_id = p.id)
    ) order by p.created_at desc)
    from public.pedidos p
    where p.empleada_id = v_emp
      and (p.estado not in ('entregado','cancelado') or p.updated_at > now() - interval '3 days')), '[]'::jsonb);
end $$;

create or replace function public.empleada_mis_videollamadas() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_emp bigint := public.exigir_empleada(); v_nombre text; v_tpl text;
begin
  select nombre into v_nombre from public.empleadas where id = v_emp;
  select cuerpo into v_tpl from public.plantillas_whatsapp where clave = 'videollamada_empleada';
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', v.id, 'codigo', v.codigo, 'estado', v.estado, 'nombre', v.nombre, 'celular', v.celular,
      'categoria', v.categoria, 'motivo', v.motivo, 'fecha_preferida', v.fecha_preferida, 'franja', v.franja,
      'horario_texto', v.horario_texto, 'created_at', v.created_at, 'asignada_at', v.asignada_at,
      'recepcion_confirmada_at', v.recepcion_confirmada_at, 'atencion_at', v.atencion_at, 'finalizada_at', v.finalizada_at,
      'resultado', v.resultado,
      'mensaje_whatsapp', replace(replace(replace(coalesce(v_tpl, ''), '{cliente}', split_part(v.nombre, ' ', 1)), '{empleada}', coalesce(v_nombre, '')), '{categoria}', v.categoria)
    ) order by (v.estado in ('finalizada','cancelada')), v.created_at)
    from public.videollamadas v
    where v.empleada_id = v_emp
      and (v.estado not in ('finalizada','cancelada') or v.updated_at > now() - interval '3 days')), '[]'::jsonb);
end $$;

-- Conversación con Adriana (de la empleada que inició sesión).
create or replace function public.empleada_mis_mensajes(p_limite int default 100) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_emp bigint := public.exigir_empleada();
begin
  return coalesce((select jsonb_agg(x order by x.created_at, x.id) from (
    select m.id, m.de_admin, m.autor_nombre, m.tipo, m.texto, m.pedido_id, m.videollamada_id, m.requiere_confirmacion,
           m.confirmado_at, m.leido_at, m.created_at,
           (select codigo from public.pedidos where id = m.pedido_id) pedido_codigo,
           (select codigo from public.videollamadas where id = m.videollamada_id) videollamada_codigo
      from public.mensajes_internos m where m.empleada_id = v_emp
     order by m.created_at desc, m.id desc limit least(greatest(coalesce(p_limite, 100), 1), 300)) x), '[]'::jsonb);
end $$;

create or replace function public.empleada_resumen() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_emp bigint := public.exigir_empleada();
begin
  return jsonb_build_object(
    'empleada', (select nombre from public.empleadas where id = v_emp),
    'notificaciones', (select count(*) from public.notificaciones where destino = 'empleada' and empleada_id = v_emp and not leida),
    'mensajes', (select count(*) from public.mensajes_internos where empleada_id = v_emp and de_admin and leido_at is null),
    'por_confirmar', (select count(*) from public.mensajes_internos where empleada_id = v_emp and de_admin and requiere_confirmacion and confirmado_at is null),
    'pedidos_activos', (select count(*) from public.pedidos where empleada_id = v_emp and estado not in ('entregado','cancelado')),
    'videollamadas_activas', (select count(*) from public.videollamadas where empleada_id = v_emp and estado in ('asignada','en_atencion')));
end $$;

-- =====================================================================
-- Panel de empleadas: acciones permitidas (todo lo demás lo rechaza la base)
-- =====================================================================
-- Acciones: confirmar_asignacion · en_preparacion · listo · cliente_llego · solicitar_entrega.
-- La empleada NO puede: cambiar precios, registrar o confirmar pagos, entregar, cancelar ni ver pedidos ajenos.
create or replace function public.empleada_accion_pedido(p_pedido_id bigint, p_accion text, p_nota text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_emp bigint := public.exigir_empleada(); v public.pedidos; v_nombre text; v_nota text := nullif(btrim(coalesce(p_nota, '')), '');
begin
  if v_nota is not null and length(v_nota) > 500 then raise exception 'La nota es muy larga (máximo 500 caracteres).'; end if;
  select * into v from public.pedidos where id = p_pedido_id for update;
  if not found or v.empleada_id is distinct from v_emp then
    raise exception 'Este pedido no está asignado a ti.' using errcode = '42501';
  end if;
  if v.estado in ('entregado','cancelado') then raise exception 'Este pedido ya está %.', v.estado; end if;
  select nombre into v_nombre from public.empleadas where id = v_emp;

  if p_accion = 'confirmar_asignacion' then
    if v.asignacion_confirmada_at is null then
      update public.pedidos set asignacion_confirmada_at = now() where id = v.id returning * into v;
      perform public.registrar_auditoria('empleada_confirma', 'pedido', v.id::text, v.id, v_nombre || ' confirmó que recibió el encargo');
      perform public.notificar_admin_de(v_emp, 'asignacion_confirmada', v_nombre || ' recibió ' || v.codigo, null, v.id);
    end if;

  elsif p_accion = 'en_preparacion' then
    if v.estado not in ('asignado','confirmado') then raise exception 'Solo un pedido asignado puede pasar a preparación (ahora está %).', v.estado; end if;
    update public.pedidos set estado = 'en_preparacion', asignacion_confirmada_at = coalesce(asignacion_confirmada_at, now()) where id = v.id returning * into v;
    perform public.registrar_auditoria('estado', 'pedido', v.id::text, v.id, 'Estado: en_preparacion · marcado por ' || v_nombre);

  elsif p_accion = 'listo' then
    if v.estado not in ('asignado','confirmado','en_preparacion') then raise exception 'No se puede marcar como listo un pedido en estado %.', v.estado; end if;
    update public.pedidos set estado = 'listo', asignacion_confirmada_at = coalesce(asignacion_confirmada_at, now()) where id = v.id returning * into v;
    perform public.registrar_auditoria('estado', 'pedido', v.id::text, v.id, 'Estado: listo · marcado por ' || v_nombre);
    perform public.notificar_admin_de(v_emp, 'pedido_listo', v.codigo || ' listo para recoger', v_nombre || ' lo marcó como listo', v.id);

  elsif p_accion = 'cliente_llego' then
    if v.estado <> 'listo' then raise exception 'Primero marca el pedido como listo para recoger.'; end if;
    update public.pedidos set cliente_llego_at = now() where id = v.id returning * into v;
    perform public.registrar_auditoria('cliente_llego', 'pedido', v.id::text, v.id, v_nombre || ' avisó que el cliente llegó a recoger' || coalesce(' · ' || v_nota, ''));
    perform public.notificar_admin_de(v_emp, 'cliente_llego', 'El cliente de ' || v.codigo || ' llegó a recoger',
      v.cliente_nombre || ' · atiende ' || v_nombre || case when v.saldo > 0 then ' · saldo S/ ' || to_char(v.saldo, 'FM999G990D00') else ' · sin saldo' end, v.id);

  elsif p_accion = 'solicitar_entrega' then
    if v.estado <> 'listo' then raise exception 'Primero marca el pedido como listo para recoger.'; end if;
    update public.pedidos set entrega_solicitada_at = now(), cliente_llego_at = coalesce(cliente_llego_at, now()) where id = v.id returning * into v;
    perform public.registrar_auditoria('solicitar_entrega', 'pedido', v.id::text, v.id, v_nombre || ' pidió confirmar la entrega' || coalesce(' · ' || v_nota, ''));
    perform public.notificar_admin_de(v_emp, 'entrega_solicitada', 'Confirmar entrega de ' || v.codigo,
      v_nombre || case when v.saldo > 0 then ' · FALTA COBRAR S/ ' || to_char(v.saldo, 'FM999G990D00') else ' · pagado' end || coalesce(' · ' || v_nota, ''), v.id);

  else
    raise exception 'Acción no permitida.' using errcode = '42501';
  end if;

  -- Una nota adjunta queda como observación interna del pedido.
  if v_nota is not null and p_accion in ('cliente_llego','solicitar_entrega') then
    insert into public.mensajes_internos(empleada_id, de_admin, autor_id, autor_nombre, tipo, texto, pedido_id)
    values (v_emp, false, auth.uid(), v_nombre, 'observacion', v_nota, v.id);
  end if;
  return jsonb_build_object('estado', v.estado, 'asignacion_confirmada_at', v.asignacion_confirmada_at,
    'cliente_llego_at', v.cliente_llego_at, 'entrega_solicitada_at', v.entrega_solicitada_at);
end $$;

-- Acciones de la empleada sobre una videollamada: confirmar · iniciar · finalizar.
create or replace function public.empleada_accion_videollamada(p_id bigint, p_accion text, p_nota text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_emp bigint := public.exigir_empleada(); v public.videollamadas; v_nombre text; v_nota text := nullif(btrim(coalesce(p_nota, '')), '');
begin
  if v_nota is not null and length(v_nota) > 1000 then raise exception 'La nota es muy larga.'; end if;
  select * into v from public.videollamadas where id = p_id for update;
  if not found or v.empleada_id is distinct from v_emp then raise exception 'Esta videollamada no está asignada a ti.' using errcode = '42501'; end if;
  select nombre into v_nombre from public.empleadas where id = v_emp;
  if p_accion = 'confirmar' then
    if v.estado not in ('asignada','en_atencion') then raise exception 'La videollamada está %.', v.estado; end if;
    if v.recepcion_confirmada_at is null then
      update public.videollamadas set recepcion_confirmada_at = now() where id = v.id returning * into v;
      perform public.registrar_auditoria('empleada_confirma', 'videollamada', v.id::text, null, v_nombre || ' confirmó la videollamada ' || v.codigo);
      perform public.notificar_admin_de(v_emp, 'videollamada_confirmada', v_nombre || ' recibió la videollamada ' || v.codigo, v.nombre, null, v.id);
    end if;
  elsif p_accion = 'iniciar' then
    if v.estado <> 'asignada' then raise exception 'Solo una videollamada asignada puede pasar a atención (está %).', v.estado; end if;
    update public.videollamadas set estado = 'en_atencion', atencion_at = now(), recepcion_confirmada_at = coalesce(recepcion_confirmada_at, now())
     where id = v.id returning * into v;
    perform public.registrar_auditoria('estado', 'videollamada', v.id::text, null, v.codigo || ': en atención · ' || v_nombre);
  elsif p_accion = 'finalizar' then
    if v.estado not in ('asignada','en_atencion') then raise exception 'La videollamada está %.', v.estado; end if;
    update public.videollamadas set estado = 'finalizada', finalizada_at = now(), atencion_at = coalesce(atencion_at, now()),
       resultado = coalesce(v_nota, resultado) where id = v.id returning * into v;
    perform public.registrar_auditoria('estado', 'videollamada', v.id::text, null, v.codigo || ': finalizada · ' || v_nombre || coalesce(' · ' || v_nota, ''));
    perform public.notificar_admin_de(v_emp, 'videollamada_finalizada', 'Videollamada ' || v.codigo || ' finalizada', v_nombre || coalesce(' · ' || v_nota, ''), null, v.id);
  else
    raise exception 'Acción no permitida.' using errcode = '42501';
  end if;
  return jsonb_build_object('estado', v.estado, 'recepcion_confirmada_at', v.recepcion_confirmada_at);
end $$;

create or replace function public.marcar_mis_notificaciones_leidas(p_ids bigint[] default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_emp bigint := public.exigir_empleada();
begin
  update public.notificaciones set leida = true
   where destino = 'empleada' and empleada_id = v_emp and not leida and (p_ids is null or id = any(p_ids));
end $$;

-- =====================================================================
-- Comunicación interna (Adriana ↔ empleadas)
-- =====================================================================
-- Adriana: tipos mensaje / instruccion (con confirmación opcional), a la empleada indicada.
-- Empleada: tipos mensaje / respuesta / inconveniente / observacion, siempre a Adriana y sobre lo suyo.
create or replace function public.enviar_mensaje_interno(p_empleada_id bigint, p_texto text, p_tipo text default 'mensaje',
  p_pedido_id bigint default null, p_videollamada_id bigint default null, p_requiere_confirmacion boolean default false) returns public.mensajes_internos
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_admin boolean := public.es_admin(); v_emp bigint; v_texto text := btrim(coalesce(p_texto, '')); r public.mensajes_internos;
  v_autor text; v_ped text; v_vid text; v_emp_nombre text;
begin
  if length(v_texto) = 0 then raise exception 'Escribe el mensaje.'; end if;
  if length(v_texto) > 1000 then raise exception 'El mensaje es muy largo (máximo 1000 caracteres).'; end if;
  select nombre into v_autor from public.perfiles where id = auth.uid();

  if v_admin then
    v_emp := p_empleada_id;
    if not exists (select 1 from public.empleadas where id = v_emp) then raise exception 'Empleada no encontrada.'; end if;
    if p_tipo not in ('mensaje','instruccion') then raise exception 'Tipo de mensaje no válido.'; end if;
    if p_pedido_id is not null and not exists (select 1 from public.pedidos where id = p_pedido_id) then raise exception 'Pedido no encontrado.'; end if;
    if p_videollamada_id is not null and not exists (select 1 from public.videollamadas where id = p_videollamada_id) then raise exception 'Videollamada no encontrada.'; end if;
  else
    v_emp := public.exigir_empleada();
    if p_tipo not in ('mensaje','respuesta','inconveniente','observacion') then raise exception 'Tipo de mensaje no válido.' using errcode = '42501'; end if;
    if p_pedido_id is not null and not exists (select 1 from public.pedidos where id = p_pedido_id and empleada_id = v_emp) then
      raise exception 'Ese pedido no está asignado a ti.' using errcode = '42501';
    end if;
    if p_videollamada_id is not null and not exists (select 1 from public.videollamadas where id = p_videollamada_id and empleada_id = v_emp) then
      raise exception 'Esa videollamada no está asignada a ti.' using errcode = '42501';
    end if;
    perform public.limitar('mensaje:' || auth.uid()::text, 60, interval '10 minutes');
  end if;

  insert into public.mensajes_internos(empleada_id, de_admin, autor_id, autor_nombre, tipo, texto, pedido_id, videollamada_id, requiere_confirmacion)
  values (v_emp, v_admin, auth.uid(), v_autor, p_tipo, v_texto, p_pedido_id, p_videollamada_id, v_admin and p_tipo = 'instruccion' and coalesce(p_requiere_confirmacion, false))
  returning * into r;

  select codigo into v_ped from public.pedidos where id = p_pedido_id;
  select codigo into v_vid from public.videollamadas where id = p_videollamada_id;
  if v_admin then
    perform public.notificar_empleada(v_emp, case when p_tipo = 'instruccion' then 'instruccion' else 'mensaje' end,
      case when p_tipo = 'instruccion' then 'Nueva instrucción de ' else 'Mensaje de ' end || coalesce(v_autor, 'Adriana') || coalesce(' · ' || v_ped, '') || coalesce(' · ' || v_vid, ''),
      left(v_texto, 140), p_pedido_id, p_videollamada_id);
  else
    select nombre into v_emp_nombre from public.empleadas where id = v_emp;
    perform public.notificar_admin_de(v_emp, case when p_tipo = 'inconveniente' then 'inconveniente' else 'mensaje_empleada' end,
      case p_tipo when 'inconveniente' then '⚠️ Inconveniente reportado por ' when 'observacion' then 'Observación de ' else 'Mensaje de ' end || v_emp_nombre || coalesce(' · ' || v_ped, '') || coalesce(' · ' || v_vid, ''),
      left(v_texto, 140), p_pedido_id, p_videollamada_id);
  end if;
  perform public.registrar_auditoria('mensaje', 'mensaje_interno', r.id::text, p_pedido_id,
    case when v_admin then 'Adriana → ' || (select nombre from public.empleadas where id = v_emp) else v_emp_nombre || ' → Adriana' end || ' (' || p_tipo || ')');
  return r;
end $$;

-- La empleada confirma que leyó y aplicará una instrucción.
create or replace function public.confirmar_instruccion(p_mensaje_id bigint) returns public.mensajes_internos
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_emp bigint := public.exigir_empleada(); r public.mensajes_internos; v_nombre text;
begin
  select * into r from public.mensajes_internos where id = p_mensaje_id for update;
  if not found or r.empleada_id <> v_emp or not r.de_admin then raise exception 'Mensaje no encontrado.' using errcode = '42501'; end if;
  if r.confirmado_at is not null then return r; end if;
  update public.mensajes_internos set confirmado_at = now(), leido_at = coalesce(leido_at, now()) where id = r.id returning * into r;
  select nombre into v_nombre from public.empleadas where id = v_emp;
  perform public.notificar_admin_de(v_emp, 'instruccion_confirmada', v_nombre || ' confirmó tu instrucción', left(r.texto, 140), r.pedido_id, r.videollamada_id);
  perform public.registrar_auditoria('confirmar_instruccion', 'mensaje_interno', r.id::text, r.pedido_id, v_nombre || ' confirmó una instrucción');
  return r;
end $$;

-- Marca como leídos los mensajes recibidos (Adriana: los de una empleada; empleada: los de Adriana).
create or replace function public.marcar_mensajes_leidos(p_empleada_id bigint default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_emp bigint;
begin
  if public.es_admin() then
    update public.mensajes_internos set leido_at = now() where not de_admin and leido_at is null and (p_empleada_id is null or empleada_id = p_empleada_id);
  else
    v_emp := public.exigir_empleada();
    update public.mensajes_internos set leido_at = now() where de_admin and leido_at is null and empleada_id = v_emp;
  end if;
end $$;

-- =====================================================================
-- Videollamadas: solicitud pública (sin cuenta) y gestión de Adriana
-- =====================================================================
create or replace function public.opciones_videollamada() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'activas', coalesce((select (valor #>> '{}')::boolean from public.configuracion where clave = 'videollamadas_activas'), true),
    'categorias', coalesce((select jsonb_agg(c order by c) from (select distinct categoria c from public.catalogo_variantes where activo and categoria <> '') x), '[]'::jsonb))
$$;

create or replace function public.solicitar_videollamada(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_key uuid; v public.videollamadas; v_nombre text; v_cel text; v_cat text; v_motivo text; v_fecha date; v_franja text; v_hor text; v_ip text;
  v_hoy date := (now() at time zone 'America/Lima')::date;
begin
  if not coalesce((select (valor #>> '{}')::boolean from public.configuracion where clave = 'videollamadas_activas'), true) then
    raise exception 'Las videollamadas no están disponibles por ahora. Escríbenos por WhatsApp.';
  end if;
  v_key := nullif(p->>'idempotency_key', '')::uuid;
  if v_key is null then raise exception 'Falta la clave de la solicitud.'; end if;
  select * into v from public.videollamadas where idempotency_key = v_key;
  if found then return jsonb_build_object('codigo', v.codigo, 'repetido', true); end if;

  v_nombre := regexp_replace(btrim(coalesce(p->>'nombre', '')), '\s+', ' ', 'g');
  v_cel := regexp_replace(coalesce(p->>'celular', ''), '\D', '', 'g');
  if length(v_cel) = 11 and left(v_cel, 2) = '51' then v_cel := substr(v_cel, 3); end if;
  v_cat := btrim(coalesce(p->>'categoria', ''));
  v_motivo := btrim(coalesce(p->>'motivo', ''));
  v_fecha := nullif(p->>'fecha_preferida', '')::date;
  v_franja := nullif(p->>'franja', '');
  v_hor := nullif(left(btrim(coalesce(p->>'horario_texto', '')), 120), '');

  if length(v_nombre) < 3 or length(v_nombre) > 100 then raise exception 'Escribe tu nombre y apellido.'; end if;
  if v_nombre ~ '[<>{}]' or coalesce(v_motivo, '') ~ '[<>{}]' or coalesce(v_hor, '') ~ '[<>{}]' then raise exception 'El texto tiene caracteres no permitidos.'; end if;
  if v_cel !~ '^9[0-9]{8}$' then raise exception 'El celular debe tener 9 dígitos y empezar con 9.'; end if;
  if v_cat <> 'Varias categorías' and not exists (select 1 from public.catalogo_variantes where activo and categoria = v_cat) then
    raise exception 'Elige una categoría de la lista.';
  end if;
  if length(v_motivo) < 3 or length(v_motivo) > 500 then raise exception 'Cuéntanos brevemente qué te gustaría ver (máximo 500 caracteres).'; end if;
  if v_franja is not null and v_franja not in ('manana','tarde','noche') then raise exception 'Horario no válido.'; end if;
  if v_fecha is not null and (v_fecha < v_hoy or v_fecha > v_hoy + 30) then raise exception 'La fecha debe ser desde hoy y dentro de los próximos 30 días.'; end if;

  v_ip := split_part(coalesce(nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-forwarded-for', ''), ',', 1);
  perform public.limitar('video_cel:' || v_cel, public.config_num('limite_videollamadas_por_celular_hora', 3)::int, interval '1 hour');
  if v_ip <> '' then perform public.limitar('video_ip:' || v_ip, public.config_num('limite_videollamadas_por_ip_hora', 10)::int, interval '1 hour'); end if;

  -- Misma persona con una solicitud abierta reciente: no se duplica.
  select * into v from public.videollamadas where celular = v_cel and estado in ('pendiente','asignada') and created_at > now() - interval '30 minutes'
   order by id desc limit 1;
  if found then return jsonb_build_object('codigo', v.codigo, 'repetido', true); end if;

  insert into public.videollamadas(nombre, celular, categoria, motivo, fecha_preferida, franja, horario_texto, idempotency_key)
  values (v_nombre, v_cel, v_cat, v_motivo, v_fecha, v_franja, v_hor, v_key) returning * into v;
  perform public.registrar_auditoria('crear', 'videollamada', v.id::text, null, 'Solicitud de videollamada desde la web');
  perform public.notificar_admin_de(null, 'videollamada', '🎥 Videollamada solicitada ' || v.codigo, v_nombre || ' · ' || v_cat, null, v.id);
  return jsonb_build_object('codigo', v.codigo, 'repetido', false);
end $$;

create or replace function public.asignar_videollamada(p_id bigint, p_empleada_id bigint, p_nota text default null) returns public.videollamadas
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.videollamadas; v_emp public.empleadas; v_ant text; v_nota text := nullif(btrim(coalesce(p_nota, '')), '');
begin
  perform public.exigir_admin();
  select * into v from public.videollamadas where id = p_id for update;
  if not found then raise exception 'Videollamada no encontrada.'; end if;
  if v.estado not in ('pendiente','asignada') then raise exception 'La videollamada está %; no se puede asignar.', v.estado; end if;
  select * into v_emp from public.empleadas where id = p_empleada_id and activo;
  if not found then raise exception 'Empleada no encontrada o inactiva.'; end if;
  select nombre into v_ant from public.empleadas where id = v.empleada_id;
  update public.videollamadas set empleada_id = v_emp.id, estado = 'asignada', asignada_at = now(),
     recepcion_confirmada_at = case when empleada_id = v_emp.id then recepcion_confirmada_at end
   where id = p_id returning * into v;
  perform public.registrar_auditoria(case when v_ant is null then 'asignar' else 'reasignar' end, 'videollamada', v.id::text, null,
     v.codigo || ': ' || case when v_ant is null then 'asignada a ' || v_emp.nombre else 'reasignada de ' || v_ant || ' a ' || v_emp.nombre end);
  perform public.notificar_empleada(v_emp.id, 'videollamada', '🎥 Nueva videollamada ' || v.codigo, v.nombre || ' · ' || v.categoria || coalesce(' · ' || v_nota, ''), null, v.id);
  if v_nota is not null then
    insert into public.mensajes_internos(empleada_id, de_admin, autor_id, autor_nombre, tipo, texto, videollamada_id)
    values (v_emp.id, true, auth.uid(), (select nombre from public.perfiles where id = auth.uid()), 'instruccion', v_nota, v.id);
  end if;
  return v;
end $$;

create or replace function public.cambiar_estado_videollamada(p_id bigint, p_estado public.estado_videollamada, p_nota text default null) returns public.videollamadas
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.videollamadas; ok boolean; v_nota text := nullif(btrim(coalesce(p_nota, '')), '');
begin
  perform public.exigir_admin();
  select * into v from public.videollamadas where id = p_id for update;
  if not found then raise exception 'Videollamada no encontrada.'; end if;
  if v.estado = p_estado then return v; end if;
  ok := case v.estado
    when 'pendiente' then p_estado in ('cancelada')
    when 'asignada' then p_estado in ('en_atencion','finalizada','cancelada','pendiente')
    when 'en_atencion' then p_estado in ('finalizada','cancelada','asignada')
    when 'cancelada' then p_estado in ('pendiente')
    else false end;
  if not ok then raise exception 'No se puede pasar de "%" a "%".', v.estado, p_estado; end if;
  if p_estado = 'cancelada' and v_nota is null then raise exception 'Escribe el motivo de la cancelación.'; end if;
  update public.videollamadas set estado = p_estado,
     empleada_id = case when p_estado = 'pendiente' then null else empleada_id end,
     recepcion_confirmada_at = case when p_estado = 'pendiente' then null else recepcion_confirmada_at end,
     atencion_at = case when p_estado = 'en_atencion' then now() else atencion_at end,
     finalizada_at = case when p_estado = 'finalizada' then now() else finalizada_at end,
     cancelada_at = case when p_estado = 'cancelada' then now() else cancelada_at end,
     motivo_cancelacion = case when p_estado = 'cancelada' then v_nota else motivo_cancelacion end,
     resultado = case when p_estado = 'finalizada' then coalesce(v_nota, resultado) else resultado end
   where id = p_id returning * into v;
  perform public.registrar_auditoria('estado', 'videollamada', v.id::text, null, v.codigo || ': ' || p_estado || coalesce(' · ' || v_nota, ''));
  if v.empleada_id is not null and p_estado in ('cancelada','finalizada') then
    perform public.notificar_empleada(v.empleada_id, 'videollamada', 'Videollamada ' || v.codigo || ': ' || replace(p_estado::text, '_', ' '), v_nota, null, v.id);
  end if;
  return v;
end $$;

-- =====================================================================
-- Cuentas de las empleadas (Adriana enlaza el usuario creado en Supabase Auth)
-- =====================================================================
create or replace function public.vincular_cuenta_empleada(p_empleada_id bigint, p_email text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_emp public.empleadas; v_uid uuid; v_rol public.rol_usuario; v_otra text;
begin
  perform public.exigir_admin();
  select * into v_emp from public.empleadas where id = p_empleada_id for update;
  if not found then raise exception 'Empleada no encontrada.'; end if;
  select id into v_uid from auth.users where lower(email) = lower(btrim(coalesce(p_email, '')));
  if v_uid is null then
    raise exception 'No existe un usuario con ese correo. Créalo primero en Supabase → Authentication → Users → Add user.';
  end if;
  select rol into v_rol from public.perfiles where id = v_uid;
  if v_rol in ('admin','superadmin') then raise exception 'Ese correo pertenece a una administradora; usa otro correo para la empleada.'; end if;
  select nombre into v_otra from public.empleadas where user_id = v_uid and id <> v_emp.id;
  if v_otra is not null then raise exception 'Ese usuario ya está enlazado a %.', v_otra; end if;
  if v_emp.user_id is not null and v_emp.user_id <> v_uid then
    update public.perfiles set activo = false where id = v_emp.user_id and rol = 'empleada';
  end if;
  insert into public.perfiles(id, nombre, rol, activo) values (v_uid, v_emp.nombre, 'empleada', true)
  on conflict (id) do update set nombre = excluded.nombre, rol = 'empleada', activo = true;
  update public.empleadas set user_id = v_uid where id = v_emp.id;
  perform public.registrar_auditoria('vincular_cuenta', 'empleada', v_emp.id::text, null, 'Cuenta del panel enlazada a ' || v_emp.nombre);
  return jsonb_build_object('empleada', v_emp.nombre, 'email', lower(btrim(p_email)));
end $$;

create or replace function public.desvincular_cuenta_empleada(p_empleada_id bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_emp public.empleadas;
begin
  perform public.exigir_admin();
  select * into v_emp from public.empleadas where id = p_empleada_id for update;
  if not found then raise exception 'Empleada no encontrada.'; end if;
  if v_emp.user_id is null then return; end if;
  update public.perfiles set activo = false where id = v_emp.user_id and rol = 'empleada';
  update public.empleadas set user_id = null where id = v_emp.id;
  perform public.registrar_auditoria('desvincular_cuenta', 'empleada', v_emp.id::text, null, 'Acceso al panel retirado a ' || v_emp.nombre);
end $$;

-- Correos de las cuentas enlazadas (solo Adriana; nunca al navegador de una empleada).
create or replace function public.cuentas_empleadas() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.exigir_admin();
  return coalesce((select jsonb_agg(jsonb_build_object('empleada_id', e.id, 'email', u.email, 'activo', coalesce(p.activo, false)))
    from public.empleadas e join auth.users u on u.id = e.user_id left join public.perfiles p on p.id = e.user_id), '[]'::jsonb);
end $$;

-- =====================================================================
-- Panel de Adriana: resumen con los indicadores nuevos (misma firma que en la Fase 1)
-- =====================================================================
create or replace function public.resumen_panel() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare hoy date := (now() at time zone 'America/Lima')::date; mes date := date_trunc('month', (now() at time zone 'America/Lima'))::date; r jsonb;
begin
  perform public.exigir_admin();
  select jsonb_build_object(
    'nuevos', count(*) filter (where estado = 'nuevo'),
    'hoy', count(*) filter (where (created_at at time zone 'America/Lima')::date = hoy),
    'en_revision', count(*) filter (where estado = 'en_revision'),
    'pendientes_pago', count(*) filter (where estado not in ('cancelado','entregado') and estado_pago in ('sin_pagar','pago_parcial')),
    'pagados', count(*) filter (where estado <> 'cancelado' and estado_pago = 'pagado'),
    'confirmados', count(*) filter (where estado = 'confirmado'),
    'asignados', count(*) filter (where estado = 'asignado'),
    'en_preparacion', count(*) filter (where estado = 'en_preparacion'),
    'listos', count(*) filter (where estado = 'listo'),
    'entregados', count(*) filter (where estado = 'entregado'),
    'entregados_hoy', count(*) filter (where estado = 'entregado' and (entregado_at at time zone 'America/Lima')::date = hoy),
    'ventas_dia', coalesce(sum(total) filter (where estado <> 'cancelado' and (created_at at time zone 'America/Lima')::date = hoy), 0),
    'ventas_mes', coalesce(sum(total) filter (where estado <> 'cancelado' and (created_at at time zone 'America/Lima')::date >= mes), 0),
    'por_cobrar', coalesce(sum(saldo) filter (where estado <> 'cancelado'), 0),
    'sin_confirmar_empleada', count(*) filter (where estado in ('asignado','en_preparacion') and empleada_id is not null and asignacion_confirmada_at is null),
    'clientes_esperando', count(*) filter (where estado = 'listo' and cliente_llego_at is not null),
    'entregas_por_confirmar', count(*) filter (where estado = 'listo' and entrega_solicitada_at is not null)
  ) into r from public.pedidos;
  r := r || jsonb_build_object(
    'cobrado_dia', coalesce((select sum(case when tipo='pago' then monto else -monto end) from public.pagos
                    where estado = 'confirmado' and (confirmado_at at time zone 'America/Lima')::date = hoy), 0),
    'cobrado_mes', coalesce((select sum(case when tipo='pago' then monto else -monto end) from public.pagos
                    where estado = 'confirmado' and (confirmado_at at time zone 'America/Lima')::date >= mes), 0),
    'pagos_por_verificar', (select count(*) from public.pagos where estado = 'reportado'),
    'notificaciones', (select count(*) from public.notificaciones where destino = 'admin' and not leida),
    'videollamadas', (select count(*) from public.videollamadas where estado = 'pendiente'),
    'videollamadas_activas', (select count(*) from public.videollamadas where estado in ('asignada','en_atencion')),
    'mensajes_sin_leer', (select count(*) from public.mensajes_internos where not de_admin and leido_at is null));
  return r;
end $$;

-- =====================================================================
-- Seguridad
-- =====================================================================
alter table public.videollamadas enable row level security;
alter table public.mensajes_internos enable row level security;

-- Nadie escribe directamente: solo a través de las funciones de arriba.
revoke all on public.videollamadas, public.mensajes_internos from anon, authenticated;
grant select on public.videollamadas, public.mensajes_internos to authenticated;

create policy video_admin on public.videollamadas for select to authenticated using (public.es_admin());
-- (Las empleadas leen sus videollamadas solo mediante empleada_mis_videollamadas().)
create policy mensajes_admin on public.mensajes_internos for select to authenticated using (public.es_admin());
create policy mensajes_empleada on public.mensajes_internos for select to authenticated
  using (empleada_id = public.mi_empleada_id());

-- Las empleadas YA NO leen pedidos ni productos de pedidos directamente por la API.
-- En la Fase 1 podían leer la fila completa de sus pedidos (DNI y celular completos, notas
-- internas de Adriana, montos). Desde ahora solo acceden a lo autorizado mediante
-- empleada_mis_pedidos(), que devuelve DNI y celular ocultos y nada de notas internas ni pagos.
-- Adriana (pedidos_admin, items_admin) no cambia.
drop policy if exists pedidos_empleada on public.pedidos;
drop policy if exists items_empleada on public.pedido_items;

-- Funciones: nada es ejecutable por defecto; se habilita una por una.
revoke execute on function public.seguimiento_pedido(), public.poner_codigo_videollamada(), public.proteger_mensaje(),
  public.notificar_empleada(bigint, text, text, text, bigint, bigint), public.notificar_admin_de(bigint, text, text, text, bigint, bigint),
  public.exigir_empleada(), public.ocultar_digitos(text, int),
  public.empleada_mis_pedidos(), public.empleada_mis_videollamadas(), public.empleada_mis_mensajes(int), public.empleada_resumen(),
  public.empleada_accion_pedido(bigint, text, text), public.empleada_accion_videollamada(bigint, text, text),
  public.marcar_mis_notificaciones_leidas(bigint[]), public.enviar_mensaje_interno(bigint, text, text, bigint, bigint, boolean),
  public.confirmar_instruccion(bigint), public.marcar_mensajes_leidos(bigint), public.opciones_videollamada(),
  public.solicitar_videollamada(jsonb), public.asignar_videollamada(bigint, bigint, text),
  public.cambiar_estado_videollamada(bigint, public.estado_videollamada, text), public.vincular_cuenta_empleada(bigint, text),
  public.desvincular_cuenta_empleada(bigint), public.cuentas_empleadas()
  from public, anon, authenticated;

-- Público (web sin cuenta): solo pedir una videollamada y ver las categorías.
grant execute on function public.opciones_videollamada(), public.solicitar_videollamada(jsonb) to anon, authenticated;
-- Usuarios con sesión: cada función valida dentro el rol (empleada o administradora).
grant execute on function public.empleada_mis_pedidos(), public.empleada_mis_videollamadas(), public.empleada_mis_mensajes(int),
  public.empleada_resumen(), public.empleada_accion_pedido(bigint, text, text), public.empleada_accion_videollamada(bigint, text, text),
  public.marcar_mis_notificaciones_leidas(bigint[]), public.enviar_mensaje_interno(bigint, text, text, bigint, bigint, boolean),
  public.confirmar_instruccion(bigint), public.marcar_mensajes_leidos(bigint), public.asignar_videollamada(bigint, bigint, text),
  public.cambiar_estado_videollamada(bigint, public.estado_videollamada, text), public.vincular_cuenta_empleada(bigint, text),
  public.desvincular_cuenta_empleada(bigint), public.cuentas_empleadas()
  to authenticated;
-- Usada dentro de las políticas de lectura.
grant execute on function public.mi_empleada_id() to authenticated;

-- =====================================================================
-- Datos iniciales (configurables desde el panel)
-- =====================================================================
insert into public.configuracion (clave, valor, descripcion) values
  ('videollamadas_activas', 'true', 'Si es false, la web no acepta solicitudes de videollamada'),
  ('limite_videollamadas_por_celular_hora', '3', 'Máximo de solicitudes de videollamada por celular por hora'),
  ('limite_videollamadas_por_ip_hora', '10', 'Máximo de solicitudes de videollamada por conexión por hora')
on conflict do nothing;

insert into public.plantillas_whatsapp (clave, titulo, uso, destinatario, orden, cuerpo) values
('videollamada_empleada', 'Videollamada: primer mensaje de la empleada', 'envio_manual', 'cliente', 11,
E'Hola {cliente} 🎀\nSoy {empleada}, de Importadora Anamile. Recibimos tu solicitud de videollamada para ver {categoria}.\n¿Te parece bien si te llamo ahora por videollamada de WhatsApp? Si prefieres otro horario, indícamelo por aquí.')
on conflict do nothing;

-- Avisos en tiempo real (si el proyecto tiene Realtime). Si no, los paneles consultan cada 20 s.
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.mensajes_internos;
    alter publication supabase_realtime add table public.videollamadas;
  end if;
end $$;

commit;
