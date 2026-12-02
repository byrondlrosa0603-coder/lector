import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-session-token',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

type Valor = string | number | boolean | null;
type Validador = (valor: unknown) => Valor | undefined;

function es_objeto(valor: unknown): valor is Record<string, unknown> {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

function es_id(valor: unknown): valor is number {
  return typeof valor === 'number' && Number.isInteger(valor) && valor > 0 && valor <= 2147483647;
}

function texto(valor: unknown, maximo: number) {
  if (typeof valor !== 'string') return undefined;
  const limpio = valor.trim();
  if (limpio && [...limpio].length <= maximo && !limpio.includes('\0')) return limpio;
}

function hora(valor: unknown) {
  if (typeof valor !== 'string') return undefined;
  const limpia = valor.trim();
  if (/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/.test(limpia) ||
      /^24:00(?::00(?:\.0{1,6})?)?$/.test(limpia)) return limpia;
}

function fecha_iso(valor: unknown) {
  if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valor) || valor.startsWith('0000')) return undefined;
  const dia = new Date(valor);
  if (Number.isFinite(dia.getTime()) && dia.toISOString().slice(0, 10) === valor) return valor;
}

async function consumos_del_calendario(db: SupabaseClient, id_empleado: number, desde: string, hasta: string) {
  type Consumo = { id: number; nombre_servicio: string; hora: string | null; precio_aplicado: number | null };
  const por_fecha = new Map<string, Consumo[]>();
  const por_pagina = 100;
  let ultimo_id = 0;
  while (true) {
    const { data, error } = await db.from('servicio_empleado')
      .select('id,fecha,hora,precio_aplicado,servicio!inner(nombre)')
      .eq('id_empleado', id_empleado).gte('fecha', desde).lte('fecha', hasta)
      .gt('id', ultimo_id).order('id').limit(por_pagina);
    if (error || !data) return null;
    for (const fila of data) {
      const servicio = Array.isArray(fila.servicio) ? fila.servicio[0] : fila.servicio;
      if (typeof servicio?.nombre !== 'string') return null;
      const { id, fecha, hora, precio_aplicado } = fila;
      const consumo = { id, nombre_servicio: servicio.nombre, hora, precio_aplicado };
      const lista = por_fecha.get(fecha);
      if (lista) lista.push(consumo);
      else por_fecha.set(fecha, [consumo]);
    }
    if (data.length < por_pagina) return por_fecha;
    ultimo_id = data[data.length - 1].id;
  }
}

const bucketFotos = 'justificaciones-fotos';
const maxFotoBytes = 3 * 1024 * 1024;
const firmaJpeg = [0xff, 0xd8, 0xff];
const firmaPng = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

async function borrarFotosResueltas(db: SupabaseClient, folio?: number) {
  try {
    const consulta = db.from('fotos_justificaciones_por_borrar').select('id_justificacion,foto_ruta');
    const { data: fotos, error: falloConsulta } = await (folio === undefined
      ? consulta.order('id_justificacion').limit(25) : consulta.eq('id_justificacion', folio));
    if (falloConsulta) throw falloConsulta;
    if (!fotos?.length) return;

    const { error: falloStorage } = await db.storage.from(bucketFotos).remove(fotos.map(foto => foto.foto_ruta));
    if (falloStorage) throw falloStorage;

    const { error: falloCola } = await db.from('fotos_justificaciones_por_borrar')
      .delete().in('id_justificacion', fotos.map(foto => foto.id_justificacion));
    if (falloCola) throw falloCola;
  } catch {
    // La cola conserva la ruta hasta que Storage confirme el borrado.
    console.warn('Quedaron fotos de justificaciones pendientes de borrar.');
  }
}

