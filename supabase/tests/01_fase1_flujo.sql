-- Pruebas de la Fase 1 (se ejecutan en una base local con 00_stub_supabase.sql).
-- Uso: psql -v ON_ERROR_STOP=1 -v catalogo="$(cat catalogo.json)" -f 01_fase1_flujo.sql
\set ON_ERROR_STOP 1
\set QUIET 1

-- Usuarios de prueba (solo en la base local)
insert into auth.users(id, email) values
  ('00000000-0000-0000-0000-00000000000a', 'adriana@prueba.local'),
  ('00000000-0000-0000-0000-0000000000e1', 'empleada1@prueba.local'),
  ('00000000-0000-0000-0000-0000000000e2', 'empleada2@prueba.local'),
  ('00000000-0000-0000-0000-0000000000ff', 'intruso@prueba.local');
insert into public.perfiles(id, nombre, rol) values
  ('00000000-0000-0000-0000-00000000000a', 'Adriana', 'admin'),
  ('00000000-0000-0000-0000-0000000000e1', 'Empleada Uno', 'empleada'),
  ('00000000-0000-0000-0000-0000000000e2', 'Empleada Dos', 'empleada');
insert into public.empleadas(nombre, telefono, user_id) values
  ('Empleada Uno', '900000001', '00000000-0000-0000-0000-0000000000e1'),
  ('Empleada Dos', '900000002', '00000000-0000-0000-0000-0000000000e2');

create temp table r (k text primary key, v jsonb);
grant all on r to anon, authenticated;

-- 0) Un usuario sin rol no puede sincronizar ni leer nada
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000ff';
do $$ begin
  begin perform public.sincronizar_catalogo('[{"variante_id":"X"}]'); raise exception 'FALLO: intruso sincronizó';
  exception when insufficient_privilege then null; end;
end $$;
commit;

-- 1) Adriana sincroniza el catálogo publicado
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
insert into r values ('sync', public.sincronizar_catalogo(:'catalogo'::jsonb));
commit;
do $$ begin
  if (select count(*) from public.catalogo_variantes) < 500 then raise exception 'FALLO: catálogo incompleto'; end if;
  raise notice 'OK 1  catálogo sincronizado: %', (select v from r where k='sync');
end $$;

-- 2) Cliente (anónimo) hace un pedido; los precios del navegador se ignoran
begin; set local role anon;
insert into r values ('p1', public.crear_pedido('{
  "idempotency_key":"11111111-1111-4111-8111-111111111111","nombre":"Cliente de Prueba","dni":"12345678","celular":"+51 912 345 678",
  "metodo_pago":"yape","modalidad_pago":"adelanto","modalidad_entrega":"recojo_tienda",
  "items":[{"variante_id":"DA-10641-1","cantidad":3,"precio":1},{"variante_id":"DA-10680","cantidad":2}]}'::jsonb));
commit;
do $$ declare p public.pedidos; begin
  select * into p from public.pedidos where codigo = (select v->>'codigo' from r where k='p1');
  if p.codigo !~ '^ANA-[0-9]{6}$' then raise exception 'FALLO: código %', p.codigo; end if;
  if p.total <> 151.50 then raise exception 'FALLO: total % (esperado 151.50 por mayor)', p.total; end if;
  if p.estado <> 'nuevo' or p.estado_pago <> 'sin_pagar' or p.saldo <> 151.50 then raise exception 'FALLO: estado inicial'; end if;
  if p.cliente_celular <> '912345678' then raise exception 'FALLO: celular normalizado'; end if;
  raise notice 'OK 2  pedido % creado, total S/ % (precio por mayor calculado en el servidor)', p.codigo, p.total;
end $$;

-- 3) Doble envío (misma clave) y pedido duplicado (mismos productos en 10 min) devuelven el mismo pedido
begin; set local role anon;
insert into r values ('p1b', public.crear_pedido('{"idempotency_key":"11111111-1111-4111-8111-111111111111","nombre":"x","celular":"912345678","metodo_pago":"yape","items":[{"variante_id":"DA-10641-1","cantidad":1}]}'::jsonb));
insert into r values ('p1c', public.crear_pedido('{"idempotency_key":"11111111-1111-4111-8111-222222222222","nombre":"Cliente de Prueba","celular":"912345678","metodo_pago":"yape",
  "items":[{"variante_id":"DA-10680","cantidad":2},{"variante_id":"DA-10641-1","cantidad":3}]}'::jsonb));
commit;
do $$ begin
  if (select count(*) from public.pedidos) <> 1 then raise exception 'FALLO: se duplicó el pedido'; end if;
  if (select (v->>'repetido')::boolean from r where k='p1c') is not true then raise exception 'FALLO: no detectó duplicado'; end if;
  raise notice 'OK 3  reenvíos y pedidos duplicados controlados (1 solo pedido)';
end $$;

-- 4) Validaciones: agotado, inexistente, celular inválido
begin; set local role anon;
do $$ begin
  begin perform public.crear_pedido('{"idempotency_key":"33333333-3333-4333-8333-333333333333","nombre":"Cliente Tres","celular":"912000000","metodo_pago":"yape","items":[{"variante_id":"DA-10705-2","cantidad":1}]}');
    raise exception 'FALLO: aceptó agotado'; exception when raise_exception then if sqlerrm like 'FALLO%' then raise; end if; end;
  begin perform public.crear_pedido('{"idempotency_key":"33333333-3333-4333-8333-333333333334","nombre":"Cliente Tres","celular":"812000000","metodo_pago":"yape","items":[{"variante_id":"DA-10680","cantidad":1}]}');
    raise exception 'FALLO: aceptó celular'; exception when raise_exception then if sqlerrm like 'FALLO%' then raise; end if; end;
  begin perform public.crear_pedido('{"idempotency_key":"33333333-3333-4333-8333-333333333335","nombre":"Cliente Tres","celular":"912000000","metodo_pago":"bitcoin","items":[{"variante_id":"DA-10680","cantidad":1}]}');
    raise exception 'FALLO: aceptó método'; exception when raise_exception then if sqlerrm like 'FALLO%' then raise; end if; end;
