-- Pruebas funcionales de la Fase 2 (base local con 00_stub_supabase.sql + migraciones de Fase 1 y Fase 2).
-- Uso: psql -v ON_ERROR_STOP=1 -v catalogo="$(node supabase/tests/catalogo-json.js)" -f 02_fase2_flujo.sql
\set ON_ERROR_STOP 1
\set QUIET 1

insert into auth.users(id, email) values
  ('00000000-0000-0000-0000-00000000000a', 'adriana@prueba.local'),
  ('00000000-0000-0000-0000-0000000000e1', 'empleada1@prueba.local'),
  ('00000000-0000-0000-0000-0000000000e2', 'Empleada2@Prueba.local');
insert into public.perfiles(id, nombre, rol) values ('00000000-0000-0000-0000-00000000000a', 'Adriana', 'admin');
insert into public.empleadas(nombre, telefono) values ('Empleada Uno', '900000001'), ('Empleada Dos', '900000002');

create temp table r (k text primary key, v jsonb);
grant all on r to anon, authenticated;

-- 1) Adriana sincroniza el catálogo y enlaza las cuentas desde el panel (correo sin importar mayúsculas)
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.sincronizar_catalogo(:'catalogo'::jsonb);
select public.vincular_cuenta_empleada((select id from empleadas where nombre='Empleada Uno'), 'EMPLEADA1@prueba.local');
select public.vincular_cuenta_empleada((select id from empleadas where nombre='Empleada Dos'), 'empleada2@prueba.local');
insert into r values ('cuentas', public.cuentas_empleadas());
commit;
do $$ begin
  if (select count(*) from public.empleadas where user_id is not null) <> 2 then raise exception 'FALLO: cuentas no enlazadas'; end if;
  if jsonb_array_length((select v from r where k='cuentas')) <> 2 then raise exception 'FALLO: cuentas_empleadas'; end if;
  begin perform public.vincular_cuenta_empleada(1, 'noexiste@prueba.local'); raise exception 'FALLO: aceptó correo inexistente';
  exception when insufficient_privilege then null; end;  -- sin sesión de admin: rechazado
  raise notice 'OK 1  cuentas de empleadas enlazadas desde el panel';
end $$;

-- 2) Opciones públicas de videollamada: categorías reales del catálogo
begin; set local role anon;
insert into r values ('opc', public.opciones_videollamada());
commit;
do $$ declare o jsonb := (select v from r where k='opc'); begin
  if not (o->'categorias' ? 'Exhibidores') or not (o->>'activas')::boolean then raise exception 'FALLO: opciones %', o; end if;
  raise notice 'OK 2  categorías de videollamada tomadas del catálogo (% categorías)', jsonb_array_length(o->'categorias');
end $$;

