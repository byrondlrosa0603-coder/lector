import { createClient } from 'npm:@supabase/supabase-js@2';
import { timingSafeEqual } from 'jsr:@std/crypto/timing-safe-equal';

const encoder = new TextEncoder();

function responder(body: object, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return responder({ ok: false, error: 'Método no permitido' }, 405);

  const secreto = Deno.env.get('ASISTENCIA_CRON_SECRET') ?? '';
  if (secreto.length < 32) return responder({ ok: false, error: 'Configura ASISTENCIA_CRON_SECRET' }, 500);
  const recibido = encoder.encode(request.headers.get('x-cron-secret') ?? '');
  const esperado = encoder.encode(secreto);
  if (recibido.length !== esperado.length || !timingSafeEqual(recibido, esperado)) {
    return responder({ ok: false, error: 'Invocación no autorizada' }, 401);
  }

  try {
    const url = Deno.env.get('SUPABASE_URL');
    const claves = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}');
    const clave = claves.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !clave) return responder({ ok: false, error: 'Configuración incompleta' }, 500);
    const db = createClient(url, clave, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await db.rpc('detectar_faltas_asistencia', {
      p_zona: Deno.env.get('ASISTENCIA_ZONA_HORARIA') || 'America/Mexico_City',
    });
    if (error) {
      console.error('Falló la revisión de asistencia', { codigo: error.code });
      if (error.code === 'PGRST202') return responder({ ok: false, error: 'Aplica detectar-faltas.sql' }, 500);
      return responder({ ok: false, error: 'No se pudieron revisar los turnos' }, 500);
    }
    if (!data) return responder({ ok: false, error: 'Supabase no devolvió el resumen de revisión' }, 500);
    return responder({ ok: true, revision: data });
  } catch {
    return responder({ ok: false, error: 'Error interno de la revisión de asistencia' }, 500);
  }
});
