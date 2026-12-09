-- =====================================================================
-- Importadora Anamile · Fase 1: pedidos web, pagos y adelantos,
-- asignación a empleadas, Centro de WhatsApp y auditoría.
-- Migración aditiva: solo crea objetos nuevos. No borra ni modifica nada existente.
-- Zona horaria del negocio: America/Lima. Moneda: soles (numeric(12,2)).
-- =====================================================================

-- ---------- Tipos ----------
create type public.rol_usuario as enum ('superadmin','admin','empleada');
create type public.estado_pedido as enum ('nuevo','en_revision','confirmado','asignado','en_preparacion','listo','entregado','cancelado');
create type public.estado_pago as enum ('sin_pagar','pago_parcial','pagado','reembolsado');
create type public.estado_registro_pago as enum ('reportado','confirmado','rechazado','anulado');

-- ---------- Usuarios del panel ----------
-- Las cuentas (correo y contraseña) las gestiona Supabase Auth; aquí solo el rol.
create table public.perfiles (
  id uuid primary key references auth.users(id) on delete cascade,
  nombre text not null check (length(btrim(nombre)) between 2 and 80),
  rol public.rol_usuario not null,
  activo boolean not null default true,
  created_at timestamptz not null default now()
);

-- Empleadas: existen aunque todavía no tengan usuario (el usuario se enlaza en la Fase 2).
create table public.empleadas (
  id bigint generated always as identity primary key,
  nombre text not null check (length(btrim(nombre)) between 2 and 80),
  telefono text check (telefono ~ '^9[0-9]{8}$'),
  user_id uuid unique references auth.users(id) on delete set null,
  activo boolean not null default true,
  created_at timestamptz not null default now()
);

-- ---------- Configuración ----------
create table public.configuracion (
  clave text primary key,
  valor jsonb not null,
  descripcion text,
  updated_at timestamptz not null default now()
);

create table public.metodos_pago (
  clave text primary key check (clave ~ '^[a-z_]{2,30}$'),
  nombre text not null,
  activo boolean not null default true,
  requiere_comprobante boolean not null default false,
  instrucciones text not null default '' check (length(instrucciones) <= 600),
  orden int not null default 0
);

-- ---------- Catálogo (copia de productos.js para validar precios en el servidor) ----------
create table public.catalogo_variantes (
  variante_id text primary key,
  producto_id text not null,
  nombre text not null,
  etiqueta text not null default '',
  categoria text not null default '',
  img text not null default '',
  precio numeric(10,2) check (precio is null or precio > 0),
  precio_mayor numeric(10,2) check (precio_mayor is null or precio_mayor > 0),
  unidad text not null default 'unidad',
  agotado boolean not null default false,
  activo boolean not null default true,
  actualizado_at timestamptz not null default now()
);
create index on public.catalogo_variantes (producto_id);

-- ---------- Clientes ----------
create table public.clientes (
  id bigint generated always as identity primary key,
  nombre text not null check (length(btrim(nombre)) between 3 and 100),
  dni text check (dni ~ '^[0-9]{8}$'),
  celular text not null unique check (celular ~ '^9[0-9]{8}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.clientes (dni);

-- ---------- Pedidos ----------
create table public.pedidos (
  id bigint generated always as identity primary key,
  codigo text unique,
  cliente_id bigint not null references public.clientes(id),
  -- datos tal como el cliente los escribió en este pedido
  cliente_nombre text not null,
  cliente_dni text check (cliente_dni ~ '^[0-9]{8}$'),
  cliente_celular text not null check (cliente_celular ~ '^9[0-9]{8}$'),
  estado public.estado_pedido not null default 'nuevo',
  estado_pago public.estado_pago not null default 'sin_pagar',
  total numeric(12,2) not null default 0 check (total >= 0),
  total_pagado numeric(12,2) not null default 0,   -- solo pagos CONFIRMADOS menos reembolsos confirmados
  saldo numeric(12,2) not null default 0,
  precio_por_confirmar boolean not null default false,
  metodo_pago text references public.metodos_pago(clave),
  modalidad_pago text not null default 'pago_total' check (modalidad_pago in ('pago_total','adelanto','pago_al_recoger')),
  modalidad_entrega text not null default 'recojo_tienda' check (modalidad_entrega in ('recojo_tienda','envio_a_coordinar')),
  fecha_recojo date,
  franja_recojo text check (franja_recojo in ('manana','tarde','noche')),
  observaciones text check (length(observaciones) <= 1000),
  notas_internas text check (length(notas_internas) <= 2000),
  empleada_id bigint references public.empleadas(id),
  idempotency_key uuid not null unique,
  origen text not null default 'web',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  entregado_at timestamptz,
  cancelado_motivo text
);
create index on public.pedidos (estado);
create index on public.pedidos (estado_pago);
create index on public.pedidos (created_at desc);
create index on public.pedidos (cliente_celular);
create index on public.pedidos (cliente_dni);
create index on public.pedidos (empleada_id);

create table public.pedido_items (
  id bigint generated always as identity primary key,
  pedido_id bigint not null references public.pedidos(id),
  variante_id text not null references public.catalogo_variantes(variante_id),
  descripcion text not null,
  img text not null default '',
  unidad text not null default 'unidad',
  cantidad int not null check (cantidad between 1 and 999),
  precio_unitario numeric(10,2) check (precio_unitario is null or precio_unitario > 0),
  es_mayor boolean not null default false,
  subtotal numeric(12,2) generated always as (cantidad * precio_unitario) stored,
  unique (pedido_id, variante_id)
);
create index on public.pedido_items (pedido_id);

-- ---------- Pagos (registro financiero: nunca se borra ni se edita en silencio) ----------
create table public.pagos (
  id bigint generated always as identity primary key,
  pedido_id bigint not null references public.pedidos(id),
  tipo text not null default 'pago' check (tipo in ('pago','reembolso')),
  monto numeric(12,2) not null check (monto > 0 and monto <= 100000),
  metodo text not null references public.metodos_pago(clave),
  referencia text check (length(referencia) <= 60),       -- n.º de operación Yape/Plin/banco
  comprobante_path text,
  nota text check (length(nota) <= 500),
  origen text not null check (origen in ('cliente_web','admin','empleada')),
  estado public.estado_registro_pago not null default 'reportado',
  registrado_por uuid references auth.users(id),
  created_at timestamptz not null default now(),
  confirmado_por uuid references auth.users(id),
  confirmado_at timestamptz,
  anulado_por uuid references auth.users(id),
  anulado_at timestamptz,
  motivo_anulacion text
);
create index on public.pagos (pedido_id);
create index on public.pagos (estado);
-- El mismo número de operación no puede usarse dos veces en pagos vigentes.
create unique index pagos_referencia_unica on public.pagos (metodo, lower(btrim(referencia)))
  where referencia is not null and btrim(referencia) <> '' and estado in ('reportado','confirmado');

-- ---------- Asignaciones (historial) ----------
create table public.asignaciones (
  id bigint generated always as identity primary key,
  pedido_id bigint not null references public.pedidos(id),
  empleada_id bigint not null references public.empleadas(id),
  asignado_por uuid references auth.users(id),
  nota text check (length(nota) <= 500),
  created_at timestamptz not null default now()
);
create index on public.asignaciones (pedido_id);

-- ---------- Centro de WhatsApp ----------
create table public.whatsapp_numeros (
  id bigint generated always as identity primary key,
  etiqueta text not null check (length(etiqueta) between 2 and 60),
  telefono text not null unique check (telefono ~ '^9[0-9]{8}$'),
  empleada_id bigint references public.empleadas(id),
  perfil_chrome text check (length(perfil_chrome) <= 60),
  orden int not null default 0,
  activo boolean not null default true
);

create table public.plantillas_whatsapp (
  clave text primary key check (clave ~ '^[a-z_]{2,40}$'),
  titulo text not null,
  cuerpo text not null check (length(cuerpo) between 1 and 3000),
  uso text not null check (uso in ('respuesta_automatica_business','envio_manual')),
  destinatario text not null check (destinatario in ('cliente','empleada')),
  orden int not null default 0,
  updated_at timestamptz not null default now()
);

-- ---------- Notificaciones internas ----------
create table public.notificaciones (
  id bigint generated always as identity primary key,
  destino text not null check (destino in ('admin','empleada')),
  empleada_id bigint references public.empleadas(id),
  tipo text not null,
  titulo text not null,
  cuerpo text,
  pedido_id bigint references public.pedidos(id),
  leida boolean not null default false,
  created_at timestamptz not null default now()
);
create index on public.notificaciones (destino, leida, created_at desc);

-- ---------- Auditoría (solo se agrega, nunca se modifica) ----------
create table public.auditoria (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  actor_id uuid,
  actor_nombre text,
  accion text not null,
  entidad text not null,
  entidad_id text,
  pedido_id bigint references public.pedidos(id),
  detalle text,
  datos jsonb
);
create index on public.auditoria (pedido_id, created_at);
create index on public.auditoria (created_at desc);

create table public.limites_solicitudes (
  id bigint generated always as identity primary key,
  clave text not null,
  created_at timestamptz not null default now()
);
create index on public.limites_solicitudes (clave, created_at);

-- =====================================================================
-- Funciones de apoyo
-- =====================================================================
create or replace function public.mi_rol() returns public.rol_usuario
language sql stable security definer set search_path = public, pg_temp as $$
  select rol from public.perfiles where id = auth.uid() and activo
$$;

create or replace function public.es_admin() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select rol in ('superadmin','admin') from public.perfiles where id = auth.uid() and activo), false)
$$;

