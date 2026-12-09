-- Da el rol de administradora de ventas al usuario de Adriana.
-- Antes: crea el usuario en Supabase → Authentication → Users → Add user → Create new user
--        (correo y contraseña, marca "Auto Confirm User").
-- Luego: reemplaza el correo de abajo por el de Adriana y ejecuta este archivo en SQL Editor.
insert into public.perfiles (id, nombre, rol)
select id, 'Adriana', 'admin' from auth.users where email = lower('CORREO-DE-ADRIANA@ejemplo.com')
on conflict (id) do update set rol = 'admin', activo = true;

-- Debe mostrar una fila con Adriana y rol admin:
select p.nombre, p.rol, u.email from public.perfiles p join auth.users u on u.id = p.id;
