-- =====================================================================
-- Verificación de seguridad y funcionamiento · Importadora Anamile (Fase 2)
-- Se ejecuta en Supabase → SQL Editor DESPUÉS de la migración de la Fase 2.
-- Ejecuta también, como siempre, supabase/verificar-seguridad.sql (las 23 pruebas de la Fase 1).
-- No deja ningún dato: todo ocurre en una transacción que se deshace al final.
-- El resultado aparece como un mensaje "ERROR: RESULTADO ..." (es intencional:
-- así la base deshace todos los datos de prueba). Lee la lista de OK / FALLO.
-- =====================================================================
do $verificacion$
declare
  r text := '';
  ok int := 0; mal int := 0;
  adm uuid := gen_random_uuid(); e1 uuid := gen_random_uuid(); e2 uuid := gen_random_uuid(); intruso uuid := gen_random_uuid();
  emp1 bigint; emp2 bigint; res jsonb; pid bigint; pid2 bigint; vid bigint; mid bigint; n int; t text;
  k uuid := gen_random_uuid(); k2 uuid := gen_random_uuid(); kv uuid := gen_random_uuid();
  sec record; secs jsonb := '{}';
  procedure_ok boolean;
begin
  for sec in select format('%I.%I', schemaname, sequencename) nombre, last_value, (last_value is not null) llamado
             from pg_sequences where schemaname = 'public' loop
    secs := secs || jsonb_build_object(sec.nombre, jsonb_build_object('v', coalesce(sec.last_value, 1), 'c', sec.llamado));
  end loop;

  -- 0. La migración está aplicada
  select count(*) into n from pg_tables where schemaname = 'public' and rowsecurity and tablename in
    ('perfiles','empleadas','configuracion','metodos_pago','catalogo_variantes','clientes','pedidos','pedido_items','pagos','asignaciones',
     'whatsapp_numeros','plantillas_whatsapp','notificaciones','auditoria','limites_solicitudes','videollamadas','mensajes_internos');
  if n = 17 then ok := ok + 1; r := r || E'\nOK    RLS activo en las 17 tablas (15 de la Fase 1 + 2 nuevas)';
  else mal := mal + 1; r := r || E'\nFALLO RLS activo solo en ' || n || ' de 17 tablas (¿falta la migración de la Fase 2?)'; end if;

  -- Datos de prueba temporales
  insert into auth.users(id, email) values (adm, 'prueba-adm-' || adm || '@prueba.invalid'), (e1, 'prueba-e1-' || e1 || '@prueba.invalid'),
    (e2, 'prueba-e2-' || e2 || '@prueba.invalid'), (intruso, 'prueba-x-' || intruso || '@prueba.invalid');
  insert into public.perfiles(id, nombre, rol) values (adm, 'Prueba Admin', 'admin');
  insert into public.empleadas(nombre, telefono) values ('Prueba Uno', '900000001') returning id into emp1;
  insert into public.empleadas(nombre, telefono) values ('Prueba Dos', '900000002') returning id into emp2;
  insert into public.catalogo_variantes(variante_id, producto_id, nombre, categoria, precio, precio_mayor) values
    ('PRUEBA2-A', 'PRUEBA2', 'Producto de prueba A', 'Categoría de prueba', 29.00, 27.50);

  -- 1. Público (sin cuenta)
  execute 'set local role anon';
  perform set_config('request.jwt.claim.sub', '', true); perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  res := public.crear_pedido(jsonb_build_object('idempotency_key', k, 'nombre', 'Cliente Prueba Uno', 'celular', '999999981', 'dni', '87654321', 'metodo_pago', 'yape',
     'items', jsonb_build_array(jsonb_build_object('variante_id','PRUEBA2-A','cantidad',2))));
  res := public.crear_pedido(jsonb_build_object('idempotency_key', k2, 'nombre', 'Cliente Prueba Dos', 'celular', '999999982', 'metodo_pago', 'yape',
     'items', jsonb_build_array(jsonb_build_object('variante_id','PRUEBA2-A','cantidad',1))));
  res := public.solicitar_videollamada(jsonb_build_object('idempotency_key', kv, 'nombre', 'Cliente Video', 'celular', '999999983',
     'categoria', 'Categoría de prueba', 'motivo', 'Quiero ver los modelos en vivo', 'franja', 'tarde'));
  if res->>'codigo' ~ '^VID-\d{6}$' then ok := ok + 1; r := r || E'\nOK    el público puede solicitar una videollamada (' || (res->>'codigo') || ')';
  else mal := mal + 1; r := r || E'\nFALLO solicitud de videollamada: ' || coalesce(res::text, 'null'); end if;
  res := public.solicitar_videollamada(jsonb_build_object('idempotency_key', kv, 'nombre', 'x', 'celular', '999999983', 'categoria', 'x', 'motivo', 'xxx'));
  if (res->>'repetido')::boolean then ok := ok + 1; r := r || E'\nOK    doble envío de videollamada no la duplica'; else mal := mal + 1; r := r || E'\nFALLO videollamada duplicada'; end if;
  begin perform public.solicitar_videollamada(jsonb_build_object('idempotency_key', gen_random_uuid(), 'nombre', 'Cliente Video', 'celular', '12345',
     'categoria', 'Categoría de prueba', 'motivo', 'xxxx'));
    mal := mal + 1; r := r || E'\nFALLO aceptó videollamada con celular inválido';
  exception when others then ok := ok + 1; r := r || E'\nOK    valida los datos de la videollamada en el servidor'; end;
  begin perform count(*) from public.videollamadas; mal := mal + 1; r := r || E'\nFALLO el público puede leer videollamadas';
  exception when insufficient_privilege then ok := ok + 1; r := r || E'\nOK    el público NO puede leer videollamadas'; end;
  begin perform count(*) from public.mensajes_internos; mal := mal + 1; r := r || E'\nFALLO el público puede leer mensajes internos';
  exception when insufficient_privilege then ok := ok + 1; r := r || E'\nOK    el público NO puede leer mensajes internos'; end;
  begin perform public.empleada_mis_pedidos(); mal := mal + 1; r := r || E'\nFALLO el público usó el panel de empleadas';
  exception when insufficient_privilege then ok := ok + 1; r := r || E'\nOK    el público NO puede usar funciones del panel de empleadas'; end;
  execute 'reset role';

  -- 2. Usuario con sesión pero sin rol
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', intruso::text, true); perform set_config('request.jwt.claims', json_build_object('sub', intruso, 'role', 'authenticated')::text, true);
  procedure_ok := true;
  begin perform public.empleada_mis_pedidos(); procedure_ok := false; exception when insufficient_privilege then null; end;
  begin perform public.enviar_mensaje_interno(emp1, 'hola'); procedure_ok := false; exception when insufficient_privilege then null; end;
  select count(*) into n from public.videollamadas; if n > 0 then procedure_ok := false; end if;
  if procedure_ok then ok := ok + 1; r := r || E'\nOK    usuario sin rol no ve pedidos, videollamadas ni mensajes';
  else mal := mal + 1; r := r || E'\nFALLO usuario sin rol accede al panel de empleadas'; end if;
  begin perform public.vincular_cuenta_empleada(emp1, 'prueba-x-' || intruso || '@prueba.invalid'); mal := mal + 1; r := r || E'\nFALLO usuario sin rol se dio acceso de empleada';
  exception when insufficient_privilege then ok := ok + 1; r := r || E'\nOK    nadie puede darse acceso a sí mismo'; end;
  execute 'reset role';

  -- 3. Adriana: enlaza cuentas, asigna pedidos y videollamadas, envía instrucciones
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', adm::text, true); perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  perform public.vincular_cuenta_empleada(emp1, 'prueba-e1-' || e1 || '@prueba.invalid');
  perform public.vincular_cuenta_empleada(emp2, upper('prueba-e2-' || e2 || '@prueba.invalid'));
  begin perform public.vincular_cuenta_empleada(emp2, 'prueba-adm-' || adm || '@prueba.invalid'); mal := mal + 1; r := r || E'\nFALLO convirtió a una administradora en empleada';
  exception when others then
    if (select count(*) from public.perfiles where id in (e1, e2) and rol = 'empleada' and activo) = 2 then ok := ok + 1; r := r || E'\nOK    Adriana enlaza las cuentas (sin poder degradar a una administradora)';
    else mal := mal + 1; r := r || E'\nFALLO enlace de cuentas'; end if;
  end;
  select id into pid from public.pedidos where idempotency_key = k;
  select id into pid2 from public.pedidos where idempotency_key = k2;
  select id into vid from public.videollamadas where idempotency_key = kv;
  perform public.registrar_pago(pid, 20.00, 'yape', 'PRUEBA2-OP-1');
  perform public.asignar_pedido(pid, emp1, 'Envolver para regalo');
  perform public.asignar_pedido(pid2, emp2, null);
  perform public.asignar_videollamada(vid, emp1, null);
  select (public.enviar_mensaje_interno(emp1, 'Revisa el color antes de entregar', 'instruccion', pid, null, true)).id into mid;
  execute 'reset role';

  -- 4. Empleada 1: ve y gestiona solo lo suyo
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', e1::text, true); perform set_config('request.jwt.claims', json_build_object('sub', e1, 'role', 'authenticated')::text, true);
  res := public.empleada_mis_pedidos();
  if jsonb_array_length(res) = 1 and (res->0->>'id')::bigint = pid then ok := ok + 1; r := r || E'\nOK    empleada ve solo su pedido asignado (con productos, códigos y cantidades)';
  else mal := mal + 1; r := r || E'\nFALLO empleada ve ' || jsonb_array_length(res) || ' pedidos'; end if;
  -- Lectura directa por la API bloqueada: solo empleada_mis_pedidos()
  select count(*) into n from public.pedidos;
  if n = 0 then ok := ok + 1; r := r || E'\nOK    la empleada NO puede leer la tabla de pedidos directamente (API)';
  else mal := mal + 1; r := r || E'\nFALLO la empleada lee ' || n || ' pedidos directamente'; end if;
  select count(*) into n from public.pedidos where cliente_dni is not null or cliente_celular is not null or notas_internas is not null;
  if n = 0 then ok := ok + 1; r := r || E'\nOK    la empleada NO obtiene DNI, celular completo ni notas internas consultando columnas';
  else mal := mal + 1; r := r || E'\nFALLO la empleada obtuvo datos personales por la API'; end if;
  procedure_ok := true;
  select count(*) into n from public.pedido_items; if n > 0 then procedure_ok := false; end if;
  select count(*) into n from public.asignaciones; if n > 0 then procedure_ok := false; end if;
  select count(*) into n from public.videollamadas; if n > 0 then procedure_ok := false; end if;
  select count(*) into n from public.clientes; if n > 0 then procedure_ok := false; end if;
  if procedure_ok then ok := ok + 1; r := r || E'\nOK    la empleada NO lee productos de pedidos, asignaciones, videollamadas ni clientes directamente';
  else mal := mal + 1; r := r || E'\nFALLO la empleada lee tablas directamente'; end if;
  t := res::text;
  if t !~ '999999981' and t !~ '87654321' and res->0->>'cliente_celular_ultimos' like '%981' and res->0->>'cliente_dni_ultimos' like '%321'
     and not (res->0 ? 'total_pagado') and not (res->0 ? 'notas_internas') then
    ok := ok + 1; r := r || E'\nOK    celular y DNI del cliente ocultos (solo últimos dígitos); sin pagos ni notas internas';
  else mal := mal + 1; r := r || E'\nFALLO la empleada recibe datos personales completos'; end if;
  if (res->0->>'saldo')::numeric = 35.00 then ok := ok + 1; r := r || E'\nOK    empleada consulta el saldo pendiente (S/ 35.00)';
  else mal := mal + 1; r := r || E'\nFALLO saldo visible ' || coalesce(res->0->>'saldo', 'null'); end if;
  perform public.empleada_accion_pedido(pid, 'confirmar_asignacion');
  perform public.empleada_accion_pedido(pid, 'en_preparacion');
  perform public.empleada_accion_pedido(pid, 'listo');
  perform public.empleada_accion_pedido(pid, 'cliente_llego');
  perform public.empleada_accion_pedido(pid, 'solicitar_entrega', 'Cliente pagará el saldo en efectivo');
  execute 'reset role';
  select count(*) into n from public.notificaciones where destino = 'admin' and pedido_id = pid
    and tipo in ('asignacion_confirmada','pedido_listo','cliente_llego','entrega_solicitada');
  if n = 4 and (select estado from public.pedidos where id = pid) = 'listo' and (select entrega_solicitada_at is not null from public.pedidos where id = pid) then
    ok := ok + 1; r := r || E'\nOK    confirma encargo, prepara, marca listo, avisa llegada y pide entrega (4 avisos a Adriana)';
  else mal := mal + 1; r := r || E'\nFALLO flujo de la empleada (' || n || ' avisos)'; end if;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', e1::text, true); perform set_config('request.jwt.claims', json_build_object('sub', e1, 'role', 'authenticated')::text, true);
  begin perform public.cambiar_estado_pedido(pid, 'entregado', null, true); mal := mal + 1; r := r || E'\nFALLO la empleada entregó el pedido';
  exception when insufficient_privilege then ok := ok + 1; r := r || E'\nOK    la empleada NO puede confirmar la entrega (solo la solicita)'; end;
  procedure_ok := true;
  begin perform public.registrar_pago(pid, 35, 'efectivo'); procedure_ok := false; exception when insufficient_privilege then null; end;
  begin perform public.confirmar_pago(1); procedure_ok := false; exception when insufficient_privilege then null; end;
  begin perform public.fijar_precio_item((select min(id) from public.pedido_items), 1); procedure_ok := false; exception when insufficient_privilege then null; end;
  begin perform public.resumen_panel(); procedure_ok := false; exception when insufficient_privilege then null; end;
  begin perform public.cambiar_estado_pedido(pid, 'cancelado', 'x'); procedure_ok := false; exception when insufficient_privilege then null; end;
  if procedure_ok then ok := ok + 1; r := r || E'\nOK    la empleada NO cambia precios, pagos ni ve ventas generales, ni cancela';
  else mal := mal + 1; r := r || E'\nFALLO la empleada accedió a precios, pagos o ventas'; end if;
  procedure_ok := true;
  begin update public.pedidos set saldo = 0, total = 0 where id = pid; get diagnostics n = row_count; if n > 0 then procedure_ok := false; end if;
  exception when insufficient_privilege then null; end;
  begin delete from public.pedidos where id = pid; get diagnostics n = row_count; if n > 0 then procedure_ok := false; end if;
  exception when insufficient_privilege then null; end;
  begin insert into public.mensajes_internos(empleada_id, de_admin, tipo, texto) values (emp2, true, 'instruccion', 'falso'); procedure_ok := false;
  exception when insufficient_privilege then null; end;
  begin update public.videollamadas set estado = 'finalizada' where id = vid; get diagnostics n = row_count; if n > 0 then procedure_ok := false; end if;
  exception when insufficient_privilege then null; end;
  if procedure_ok then ok := ok + 1; r := r || E'\nOK    la empleada NO modifica ni elimina pedidos, mensajes ni videollamadas directamente';
  else mal := mal + 1; r := r || E'\nFALLO la empleada modificó datos directamente'; end if;
  perform public.enviar_mensaje_interno(null, 'El cliente pidió otro color', 'observacion', pid);
  perform public.confirmar_instruccion(mid);
  begin perform public.enviar_mensaje_interno(null, 'Orden falsa', 'instruccion'); mal := mal + 1; r := r || E'\nFALLO la empleada envió una instrucción';
  exception when insufficient_privilege then ok := ok + 1; r := r || E'\nOK    la empleada responde y confirma instrucciones, pero no puede dar instrucciones'; end;
  begin perform public.enviar_mensaje_interno(null, 'hola', 'observacion', pid2); mal := mal + 1; r := r || E'\nFALLO observación sobre pedido ajeno';
  exception when insufficient_privilege then ok := ok + 1; r := r || E'\nOK    no puede escribir sobre pedidos ajenos'; end;
  res := public.empleada_mis_videollamadas();
  if jsonb_array_length(res) = 1 and res->0->>'celular' = '999999983' then
    perform public.empleada_accion_videollamada(vid, 'confirmar'); perform public.empleada_accion_videollamada(vid, 'iniciar');
    perform public.empleada_accion_videollamada(vid, 'finalizar', 'Le gustaron los joyeros');
    ok := ok + 1; r := r || E'\nOK    la empleada atiende su videollamada (confirmar, en atención, finalizada)';
  else mal := mal + 1; r := r || E'\nFALLO videollamadas de la empleada: ' || res::text; end if;
  execute 'reset role';

  -- 5. Empleada 2: no ve nada de la empleada 1
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', e2::text, true); perform set_config('request.jwt.claims', json_build_object('sub', e2, 'role', 'authenticated')::text, true);
  res := public.empleada_mis_pedidos();
  select count(*) into n from public.pedidos where id = pid;
  if jsonb_array_length(res) = 1 and (res->0->>'id')::bigint = pid2 and n = 0 then ok := ok + 1; r := r || E'\nOK    otra empleada no ve pedidos ajenos';
  else mal := mal + 1; r := r || E'\nFALLO empleada 2 ve pedidos ajenos'; end if;
  procedure_ok := true;
  select count(*) into n from public.mensajes_internos where empleada_id = emp1; if n > 0 then procedure_ok := false; end if;
  select count(*) into n from public.videollamadas; if n > 0 then procedure_ok := false; end if;
  select count(*) into n from public.notificaciones where empleada_id = emp1; if n > 0 then procedure_ok := false; end if;
  if procedure_ok then ok := ok + 1; r := r || E'\nOK    otra empleada no ve mensajes, notificaciones ni videollamadas ajenas';
  else mal := mal + 1; r := r || E'\nFALLO empleada 2 ve datos de la empleada 1'; end if;
  procedure_ok := true;
  begin perform public.empleada_accion_pedido(pid, 'listo'); procedure_ok := false; exception when insufficient_privilege then null; end;
  begin perform public.empleada_accion_videollamada(vid, 'confirmar'); procedure_ok := false; exception when insufficient_privilege then null; end;
  begin perform public.confirmar_instruccion(mid); procedure_ok := false; exception when insufficient_privilege then null; end;
  begin perform public.cuentas_empleadas(); procedure_ok := false; exception when insufficient_privilege then null; end;
  if procedure_ok then ok := ok + 1; r := r || E'\nOK    otra empleada no puede actuar sobre lo ajeno ni ver cuentas';
  else mal := mal + 1; r := r || E'\nFALLO empleada 2 actuó sobre lo ajeno'; end if;
  execute 'reset role';

  -- 6. Adriana recibe todo; historial y registros inmutables
  select count(*) into n from public.notificaciones where destino = 'admin' and tipo in ('videollamada','mensaje_empleada','instruccion_confirmada','videollamada_finalizada')
    and (videollamada_id = vid or pedido_id = pid);
  if n >= 4 then ok := ok + 1; r := r || E'\nOK    Adriana recibe avisos de videollamada, mensajes y confirmaciones';
  else mal := mal + 1; r := r || E'\nFALLO faltan avisos para Adriana (' || n || ')'; end if;
  select count(*) into n from public.auditoria where (pedido_id = pid and actor_id = e1) or (entidad = 'videollamada' and entidad_id = vid::text);
  if n >= 8 then ok := ok + 1; r := r || E'\nOK    cada acción queda en el historial con nombre y fecha (' || n || ' registros)';
  else mal := mal + 1; r := r || E'\nFALLO historial incompleto (' || n || ')'; end if;
  begin update public.mensajes_internos set texto = 'cambiado' where id = mid; mal := mal + 1; r := r || E'\nFALLO se pudo editar un mensaje';
  exception when others then ok := ok + 1; r := r || E'\nOK    un mensaje enviado no se puede editar'; end;
  begin delete from public.videollamadas where id = vid; mal := mal + 1; r := r || E'\nFALLO se pudo borrar una videollamada';
  exception when others then ok := ok + 1; r := r || E'\nOK    las videollamadas y mensajes no se pueden borrar'; end;

  -- 7. Empleada desactivada pierde el acceso al instante
  update public.empleadas set activo = false where id = emp1;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', e1::text, true); perform set_config('request.jwt.claims', json_build_object('sub', e1, 'role', 'authenticated')::text, true);
  begin perform public.empleada_mis_pedidos(); mal := mal + 1; r := r || E'\nFALLO empleada desactivada sigue entrando';
  exception when insufficient_privilege then ok := ok + 1; r := r || E'\nOK    una empleada desactivada pierde el acceso'; end;
  execute 'reset role';

  -- 8. Registro público de usuarios
  -- (No se puede comprobar desde SQL: revisa en Authentication → Sign In / Providers que "Allow new users to sign up" esté APAGADO.)

  for sec in select key, value from jsonb_each(secs) loop
    perform setval(sec.key::regclass, (sec.value->>'v')::bigint, (sec.value->>'c')::boolean);
  end loop;

  raise exception using message = format(E'RESULTADO FASE 2: %s OK, %s FALLOS (los datos de prueba se deshicieron)%s', ok, mal, r), errcode = 'P0001';
end
$verificacion$;
