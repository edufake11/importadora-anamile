/* SOLO PRUEBAS LOCALES. Simula la API de Supabase (rest, rpc, auth y storage) sobre un
   PostgreSQL local con las migraciones reales, aplicando los roles y permisos (RLS) reales.
   Las consultas se ejecutan como "anon" o "authenticated" con el usuario de la sesión,
   así que las pruebas pasan por las mismas reglas de seguridad que en producción. */
const { execFileSync } = require('child_process');
const DB = process.env.ANAMILE_TEST_DB || 'anamile_test';
const lit = v => v === null || v === undefined ? 'null' : "'" + String(v).replace(/'/g, "''") + "'";
const ident = s => { if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error('identificador inválido ' + s); return s; };

// El SQL va por la entrada estándar: el catálogo completo supera el límite de 128 KB de un argumento.
function sql(texto, uid) {
  const pre = uid ? `set local role authenticated; set local request.jwt.claim.sub = ${lit(uid)};` : 'set local role anon;';
  try {
    const out = execFileSync('runuser', ['-u', 'postgres', '--', 'psql', '-d', DB, '-qAtX', '-v', 'ON_ERROR_STOP=1'], { input: `begin; ${pre} ${texto}; commit;`, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
    return { ok: true, out: out.trim() };
  } catch (e) {
    const m = String(e.stderr || e.message).match(/ERROR:\s+(.*)/);
    return { ok: false, msg: m ? m[1] : String(e.stderr || e.message) };
  }
}
function sqlAdmin(texto) {
  return execFileSync('runuser', ['-u', 'postgres', '--', 'psql', '-d', DB, '-qAtX', '-v', 'ON_ERROR_STOP=1'], { input: texto, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
}

// Traduce el subconjunto de filtros de PostgREST que usan los paneles.
function filtros(params) {
  const w = [];
  for (const [k, v] of params) {
    if (['select', 'order', 'limit', 'offset', 'columns', 'on_conflict'].includes(k)) continue;
    if (k === 'or') {
      const partes = v.replace(/^\(|\)$/g, '').split(',').map(p => { const [c, op, ...r] = p.split('.'); const val = r.join('.').replace(/\*/g, '%'); if (op !== 'ilike') throw new Error('op ' + op); return `${ident(c)}::text ilike ${lit(val)}`; });
      w.push('(' + partes.join(' or ') + ')'); continue;
    }
    const c = ident(k); let m;
    if ((m = v.match(/^not\.is\.(null|true|false)$/))) { w.push(`${c} is not ${m[1]}`); continue; }
    if ((m = v.match(/^(not\.)?in\.\((.*)\)$/))) w.push(`${m[1] ? 'not ' : ''}${c}::text in (${m[2].split(',').map(x => lit(x.replace(/^"|"$/g, ''))).join(',')})`);
    else if ((m = v.match(/^(eq|gte|lte|gt|lt|neq|is)\.(.*)$/))) {
      const op = { eq: '=', gte: '>=', lte: '<=', gt: '>', lt: '<', neq: '<>', is: 'is' }[m[1]];
      w.push(m[1] === 'is' ? `${c} is ${m[2] === 'null' ? 'null' : m[2]}` : `${c} ${op} ${lit(m[2])}`);
    } else throw new Error('filtro no soportado ' + k + '=' + v);
  }
  return w.length ? ' where ' + w.join(' and ') : '';
}
function columnas(tabla, select) {
  const extra = [];
  if (/pedidos\(count\)/.test(select)) extra.push(`(select jsonb_build_array(jsonb_build_object('count', count(*))) from public.pedidos x where x.cliente_id = t.id) as pedidos`);
  const m = select.match(/pedidos\(([a-z_,]+)\)/);
  if (m && m[1] !== 'count') extra.push(`(select to_jsonb(x) from (select ${m[1].split(',').map(ident).join(',')} from public.pedidos where id = t.pedido_id) x) as pedidos`);
  return 't.*' + (extra.length ? ', ' + extra.join(', ') : '');
}

async function manejar(route, estado) {
  const req = route.request(), url = new URL(req.url()), path = url.pathname, metodo = req.method();
  const json = (status, body, headers) => route.fulfill({ status, contentType: 'application/json', headers: Object.assign({ 'access-control-allow-origin': '*' }, headers || {}), body: body === undefined ? '' : JSON.stringify(body) });
  const cuerpo = () => { try { return JSON.parse(req.postData() || 'null'); } catch (e) { return null; } };
  if (metodo === 'OPTIONS') return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
  estado.log.push(metodo + ' ' + path + url.search);

  // ---- auth ----
  if (path === '/auth/v1/token') {
    const b = cuerpo(); const u = estado.usuarios[b.email];
    if (!u || u.pass !== b.password) return json(400, { error: 'invalid_grant', error_description: 'Invalid login credentials', msg: 'Invalid login credentials', code: 'invalid_credentials' });
    const exp = Math.floor(Date.now() / 1000) + 3600, b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
    const token = b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64({ sub: u.id, role: 'authenticated', aud: 'authenticated', exp, email: b.email }) + '.firma';
    return json(200, { access_token: token, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r-' + u.id, user: { id: u.id, email: b.email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} } });
  }
  const auth = req.headers()['authorization'] || '';
  const uid = (() => { const t = auth.replace(/^Bearer /, '').split('.'); try { return JSON.parse(Buffer.from(t[1], 'base64url').toString()).sub || null; } catch (e) { return null; } })();
  if (path === '/auth/v1/user') {
    const u = Object.entries(estado.usuarios).find(([, x]) => x.id === uid);
    if (!u) return json(401, { msg: 'no session' });
    if (metodo === 'PUT') return json(200, { id: uid, email: u[0], aud: 'authenticated' });
    return json(200, { id: uid, email: u[0], aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} });
  }
  if (path === '/auth/v1/logout') return json(204);

  // ---- storage ----
  let m;
  if ((m = path.match(/^\/storage\/v1\/object\/sign\/comprobantes\/(.+)$/))) return json(200, { signedURL: '/object/sign/comprobantes/' + m[1] + '?token=prueba' });
  if ((m = path.match(/^\/storage\/v1\/object\/comprobantes\/(.+)$/)) && metodo === 'POST') {
    const name = decodeURIComponent(m[1]);
    const r = sql(`insert into storage.objects(bucket_id, name) values ('comprobantes', ${lit(name)})`, uid);
    return r.ok ? json(200, { Key: 'comprobantes/' + name, Id: name }) : json(403, { statusCode: '403', error: 'Unauthorized', message: r.msg });
  }

  // ---- rpc ----
  if ((m = path.match(/^\/rest\/v1\/rpc\/([a-z_]+)$/))) {
    const b = cuerpo() || {};
    const args = Object.entries(b).map(([k, v]) => `${ident(k)} => ${v === null ? 'null' : Array.isArray(v) && v.every(x => typeof x === 'number') ? lit('{' + v.join(',') + '}') : typeof v === 'object' ? lit(JSON.stringify(v)) + '::jsonb' : lit(v)}`).join(', ');
    estado.rpc.push({ fn: m[1], args: b, uid });
    const r = sql(`select coalesce(to_jsonb(r), 'null'::jsonb) from public.${ident(m[1])}(${args}) r`, uid);
    if (!r.ok) return json(400, { code: 'P0001', message: r.msg, details: null, hint: null });
    let out = r.out === '' ? null : JSON.parse(r.out);
    if (out && typeof out === 'object' && !Array.isArray(out) && Object.keys(out).length === 1 && Object.keys(out)[0] === m[1]) out = out[m[1]];
    return json(200, out);
  }

  // ---- tablas ----
  if ((m = path.match(/^\/rest\/v1\/([a-z_]+)$/))) {
    const tabla = ident(m[1]), p = url.searchParams, accept = req.headers()['accept'] || '', prefer = req.headers()['prefer'] || '';
    if (metodo === 'GET' || metodo === 'HEAD') {
      const order = p.get('order') ? ' order by ' + p.get('order').split(',').map(o => { const [c, d] = o.split('.'); return ident(c) + (d === 'desc' ? ' desc' : ' asc') + ' nulls last'; }).join(', ') : '';
      const lim = p.get('limit') ? ' limit ' + Number(p.get('limit')) : '';
      const base = `from public.${tabla} t${filtros(p)}`;
      if (/count=exact/.test(prefer)) {
        const r = sql(`select count(*) ${base}`, uid); if (!r.ok) return json(400, { message: r.msg });
        if (metodo === 'HEAD' || /head/.test(url.search)) return route.fulfill({ status: 200, headers: { 'content-range': '*/' + r.out, 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range' }, body: '' });
      }
      const r = sql(`select coalesce(jsonb_agg(x), '[]') from (select ${columnas(tabla, p.get('select') || '*')} ${base}${order}${lim}) x`, uid);
      if (!r.ok) return json(400, { message: r.msg });
      const filas = JSON.parse(r.out);
      if (/vnd\.pgrst\.object/.test(accept)) return filas.length === 1 ? json(200, filas[0]) : json(406, { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: 'Results contain ' + filas.length + ' rows' });
      return json(200, filas, { 'content-range': '0-' + Math.max(filas.length - 1, 0) + '/*' });
    }
    if (metodo === 'PATCH') {
      const b = cuerpo(); const sets = Object.keys(b).map(k => `${ident(k)} = (jsonb_populate_record(null::public.${tabla}, ${lit(JSON.stringify(b))}::jsonb)).${ident(k)}`).join(', ');
      const r = sql(`update public.${tabla} t set ${sets}${filtros(url.searchParams)}`, uid);
      return r.ok ? json(204) : json(400, { message: r.msg });
    }
    if (metodo === 'POST') {
      const b = cuerpo(); const filas = Array.isArray(b) ? b : [b];
      for (const f of filas) {
        const cols = Object.keys(f).map(ident);
        const r = sql(`insert into public.${tabla} (${cols.join(',')}) select ${cols.join(',')} from jsonb_populate_record(null::public.${tabla}, ${lit(JSON.stringify(f))}::jsonb)`, uid);
        if (!r.ok) return json(400, { message: r.msg });
      }
      return json(201);
    }
  }
  if (path.startsWith('/realtime/')) return route.abort();
  return json(404, { message: 'no simulado: ' + metodo + ' ' + path });
}

module.exports = { manejar, sqlAdmin };