function leerFoto(foto: unknown) {
  if (typeof foto !== 'string' || !foto || foto.length > Math.ceil(maxFotoBytes / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(foto)) return null;
  try {
    const contenido = atob(foto);
    if (contenido.length > maxFotoBytes) return null;
    const bytes = new Uint8Array(contenido.length);
    for (let i = 0; i < contenido.length; i++) bytes[i] = contenido.charCodeAt(i);
    if (firmaJpeg.every((byte, i) => byte === bytes[i])) return { bytes, extension: 'jpg', mime: 'image/jpeg' };
    if (firmaPng.every((byte, i) => byte === bytes[i])) return { bytes, extension: 'png', mime: 'image/png' };
  } catch {
    return null;
  }
  return null;
}

const nombre: Validador = (valor) => texto(valor, 100);
const id: Validador = (valor) => es_id(valor) ? valor : undefined;
const hora_opcional: Validador = (valor) => valor === null ? null : hora(valor);

const catalogos = {
  empleados: {
    tabla: 'empleado',
    campos: 'id,nombre,apellido,correo,rol,estado,id_horario,id_area,fecha_alta',
    requeridos: ['nombre', 'apellido', 'id_area', 'id_horario'],
    editar: {
      nombre,
      apellido: nombre,
      correo: (valor) => {
        if (valor === null) return null;
        const correo = texto(valor, 150)?.toLowerCase();
        if (correo && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) return correo;
      },
      rol: (valor) => valor === 'empleado' || valor === 'administrativo' ? valor : undefined,
      estado: (valor) => typeof valor === 'boolean' ? valor : undefined,
      id_horario: id,
      id_area: id,
      fecha_alta: (valor) => valor === null ? null : fecha_iso(valor),
    },
  },
  areas: {
    tabla: 'areas',
    campos: 'id,nombre',
    requeridos: ['nombre'],
    editar: { nombre },
  },
  horarios: {
    tabla: 'horario',
    campos: 'id,nombre,hora1_e,hora1_s,hora2_e,hora2_s',
    requeridos: ['nombre', 'hora1_e', 'hora1_s'],
    editar: { nombre, hora1_e: hora, hora1_s: hora, hora2_e: hora_opcional, hora2_s: hora_opcional },
  },
  servicios: {
    tabla: 'servicio',
    campos: 'id,nombre,descripcion,precio,hora,estado',
    requeridos: ['nombre'],
    editar: {
      nombre: (valor) => texto(valor, 150),
      descripcion: (valor) => valor === null ? null : texto(valor, 500),
      precio: (valor) => typeof valor === 'number' && /^\d{1,8}(?:\.\d{1,2})?$/.test(String(valor)) ? valor : undefined,
      hora: hora_opcional,
      estado: (valor) => typeof valor === 'boolean' ? valor : undefined,
    },
  },
} as const satisfies Record<string, {
  tabla: string;
  campos: string;
  requeridos: readonly string[];
  editar: Record<string, Validador>;
}>;

function responder(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function error(mensaje: string, status: number) {
  return responder({ ok: false, error: mensaje }, status);
}

// La sesión usa el mismo formato y hash que login-empleado y sesion-empleado.
async function hash_token(token: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// Compatible con el formato de contraseña que valida login-empleado.
async function hash_password(password: string) {
  const sal = crypto.getRandomValues(new Uint8Array(16));
  const clave = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: sal, iterations: 600_000 }, clave, 256,
  );
  const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
  return `pbkdf2$600000$${base64(sal)}$${base64(new Uint8Array(bits))}`;
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'POST') return error('Método no permitido', 405);

  const token = request.headers.get('x-session-token') ?? '';
  if (!/^[a-f0-9]{64}$/.test(token)) return error('Sesión inválida', 401);

  try {
    const url = Deno.env.get('SUPABASE_URL');
    const claves = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}');
    const clave = claves.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !clave) return error('Configuración incompleta', 500);
    const db = createClient(url, clave, { auth: { persistSession: false, autoRefreshToken: false } });

    const { data: sesion, error: error_sesion } = await db.from('sesion_empleado')
      .select('id_empleado,fecha_expiracion').eq('token_hash', await hash_token(token)).maybeSingle();
    if (error_sesion) return error('No se pudo validar la sesión', 500);
    if (!sesion || !(Date.parse(sesion.fecha_expiracion) > Date.now())) return error('Sesión inválida o vencida', 401);

    const { data: empleado, error: error_empleado } = await db.from('empleado')
      .select('rol,estado').eq('id', sesion.id_empleado).maybeSingle();
    if (error_empleado) return error('No se pudo validar el empleado', 500);
    if (!empleado?.estado) return error('Sesión inválida', 401);

    const body: unknown = await request.json().catch(() => null);
    if (!es_objeto(body)) return error('Se requiere un objeto JSON', 400);
    const { accion, catalogo } = body;

    if (accion === 'detalle_justificacion') {
      if (!es_id(body.id)) return error('Solicitud inválida.', 400);
      const { data, error: fallo } = await db.rpc('detalle_justificacion_falta', {
        p_actor: sesion.id_empleado, p_id: body.id,
        p_zona: Deno.env.get('ASISTENCIA_ZONA_HORARIA') || 'America/Mexico_City',
      });
      if (fallo?.code === 'PGRST202') return error('Aplica detalle-justificacion.sql en Supabase.', 500);
      if (fallo) return error('No se pudo consultar el detalle de la justificación.', 500);
      if (!data) return error('Solicitud no disponible para esta cuenta.', 404);
      // Solo se firma la ruta que pertenece a una solicitud a la que el actor tiene acceso.
      const { data: adjunto, error: falloAdjunto } = await db.from('justificacion')
        .select('foto_ruta').eq('id', body.id).eq('id_empleado', data.persona.id).maybeSingle();
      if (falloAdjunto) return responder({ ok: true, detalle: { ...data, foto_error: true } });
      if (!adjunto?.foto_ruta) return responder({ ok: true, detalle: data });
      const { data: enlace, error: falloEnlace } = await db.storage.from(bucketFotos).createSignedUrl(adjunto.foto_ruta, 300);
      return responder({ ok: true, detalle: { ...data, foto_url: enlace?.signedUrl, foto_error: !!falloEnlace } });
    }

    if (accion === 'listar_justificaciones') {
      const revision = body.vista === 'revision';
      if (!revision && body.vista !== 'propias') return error('Vista inválida', 400);
      if (revision && empleado.rol !== 'administrativo') return error('Se requiere el rol administrativo', 403);
      if (body.fecha !== undefined && !fecha_iso(body.fecha)) return error('Fecha inválida', 400);
      if (body.antes_de !== undefined && !es_id(body.antes_de)) return error('Cursor inválido', 400);
      let consulta = db.from('justificacion')
        .select('id,id_empleado,fecha_falta,descripcion,estado,persona:empleado!id_empleado(nombre,apellido)')
        .not('fecha_falta', 'is', null).order('id', { ascending: false }).limit(26);
      consulta = revision ? consulta.eq('estado', 'pendiente').neq('id_empleado', sesion.id_empleado)
        : consulta.eq('id_empleado', sesion.id_empleado);
      if (typeof body.fecha === 'string') consulta = consulta.eq('fecha_falta', body.fecha);
      if (es_id(body.antes_de)) consulta = consulta.lt('id', body.antes_de);
      const { data, error: fallo } = await consulta;
      if (fallo || !data) return error('No se pudieron consultar las justificaciones. Verifica que se aplicó justificaciones-falta.sql.', 500);
      if (revision && body.antes_de === undefined) await borrarFotosResueltas(db);
      return responder({ ok: true, registros: data.slice(0, 25), siguiente: data.length > 25 ? data[24].id : null });
    }

    if (accion === 'solicitar_justificacion' || accion === 'solicitar_justificacion_con_foto' || accion === 'resolver_justificacion') {
      const actor = sesion.id_empleado;
      let operacion;
      let rutaFoto: string | undefined;
      if (accion !== 'resolver_justificacion') {
        const fecha = fecha_iso(body.fecha);
        const motivo = texto(body.motivo, 500);
        if (!fecha || !motivo) return error('Indica la fecha y un motivo de hasta 500 caracteres.', 400);
        const datos = { p_actor: actor, p_fecha: fecha, p_motivo: motivo,
          p_zona: Deno.env.get('ASISTENCIA_ZONA_HORARIA') || 'America/Mexico_City' };
        if (accion === 'solicitar_justificacion_con_foto') {
          const foto = leerFoto(body.foto);
          if (!foto) return error('Adjunta una foto JPG o PNG de hasta 3 MB.', 400);
          rutaFoto = `${actor}/${crypto.randomUUID()}.${foto.extension}`;
          const { error: falloFoto } = await db.storage.from(bucketFotos).upload(rutaFoto, foto.bytes.buffer,
            { contentType: foto.mime, cacheControl: '0', upsert: false });
          if (falloFoto) return error('No se pudo guardar la foto. Vuelve a intentarlo.', 502);
          operacion = db.rpc('solicitar_justificacion_falta_con_foto', { ...datos, p_foto_ruta: rutaFoto });
        } else {
          operacion = db.rpc('solicitar_justificacion_falta', datos);
        }
      } else {
        if (empleado.rol !== 'administrativo') return error('Se requiere el rol administrativo', 403);
        if (!es_id(body.id) || (body.estado !== 'aprobada' && body.estado !== 'rechazada')) return error('Resolución inválida', 400);
        operacion = db.rpc('resolver_justificacion_falta', { p_actor: actor, p_id: body.id, p_estado: body.estado });
      }
      const { data: id, error: fallo } = await operacion;
      const rechazoConfirmado = fallo && ['PT400', 'PT403', 'PT404', 'PT409'].includes(fallo.code);
      if (rutaFoto && (rechazoConfirmado || fallo?.code === 'PGRST202')) {
        await db.storage.from(bucketFotos).remove([rutaFoto]);
      }
      if (rechazoConfirmado) return error(fallo.message, Number(fallo.code.slice(2)));
      if (fallo?.code === 'PGRST202') return error(rutaFoto
        ? 'Aplica foto-justificacion.sql en Supabase.' : 'Aplica justificaciones-falta.sql en Supabase.', 500);
      if (fallo || !id) return error('No se pudo confirmar la operación. Actualiza tus solicitudes.', 500);
      if (accion === 'resolver_justificacion') await borrarFotosResueltas(db, id);
      return responder({ ok: true, id });
    }

    if (accion === 'calendario_empleado') {
      if (empleado.rol !== 'empleado' && empleado.rol !== 'administrativo') return error('Rol no autorizado', 403);
      const { mes } = body;
      const fecha = typeof mes === 'string' && /^\d{4}-\d{2}$/.test(mes) ? fecha_iso(`${mes}-01`) : undefined;
      if (mes !== undefined && fecha === undefined) return error('Mes inválido', 400);
      const zona_horaria = Deno.env.get('ASISTENCIA_ZONA_HORARIA') || 'America/Mexico_City';
      const { data, error: fallo } = await db.rpc('calendario_asistencia_empleado', {
        p_id_empleado: sesion.id_empleado, p_mes: fecha ?? null, p_zona: zona_horaria,
      });
      if (fallo?.code === 'PGRST202') return error('Aplica calendario-asistencia-empleado.sql en Supabase', 500);
      if (fallo) return error('No se pudo consultar el calendario de asistencia', 500);
      if (!data) return error('Sesión inválida', 401);
      const desde = data.dias[0].fecha;
      const hasta = data.dias[data.dias.length - 1].fecha;
      const [{ data: solicitudes, error: error_solicitudes }, consumos] = await Promise.all([
        db.from('justificacion').select('fecha_falta,estado').eq('id_empleado', sesion.id_empleado)
          .gte('fecha_falta', desde).lte('fecha_falta', hasta),
        consumos_del_calendario(db, sesion.id_empleado, desde, hasta).catch(() => null),
      ]);
      if (error_solicitudes) return error('No se pudieron consultar las justificaciones. Verifica que se aplicó justificaciones-falta.sql.', 500);
      const estados = new Map(solicitudes?.map(s => [s.fecha_falta, s.estado]));
      const dias = data.dias.map((dia: { fecha: string }) => ({
        ...dia, justificacion: estados.get(dia.fecha) ?? null, consumos: consumos?.get(dia.fecha) ?? [],
      }));
      return responder({ ok: true, ...data, dias, zona_horaria,
        ...(consumos === null ? { error_consumos: 'No se pudieron cargar los servicios consumidos.' } : {}),
      });
    }

    if (empleado.rol !== 'administrativo') return error('Se requiere el rol administrativo', 403);

    if (accion === 'listar_servicios_consumidos') {
      const { id_empleado, id_servicio, fecha_desde, fecha_hasta, antes_de } = body;
      if (id_empleado !== undefined && !es_id(id_empleado)) return error('Número de empleado inválido', 400);
      if (id_servicio !== undefined && !es_id(id_servicio)) return error('Servicio inválido', 400);
      const desde = fecha_iso(fecha_desde);
      const hasta = fecha_iso(fecha_hasta);
      if (fecha_desde !== undefined && !desde) return error('Fecha inicial inválida', 400);
      if (fecha_hasta !== undefined && !hasta) return error('Fecha final inválida', 400);
      if (desde && hasta && desde > hasta) return error('La fecha inicial debe ser anterior o igual a la final', 400);
      const cursor = es_objeto(antes_de) ? antes_de : null;
      if (antes_de !== undefined && (!cursor || !fecha_iso(cursor.fecha) || !es_id(cursor.id))) {
        return error('Cursor inválido', 400);
      }

      const { data, error: fallo } = await db.rpc('listar_servicios_consumidos_admin', {
        p_id_empleado: id_empleado ?? null,
        p_id_servicio: id_servicio ?? null,
        p_fecha_desde: desde ?? null,
        p_fecha_hasta: hasta ?? null,
        p_antes_de_fecha: cursor?.fecha ?? null,
        p_antes_de_id: cursor?.id ?? null,
      });
      if (fallo?.code === 'PGRST202') return error('Aplica consulta-servicios-consumidos.sql en Supabase', 500);
      if (fallo || !Array.isArray(data)) return error('No se pudieron consultar los servicios consumidos', 500);
      const por_pagina = 25;
      const registros = data.slice(0, por_pagina);
      const ultimo = registros[registros.length - 1];
      const siguiente = data.length > por_pagina ? { id: ultimo.id, fecha: ultimo.fecha } : null;
      return responder({ ok: true, registros, siguiente });
    }

    if (accion === 'listar_asistencias') {
      const { nombre, id_empleado, fecha, antes_de } = body;
      if (nombre !== undefined && (typeof nombre !== 'string' || nombre.length > 120)) {
        return error('El nombre debe tener hasta 120 caracteres', 400);
      }
      if (id_empleado !== undefined && !es_id(id_empleado)) return error('Número de empleado inválido', 400);
      if (fecha !== undefined && fecha_iso(fecha) === undefined) return error('Fecha inválida', 400);
      if (antes_de !== undefined &&
          (!es_objeto(antes_de) || !es_id(antes_de.id) || typeof antes_de.fecha_hora !== 'string' ||
            antes_de.fecha_hora.length > 40 || !Number.isFinite(Date.parse(antes_de.fecha_hora)))) {
        return error('Cursor inválido', 400);
      }

      const zona_horaria = Deno.env.get('ASISTENCIA_ZONA_HORARIA') || 'America/Mexico_City';
      try {
        new Intl.DateTimeFormat('es-MX', { timeZone: zona_horaria });
      } catch {
        return error('La zona horaria de asistencia no es válida', 500);
      }
      const cursor = es_objeto(antes_de) ? antes_de : null;
      const { data, error: fallo } = await db.rpc('listar_asistencias_admin', {
        p_nombre: typeof nombre === 'string' ? nombre.trim() : null,
        p_id_empleado: id_empleado ?? null,
        p_fecha: fecha ?? null,
        p_zona: zona_horaria,
        p_antes_de_fecha: cursor?.fecha_hora ?? null,
        p_antes_de_id: cursor?.id ?? null,
      });
      if (fallo?.code === 'PGRST202') return error('Aplica consulta-asistencias.sql en Supabase', 500);
      if (fallo || !Array.isArray(data)) return error('No se pudieron consultar las asistencias', 500);
      const por_pagina = 25;
      const registros = data.slice(0, por_pagina);
      const ultimo = registros[registros.length - 1];
      const siguiente = data.length > por_pagina ? { id: ultimo.id, fecha_hora: ultimo.fecha_hora } : null;

      const folios_validos = registros.filter(registro => registro.estado === 'valida').map(registro => registro.id);
      const incidencias = new Set<string>();
      if (folios_validos.length) {
        const { data: filas, error: fallo_incidencias } = await db.from('incidencia')
          .select('id_registro_asistencia,tipo_incidencia!inner(nombre)')
          .in('id_registro_asistencia', folios_validos)
          .in('tipo_incidencia.nombre', ['Retardo', 'Salida anticipada']);
        if (fallo_incidencias || !filas) return error('No se pudieron consultar los resultados de asistencia', 500);
        for (const fila of filas) {
          const tipo = Array.isArray(fila.tipo_incidencia) ? fila.tipo_incidencia[0] : fila.tipo_incidencia;
          if (tipo?.nombre) incidencias.add(`${fila.id_registro_asistencia}:${tipo.nombre}`);
        }
      }
      const con_resultado = registros.map(registro => {
        let resultado = registro.estado;
        if (resultado === 'valida') {
          if (registro.tipo === 'entrada' && incidencias.has(`${registro.id}:Retardo`)) resultado = 'retardo';
          if (registro.tipo === 'salida' && incidencias.has(`${registro.id}:Salida anticipada`)) resultado = 'salida_anticipada';
        }
        return { ...registro, resultado };
      });
      return responder({ ok: true, registros: con_resultado, siguiente, zona_horaria });
    }

    if (catalogo !== 'empleados' && catalogo !== 'areas' && catalogo !== 'horarios' && catalogo !== 'servicios') {
      return error('Catálogo inválido', 400);
    }
    const { tabla, campos, editar, requeridos } = catalogos[catalogo];

    if (accion === 'listar') {
      const { despues_de } = body;
      const por_pagina = 100;
      let consulta = db.from(tabla).select(campos).order('id').limit(por_pagina + 1);
      if (despues_de !== undefined) {
        if (!es_id(despues_de)) return error('Cursor inválido', 400);
        consulta = consulta.gt('id', despues_de);
      }
      const { data, error: error_lista } = await consulta;
      if (error_lista) return error('No se pudo consultar el catálogo', 500);
      const registros = data.slice(0, por_pagina);
      const siguiente_id = data.length > por_pagina ? registros[por_pagina - 1].id : null;
      return responder({ ok: true, registros, siguiente_id });
    }

    const id_registro = body.id;
    const es_cuenta_actual = catalogo === 'empleados' && id_registro === sesion.id_empleado;
    if (accion === 'borrar') {
      if (!es_id(id_registro)) return error('ID inválido', 400);
      if (es_cuenta_actual) return error('No puedes borrar la cuenta con la que iniciaste sesión', 409);
      const { error: error_borrar } = await db.from(tabla).delete().eq('id', id_registro);
      if (error_borrar?.code === '23503') {
        if (catalogo === 'servicios') {
          return error('Este servicio tiene consumos registrados. Puedes desactivarlo para conservar el historial.', 409);
        }
        return error(catalogo === 'empleados'
          ? 'Un vínculo impidió el borrado. Comprueba que se aplicó borrar-empleado.sql en Supabase.'
          : 'Hay empleados asignados a este registro. Reasígnalos antes de borrarlo.', 409);
      }
      if (error_borrar?.code === '42501') return error('Falta el permiso DELETE para service_role en Supabase', 500);
      if (error_borrar) return error('No se pudo borrar el registro', 500);
      return responder({ ok: true, id: id_registro });
    }

    if (accion !== 'actualizar' && accion !== 'crear') return error('Acción inválida', 400);
    if (accion === 'actualizar' && !es_id(id_registro)) return error('ID inválido', 400);
    if (!es_objeto(body.datos) || Object.keys(body.datos).length === 0) {
      return error('Indica al menos un campo en datos', 400);
    }
    const cambios: Record<string, Valor> = {};
    const validadores: Record<string, Validador> = editar;
    for (const [campo, valor] of Object.entries(body.datos)) {
      if (!Object.hasOwn(validadores, campo)) return error(`Campo no editable: ${campo}`, 400);
      const validado = validadores[campo](valor);
      if (validado === undefined) return error(`Valor inválido para ${campo}`, 400);
      cambios[campo] = validado;
    }

    if (catalogo === 'horarios' && (Object.hasOwn(cambios, 'hora2_e') || Object.hasOwn(cambios, 'hora2_s'))) {
      if (!Object.hasOwn(cambios, 'hora2_e') || !Object.hasOwn(cambios, 'hora2_s') ||
          (cambios.hora2_e === null) !== (cambios.hora2_s === null)) {
        return error('Envía ambas horas del segundo turno o ambas en null', 400);
      }
    }

    if (accion === 'crear') {
      const faltante = requeridos.find(campo => !Object.hasOwn(cambios, campo));
      if (faltante) return error(`El campo ${faltante} es obligatorio`, 400);
      if (catalogo === 'empleados') {
        const password = body.password;
        if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
          return error('La contraseña inicial debe tener entre 8 y 128 caracteres', 400);
        }
        cambios.contrasena_hash = await hash_password(password);
      }
    } else if (es_cuenta_actual && (cambios.estado === false || cambios.rol === 'empleado')) {
      return error('No puedes desactivar ni quitar el rol administrativo a tu propia cuenta', 409);
    }

    const consulta = accion === 'crear' ? db.from(tabla).insert(cambios) : db.from(tabla).update(cambios).eq('id', id_registro);
    const { data, error: error_guardar } = await consulta.select(campos).maybeSingle();
    if (error_guardar?.code === '23505') {
      return error(catalogo === 'empleados' ? 'Ese correo ya está registrado'
        : catalogo === 'areas' ? 'Ese nombre de área ya está registrado' : 'Ya existe un registro con esos datos', 409);
    }
    if (error_guardar?.code === '23503') return error('El área o el horario indicado no existe', 409);
    if (error_guardar?.code === '42501') {
      return error(`Falta el permiso ${accion === 'crear' ? 'INSERT' : 'UPDATE'} para service_role en Supabase`, 500);
    }
    if (error_guardar) return error('No se pudo guardar el registro', 500);
    if (!data) return error('Registro no encontrado', 404);
    return responder({ ok: true, registro: data }, accion === 'crear' ? 201 : 200);
  } catch {
    return error('Error interno del servidor', 500);
  }
});
