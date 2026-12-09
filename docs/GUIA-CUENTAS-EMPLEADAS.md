# Guía: crear las cuentas de las cuatro empleadas

Cada empleada tiene **su propio correo y su propia contraseña**. Nadie comparte usuario. Esto se hace una sola vez por empleada (unos 3 minutos cada una).

> Requisitos: la migración de la Fase 2 ya está aplicada (ver `docs/FASE-2.md`, paso 1) y las cuatro empleadas están registradas en el panel, en **Empleadas** (nombre y celular).

## Antes de empezar

- Pide a cada empleada un **correo personal que ella use** (Gmail u otro). No uses el correo de Adriana: el sistema no permite convertir a una administradora en empleada.
- Ten a mano un lugar seguro para anotar la contraseña temporal **solo hasta entregarla en persona**. No la envíes por WhatsApp ni por correo.

## Paso 1 · Crear el usuario en Supabase (lo hace quien administra Supabase)

1. Entra a <https://supabase.com/dashboard>, abre el proyecto de Importadora Anamile.
2. Menú **Authentication → Users → Add user → Create new user**.
3. Escribe:
   - **Email**: el correo de la empleada.
   - **Password**: una contraseña temporal de **al menos 10 caracteres** (ejemplo de formato: dos palabras y cuatro números).
   - Marca **Auto Confirm User**.
4. Presiona **Create user**.

Repite para las cuatro empleadas.

> Comprueba también (una sola vez) en **Authentication → Sign In / Providers** que **«Allow new users to sign up» esté APAGADO**. Así nadie puede crearse una cuenta por su cuenta.

## Paso 2 · Darle acceso desde el panel de Adriana

1. Adriana entra a <https://www.importadoraanamile.com/admin/> → **Empleadas**.
2. En la fila de la empleada presiona **🔑 Dar acceso al panel**.
3. Escribe el **mismo correo** del paso 1 y presiona **Dar acceso**.
4. En la columna «Usuario del panel» aparece `✓ correo@...`.

Si sale «No existe un usuario con ese correo», revisa que el correo esté escrito igual que en Supabase (mayúsculas no importan).

*(Alternativa sin panel: `supabase/crear-usuario-empleada.sql` en el SQL Editor.)*

## Paso 3 · Primer ingreso de la empleada (en su celular)

1. Entrégale en persona su correo y su contraseña temporal.
2. Ella abre en su celular **<https://www.importadoraanamile.com/equipo/>** e ingresa.
3. En **Mi cuenta → Cambiar mi contraseña** pone una contraseña nueva que solo ella conozca (mínimo 10 caracteres).
4. En **Mi cuenta → Activar avisos del navegador** acepta los avisos.
5. Recomendado: en Chrome, **⋮ → Agregar a la pantalla principal**, para abrirlo como una app con el ícono de Anamile.

## Qué puede y qué no puede hacer una empleada

| Puede | No puede (la base de datos lo rechaza) |
|---|---|
| Ver solo los pedidos y videollamadas que Adriana le asigna (únicamente a través de su panel) | Ver pedidos de otras empleadas, o leer las tablas de pedidos directamente por la API |
| Ver productos, fotos, códigos y cantidades | Cambiar precios |
| Ver el nombre del cliente, el código del pedido y los **últimos 3 dígitos** del DNI y del celular | Ver el DNI o el celular completos del cliente (salvo el WhatsApp del cliente de una videollamada asignada) |
| Ver el saldo pendiente | Registrar, confirmar o anular pagos |
| Confirmar que recibió el encargo, marcar «en preparación» y «listo para recoger» | Confirmar la entrega (solo la **solicita** a Adriana) |
| Avisar que el cliente llegó y pedir la confirmación de entrega | Cancelar o eliminar pedidos |
| Enviar observaciones, responder y confirmar instrucciones, reportar inconvenientes | Ver ventas, cobros, clientes o reportes |
| Atender videollamadas por WhatsApp oficial | Editar o borrar mensajes ya enviados |

Todo lo que hace queda en el **historial** del pedido o de la videollamada, con su nombre, fecha y hora.

## Si una empleada deja de trabajar, pierde el celular u olvida la contraseña

- **Quitar el acceso al instante**: Empleadas → **Quitar acceso** (o desmarca «Activa» con *Editar*). Su sesión se cierra en la siguiente comprobación (máximo 20 segundos). Sus pedidos, mensajes e historial se conservan.
- **Olvidó la contraseña**: en Supabase → Authentication → Users, busca su correo → **⋯ → Delete user**. Créalo de nuevo con el mismo correo y una contraseña temporal (paso 1) y vuelve a presionar **Dar acceso** en Empleadas (paso 2). Sus pedidos, mensajes e historial se conservan (los mensajes mantienen su nombre).
- **Cambiar de persona**: crea el usuario nuevo (paso 1) y en Empleadas usa **Dar acceso** con el correo nuevo: el anterior queda desactivado automáticamente.
