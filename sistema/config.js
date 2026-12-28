/* Conexión con la base de datos (Supabase).
   Pega aquí los dos datos de tu proyecto: Supabase → Project Settings → API.
   - SUPABASE_URL: "Project URL" (ejemplo https://abcdxyz.supabase.co)
   - SUPABASE_ANON_KEY: la clave "anon public" (o "publishable").
   Ambas son PÚBLICAS por diseño: la seguridad la dan los permisos de la base de datos.
   NUNCA pegues aquí la clave "service_role" ni la contraseña de la base de datos.
   Mientras estén vacías, la web sigue funcionando como hoy (pedidos por WhatsApp). */
window.ANAMILE_CONFIG = {
  SUPABASE_URL: 'https://hknfdcmcksxidfffnuvf.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_O8o9ptPbsfyFGdXqux4beA_qXO7Kz5Q',
  // Videollamadas: ocultas por ahora. Pon true para volver a mostrarlas (botón de la web y paneles).
  VIDEOLLAMADAS_ACTIVAS: false
};
