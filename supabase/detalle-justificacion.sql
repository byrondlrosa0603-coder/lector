-- Requiere calendario-asistencia-empleado.sql y justificaciones-falta.sql.
BEGIN;

CREATE OR REPLACE FUNCTION public.detalle_justificacion_falta(p_actor integer, p_id integer, p_zona text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH ficha AS MATERIALIZED (
    SELECT j.id, j.id_empleado, j.fecha_falta, j.fecha_solicitud, j.descripcion, j.estado,
           j.fecha_resolucion, e.fecha_alta, e.estado AS activo,
           jsonb_build_object('id', e.id, 'nombre', concat_ws(' ', e.nombre, e.apellido),
             'correo', e.correo, 'rol', e.rol, 'activo', e.estado, 'fecha_alta', e.fecha_alta,
             'area', a.nombre, 'id_area', a.id, 'horario', h.nombre, 'id_horario', h.id,
             'entrada1', h.hora1_e, 'salida1', h.hora1_s, 'entrada2', h.hora2_e, 'salida2', h.hora2_s) AS persona
    FROM public.justificacion j JOIN public.empleado e ON e.id = j.id_empleado
    JOIN public.areas a ON a.id = e.id_area JOIN public.horario h ON h.id = e.id_horario
    JOIN public.empleado actor ON actor.id = p_actor AND actor.estado IS TRUE
      AND (actor.rol = 'administrativo' OR actor.id = j.id_empleado)
    WHERE j.id = p_id AND j.fecha_falta IS NOT NULL
  ), periodos AS (
    SELECT p.orden, p.nombre, l.inicio::date AS desde, (l.inicio + p.duracion)::date - 1 AS hasta
    FROM ficha f
    CROSS JOIN (VALUES
      (1, 'Semana', 'week', interval '1 week'),
      (2, 'Mes', 'month', interval '1 month'),
      (3, 'Año', 'year', interval '1 year')
    ) p(orden, nombre, unidad, duracion)
    CROSS JOIN LATERAL (SELECT date_trunc(p.unidad, f.fecha_falta::timestamp) AS inicio) l
  ), faltas AS MATERIALIZED (
    SELECT (dia->>'fecha')::date AS fecha
    FROM ficha f
    CROSS JOIN LATERAL generate_series(
      date_trunc('month', greatest(f.fecha_alta, (SELECT min(desde) FROM periodos))::timestamp),
      date_trunc('month', least((SELECT max(hasta) FROM periodos),
        (statement_timestamp() AT TIME ZONE p_zona)::date)::timestamp),
      interval '1 month') m(inicio)
    CROSS JOIN LATERAL jsonb_array_elements(
      public.calendario_asistencia_empleado(f.id_empleado, m.inicio::date, p_zona)->'dias') dia
    WHERE f.activo AND f.fecha_alta IS NOT NULL AND dia->>'estado' = 'falta'
  ), resumen AS (
    SELECT p.*, CASE WHEN f.activo AND f.fecha_alta IS NOT NULL THEN
      (SELECT count(*) FROM faltas WHERE fecha BETWEEN p.desde AND p.hasta) END AS faltas,
      j.total, j.aprobadas, j.pendientes, j.rechazadas
    FROM periodos p CROSS JOIN ficha f CROSS JOIN LATERAL (
      SELECT count(*) AS total, count(*) FILTER (WHERE estado = 'aprobada') AS aprobadas,
             count(*) FILTER (WHERE estado = 'pendiente') AS pendientes,
             count(*) FILTER (WHERE estado = 'rechazada') AS rechazadas
      FROM public.justificacion WHERE id_empleado = f.id_empleado AND fecha_falta BETWEEN p.desde AND p.hasta
    ) j
  )
  SELECT jsonb_build_object('id', f.id, 'persona', f.persona, 'estado', f.estado, 'fecha_falta', f.fecha_falta,
    'descripcion', f.descripcion, 'fecha_solicitud', f.fecha_solicitud, 'fecha_resolucion', f.fecha_resolucion,
    'zona', p_zona, 'resumen', (SELECT jsonb_agg(to_jsonb(r) - 'orden' ORDER BY r.orden) FROM resumen r))
  FROM ficha f;
$$;

REVOKE ALL ON FUNCTION public.detalle_justificacion_falta(integer,integer,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.detalle_justificacion_falta(integer,integer,text) TO service_role;
COMMIT;