end $$;
commit;
do $$ begin raise notice 'OK 4  rechaza productos agotados, celulares y métodos de pago no válidos'; end $$;

-- 5) El cliente anónimo NO puede leer pedidos, clientes ni pagos, ni escribir directamente
begin; set local role anon;
do $$ begin
  begin perform 1 from public.pedidos; raise exception 'FALLO: anon leyó pedidos'; exception when insufficient_privilege then null; end;
  begin perform 1 from public.clientes; raise exception 'FALLO: anon leyó clientes'; exception when insufficient_privilege then null; end;
  begin insert into public.pagos(pedido_id, monto, metodo, origen, estado) values (1, 10, 'yape', 'cliente_web', 'confirmado'); raise exception 'FALLO: anon insertó pago';
    exception when insufficient_privilege then null; end;
  begin perform public.registrar_pago(1, 10, 'yape'); raise exception 'FALLO: anon registró pago'; exception when insufficient_privilege then null; end;
end $$;
commit;
-- … y un usuario autenticado sin rol tampoco ve nada
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000ff';
do $$ begin
  if (select count(*) from public.pedidos) <> 0 or (select count(*) from public.clientes) <> 0 then raise exception 'FALLO: intruso ve datos'; end if;
  begin update public.pedidos set total = 0; raise exception 'FALLO: intruso actualizó'; exception when insufficient_privilege then null; end;
end $$;
commit;
do $$ begin raise notice 'OK 5  sin permisos no se consulta información privada ni se escriben registros'; end $$;

-- 6) Adriana registra un adelanto y el saldo se calcula solo con pagos confirmados
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
do $$ declare pid bigint := (select id from public.pedidos limit 1); p public.pedidos; begin
  perform public.registrar_pago(pid, 50.00, 'yape', 'OP-0001', 'adelanto sin verificar', null, false);  -- reportado
  select * into p from public.pedidos where id = pid;
  if p.total_pagado <> 0 or p.saldo <> 151.50 then raise exception 'FALLO: un pago no confirmado afectó el saldo'; end if;
  perform public.registrar_pago(pid, 100.00, 'yape', 'OP-0002', 'adelanto');                         -- confirmado
  select * into p from public.pedidos where id = pid;
  if p.total_pagado <> 100.00 or p.saldo <> 51.50 or p.estado_pago <> 'pago_parcial' then
    raise exception 'FALLO: saldo % pagado % estado %', p.saldo, p.total_pagado, p.estado_pago; end if;
  -- mismo número de operación = pago duplicado
  begin perform public.registrar_pago(pid, 10.00, 'yape', 'op-0002'); raise exception 'FALLO: aceptó operación duplicada';
  exception when raise_exception then if sqlerrm like 'FALLO%' then raise; end if; end;
  -- monto mayor que el saldo = probable duplicado
  begin perform public.registrar_pago(pid, 60.00, 'efectivo'); raise exception 'FALLO: aceptó pago mayor al saldo';
  exception when raise_exception then if sqlerrm like 'FALLO%' then raise; end if; end;
  -- el reportado de 50 se rechaza (el cliente había mandado una captura equivocada)
  perform public.rechazar_o_anular_pago((select id from public.pagos where referencia='OP-0001'), 'captura no coincide');
  raise notice 'OK 6  adelanto S/ 100.00 confirmado → saldo S/ % (pagos no confirmados y duplicados no cuentan)', p.saldo;
