-- =====================================================================
-- Verificación de seguridad y funcionamiento · Importadora Anamile (Fase 1)
-- Sirve antes y después de la Fase 2: si la Fase 2 está aplicada, comprueba que la empleada
-- solo ve su pedido mediante empleada_mis_pedidos() y que NO puede leer la tabla directamente.
-- Se ejecuta en Supabase → SQL Editor DESPUÉS de la migración.
-- No deja ningún dato: todo ocurre en una transacción que se deshace al final.
-- Ejecútalo antes de abrir los pedidos al público (o en un momento sin pedidos entrando).
-- El resultado aparece como un mensaje "ERROR: RESULTADO ..." (es intencional:
-- así la base deshace todos los datos de prueba). Lee la lista de OK / FALLO.
-- =====================================================================
do $verificacion$
declare
  r text := '';
  ok int := 0; mal int := 0;
  adm uuid := gen_random_uuid(); e1 uuid := gen_random_uuid(); e2 uuid := gen_random_uuid(); intruso uuid := gen_random_uuid();
  emp1 bigint; emp2 bigint; res jsonb; pid bigint; p public.pedidos; n int; k uuid := gen_random_uuid();
  sec record; secs jsonb := '{}'; res_n int;
begin
  -- Los contadores (secuencias) no se deshacen solos: se guardan para dejarlos igual al final
  -- y que el primer pedido real siga siendo el siguiente número.
  for sec in select format('%I.%I', schemaname, sequencename) nombre, last_value, (last_value is not null) llamado
             from pg_sequences where schemaname = 'public' loop
    secs := secs || jsonb_build_object(sec.nombre, jsonb_build_object('v', coalesce(sec.last_value, 1), 'c', sec.llamado));
  end loop;
  -- Datos de prueba temporales (se deshacen al final)
  insert into auth.users(id, email) values (adm, 'prueba-adm-' || adm || '@prueba.invalid'), (e1, 'prueba-e1-' || e1 || '@prueba.invalid'),
    (e2, 'prueba-e2-' || e2 || '@prueba.invalid'), (intruso, 'prueba-x-' || intruso || '@prueba.invalid');
  insert into public.perfiles(id, nombre, rol) values (adm, 'Prueba Admin', 'admin'), (e1, 'Prueba Uno', 'empleada'), (e2, 'Prueba Dos', 'empleada');
  insert into public.empleadas(nombre, telefono, user_id) values ('Prueba Uno', '900000001', e1) returning id into emp1;
  insert into public.empleadas(nombre, telefono, user_id) values ('Prueba Dos', '900000002', e2) returning id into emp2;
  insert into public.catalogo_variantes(variante_id, producto_id, nombre, precio, precio_mayor) values
    ('PRUEBA-A', 'PRUEBA', 'Producto de prueba A', 29.00, 27.50), ('PRUEBA-B', 'PRUEBA', 'Producto de prueba B', 36.00, 34.50);
  insert into public.catalogo_variantes(variante_id, producto_id, nombre, precio, agotado) values ('PRUEBA-X', 'PRUEBA', 'Agotado', 10, true);

  -- 1. Visitante anónimo hace un pedido (precios calculados por el servidor)
  execute 'set local role anon';
  perform set_config('request.jwt.claim.sub', '', true); perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  res := public.crear_pedido(jsonb_build_object('idempotency_key', k, 'nombre', 'Cliente Prueba', 'celular', '999999991', 'metodo_pago', 'yape',
     'items', jsonb_build_array(jsonb_build_object('variante_id','PRUEBA-A','cantidad',3,'precio',1), jsonb_build_object('variante_id','PRUEBA-B','cantidad',2))));
  if (res->>'total')::numeric = 151.50 and res->>'codigo' ~ '^ANA-\d{6}$' then ok := ok + 1; r := r || E'\nOK    pedido web anónimo ' || (res->>'codigo') || ', total S/ 151.50 calculado en el servidor';
  else mal := mal + 1; r := r || E'\nFALLO pedido web: ' || res::text; end if;
  -- reenvío con la misma clave = mismo pedido
  res := public.crear_pedido(jsonb_build_object('idempotency_key', k, 'nombre', 'x', 'celular', '999999991', 'metodo_pago', 'yape', 'items', jsonb_build_array(jsonb_build_object('variante_id','PRUEBA-A','cantidad',1))));
  if (res->>'repetido')::boolean then ok := ok + 1; r := r || E'\nOK    doble envío no duplica el pedido'; else mal := mal + 1; r := r || E'\nFALLO doble envío duplicó'; end if;
  begin perform public.crear_pedido(jsonb_build_object('idempotency_key', gen_random_uuid(), 'nombre', 'Cliente Prueba', 'celular', '999999992', 'metodo_pago', 'yape', 'items', jsonb_build_array(jsonb_build_object('variante_id','PRUEBA-X','cantidad',1))));
    mal := mal + 1; r := r || E'\nFALLO aceptó producto agotado';
  exception when others then ok := ok + 1; r := r || E'\nOK    rechaza productos agotados'; end;
  -- anónimo no lee ni escribe datos privados
  begin perform count(*) from public.pedidos; mal := mal + 1; r := r || E'\nFALLO anónimo puede leer pedidos';
  exception when insufficient_privilege then ok := ok + 1; r := r || E'\nOK    anónimo NO puede leer pedidos'; end;
  begin perform count(*) from public.clientes; mal := mal + 1; r := r || E'\nFALLO anónimo puede leer clientes';
  exception when insufficient_privilege then ok := ok + 1; r := r || E'\nOK    anónimo NO puede leer clientes'; end;
  begin insert into public.pagos(pedido_id, monto, metodo, origen, estado) values (1, 10, 'yape', 'cliente_web', 'confirmado'); mal := mal + 1; r := r || E'\nFALLO anónimo insertó un pago';
  exception when insufficient_privilege then ok := ok + 1; r := r || E'\nOK    anónimo NO puede registrar pagos'; end;
  begin perform public.registrar_pago(1, 10, 'yape'); mal := mal + 1; r := r || E'\nFALLO anónimo usó registrar_pago';
  exception when insufficient_privilege then ok := ok + 1; r := r || E'\nOK    anónimo NO puede usar funciones del panel'; end;
  begin
    select count(*) into n from storage.objects where bucket_id = 'comprobantes';
    if n = 0 then ok := ok + 1; r := r || E'\nOK    anónimo NO ve comprobantes'; else mal := mal + 1; r := r || E'\nFALLO anónimo ve comprobantes'; end if;
  exception when insufficient_privilege then ok := ok + 1; r := r || E'\nOK    anónimo NO ve comprobantes'; end;
  execute 'reset role';

  -- 2. Usuario con sesión pero sin rol (por ejemplo, alguien que se registró)
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', intruso::text, true); perform set_config('request.jwt.claims', json_build_object('sub', intruso, 'role', 'authenticated')::text, true);
  select count(*) into n from public.pedidos;
  if n = 0 then ok := ok + 1; r := r || E'\nOK    usuario sin rol no ve pedidos'; else mal := mal + 1; r := r || E'\nFALLO usuario sin rol ve ' || n || ' pedidos'; end if;
  begin perform public.resumen_panel(); mal := mal + 1; r := r || E'\nFALLO usuario sin rol ve el resumen financiero';
  exception when insufficient_privilege then ok := ok + 1; r := r || E'\nOK    usuario sin rol no ve finanzas'; end;
  begin update public.pedidos set total = 0; get diagnostics n = row_count;
    if n = 0 then ok := ok + 1; r := r || E'\nOK    usuario sin rol no modifica pedidos'; else mal := mal + 1; r := r || E'\nFALLO usuario sin rol modificó pedidos'; end if;
  exception when insufficient_privilege then ok := ok + 1; r := r || E'\nOK    usuario sin rol no modifica pedidos'; end;
  execute 'reset role';

  -- 3. Administradora: adelanto, saldo, duplicados, asignación
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', adm::text, true); perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  select id into pid from public.pedidos where idempotency_key = k;
  perform public.registrar_pago(pid, 50.00, 'yape', 'PRUEBA-OP-1', null, null, false);
  perform public.registrar_pago(pid, 100.00, 'yape', 'PRUEBA-OP-2');
  select * into p from public.pedidos where id = pid;
  if p.total_pagado = 100 and p.saldo = 51.50 and p.estado_pago = 'pago_parcial' then ok := ok + 1; r := r || E'\nOK    adelanto S/ 100 confirmado → saldo S/ 51.50 (el pago sin confirmar no cuenta)';
  else mal := mal + 1; r := r || E'\nFALLO saldo ' || p.saldo || ' pagado ' || p.total_pagado; end if;
  begin perform public.registrar_pago(pid, 10.00, 'yape', 'prueba-op-2'); mal := mal + 1; r := r || E'\nFALLO aceptó n.º de operación repetido';
  exception when others then ok := ok + 1; r := r || E'\nOK    bloquea n.º de operación repetido'; end;
  begin perform public.registrar_pago(pid, 60.00, 'efectivo'); mal := mal + 1; r := r || E'\nFALLO aceptó pago mayor al saldo';
  exception when others then ok := ok + 1; r := r || E'\nOK    bloquea pago mayor al saldo'; end;
  perform public.cambiar_estado_pedido(pid, 'confirmado');
  perform public.asignar_pedido(pid, emp1, 'prueba');
  begin perform public.cambiar_estado_pedido(pid, 'listo'); perform public.cambiar_estado_pedido(pid, 'entregado'); mal := mal + 1; r := r || E'\nFALLO entregó con saldo pendiente';
  exception when others then ok := ok + 1; r := r || E'\nOK    no se entrega con saldo pendiente sin autorización'; end;
  execute 'reset role';

  -- 4. Empleadas: cada una ve solo lo suyo
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', e1::text, true); perform set_config('request.jwt.claims', json_build_object('sub', e1, 'role', 'authenticated')::text, true);
  -- Con la Fase 2 aplicada, la empleada ya no lee la tabla de pedidos: solo usa empleada_mis_pedidos(),
  -- que devuelve los datos autorizados (sin DNI ni celular completos ni notas internas).
  if to_regprocedure('public.empleada_mis_pedidos()') is not null then
    select count(*) into n from public.pedidos;
    execute 'select jsonb_array_length(public.empleada_mis_pedidos())' into res_n;
    if n = 0 and res_n = 1 then ok := ok + 1; r := r || E'\nOK    empleada ve solo su pedido asignado (por empleada_mis_pedidos; sin lectura directa de la tabla)';
    else mal := mal + 1; r := r || E'\nFALLO empleada 1: lectura directa ' || n || ' filas, por la función ' || coalesce(res_n, -1) || ' pedidos'; end if;
  else
    select count(*) into n from public.pedidos;
    if n = 1 then ok := ok + 1; r := r || E'\nOK    empleada ve solo su pedido asignado'; else mal := mal + 1; r := r || E'\nFALLO empleada 1 ve ' || n || ' pedidos'; end if;
  end if;
  select count(*) into n from public.pagos;
  if n = 0 then ok := ok + 1; r := r || E'\nOK    empleada no ve pagos'; else mal := mal + 1; r := r || E'\nFALLO empleada ve pagos'; end if;
  begin perform public.registrar_pago(pid, 1, 'yape'); mal := mal + 1; r := r || E'\nFALLO empleada registró un pago';
  exception when insufficient_privilege then ok := ok + 1; r := r || E'\nOK    empleada no puede registrar ni modificar pagos'; end;
  execute 'reset role';
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', e2::text, true); perform set_config('request.jwt.claims', json_build_object('sub', e2, 'role', 'authenticated')::text, true);
  select count(*) into n from public.pedidos;
  if to_regprocedure('public.empleada_mis_pedidos()') is not null then
    execute 'select jsonb_array_length(public.empleada_mis_pedidos())' into res_n; n := n + res_n;
  end if;
  if n = 0 then ok := ok + 1; r := r || E'\nOK    otra empleada no ve pedidos ajenos'; else mal := mal + 1; r := r || E'\nFALLO empleada 2 ve pedidos ajenos'; end if;
  execute 'reset role';

  -- 5. Registros financieros inmutables
  begin update public.pagos set monto = 1 where referencia = 'PRUEBA-OP-2'; mal := mal + 1; r := r || E'\nFALLO se pudo editar un pago';
  exception when others then ok := ok + 1; r := r || E'\nOK    un pago confirmado no se puede editar'; end;
  begin delete from public.auditoria where true; mal := mal + 1; r := r || E'\nFALLO se pudo borrar la auditoría';
  exception when others then ok := ok + 1; r := r || E'\nOK    la auditoría no se puede borrar'; end;

  -- 6. Configuración de Supabase
  select count(*) into n from pg_tables where schemaname = 'public' and tablename in ('perfiles','empleadas','configuracion','metodos_pago','catalogo_variantes','clientes','pedidos','pedido_items','pagos','asignaciones','whatsapp_numeros','plantillas_whatsapp','notificaciones','auditoria','limites_solicitudes') and rowsecurity;
  if n = 15 then ok := ok + 1; r := r || E'\nOK    RLS activo en las 15 tablas'; else mal := mal + 1; r := r || E'\nFALLO RLS activo solo en ' || n || ' de 15 tablas'; end if;
  if exists (select 1 from storage.buckets where id = 'comprobantes' and not public) then ok := ok + 1; r := r || E'\nOK    almacenamiento de comprobantes privado';
  else mal := mal + 1; r := r || E'\nFALLO el bucket de comprobantes no existe o es público'; end if;

  for sec in select key, value from jsonb_each(secs) loop
    perform setval(sec.key::regclass, (sec.value->>'v')::bigint, (sec.value->>'c')::boolean);
  end loop;

  raise exception using message = format(E'RESULTADO: %s OK, %s FALLOS (los datos de prueba se deshicieron)%s', ok, mal, r), errcode = 'P0001';
end
$verificacion$;
