-- ALTERNATIVA por SQL para dar acceso a una empleada (lo normal es hacerlo desde el panel:
-- Empleadas → «Dar acceso al panel»). Úsalo solo si el panel no está disponible.
-- Antes: crea el usuario en Supabase → Authentication → Users → Add user → Create new user
--        (correo y contraseña temporal de 10+ caracteres, marca "Auto Confirm User").
-- Luego: reemplaza el NOMBRE (exactamente como está en Empleadas) y el CORREO, y ejecuta.
with u as (select id from auth.users where lower(email) = lower('CORREO-DE-LA-EMPLEADA@ejemplo.com')),
     e as (select id, nombre from public.empleadas where nombre = 'NOMBRE DE LA EMPLEADA')
insert into public.perfiles (id, nombre, rol)
select u.id, e.nombre, 'empleada' from u, e
on conflict (id) do update set rol = 'empleada', activo = true
  where public.perfiles.rol = 'empleada';   -- nunca convierte a una administradora en empleada

update public.empleadas set user_id = (select id from auth.users where lower(email) = lower('CORREO-DE-LA-EMPLEADA@ejemplo.com'))
 where nombre = 'NOMBRE DE LA EMPLEADA';

-- Debe mostrar a la empleada con su correo:
select e.nombre, u.email, p.rol, p.activo from public.empleadas e join auth.users u on u.id = e.user_id join public.perfiles p on p.id = u.id;