end $$;
commit;

-- 7) Un pago confirmado no se puede editar ni borrar en silencio
do $$ begin
  begin update public.pagos set monto = 1 where referencia = 'OP-0002'; raise exception 'FALLO: se editó un pago';
  exception when raise_exception then if sqlerrm like 'FALLO%' then raise; end if; end;
  begin delete from public.pagos where referencia = 'OP-0002'; raise exception 'FALLO: se borró un pago';
  exception when raise_exception then if sqlerrm like 'FALLO%' then raise; end if; end;
  begin delete from public.auditoria; raise exception 'FALLO: se borró auditoría';
  exception when raise_exception then if sqlerrm like 'FALLO%' then raise; end if; end;
  raise notice 'OK 7  pagos y auditoría inmutables (incluso para el dueño de la base)';
end $$;

-- 8) Adriana asigna el pedido a una empleada; queda guardado en la base
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
do $$ declare pid bigint := (select id from public.pedidos limit 1); p public.pedidos; begin
  perform public.cambiar_estado_pedido(pid, 'confirmado');
  p := public.asignar_pedido(pid, (select id from public.empleadas where nombre='Empleada Uno'), 'Recoge hoy en la tarde');
  if p.estado <> 'asignado' or p.empleada_id is null then raise exception 'FALLO: asignación'; end if;
  if (select count(*) from public.asignaciones where pedido_id = pid) <> 1 then raise exception 'FALLO: historial asignación'; end if;
  if (select count(*) from public.notificaciones where destino='empleada' and pedido_id = pid) < 1 then raise exception 'FALLO: notificación empleada'; end if;
  raise notice 'OK 8  pedido asignado a Empleada Uno y guardado con historial';
end $$;
commit;

-- 9) Cada empleada ve solo sus pedidos (base para el panel de la Fase 2)
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e1';
do $$ declare n int; begin
  if to_regprocedure('public.empleada_mis_pedidos()') is not null then
    -- Fase 2 aplicada: sin lectura directa; solo por la función autorizada
    if (select count(*) from public.pedidos) <> 0 or (select count(*) from public.pedido_items) <> 0 then raise exception 'FALLO: empleada lee la tabla de pedidos'; end if;
    execute 'select jsonb_array_length(public.empleada_mis_pedidos())' into n;
    if n <> 1 then raise exception 'FALLO: empleada 1 no ve su pedido'; end if;
  elsif (select count(*) from public.pedidos) <> 1 then raise exception 'FALLO: empleada 1 no ve su pedido'; end if;
  if (select count(*) from public.pagos) <> 0 then raise exception 'FALLO: empleada ve pagos'; end if;
  if (select count(*) from public.clientes) <> 0 then raise exception 'FALLO: empleada ve clientes'; end if;
  begin perform public.resumen_panel(); raise exception 'FALLO: empleada ve finanzas'; exception when insufficient_privilege then null; end;
  begin perform public.registrar_pago(1, 1, 'yape'); raise exception 'FALLO: empleada registró pago'; exception when insufficient_privilege then null; end;
end $$;
commit;
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000e2';
do $$ begin if (select count(*) from public.pedidos) <> 0 then raise exception 'FALLO: empleada 2 ve pedido ajeno'; end if; end $$;
commit;
do $$ begin raise notice 'OK 9  la empleada ve solo sus pedidos; no ve pagos, clientes ni finanzas'; end $$;

-- 10) Preparación, listo, no se entrega con saldo, se cobra el saldo y se entrega
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
do $$ declare pid bigint := (select id from public.pedidos limit 1); p public.pedidos; begin
  perform public.cambiar_estado_pedido(pid, 'en_preparacion');
  perform public.cambiar_estado_pedido(pid, 'listo');
  begin perform public.cambiar_estado_pedido(pid, 'entregado'); raise exception 'FALLO: entregó con saldo';
  exception when raise_exception then if sqlerrm like 'FALLO%' then raise; end if; end;
  perform public.registrar_pago(pid, 51.50, 'efectivo', null, 'saldo cobrado al recoger');
  p := public.cambiar_estado_pedido(pid, 'entregado');
  if p.estado <> 'entregado' or p.estado_pago <> 'pagado' or p.saldo <> 0 or p.entregado_at is null then raise exception 'FALLO: entrega'; end if;
  begin perform public.cambiar_estado_pedido(pid, 'listo'); raise exception 'FALLO: reabrió entregado';
  exception when raise_exception then if sqlerrm like 'FALLO%' then raise; end if; end;
  raise notice 'OK 10 saldo S/ 51.50 cobrado, pedido entregado y pagado';
