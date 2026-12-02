import { createClient } from 'npm:@supabase/supabase-js@2';
import { timingSafeEqual } from 'jsr:@std/crypto/timing-safe-equal';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha256 = /^[a-f0-9]{64}$/;
const plantillaHex = /^[a-f0-9]{256,4096}$/;
const tamanoPagina = 4;
const encoder = new TextEncoder();
const estadosRpc = new Map([
  ['PT400', 400], ['PT403', 403], ['PT404', 404], ['PT409', 409],
]);

function responder(body: object, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function error(mensaje: string, status: number) {
  return responder({ ok: false, error: mensaje }, status);
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return error('Método no permitido', 405);
  const identificador = request.headers.get('x-device-id') ?? '';
  const claveLector = request.headers.get('x-device-key') ?? '';
  if (!identificador || identificador.length > 100 || !sha256.test(claveLector)) {
    return error('Credenciales de lector inválidas', 401);
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return error('Solicitud inválida', 400);
  const listarPlantillas = body.accion === 'plantillas';
  const consultarServicio = body.accion === 'consultar_servicio';
  const registrarConsumo = body.accion === 'registrar_consumo';
  if ((consultarServicio || registrarConsumo) &&
      (!Number.isInteger(body.id_servicio) || body.id_servicio < 1 || body.id_servicio > 2147483647)) {
    return error('ID de servicio inválido', 400);
  }
  if (listarPlantillas && (!Number.isInteger(body.desde) || body.desde < 0 || body.desde > 2147483647)) {
    return error('Cursor inválido', 400);
  }
  if (!listarPlantillas && !consultarServicio && (typeof body.id_solicitud !== 'string' || !uuid.test(body.id_solicitud) ||
      (!registrarConsumo && body.tipo !== 'entrada' && body.tipo !== 'salida') ||
      !Number.isInteger(body.id_plantilla) || body.id_plantilla < 0 || body.id_plantilla > 65535 ||
      typeof body.hash_plantilla !== 'string' || !sha256.test(body.hash_plantilla))) {
    return error(registrarConsumo ? 'Consumo inválido' : 'Marcación inválida', 400);
  }
  const fechaManual = body.fecha_hora_manual;
  if (!listarPlantillas && !consultarServicio && !registrarConsumo && fechaManual !== undefined) {
    if (typeof fechaManual !== 'string' || !/^2026-\d{2}-\d{2}T\d{2}:\d{2}:00$/.test(fechaManual)) {
      return error('Fecha manual inválida. Usa una fecha y hora de 2026', 400);
    }
    const fecha = new Date(`${fechaManual}Z`);
    if (!Number.isFinite(fecha.getTime()) || fecha.toISOString().slice(0, 19) !== fechaManual) {
      return error('Fecha manual inválida. Revisa el día, el mes y la hora', 400);
    }
  }

  try {
    const url = Deno.env.get('SUPABASE_URL');
    const claves = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}');
    const claveServidor = claves.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !claveServidor) return error('Configuración incompleta', 500);
    const db = createClient(url, claveServidor, { auth: { persistSession: false, autoRefreshToken: false } });

    const { data: lector, error: falloLector } = await db.from('dispositivo')
      .select('id,clave_hash,estado').eq('identificador', identificador).maybeSingle();
    if (falloLector) return error('No se pudo validar el lector', 500);
    if (!lector?.estado || !sha256.test(lector.clave_hash ?? '')) {
      return error('Credenciales de lector inválidas', 401);
    }

    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(claveLector)));
    const hashClave = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
    if (!timingSafeEqual(encoder.encode(hashClave), encoder.encode(lector.clave_hash))) {
      return error('Credenciales de lector inválidas', 401);
    }

    if (listarPlantillas) {
      const { data: filas, error: falloPlantillas } = await db.from('credencial_huella')
        .select('id,id_plantilla,plantilla,empleado!inner(estado)')
        .eq('id_dispositivo', lector.id)
        .eq('estado', true)
        .eq('empleado.estado', true)
        .gt('id', body.desde)
        .order('id')
        .limit(tamanoPagina + 1);
      if (falloPlantillas || !filas) return error('No se pudieron consultar las huellas del lector', 500);

      const plantillas = [];
      for (const fila of filas.slice(0, tamanoPagina)) {
        const hex = typeof fila.plantilla === 'string' && fila.plantilla.startsWith('\\x')
          ? fila.plantilla.slice(2).toLowerCase() : '';
        if (!plantillaHex.test(hex) || hex.length % 2 !== 0 ||
            !Number.isInteger(fila.id_plantilla) || fila.id_plantilla < 0 || fila.id_plantilla > 65535) {
          return error('El lector tiene una plantilla inválida en Supabase', 409);
        }
        plantillas.push({ id_plantilla: fila.id_plantilla, hex });
      }
      return responder({
        ok: true,
        plantillas,
        siguiente: filas.length > tamanoPagina ? filas[tamanoPagina - 1].id : null,
      });
    }

    if (consultarServicio) {
      const { data: servicio, error: fallo } = await db.from('servicio')
        .select('id,nombre,precio').eq('id', body.id_servicio).eq('estado', true).maybeSingle();
      if (fallo) return error('No se pudo consultar el servicio', 500);
      if (!servicio) return error('Servicio inexistente o inactivo', 404);
      return responder({ ok: true, servicio });
    }

    if (registrarConsumo) {
      const { data: consumo, error: fallo } = await db.rpc('registrar_consumo_servicio_huella', {
        p_dispositivo: lector.id,
        p_solicitud: body.id_solicitud,
        p_id_servicio: body.id_servicio,
        p_posicion: body.id_plantilla,
        p_hash: body.hash_plantilla,
        p_zona: Deno.env.get('ASISTENCIA_ZONA_HORARIA') || 'America/Mexico_City',
      });
      if (fallo) {
        const estado = estadosRpc.get(fallo.code);
        if (estado) return error(fallo.message, estado);
        if (fallo.code === 'PGRST202') return error('Aplica registro-consumo-servicio.sql en Supabase', 500);
        return error('No se pudo guardar el consumo', 500);
      }
      if (!consumo) return error('Supabase no devolvió el folio de consumo', 500);
      return responder({ ok: true, solicitud: consumo });
    }

    const funcion = fechaManual === undefined ? 'registrar_asistencia_huella' : 'registrar_asistencia_huella_con_fecha';
    const { data: marca, error: falloMarca } = await db.rpc(funcion, {
      p_dispositivo: lector.id,
      p_solicitud: body.id_solicitud,
      p_tipo: body.tipo,
      p_posicion: body.id_plantilla,
      p_hash: body.hash_plantilla,
      p_zona: Deno.env.get('ASISTENCIA_ZONA_HORARIA') || 'America/Mexico_City',
      ...(fechaManual === undefined ? {} : { p_fecha_hora_manual: fechaManual }),
    });
    if (falloMarca) {
      const estado = estadosRpc.get(falloMarca.code);
      if (estado) return error(falloMarca.message, estado);
      console.error('Fallo de la función SQL de asistencia', {
        solicitud: body.id_solicitud,
        codigo: falloMarca.code,
      });
      if (falloMarca.code === 'PGRST202') return error('Aplica registro-asistencia.sql en Supabase', 500);
      if (falloMarca.code === 'P0002') return error('Falta un dato requerido por la marcación, revisa el horario y el catálogo de incidencias', 500);
      if (falloMarca.code === '42501') return error('Faltan permisos de base de datos para registrar la asistencia', 500);
      return error('No se pudo guardar la asistencia', 500);
    }
    if (!marca) return error('Supabase no devolvió el folio de asistencia', 500);
    return responder({ ok: true, solicitud: marca });
  } catch {
    return error('Error interno del servidor', 500);
  }
});