create or replace function public.es_superadmin() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select rol = 'superadmin' from public.perfiles where id = auth.uid() and activo), false)
$$;

create or replace function public.mi_empleada_id() returns bigint
language sql stable security definer set search_path = public, pg_temp as $$
  select e.id from public.empleadas e join public.perfiles p on p.id = e.user_id
  where e.user_id = auth.uid() and e.activo and p.activo and p.rol = 'empleada'
$$;

create or replace function public.exigir_admin() returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.es_admin() then
    raise exception 'No tienes permiso para esta acción' using errcode = '42501';
  end if;
end $$;

create or replace function public.registrar_auditoria(p_accion text, p_entidad text, p_entidad_id text,
  p_pedido_id bigint, p_detalle text, p_datos jsonb default null) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into public.auditoria(actor_id, actor_nombre, accion, entidad, entidad_id, pedido_id, detalle, datos)
  values (auth.uid(), coalesce((select nombre from public.perfiles where id = auth.uid()), case when auth.uid() is null then 'Cliente (web)' end),
          p_accion, p_entidad, p_entidad_id, p_pedido_id, p_detalle, p_datos)
$$;

create or replace function public.config_num(p_clave text, p_defecto numeric) returns numeric
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select (valor #>> '{}')::numeric from public.configuracion where clave = p_clave), p_defecto)
$$;

-- La auditoría y los límites no se editan ni se borran.
create or replace function public.bloquear_cambios() returns trigger language plpgsql as $$
begin raise exception 'Este registro no se puede modificar ni eliminar (%).', tg_table_name; end $$;
create trigger auditoria_inmutable before update or delete on public.auditoria for each row execute function public.bloquear_cambios();
create trigger pagos_sin_borrar before delete on public.pagos for each row execute function public.bloquear_cambios();
create trigger pedidos_sin_borrar before delete on public.pedidos for each row execute function public.bloquear_cambios();
create trigger items_sin_borrar before delete on public.pedido_items for each row execute function public.bloquear_cambios();

-- Un pago confirmado/rechazado/anulado no puede cambiar su monto, pedido, método ni tipo.
create or replace function public.proteger_pago() returns trigger language plpgsql as $$
begin
  if (new.monto, new.pedido_id, new.metodo, new.tipo) is distinct from (old.monto, old.pedido_id, old.metodo, old.tipo) then
    raise exception 'El importe, método o pedido de un pago no se puede cambiar. Anúlalo y registra uno nuevo.';
  end if;
  if old.estado in ('rechazado','anulado') then
    raise exception 'Un pago rechazado o anulado ya no se puede cambiar.';
  end if;
  if old.estado = 'confirmado' and new.estado not in ('confirmado','anulado') then
    raise exception 'Un pago confirmado solo puede anularse.';
  end if;
  return new;
end $$;
create trigger pagos_protegidos before update on public.pagos for each row execute function public.proteger_pago();

create or replace function public.tocar_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
create trigger pedidos_updated before update on public.pedidos for each row execute function public.tocar_updated_at();
create trigger clientes_updated before update on public.clientes for each row execute function public.tocar_updated_at();

create or replace function public.poner_codigo_pedido() returns trigger language plpgsql as $$
begin new.codigo := 'ANA-' || lpad(new.id::text, 6, '0'); return new; end $$;
create trigger pedidos_codigo before insert on public.pedidos for each row execute function public.poner_codigo_pedido();

-- Recalcula total, pagado, saldo y estado de pago SOLO con pagos confirmados.
create or replace function public.recalcular_pedido(p_pedido_id bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_total numeric(12,2); v_pend boolean; v_pag numeric(12,2); v_reem numeric(12,2); v_neto numeric(12,2); v_estado public.estado_pago;
begin
  select coalesce(sum(subtotal),0), bool_or(precio_unitario is null) into v_total, v_pend
    from public.pedido_items where pedido_id = p_pedido_id;
  select coalesce(sum(monto) filter (where tipo='pago'),0), coalesce(sum(monto) filter (where tipo='reembolso'),0)
    into v_pag, v_reem from public.pagos where pedido_id = p_pedido_id and estado = 'confirmado';
  v_neto := v_pag - v_reem;
  v_estado := case
    when v_reem > 0 and v_neto <= 0 then 'reembolsado'
    when v_neto <= 0 then 'sin_pagar'
    when v_neto >= v_total and v_total > 0 and not coalesce(v_pend,false) then 'pagado'
    else 'pago_parcial' end;
  update public.pedidos set total = v_total, precio_por_confirmar = coalesce(v_pend,false),
         total_pagado = v_neto, saldo = greatest(v_total - v_neto, 0), estado_pago = v_estado
   where id = p_pedido_id;
end $$;

create or replace function public.limitar(p_clave text, p_max int, p_ventana interval) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if (select count(*) from public.limites_solicitudes where clave = p_clave and created_at > now() - p_ventana) >= p_max then
    raise exception 'Recibimos demasiadas solicitudes. Espera unos minutos o escríbenos por WhatsApp.' using errcode = 'P0429';
  end if;
  insert into public.limites_solicitudes(clave) values (p_clave);
end $$;

create or replace function public.notificar_admin(p_tipo text, p_titulo text, p_cuerpo text, p_pedido_id bigint) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into public.notificaciones(destino, tipo, titulo, cuerpo, pedido_id) values ('admin', p_tipo, p_titulo, p_cuerpo, p_pedido_id)
$$;

-- =====================================================================
-- Pedido desde la web (cliente sin cuenta)
-- =====================================================================
-- Los precios SIEMPRE se calculan aquí con catalogo_variantes; lo que mande el navegador se ignora.
create or replace function public.crear_pedido(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_key uuid; v_nombre text; v_dni text; v_cel text; v_cli bigint; v_ped public.pedidos; v_items jsonb;
  v_qty_total int; v_min_mayor int; v_it jsonb; v_var public.catalogo_variantes; v_q int; v_precio numeric(10,2); v_mayor boolean;
  v_metodo text; v_mod_pago text; v_monto numeric(12,2); v_comp text; v_ref text; v_ip text; v_dup bigint; v_firma text;
begin
  v_key := nullif(p->>'idempotency_key','')::uuid;
  if v_key is null then raise exception 'Falta la clave del pedido.'; end if;

  -- Reintento del mismo envío (doble clic, mala señal): se devuelve el pedido ya creado.
  select * into v_ped from public.pedidos where idempotency_key = v_key;
  if found then
    return jsonb_build_object('codigo', v_ped.codigo, 'total', v_ped.total, 'precio_por_confirmar', v_ped.precio_por_confirmar, 'repetido', true);
  end if;

  v_nombre := regexp_replace(btrim(coalesce(p->>'nombre','')), '\s+', ' ', 'g');
  v_dni := nullif(regexp_replace(coalesce(p->>'dni',''), '\D', '', 'g'), '');
  v_cel := regexp_replace(coalesce(p->>'celular',''), '\D', '', 'g');
  if length(v_cel) = 11 and left(v_cel,2) = '51' then v_cel := substr(v_cel,3); end if;
  if length(v_nombre) < 3 or length(v_nombre) > 100 then raise exception 'Escribe tu nombre y apellido.'; end if;
  if v_nombre ~ '[<>{}]' then raise exception 'El nombre tiene caracteres no permitidos.'; end if;
  if v_cel !~ '^9[0-9]{8}$' then raise exception 'El celular debe tener 9 dígitos y empezar con 9.'; end if;
  if v_dni is not null and v_dni !~ '^[0-9]{8}$' then raise exception 'El DNI debe tener 8 dígitos.'; end if;

  v_ip := split_part(coalesce(nullif(current_setting('request.headers', true),'')::jsonb ->> 'x-forwarded-for', ''), ',', 1);
  perform public.limitar('pedido_cel:' || v_cel, public.config_num('limite_pedidos_por_celular_hora', 5)::int, interval '1 hour');
  if v_ip <> '' then perform public.limitar('pedido_ip:' || v_ip, public.config_num('limite_pedidos_por_ip_hora', 15)::int, interval '1 hour'); end if;

  v_items := p->'items';
  if jsonb_typeof(v_items) <> 'array' or jsonb_array_length(v_items) = 0 then raise exception 'Tu pedido no tiene productos.'; end if;
  if jsonb_array_length(v_items) > 80 then raise exception 'Demasiados productos en un solo pedido.'; end if;

  v_metodo := p->>'metodo_pago';
  if not exists (select 1 from public.metodos_pago where clave = v_metodo and activo) then raise exception 'Elige un método de pago válido.'; end if;
  v_mod_pago := coalesce(nullif(p->>'modalidad_pago',''), 'pago_total');
  if v_mod_pago not in ('pago_total','adelanto','pago_al_recoger') then raise exception 'Modalidad de pago no válida.'; end if;

  -- Cantidad total para la regla "precio por mayor desde N unidades en total".
  select coalesce(sum(greatest((e->>'cantidad')::int,0)),0) into v_qty_total from jsonb_array_elements(v_items) e;
  v_min_mayor := public.config_num('min_mayor', 2)::int;

  -- Pedido duplicado: mismo celular y mismos productos en los últimos 10 minutos.
  select string_agg((e->>'variante_id') || 'x' || (e->>'cantidad'), ',' order by e->>'variante_id') into v_firma from jsonb_array_elements(v_items) e;
  select pe.id into v_dup from public.pedidos pe
   where pe.cliente_celular = v_cel and pe.created_at > now() - interval '10 minutes' and pe.estado <> 'cancelado'
     and (select string_agg(i.variante_id || 'x' || i.cantidad, ',' order by i.variante_id) from public.pedido_items i where i.pedido_id = pe.id) = v_firma
   limit 1;
  if v_dup is not null then
    select * into v_ped from public.pedidos where id = v_dup;
    return jsonb_build_object('codigo', v_ped.codigo, 'total', v_ped.total, 'precio_por_confirmar', v_ped.precio_por_confirmar, 'repetido', true);
  end if;

  -- Cliente: se busca por celular. Un pedido anónimo nunca sobreescribe datos ya guardados.
  select id into v_cli from public.clientes where celular = v_cel;
  if v_cli is null then
    insert into public.clientes(nombre, dni, celular) values (v_nombre, v_dni, v_cel)
    on conflict (celular) do update set celular = excluded.celular returning id into v_cli;
  end if;

  insert into public.pedidos(cliente_id, cliente_nombre, cliente_dni, cliente_celular, metodo_pago, modalidad_pago,
     modalidad_entrega, fecha_recojo, franja_recojo, observaciones, idempotency_key)
  values (v_cli, v_nombre, v_dni, v_cel, v_metodo, v_mod_pago,
     coalesce(nullif(p->>'modalidad_entrega',''),'recojo_tienda'),
     nullif(p->>'fecha_recojo','')::date, nullif(p->>'franja_recojo',''),
     nullif(left(btrim(coalesce(p->>'observaciones','')), 1000), ''), v_key)
  returning * into v_ped;

  if v_ped.fecha_recojo is not null and (v_ped.fecha_recojo < (now() at time zone 'America/Lima')::date
      or v_ped.fecha_recojo > (now() at time zone 'America/Lima')::date + 60) then
    raise exception 'La fecha de recojo debe ser desde hoy y dentro de los próximos 60 días.';
  end if;

  for v_it in select * from jsonb_array_elements(v_items) loop
    v_q := (v_it->>'cantidad')::int;
    if v_q is null or v_q < 1 or v_q > 999 then raise exception 'Cantidad no válida.'; end if;
    select * into v_var from public.catalogo_variantes where variante_id = v_it->>'variante_id' and activo;
    if not found then raise exception 'El producto % ya no está disponible. Actualiza la página.', v_it->>'variante_id'; end if;
    if v_var.agotado then raise exception 'El producto % está agotado.', v_var.variante_id; end if;
    if v_var.precio_mayor is not null and (v_qty_total >= v_min_mayor or v_var.precio is null) then
      v_precio := v_var.precio_mayor; v_mayor := true;
    else
      v_precio := v_var.precio; v_mayor := false;
    end if;
    insert into public.pedido_items(pedido_id, variante_id, descripcion, img, unidad, cantidad, precio_unitario, es_mayor)
    values (v_ped.id, v_var.variante_id, v_var.nombre || case when v_var.etiqueta <> '' then ' · ' || v_var.etiqueta else '' end,
            v_var.img, v_var.unidad, v_q, v_precio, v_mayor)
    on conflict (pedido_id, variante_id) do update set cantidad = least(pedido_items.cantidad + excluded.cantidad, 999);
  end loop;

  perform public.recalcular_pedido(v_ped.id);

  -- Comprobante adjunto: queda como pago REPORTADO. No cuenta hasta que Adriana lo confirme.
  v_comp := nullif(p->>'comprobante_path','');
  v_ref := nullif(btrim(coalesce(p->>'referencia','')),'');
  v_monto := nullif(p->>'monto_pagado','')::numeric(12,2);
  if v_comp is not null then
    if v_comp !~ ('^web/' || v_key::text || '/[A-Za-z0-9._-]+$')
       or not exists (select 1 from storage.objects where bucket_id = 'comprobantes' and name = v_comp) then
      raise exception 'No encontramos el comprobante adjunto. Vuelve a subirlo.';
    end if;
  end if;
  if v_comp is not null or v_monto is not null then
    if v_monto is null or v_monto <= 0 then raise exception 'Indica el monto que pagaste.'; end if;
    insert into public.pagos(pedido_id, monto, metodo, referencia, comprobante_path, origen, estado)
    values (v_ped.id, v_monto, v_metodo, v_ref, v_comp, 'cliente_web', 'reportado');
  end if;

  select * into v_ped from public.pedidos where id = v_ped.id;
  perform public.registrar_auditoria('crear', 'pedido', v_ped.id::text, v_ped.id, 'Pedido recibido desde la web',
          jsonb_build_object('total', v_ped.total, 'items', jsonb_array_length(v_items)));
  perform public.notificar_admin('pedido_nuevo', 'Nuevo pedido ' || v_ped.codigo,
          v_nombre || ' · S/ ' || to_char(v_ped.total, 'FM999G990D00'), v_ped.id);
  if v_comp is not null then
    perform public.notificar_admin('comprobante', 'Comprobante adjunto en ' || v_ped.codigo, 'Pendiente de verificar: S/ ' || to_char(v_monto,'FM999G990D00'), v_ped.id);
  end if;

  return jsonb_build_object('codigo', v_ped.codigo, 'total', v_ped.total, 'precio_por_confirmar', v_ped.precio_por_confirmar, 'repetido', false);
end $$;

-- Consulta pública del estado: requiere código + celular y no devuelve datos personales.
create or replace function public.consultar_pedido(p_codigo text, p_celular text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.pedidos; v_cel text := regexp_replace(coalesce(p_celular,''), '\D', '', 'g');
begin
  perform public.limitar('consulta:' || v_cel, 20, interval '1 hour');
  select * into v from public.pedidos where codigo = upper(btrim(p_codigo)) and cliente_celular = right(v_cel, 9);
  if not found then return null; end if;
  return jsonb_build_object('codigo', v.codigo, 'estado', v.estado, 'estado_pago', v.estado_pago, 'total', v.total,
    'pagado', v.total_pagado, 'saldo', v.saldo, 'fecha_recojo', v.fecha_recojo, 'precio_por_confirmar', v.precio_por_confirmar);
end $$;

-- Opciones públicas para el formulario (sin datos internos).
create or replace function public.opciones_pedido() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'metodos', coalesce((select jsonb_agg(jsonb_build_object('clave',clave,'nombre',nombre,'instrucciones',instrucciones,'requiere_comprobante',requiere_comprobante) order by orden)
                         from public.metodos_pago where activo), '[]'),
    'min_mayor', public.config_num('min_mayor', 2),
    'pedidos_activos', coalesce((select (valor #>> '{}')::boolean from public.configuracion where clave = 'pedidos_web_activos'), true))
$$;

-- =====================================================================
-- Acciones del panel de Adriana
-- =====================================================================
create or replace function public.cambiar_estado_pedido(p_pedido_id bigint, p_estado public.estado_pedido,
  p_nota text default null, p_permitir_saldo boolean default false) returns public.pedidos
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.pedidos; ok boolean;
begin
  perform public.exigir_admin();
  select * into v from public.pedidos where id = p_pedido_id for update;
  if not found then raise exception 'Pedido no encontrado.'; end if;
  if v.estado = p_estado then return v; end if;
  ok := case v.estado
    when 'nuevo' then p_estado in ('en_revision','confirmado','cancelado')
    when 'en_revision' then p_estado in ('confirmado','cancelado','nuevo')
    when 'confirmado' then p_estado in ('en_preparacion','en_revision','cancelado')
    when 'asignado' then p_estado in ('en_preparacion','listo','confirmado','cancelado')
    when 'en_preparacion' then p_estado in ('listo','asignado','cancelado')
    when 'listo' then p_estado in ('entregado','en_preparacion','cancelado')
    when 'cancelado' then p_estado in ('en_revision')
    else false end;
  if not ok then raise exception 'No se puede pasar de "%" a "%".', v.estado, p_estado; end if;
  if p_estado = 'cancelado' and coalesce(btrim(p_nota),'') = '' then raise exception 'Escribe el motivo de la cancelación.'; end if;
  if p_estado = 'entregado' then
    perform public.recalcular_pedido(v.id); select * into v from public.pedidos where id = p_pedido_id;
    if v.precio_por_confirmar then raise exception 'Hay productos sin precio. Fija el precio antes de entregar.'; end if;
    if v.saldo > 0 and not p_permitir_saldo then
      raise exception 'Falta cobrar S/ %. Registra el cobro o autoriza la entrega con saldo pendiente.', to_char(v.saldo,'FM999G990D00');
    end if;
  end if;
  update public.pedidos set estado = p_estado,
     entregado_at = case when p_estado = 'entregado' then now() else entregado_at end,
     cancelado_motivo = case when p_estado = 'cancelado' then p_nota else cancelado_motivo end
   where id = p_pedido_id returning * into v;
  perform public.registrar_auditoria('estado', 'pedido', v.id::text, v.id,
     'Estado: ' || p_estado || coalesce(' · ' || nullif(btrim(p_nota),''), '') || case when p_estado='entregado' and v.saldo > 0 then ' · ENTREGADO CON SALDO PENDIENTE S/ ' || v.saldo else '' end);
  if v.empleada_id is not null then
    insert into public.notificaciones(destino, empleada_id, tipo, titulo, pedido_id)
    values ('empleada', v.empleada_id, 'cambio_pedido', v.codigo || ': ' || replace(p_estado::text,'_',' '), v.id);
  end if;
  return v;
end $$;

create or replace function public.asignar_pedido(p_pedido_id bigint, p_empleada_id bigint, p_nota text default null) returns public.pedidos
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.pedidos; v_emp public.empleadas; v_ant text;
begin
  perform public.exigir_admin();
  select * into v from public.pedidos where id = p_pedido_id for update;
  if not found then raise exception 'Pedido no encontrado.'; end if;
  if v.estado in ('entregado','cancelado') then raise exception 'Este pedido ya está %.', v.estado; end if;
  select * into v_emp from public.empleadas where id = p_empleada_id and activo;
  if not found then raise exception 'Empleada no encontrada o inactiva.'; end if;
  select nombre into v_ant from public.empleadas where id = v.empleada_id;
  update public.pedidos set empleada_id = p_empleada_id,
     estado = case when estado in ('nuevo','en_revision','confirmado') then 'asignado' else estado end
   where id = p_pedido_id returning * into v;
  insert into public.asignaciones(pedido_id, empleada_id, asignado_por, nota) values (v.id, p_empleada_id, auth.uid(), nullif(btrim(p_nota),''));
  perform public.registrar_auditoria(case when v_ant is null then 'asignar' else 'reasignar' end, 'pedido', v.id::text, v.id,
     case when v_ant is null then 'Asignado a ' || v_emp.nombre else 'Reasignado de ' || v_ant || ' a ' || v_emp.nombre end);
  insert into public.notificaciones(destino, empleada_id, tipo, titulo, cuerpo, pedido_id)
  values ('empleada', p_empleada_id, 'asignacion', 'Nuevo encargo ' || v.codigo, nullif(btrim(p_nota),''), v.id);
  return v;
end $$;

create or replace function public.registrar_pago(p_pedido_id bigint, p_monto numeric, p_metodo text,
  p_referencia text default null, p_nota text default null, p_comprobante_path text default null,
  p_confirmar boolean default true, p_tipo text default 'pago') returns public.pagos
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.pedidos; r public.pagos;
begin
  perform public.exigir_admin();
  select * into v from public.pedidos where id = p_pedido_id for update;
  if not found then raise exception 'Pedido no encontrado.'; end if;
  if p_monto is null or p_monto <= 0 or p_monto <> round(p_monto, 2) then raise exception 'El monto debe ser mayor que 0 y con 2 decimales como máximo.'; end if;
  if p_tipo not in ('pago','reembolso') then raise exception 'Tipo de pago no válido.'; end if;
  if p_comprobante_path is not null and p_comprobante_path !~ '^(web|admin)/[A-Za-z0-9/._-]+$' then raise exception 'Ruta de comprobante no válida.'; end if;
  perform public.recalcular_pedido(v.id); select * into v from public.pedidos where id = p_pedido_id;
  if p_confirmar and p_tipo = 'pago' and not v.precio_por_confirmar and p_monto > v.saldo then
    raise exception 'El monto (S/ %) supera el saldo pendiente (S/ %). ¿Pago duplicado?', to_char(p_monto,'FM999G990D00'), to_char(v.saldo,'FM999G990D00');
  end if;
  if p_confirmar and p_tipo = 'reembolso' and p_monto > v.total_pagado then
    raise exception 'El reembolso supera lo cobrado (S/ %).', to_char(v.total_pagado,'FM999G990D00');
  end if;
  begin
    insert into public.pagos(pedido_id, tipo, monto, metodo, referencia, nota, comprobante_path, origen, estado, registrado_por, confirmado_por, confirmado_at)
    values (v.id, p_tipo, p_monto, p_metodo, nullif(btrim(p_referencia),''), nullif(btrim(p_nota),''), p_comprobante_path, 'admin',
            (case when p_confirmar then 'confirmado' else 'reportado' end)::public.estado_registro_pago, auth.uid(),
            case when p_confirmar then auth.uid() end, case when p_confirmar then now() end)
    returning * into r;
  exception when unique_violation then
    raise exception 'Ya existe un pago con ese número de operación. Revisa si está duplicado.';
  end;
  perform public.recalcular_pedido(v.id);
  perform public.registrar_auditoria(case when p_tipo='reembolso' then 'reembolso' else 'pago' end, 'pago', r.id::text, v.id,
     initcap(p_tipo) || ' S/ ' || to_char(p_monto,'FM999G990D00') || ' (' || p_metodo || ')' || case when p_confirmar then ' confirmado' else ' registrado sin confirmar' end,
     jsonb_build_object('monto', p_monto, 'referencia', p_referencia));
  return r;
end $$;

create or replace function public.confirmar_pago(p_pago_id bigint, p_monto_verificado numeric default null) returns public.pagos
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.pagos; v public.pedidos;
begin
  perform public.exigir_admin();
  select * into r from public.pagos where id = p_pago_id for update;
  if not found then raise exception 'Pago no encontrado.'; end if;
  if r.estado <> 'reportado' then raise exception 'Este pago ya está %.', r.estado; end if;
  if p_monto_verificado is not null and p_monto_verificado <> r.monto then
    raise exception 'El monto verificado no coincide con el reportado. Rechaza este registro y registra el monto correcto.';
  end if;
  select * into v from public.pedidos where id = r.pedido_id for update;
  perform public.recalcular_pedido(v.id); select * into v from public.pedidos where id = r.pedido_id;
  if r.tipo = 'pago' and not v.precio_por_confirmar and r.monto > v.saldo then
    raise exception 'El monto (S/ %) supera el saldo pendiente (S/ %). ¿Pago duplicado?', to_char(r.monto,'FM999G990D00'), to_char(v.saldo,'FM999G990D00');
  end if;
  update public.pagos set estado = 'confirmado', confirmado_por = auth.uid(), confirmado_at = now() where id = p_pago_id returning * into r;
  perform public.recalcular_pedido(r.pedido_id);
  perform public.registrar_auditoria('confirmar_pago', 'pago', r.id::text, r.pedido_id, 'Pago confirmado S/ ' || to_char(r.monto,'FM999G990D00') || ' (' || r.metodo || ')');
  return r;
end $$;

create or replace function public.rechazar_o_anular_pago(p_pago_id bigint, p_motivo text) returns public.pagos
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.pagos; v_nuevo public.estado_registro_pago;
begin
  perform public.exigir_admin();
  if coalesce(btrim(p_motivo),'') = '' then raise exception 'Escribe el motivo.'; end if;
  select * into r from public.pagos where id = p_pago_id for update;
  if not found then raise exception 'Pago no encontrado.'; end if;
  perform 1 from public.pedidos where id = r.pedido_id for update;
  v_nuevo := case r.estado when 'reportado' then 'rechazado' when 'confirmado' then 'anulado' end;
  if v_nuevo is null then raise exception 'Este pago ya está %.', r.estado; end if;
  update public.pagos set estado = v_nuevo, anulado_por = auth.uid(), anulado_at = now(), motivo_anulacion = btrim(p_motivo)
   where id = p_pago_id returning * into r;
  perform public.recalcular_pedido(r.pedido_id);
  perform public.registrar_auditoria(case when v_nuevo='rechazado' then 'rechazar_pago' else 'anular_pago' end, 'pago', r.id::text, r.pedido_id,
     'Pago S/ ' || to_char(r.monto,'FM999G990D00') || ' ' || v_nuevo || ': ' || btrim(p_motivo));
  return r;
end $$;

create or replace function public.fijar_precio_item(p_item_id bigint, p_precio numeric, p_motivo text default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare i public.pedido_items; v public.pedidos;
begin
  perform public.exigir_admin();
  select * into i from public.pedido_items where id = p_item_id;
  if not found then raise exception 'Producto del pedido no encontrado.'; end if;
  select * into v from public.pedidos where id = i.pedido_id for update;
  if v.estado in ('entregado','cancelado') then raise exception 'El pedido ya está %.', v.estado; end if;
  if p_precio is null or p_precio <= 0 or p_precio <> round(p_precio,2) then raise exception 'Precio no válido.'; end if;
  update public.pedido_items set precio_unitario = p_precio where id = p_item_id;
  perform public.recalcular_pedido(i.pedido_id);
  perform public.registrar_auditoria('precio', 'pedido_item', i.id::text, i.pedido_id,
     'Precio de ' || i.descripcion || ': ' || coalesce('S/ ' || to_char(i.precio_unitario,'FM999G990D00'),'sin precio') || ' → S/ ' || to_char(p_precio,'FM999G990D00')
     || coalesce(' · ' || nullif(btrim(p_motivo),''),''));
end $$;

create or replace function public.actualizar_pedido(p_pedido_id bigint, p_fecha_recojo date, p_franja text, p_notas_internas text) returns public.pedidos
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.pedidos; a public.pedidos;
begin
  perform public.exigir_admin();
  select * into a from public.pedidos where id = p_pedido_id for update;
  if not found then raise exception 'Pedido no encontrado.'; end if;
  update public.pedidos set fecha_recojo = p_fecha_recojo, franja_recojo = nullif(p_franja,''), notas_internas = nullif(btrim(coalesce(p_notas_internas,'')),'')
   where id = p_pedido_id returning * into v;
  perform public.registrar_auditoria('editar', 'pedido', v.id::text, v.id, 'Datos de recojo / notas actualizados',
     jsonb_build_object('antes', jsonb_build_object('fecha_recojo', a.fecha_recojo, 'franja', a.franja_recojo, 'notas', a.notas_internas),
                        'despues', jsonb_build_object('fecha_recojo', v.fecha_recojo, 'franja', v.franja_recojo, 'notas', v.notas_internas)));
  return v;
end $$;

-- Copia el catálogo publicado (productos.js) a la base de datos. Solo agrega o actualiza: nunca borra.
create or replace function public.sincronizar_catalogo(p_variantes jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare n_new int; n_upd int; n_off int;
begin
  perform public.exigir_admin();
  if jsonb_typeof(p_variantes) <> 'array' or jsonb_array_length(p_variantes) = 0 then raise exception 'Catálogo vacío.'; end if;
  if to_regclass('pg_temp._cat') is not null then drop table pg_temp._cat; end if;
  create temp table _cat on commit drop as
    select e->>'variante_id' variante_id, e->>'producto_id' producto_id, e->>'nombre' nombre, coalesce(e->>'etiqueta','') etiqueta,
           coalesce(e->>'categoria','') categoria, coalesce(e->>'img','') img,
           nullif(e->>'precio','')::numeric(10,2) precio, nullif(e->>'precio_mayor','')::numeric(10,2) precio_mayor,
           coalesce(nullif(e->>'unidad',''),'unidad') unidad, coalesce((e->>'agotado')::boolean,false) agotado
    from jsonb_array_elements(p_variantes) e where coalesce(e->>'variante_id','') <> '';
  select count(*) into n_new from _cat c where not exists (select 1 from public.catalogo_variantes v where v.variante_id = c.variante_id);
  select count(*) into n_upd from _cat c join public.catalogo_variantes v using (variante_id)
   where (v.producto_id, v.nombre, v.etiqueta, v.categoria, v.img, v.precio, v.precio_mayor, v.unidad, v.agotado, v.activo)
         is distinct from (c.producto_id, c.nombre, c.etiqueta, c.categoria, c.img, c.precio, c.precio_mayor, c.unidad, c.agotado, true);
  insert into public.catalogo_variantes as v (variante_id, producto_id, nombre, etiqueta, categoria, img, precio, precio_mayor, unidad, agotado, activo, actualizado_at)
    select variante_id, producto_id, nombre, etiqueta, categoria, img, precio, precio_mayor, unidad, agotado, true, now() from _cat
  on conflict (variante_id) do update set producto_id = excluded.producto_id, nombre = excluded.nombre, etiqueta = excluded.etiqueta,
     categoria = excluded.categoria, img = excluded.img, precio = excluded.precio, precio_mayor = excluded.precio_mayor,
     unidad = excluded.unidad, agotado = excluded.agotado, activo = true, actualizado_at = now()
   where (v.producto_id, v.nombre, v.etiqueta, v.categoria, v.img, v.precio, v.precio_mayor, v.unidad, v.agotado, v.activo)
         is distinct from (excluded.producto_id, excluded.nombre, excluded.etiqueta, excluded.categoria, excluded.img, excluded.precio, excluded.precio_mayor, excluded.unidad, excluded.agotado, true);
  -- Las variantes que ya no están en la web quedan inactivas (no se borran: los pedidos antiguos las usan).
  update public.catalogo_variantes v set activo = false, actualizado_at = now()
   where v.activo and not exists (select 1 from _cat c where c.variante_id = v.variante_id);
  get diagnostics n_off = row_count;
  if n_new + n_upd + n_off > 0 then
    perform public.registrar_auditoria('sincronizar', 'catalogo', null, null,
      format('Catálogo sincronizado: %s nuevas, %s actualizadas, %s retiradas', n_new, n_upd, n_off));
  end if;
  return jsonb_build_object('nuevas', n_new, 'actualizadas', n_upd, 'retiradas', n_off);
end $$;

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
    'por_cobrar', coalesce(sum(saldo) filter (where estado <> 'cancelado'), 0)
  ) into r from public.pedidos;
  r := r || jsonb_build_object(
    'cobrado_dia', coalesce((select sum(case when tipo='pago' then monto else -monto end) from public.pagos
                    where estado = 'confirmado' and (confirmado_at at time zone 'America/Lima')::date = hoy), 0),
    'cobrado_mes', coalesce((select sum(case when tipo='pago' then monto else -monto end) from public.pagos
                    where estado = 'confirmado' and (confirmado_at at time zone 'America/Lima')::date >= mes), 0),
    'pagos_por_verificar', (select count(*) from public.pagos where estado = 'reportado'),
    'notificaciones', (select count(*) from public.notificaciones where destino = 'admin' and not leida),
    'videollamadas', 0);
  return r;
end $$;

create or replace function public.marcar_notificaciones_leidas(p_ids bigint[] default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.exigir_admin();
  update public.notificaciones set leida = true where destino = 'admin' and not leida and (p_ids is null or id = any(p_ids));
end $$;

-- Auditoría de cambios en configuración, empleadas, números y plantillas (editados directamente por Adriana).
create or replace function public.auditar_tabla() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare k text;
begin
  k := coalesce(to_jsonb(new)->>'id', to_jsonb(new)->>'clave', to_jsonb(old)->>'id', to_jsonb(old)->>'clave');
  perform public.registrar_auditoria(lower(tg_op), tg_table_name, k, null, null,
     jsonb_build_object('antes', case when tg_op <> 'INSERT' then to_jsonb(old) end, 'despues', case when tg_op <> 'DELETE' then to_jsonb(new) end));
  return coalesce(new, old);
end $$;
create trigger aud_empleadas after insert or update or delete on public.empleadas for each row execute function public.auditar_tabla();
create trigger aud_whatsapp after insert or update or delete on public.whatsapp_numeros for each row execute function public.auditar_tabla();
create trigger aud_plantillas after insert or update or delete on public.plantillas_whatsapp for each row execute function public.auditar_tabla();
create trigger aud_metodos after insert or update or delete on public.metodos_pago for each row execute function public.auditar_tabla();
create trigger aud_config after insert or update or delete on public.configuracion for each row execute function public.auditar_tabla();
create trigger aud_perfiles after insert or update or delete on public.perfiles for each row execute function public.auditar_tabla();

-- =====================================================================
-- Seguridad: RLS en todas las tablas. Nadie escribe pedidos ni pagos directamente:
-- solo a través de las funciones de arriba, que validan el rol en el servidor.
-- =====================================================================
alter table public.perfiles enable row level security;
alter table public.empleadas enable row level security;
alter table public.configuracion enable row level security;
alter table public.metodos_pago enable row level security;
alter table public.catalogo_variantes enable row level security;
alter table public.clientes enable row level security;
alter table public.pedidos enable row level security;
alter table public.pedido_items enable row level security;
alter table public.pagos enable row level security;
alter table public.asignaciones enable row level security;
alter table public.whatsapp_numeros enable row level security;
alter table public.plantillas_whatsapp enable row level security;
alter table public.notificaciones enable row level security;
alter table public.auditoria enable row level security;
alter table public.limites_solicitudes enable row level security;

-- Permisos explícitos (no dependemos de los permisos por defecto del proyecto).
-- Las políticas RLS de abajo deciden además QUÉ filas ve cada rol.
grant usage on schema public to anon, authenticated;
revoke all on all tables in schema public from anon;
grant select on public.perfiles, public.empleadas, public.configuracion, public.metodos_pago, public.catalogo_variantes,
  public.clientes, public.pedidos, public.pedido_items, public.pagos, public.asignaciones, public.whatsapp_numeros,
  public.plantillas_whatsapp, public.notificaciones, public.auditoria to authenticated;
grant insert, update on public.empleadas, public.metodos_pago, public.whatsapp_numeros, public.plantillas_whatsapp to authenticated;
grant update on public.configuracion to authenticated;
grant insert, update, delete on public.perfiles to authenticated;
revoke insert, update, delete, truncate on public.pedidos, public.pedido_items, public.pagos, public.asignaciones,
  public.clientes, public.auditoria, public.limites_solicitudes, public.catalogo_variantes, public.notificaciones from authenticated;
revoke truncate on all tables in schema public from authenticated;

create policy perfiles_leer on public.perfiles for select to authenticated using (id = auth.uid() or public.es_admin());
create policy perfiles_super on public.perfiles for all to authenticated using (public.es_superadmin()) with check (public.es_superadmin());

create policy empleadas_leer on public.empleadas for select to authenticated using (public.es_admin() or user_id = auth.uid());
create policy empleadas_admin_ins on public.empleadas for insert to authenticated with check (public.es_admin());
create policy empleadas_admin_upd on public.empleadas for update to authenticated using (public.es_admin()) with check (public.es_admin());

create policy config_admin_leer on public.configuracion for select to authenticated using (public.es_admin());
create policy config_admin_upd on public.configuracion for update to authenticated using (public.es_admin()) with check (public.es_admin());

create policy metodos_admin_leer on public.metodos_pago for select to authenticated using (public.es_admin());
create policy metodos_admin_ins on public.metodos_pago for insert to authenticated with check (public.es_admin());
create policy metodos_admin_upd on public.metodos_pago for update to authenticated using (public.es_admin()) with check (public.es_admin());

create policy catalogo_admin on public.catalogo_variantes for select to authenticated using (public.es_admin());
create policy clientes_admin on public.clientes for select to authenticated using (public.es_admin());

create policy pedidos_admin on public.pedidos for select to authenticated using (public.es_admin());
create policy pedidos_empleada on public.pedidos for select to authenticated using (empleada_id is not null and empleada_id = public.mi_empleada_id());
create policy items_admin on public.pedido_items for select to authenticated using (public.es_admin());
create policy items_empleada on public.pedido_items for select to authenticated
  using (exists (select 1 from public.pedidos p where p.id = pedido_id and p.empleada_id = public.mi_empleada_id()));
create policy pagos_admin on public.pagos for select to authenticated using (public.es_admin());
create policy asign_admin on public.asignaciones for select to authenticated using (public.es_admin());

create policy wa_admin_leer on public.whatsapp_numeros for select to authenticated using (public.es_admin());
create policy wa_admin_ins on public.whatsapp_numeros for insert to authenticated with check (public.es_admin());
create policy wa_admin_upd on public.whatsapp_numeros for update to authenticated using (public.es_admin()) with check (public.es_admin());

create policy plant_admin_leer on public.plantillas_whatsapp for select to authenticated using (public.es_admin());
create policy plant_admin_ins on public.plantillas_whatsapp for insert to authenticated with check (public.es_admin());
create policy plant_admin_upd on public.plantillas_whatsapp for update to authenticated using (public.es_admin()) with check (public.es_admin());

create policy notif_admin on public.notificaciones for select to authenticated
  using (public.es_admin() or (destino = 'empleada' and empleada_id = public.mi_empleada_id()));
create policy auditoria_admin on public.auditoria for select to authenticated using (public.es_admin());
-- limites_solicitudes: sin políticas → nadie la lee desde el navegador.

-- Funciones: nada es ejecutable por defecto; se habilita una por una.
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.crear_pedido(jsonb), public.consultar_pedido(text, text), public.opciones_pedido() to anon, authenticated;
grant execute on function public.mi_rol(), public.es_admin(), public.es_superadmin(), public.mi_empleada_id(),
  public.cambiar_estado_pedido(bigint, public.estado_pedido, text, boolean), public.asignar_pedido(bigint, bigint, text),
  public.registrar_pago(bigint, numeric, text, text, text, text, boolean, text), public.confirmar_pago(bigint, numeric),
  public.rechazar_o_anular_pago(bigint, text), public.fijar_precio_item(bigint, numeric, text),
  public.actualizar_pedido(bigint, date, text, text), public.sincronizar_catalogo(jsonb), public.resumen_panel(),
  public.marcar_notificaciones_leidas(bigint[]) to authenticated;
alter default privileges in schema public revoke execute on functions from public;

-- =====================================================================
-- Almacenamiento privado de comprobantes (Supabase Storage)
-- =====================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('comprobantes', 'comprobantes', false, 5242880, array['image/jpeg','image/png','image/webp','image/heic','application/pdf'])
on conflict (id) do nothing;

-- El cliente solo puede SUBIR su comprobante (carpeta web/<clave-del-pedido>/). No puede verlo, listarlo ni borrarlo.
create policy comprobante_subir_web on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'comprobantes' and (storage.foldername(name))[1] = 'web'
              and (storage.foldername(name))[2] ~ '^[0-9a-f-]{36}$' and array_length(storage.foldername(name),1) = 2);
create policy comprobante_admin_leer on storage.objects for select to authenticated
  using (bucket_id = 'comprobantes' and public.es_admin());
create policy comprobante_admin_subir on storage.objects for insert to authenticated
  with check (bucket_id = 'comprobantes' and (storage.foldername(name))[1] = 'admin' and public.es_admin());
grant execute on function public.es_admin() to anon;  -- usado dentro de la política de lectura (siempre falso para anon)

-- =====================================================================
-- Datos iniciales (configurables desde el panel). Nada ficticio:
-- números públicos ya publicados en la web y textos aprobados por el negocio.
-- =====================================================================
insert into public.configuracion (clave, valor, descripcion) values
  ('min_mayor', '2', 'Desde cuántas unidades en total se aplica el precio por mayor (igual que productos.js)'),
  ('pedidos_web_activos', 'true', 'Si es false, la web no acepta pedidos en línea y deriva a WhatsApp'),
  ('limite_pedidos_por_celular_hora', '5', 'Máximo de pedidos por celular por hora'),
  ('limite_pedidos_por_ip_hora', '15', 'Máximo de pedidos por conexión por hora'),
  ('url_web', '"https://www.importadoraanamile.com"', 'Enlace del catálogo para los mensajes'),
  ('direccion_recojo', '"Jr. Andahuaylas 1138, Galería Plaza Central, tiendas 261, 254 y 210, Cercado de Lima"', 'Lugar de recojo')
on conflict do nothing;

insert into public.metodos_pago (clave, nombre, activo, requiere_comprobante, instrucciones, orden) values
  ('yape', 'Yape', true, true, '', 1),
  ('plin', 'Plin', true, true, '', 2),
  ('transferencia', 'Transferencia bancaria', true, true, '', 3),
  ('efectivo', 'Efectivo en tienda', true, false, '', 4)
on conflict do nothing;

insert into public.whatsapp_numeros (etiqueta, telefono, orden) values
  ('Exhibidores', '906990985', 1),
  ('Exhibidores', '937665192', 2),
  ('Joyeros / Cajitas', '995632101', 3),
  ('Acrílicos / Cocina', '903220197', 4)
on conflict do nothing;

insert into public.plantillas_whatsapp (clave, titulo, uso, destinatario, orden, cuerpo) values
('bienvenida', 'Mensaje de bienvenida', 'respuesta_automatica_business', 'cliente', 1,
E'¡Hola! Bienvenido a Importadora Anamile.\nAhora puedes consultar nuestro catálogo actualizado, conocer nuestros precios y realizar tus pedidos directamente desde nuestra página web:\n{web}\nSi deseas una atención personalizada o una videollamada para conocer nuestros productos, puedes solicitarla por este medio.\n¡Gracias por tu preferencia!'),
('ausencia', 'Fuera de horario', 'respuesta_automatica_business', 'cliente', 2,
E'¡Hola! Gracias por escribir a Importadora Anamile. En este momento estamos fuera de horario (lunes a sábado de 9:00 a. m. a 8:00 p. m.).\nPuedes ver el catálogo y dejar tu pedido en {web} y te responderemos apenas abramos.'),
('confirmacion_pedido', 'Confirmación de pedido', 'envio_manual', 'cliente', 3,
E'Hola {cliente} 🎀\nRecibimos tu pedido *{codigo}*.\n{productos}\nTotal: {total}\nLo estamos revisando y te confirmaremos la disponibilidad por este medio. ¡Gracias por tu compra!'),
('solicitud_pago', 'Solicitud de pago', 'envio_manual', 'cliente', 4,
E'Hola {cliente} 🎀\nTu pedido *{codigo}* está confirmado.\nTotal: {total}\nPara separarlo puedes pagar por {metodos_pago}.\nCuando pagues, envíanos la captura del comprobante por aquí. ¡Gracias!'),
('confirmacion_adelanto', 'Confirmación de adelanto', 'envio_manual', 'cliente', 5,
E'Hola {cliente} 🎀\nConfirmamos tu pago de *{ultimo_pago}* para el pedido *{codigo}*.\nTotal: {total}\nPagado: {pagado}\nSaldo pendiente: {saldo}\n¡Gracias!'),
('pedido_listo', 'Pedido listo para recoger', 'envio_manual', 'cliente', 6,
E'Hola {cliente} 🎀\nTu pedido *{codigo}* ya está listo para recoger.\n📍 {direccion}\n📅 {fecha_recojo}\n{linea_saldo}Por favor, muestra tu código de pedido al llegar. ¡Te esperamos!'),
('recordatorio_saldo', 'Recordatorio de saldo pendiente', 'envio_manual', 'cliente', 7,
E'Hola {cliente} 🎀\nTe recordamos que tu pedido *{codigo}* tiene un saldo pendiente de *{saldo}*.\nPuedes cancelarlo al recoger o por {metodos_pago}. ¡Gracias!'),
('pedido_entregado', 'Pedido entregado', 'envio_manual', 'cliente', 8,
E'Hola {cliente} 🎀\nTu pedido *{codigo}* fue entregado. ¡Muchas gracias por tu compra!\nRecuerda que puedes ver nuestras novedades en {web}'),
('solicitud_videollamada', 'Solicitud de videollamada', 'envio_manual', 'cliente', 9,
E'Hola {cliente} 🎀\nRecibimos tu solicitud de videollamada. Una asesora te escribirá por este medio para coordinar el horario.\n¡Gracias por tu interés!'),
('asignacion_empleada', 'Instrucciones para la empleada', 'envio_manual', 'empleada', 10,
E'📦 NUEVO PEDIDO – {codigo}\n👤 Cliente: {cliente}\n🪪 DNI: {dni_aviso}\n📱 Celular: registrado en el pedido\n🛍️ Productos:\n{productos}\n\n💰 Total: {total}\n✅ Pagado (confirmado): {pagado}\n⚠️ Falta cancelar: {saldo}\n📅 Recojo: {fecha_recojo}\n👩 Responsable: {empleada}\n{nota}Por favor, preparar el pedido y confirmar cuando esté listo.')
on conflict do nothing;

-- Avisos en tiempo real para el panel (si el proyecto tiene Realtime). Si no, el panel consulta cada 20 s.
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.notificaciones;
  end if;
end $$;