end $$;
commit;

-- 11) El resumen (dashboard) refleja los datos reales
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
insert into r values ('res', public.resumen_panel());
commit;
do $$ declare x jsonb := (select v from r where k='res'); begin
  if (x->>'entregados')::int <> 1 or (x->>'ventas_dia')::numeric <> 151.50 or (x->>'cobrado_dia')::numeric <> 151.50 or (x->>'por_cobrar')::numeric <> 0 then
    raise exception 'FALLO: resumen %', x; end if;
  raise notice 'OK 11 resumen: ventas del día S/ %, cobrado S/ %, por cobrar S/ %', x->>'ventas_dia', x->>'cobrado_dia', x->>'por_cobrar';
end $$;

-- 12) Producto sin precio: queda "por confirmar" y Adriana fija el precio (auditable); comprobante del cliente queda REPORTADO
insert into storage.objects(bucket_id, name) values ('comprobantes', 'web/44444444-4444-4444-8444-444444444444/captura.jpg');
begin; set local role anon;
insert into r values ('p2', public.crear_pedido('{"idempotency_key":"44444444-4444-4444-8444-444444444444","nombre":"Otra Clienta","celular":"987654321","metodo_pago":"plin",
  "items":[{"variante_id":"DA-11018/2","cantidad":1}],"comprobante_path":"web/44444444-4444-4444-8444-444444444444/captura.jpg","monto_pagado":"20","referencia":"PL-77"}'::jsonb));
commit;
begin; set local role authenticated; set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
do $$ declare pid bigint := (select id from public.pedidos where codigo = (select v->>'codigo' from r where k='p2')); p public.pedidos; begin
  select * into p from public.pedidos where id = pid;
  if not p.precio_por_confirmar or p.total_pagado <> 0 or p.estado_pago <> 'sin_pagar' then raise exception 'FALLO: comprobante contó como pago'; end if;
  perform public.fijar_precio_item((select id from public.pedido_items where pedido_id = pid), 45.00, 'precio confirmado');
  perform public.confirmar_pago((select id from public.pagos where pedido_id = pid), 20.00);
  select * into p from public.pedidos where id = pid;
  if p.precio_por_confirmar or p.total <> 45 or p.total_pagado <> 20 or p.saldo <> 25 then raise exception 'FALLO: precio fijado %', row_to_json(p); end if;
  if (select count(*) from public.auditoria where pedido_id = pid) < 3 then raise exception 'FALLO: auditoría'; end if;
  raise notice 'OK 12 comprobante adjunto no marca pagado hasta que Adriana lo confirma; precio fijado con auditoría';
end $$;
commit;

-- 13) Consulta pública de estado: requiere código + celular y no expone datos personales
begin; set local role anon;
do $$ declare x jsonb; begin
  x := public.consultar_pedido((select v->>'codigo' from r where k='p1'), '912345678');
  if x->>'estado' <> 'entregado' or x ? 'cliente_nombre' or x ? 'cliente_dni' then raise exception 'FALLO: consulta %', x; end if;
  if public.consultar_pedido((select v->>'codigo' from r where k='p1'), '999999999') is not null then raise exception 'FALLO: consulta sin celular correcto'; end if;
  raise notice 'OK 13 consulta segura de estado';
end $$;
commit;

-- 14) Límite de pedidos por celular
begin; set local role anon;
do $$ declare i int; begin
  for i in 1..5 loop
    perform public.crear_pedido(jsonb_build_object('idempotency_key', gen_random_uuid(), 'nombre','Spam Spam','celular','955555555','metodo_pago','yape',
      'items', jsonb_build_array(jsonb_build_object('variante_id','DA-10680','cantidad', i))));
  end loop;
  begin perform public.crear_pedido(jsonb_build_object('idempotency_key', gen_random_uuid(), 'nombre','Spam Spam','celular','955555555','metodo_pago','yape',
      'items', jsonb_build_array(jsonb_build_object('variante_id','DA-10680','cantidad', 9))));
    raise exception 'FALLO: sin límite'; exception when sqlstate 'P0429' then null; end;
  raise notice 'OK 14 límite de solicitudes abusivas';
end $$;
commit;

-- 15) Los datos persisten (otra sesión de base de datos los vuelve a leer en el script de pruebas)