-- 3) Solicitud pública de videollamada, validaciones y límite por celular
begin; set local role anon;
insert into r values ('v1', public.solicitar_videollamada('{"idempotency_key":"aaaaaaaa-0000-4000-8000-000000000001","nombre":"Rosa Pérez","celular":"+51 987 654 321",
  "categoria":"Joyeros","motivo":"Quiero ver joyeros de dos pisos","fecha_preferida":null,"franja":"manana"}'::jsonb));
do $$ begin
  begin perform public.solicitar_videollamada('{"idempotency_key":"aaaaaaaa-0000-4000-8000-000000000002","nombre":"Rosa","celular":"987654321","categoria":"Armas","motivo":"xxxx"}');
    raise exception 'FALLO: aceptó categoría inexistente'; exception when raise_exception then if sqlerrm like 'FALLO%' then raise; end if; end;
  begin perform public.solicitar_videollamada('{"idempotency_key":"aaaaaaaa-0000-4000-8000-000000000003","nombre":"<script>","celular":"987654321","categoria":"Joyeros","motivo":"xxxx"}');
    raise exception 'FALLO: aceptó html'; exception when raise_exception then if sqlerrm like 'FALLO%' then raise; end if; end;
  begin perform public.solicitar_videollamada('{"idempotency_key":"aaaaaaaa-0000-4000-8000-000000000004","nombre":"Rosa Pérez","celular":"987654321","categoria":"Joyeros","motivo":"xxxx","fecha_preferida":"2020-01-01"}');
    raise exception 'FALLO: aceptó fecha pasada'; exception when raise_exception then if sqlerrm like 'FALLO%' then raise; end if; end;
end $$;
-- La misma persona vuelve a enviar otra solicitud enseguida: se devuelve la abierta
insert into r values ('v1b', public.solicitar_videollamada('{"idempotency_key":"aaaaaaaa-0000-4000-8000-000000000005","nombre":"Rosa Pérez","celular":"987654321","categoria":"Varias categorías","motivo":"otra vez"}'::jsonb));
commit;
do $$ begin
  if (select count(*) from public.videollamadas) <> 1 then raise exception 'FALLO: videollamada duplicada'; end if;
  if (select celular from public.videollamadas) <> '987654321' then raise exception 'FALLO: celular normalizado'; end if;
  if (select count(*) from public.notificaciones where destino='admin' and tipo='videollamada') <> 1 then raise exception 'FALLO: aviso de videollamada'; end if;
  raise notice 'OK 3  videollamada % solicitada, validada y sin duplicados; Adriana recibe el aviso', (select v->>'codigo' from r where k='v1');
end $$;

-- 4) Límite de solicitudes de videollamada por celular (3 por hora, aunque se repitan)
begin; set local role anon;
do $$ declare i int; begin
  for i in 1..3 loop
    perform public.solicitar_videollamada(jsonb_build_object('idempotency_key', gen_random_uuid(), 'nombre', 'Spam Spam', 'celular', '911111111', 'categoria', 'Joyeros', 'motivo', 'spam ' || i));
  end loop;
  begin perform public.solicitar_videollamada(jsonb_build_object('idempotency_key', gen_random_uuid(), 'nombre', 'Spam Spam', 'celular', '911111111', 'categoria', 'Joyeros', 'motivo', 'spam 4'));
    raise exception 'FALLO: sin límite'; exception when sqlstate 'P0429' then null; end;
end $$;
commit;
do $$ begin
  if (select count(*) from public.videollamadas where celular = '911111111') <> 1 then raise exception 'FALLO: spam creó varias'; end if;
  raise notice 'OK 4  límite de solicitudes de videollamada por celular';
end $$;

-- 5) Pedido web asignado a la empleada 1; reasignación reinicia el seguimiento
begin; set local role anon;
insert into r values ('p1', public.crear_pedido('{"idempotency_key":"bbbbbbbb-0000-4000-8000-000000000001","nombre":"Cliente Fase Dos","dni":"11223344","celular":"955555555",
  "metodo_pago":"yape","items":[{"variante_id":"DA-10641-1","cantidad":3},{"variante_id":"DA-10680","cantidad":2}]}'::jsonb));
commit;
insert into r select 'pid', to_jsonb(id) from public.pedidos where codigo = (select v->>'codigo' from r where k='p1');
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.asignar_pedido((select id from pedidos where codigo = (select v->>'codigo' from r where k='p1')), (select id from empleadas where nombre='Empleada Uno'), 'Prioridad');
commit;
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e1';
select public.empleada_accion_pedido((select (v #>> '{}')::bigint from r where k='pid'), 'confirmar_asignacion');
insert into r values ('mis1', public.empleada_mis_pedidos());
commit;
do $$ declare m jsonb := (select v from r where k='mis1'); begin
  if m->0->>'instrucciones' <> 'Prioridad' then raise exception 'FALLO: instrucciones %', m->0->>'instrucciones'; end if;
  if jsonb_array_length(m->0->'items') <> 2 or m->0->'items'->0->>'img' = '' then raise exception 'FALLO: productos con foto y código'; end if;
  if m->0->>'cliente_celular_ultimos' <> '••••••555' then raise exception 'FALLO: celular oculto %', m->0->>'cliente_celular_ultimos'; end if;
end $$;
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.asignar_pedido((select id from pedidos where codigo = (select v->>'codigo' from r where k='p1')), (select id from empleadas where nombre='Empleada Dos'), null);
commit;
do $$ begin
  if (select asignacion_confirmada_at from public.pedidos where codigo = (select v->>'codigo' from r where k='p1')) is not null then raise exception 'FALLO: no reinició la confirmación'; end if;
  raise notice 'OK 5  la empleada ve instrucciones, fotos y códigos; reasignar reinicia la confirmación';
end $$;

-- 6) La empleada 1 ya no ve el pedido reasignado; la 2 sí, y no puede saltarse estados
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e1';
insert into r values ('mis1b', public.empleada_mis_pedidos());
do $$ begin
  if (select count(*) from public.pedidos) <> 0 then raise exception 'FALLO: empleada 1 aún ve el pedido'; end if;
end $$;
commit;
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e2';
do $$ declare pid bigint := (select (v #>> '{}')::bigint from r where k='pid'); begin
  begin perform public.empleada_accion_pedido(pid, 'cliente_llego'); raise exception 'FALLO: cliente llegó antes de listo';
  exception when raise_exception then if sqlerrm like 'FALLO%' then raise; end if; end;
  begin perform public.empleada_accion_pedido(pid, 'borrar'); raise exception 'FALLO: acción desconocida';
  exception when insufficient_privilege then null; end;
  perform public.empleada_accion_pedido(pid, 'listo');
end $$;
commit;
do $$ begin
  if (select jsonb_array_length(v) from r where k='mis1b') <> 0 then raise exception 'FALLO: empleada_mis_pedidos de la 1'; end if;
  if (select listo_at is null or asignacion_confirmada_at is null from public.pedidos limit 1) then raise exception 'FALLO: listo_at / confirmación automática'; end if;
  raise notice 'OK 6  reasignación quita el acceso a la anterior; no se saltan estados; "listo" confirma el encargo';
end $$;

-- 7) Adriana entrega (Fase 1) y el pedido cerrado deja de verse por lectura directa después de 3 días
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.cambiar_estado_pedido((select id from pedidos limit 1), 'entregado', 'Prueba', true);
commit;
alter table public.pedidos disable trigger pedidos_updated;
update public.pedidos set updated_at = now() - interval '4 days';
alter table public.pedidos enable trigger pedidos_updated;
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e2';
do $$ begin
  if (select count(*) from public.pedidos) <> 0 then raise exception 'FALLO: ve pedidos entregados antiguos'; end if;
  if (select count(*) from public.pedido_items) <> 0 then raise exception 'FALLO: ve productos de pedidos antiguos'; end if;
  if jsonb_array_length(public.empleada_mis_pedidos()) <> 0 then raise exception 'FALLO: mis_pedidos antiguos'; end if;
end $$;
commit;
do $$ begin raise notice 'OK 7  pedidos entregados hace más de 3 días ya no son visibles para la empleada'; end $$;

-- 8) Comunicación: instrucción con confirmación, no leídos y marcar como leído
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.enviar_mensaje_interno((select id from empleadas where nombre='Empleada Uno'), 'Mañana abre a las 9', 'instruccion', null, null, true);
select public.enviar_mensaje_interno((select id from empleadas where nombre='Empleada Uno'), 'Gracias por tu apoyo');
commit;
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e1';
insert into r values ('res1', public.empleada_resumen());
select public.marcar_mensajes_leidos();
select public.enviar_mensaje_interno(null, 'Hay un faltante de cajitas', 'inconveniente');
insert into r values ('msgs', public.empleada_mis_mensajes());
commit;
do $$ declare s jsonb := (select v from r where k='res1'); m jsonb := (select v from r where k='msgs'); begin
  if (s->>'mensajes')::int <> 2 or (s->>'por_confirmar')::int <> 1 then raise exception 'FALLO: resumen %', s; end if;
  if jsonb_array_length(m) <> 3 or (m->2->>'tipo') <> 'inconveniente' then raise exception 'FALLO: conversación %', m; end if;
  if (select count(*) from public.mensajes_internos where de_admin and leido_at is null) <> 0 then raise exception 'FALLO: leídos'; end if;
  if (select count(*) from public.notificaciones where destino='admin' and tipo='inconveniente') <> 1 then raise exception 'FALLO: aviso inconveniente'; end if;
  if (select count(*) from public.notificaciones where destino='empleada' and tipo='instruccion') <> 1 then raise exception 'FALLO: aviso instrucción'; end if;
end $$;
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
insert into r values ('resA', public.resumen_panel());
select public.marcar_mensajes_leidos((select id from empleadas where nombre='Empleada Uno'));
commit;
do $$ begin
  if ((select v from r where k='resA')->>'mensajes_sin_leer')::int <> 1 then raise exception 'FALLO: resumen admin mensajes'; end if;
  if (select count(*) from public.mensajes_internos where not de_admin and leido_at is null) <> 0 then raise exception 'FALLO: admin marcar leídos'; end if;
  raise notice 'OK 8  instrucciones, respuestas, inconvenientes, no leídos y avisos en ambos sentidos';
end $$;

-- 9) Videollamada: Adriana asigna, reasigna, cancela con motivo y reabre
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
do $$ declare vid bigint := (select id from public.videollamadas where celular = '987654321'); begin
  update public.videollamadas set estado = 'pendiente' where id = vid;  -- (no permitido: sin privilegio)
  raise exception 'FALLO: Adriana editó la tabla directamente';
exception when insufficient_privilege then null; end $$;
commit;
update public.videollamadas set estado = 'pendiente', empleada_id = null where id = (select id from public.videollamadas where celular = '987654321');
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
do $$ declare vid bigint := (select id from public.videollamadas where celular = '987654321'); begin
  perform public.asignar_videollamada(vid, (select id from public.empleadas where nombre='Empleada Uno'), 'Mostrar joyeros nuevos');
  perform public.asignar_videollamada(vid, (select id from public.empleadas where nombre='Empleada Dos'), null);
  begin perform public.cambiar_estado_videollamada(vid, 'cancelada', null); raise exception 'FALLO: canceló sin motivo';
  exception when raise_exception then if sqlerrm like 'FALLO%' then raise; end if; end;
  perform public.cambiar_estado_videollamada(vid, 'cancelada', 'El cliente no respondió');
  perform public.cambiar_estado_videollamada(vid, 'pendiente', null);
  begin perform public.cambiar_estado_videollamada(vid, 'finalizada', null); raise exception 'FALLO: pendiente → finalizada';
  exception when raise_exception then if sqlerrm like 'FALLO%' then raise; end if; end;
end $$;
commit;
do $$ declare v public.videollamadas; begin
  select * into v from public.videollamadas where celular = '987654321';
  if v.estado <> 'pendiente' or v.empleada_id is not null or v.motivo_cancelacion <> 'El cliente no respondió' then raise exception 'FALLO: estados de videollamada %', v; end if;
  if (select count(*) from public.notificaciones where destino='empleada' and tipo='videollamada') < 3 then raise exception 'FALLO: avisos a empleadas'; end if;
  if (select count(*) from public.mensajes_internos where videollamada_id = v.id and tipo='instruccion') <> 1 then raise exception 'FALLO: instrucción de videollamada'; end if;
  raise notice 'OK 9  estados de videollamada (pendiente, asignada, cancelada con motivo, reabierta) y avisos a las empleadas';
end $$;

-- 10) Desvincular una cuenta le quita el acceso
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select public.desvincular_cuenta_empleada((select id from empleadas where nombre='Empleada Dos'));
commit;
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e2';
do $$ begin
  begin perform public.empleada_resumen(); raise exception 'FALLO: sigue entrando';
  exception when insufficient_privilege then null; end;
end $$;
commit;
do $$ begin raise notice 'OK 10 retirar la cuenta quita el acceso al instante (y queda en el historial)'; end $$;

-- 11) Eliminar el usuario de una empleada (para restablecer su contraseña) conserva mensajes e historial
delete from auth.users where email = 'empleada1@prueba.local';
do $$ begin
  if (select count(*) from public.mensajes_internos where autor_nombre = 'Empleada Uno' and autor_id is null) < 1 then raise exception 'FALLO: mensajes perdidos'; end if;
  if (select user_id from public.empleadas where nombre = 'Empleada Uno') is not null then raise exception 'FALLO: enlace'; end if;
  begin update public.mensajes_internos set texto = 'x' where autor_nombre = 'Empleada Uno'; raise exception 'FALLO: mensaje editable';
  exception when raise_exception then if sqlerrm like 'FALLO%' then raise; end if; end;
  raise notice 'OK 11 eliminar el usuario de una empleada conserva sus mensajes (con nombre) y no permite editarlos';
end $$;
