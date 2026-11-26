-- Aplicar sobre el esquema escolar V3 después de fecha-alta-empleado.sql.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'empleado' AND column_name = 'fecha_alta'
  ) THEN
    RAISE EXCEPTION 'Ejecuta primero supabase/fecha-alta-empleado.sql';
  END IF;
END;
$$;

-- Misma definición que en registro-asistencia.sql, para instalar el calendario desde el SQL Editor.
CREATE OR REPLACE FUNCTION public.ventanas_horario_asistencia(
  p_horario public.horario, p_desde date, p_hasta date, p_estricto boolean
) RETURNS TABLE (fecha_jornada date, numero smallint, inicio timestamp, fin timestamp, entrada_desde timestamp)
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  inicio1 interval;
  fin1 interval;
  inicio2 interval;
  fin2 interval;
BEGIN
  -- 24:00 como primera entrada indica un turno que comienza a medianoche.
  inicio1 := CASE WHEN p_horario.hora1_e = time '24:00' THEN interval '0'
                  ELSE p_horario.hora1_e - time '00:00' END;
  fin1 := p_horario.hora1_s - time '00:00';
  IF fin1 < inicio1 THEN fin1 := fin1 + interval '1 day'; END IF;

  IF p_horario.hora2_e IS NOT NULL THEN
    inicio2 := p_horario.hora2_e - time '00:00';
    fin2 := p_horario.hora2_s - time '00:00';
    IF inicio2 < inicio1 THEN inicio2 := inicio2 + interval '1 day'; END IF;
    IF fin2 < inicio2 THEN fin2 := fin2 + interval '1 day'; END IF;
  END IF;
  IF inicio1 = fin1 OR p_horario.hora1_e = p_horario.hora1_s
      OR (p_horario.hora2_e IS NULL) <> (p_horario.hora2_s IS NULL)
      OR inicio2 < fin1 OR fin2 <= inicio2 OR fin2 > inicio1 + interval '1 day' THEN
    IF p_estricto THEN RAISE SQLSTATE 'PT409' USING MESSAGE = 'Horario inválido'; END IF;
    RETURN;
  END IF;

  RETURN QUERY
    WITH periodos AS (
      SELECT jornada.fecha, turno.numero,
             jornada.fecha + turno.inicio AS inicio, jornada.fecha + turno.fin AS fin
        FROM generate_series(0, p_hasta - p_desde) AS dia(desplazamiento)
        CROSS JOIN LATERAL (SELECT p_desde + dia.desplazamiento AS fecha) AS jornada
        CROSS JOIN (VALUES (1::smallint, inicio1, fin1), (2::smallint, inicio2, fin2))
          AS turno(numero, inicio, fin)
        WHERE turno.inicio IS NOT NULL AND extract(isodow FROM jornada.fecha) <= 5
    )
    SELECT p.fecha, p.numero, p.inicio, p.fin,
           greatest(p.inicio - interval '30 minutes', lag(p.fin) OVER (ORDER BY p.inicio))
      FROM periodos p;
END;
$$;

REVOKE ALL ON FUNCTION public.ventanas_horario_asistencia(public.horario,date,date,boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ventanas_horario_asistencia(public.horario,date,date,boolean)
  TO service_role;

CREATE OR REPLACE FUNCTION public.calendario_asistencia_empleado(
  p_id_empleado integer, p_mes date, p_zona text
) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH reloj AS (
    SELECT statement_timestamp() AS ahora, (statement_timestamp() AT TIME ZONE p_zona)::date AS hoy
  ), limites AS (
    SELECT ahora, hoy, date_trunc('month', coalesce(p_mes, hoy)::timestamp)::date AS desde
    FROM reloj
  ), empleado AS (
    SELECT e.id, e.fecha_alta, e.id_horario
    FROM public.empleado e WHERE e.id = p_id_empleado AND e.estado IS TRUE
  ), dias AS (
    SELECT l.desde + d.numero AS fecha
    FROM limites l
    CROSS JOIN LATERAL generate_series(0, (l.desde + interval '1 month')::date - l.desde - 1) d(numero)
  ), ventanas AS (
    SELECT v.fecha_jornada, v.numero,
           v.inicio AT TIME ZONE p_zona AS inicio,
           v.fin AT TIME ZONE p_zona AS fin,
           v.entrada_desde AT TIME ZONE p_zona AS entrada_desde
    FROM empleado e
    JOIN public.horario h ON h.id = e.id_horario
    CROSS JOIN limites l
    CROSS JOIN LATERAL public.ventanas_horario_asistencia(
      h, l.desde - 1, least((l.desde + interval '1 month')::date - 1, l.hoy), false
    ) v
    WHERE v.fecha_jornada >= greatest(l.desde, e.fecha_alta) AND e.fecha_alta IS NOT NULL
  ), periodos AS (
    SELECT v.*, permiso.cubierto, marcas.tiene_entrada, marcas.tiene_salida, marcas.retardo, marcas.registros
    FROM ventanas v CROSS JOIN empleado e
    CROSS JOIN LATERAL (
      SELECT coalesce(range_agg(tstzrange(j.fecha_inicio, j.fecha_fin, '[)'))
             @> tstzrange(v.inicio, v.fin, '[)'), false) AS cubierto
      FROM public.justificacion j
      WHERE j.id_empleado = e.id AND j.tipo_solicitud = 'permiso' AND j.estado = 'aprobada'
        AND j.fecha_inicio < v.fin AND j.fecha_fin > v.inicio
    ) permiso
    CROSS JOIN LATERAL (
      SELECT bool_or(a.tipo = 'entrada') AS tiene_entrada, bool_or(a.tipo = 'salida') AS tiene_salida,
             bool_or(i.retardo) AS retardo,
             jsonb_agg(jsonb_build_object('tipo', a.tipo, 'fecha_hora', a.fecha_hora,
                       'retardo', i.retardo) ORDER BY a.fecha_hora, a.id) AS registros
      FROM public.registro_asistencia a
      CROSS JOIN LATERAL (
        SELECT a.tipo = 'entrada' AND EXISTS (
          SELECT 1 FROM public.incidencia i JOIN public.tipo_incidencia t ON t.id = i.id_tipo_incidencia
          WHERE i.id_registro_asistencia = a.id AND i.id_empleado = e.id AND t.nombre = 'Retardo'
        ) AS retardo
      ) i
      WHERE a.id_empleado = e.id AND (a.periodo_horario = v.numero OR a.periodo_horario IS NULL)
        AND a.estado = 'valida'
        AND a.fecha_hora BETWEEN v.entrada_desde AND v.fin
        AND ((a.tipo = 'entrada' AND a.fecha_hora < v.fin) OR (a.tipo = 'salida' AND a.fecha_hora > v.inicio))
    ) marcas
  ), jornadas AS (
    SELECT fecha_jornada, max(fin) AS fin, bool_and(cubierto) AS permiso,
           bool_or(tiene_entrada OR tiene_salida) AS tiene_marca, bool_or(retardo) AS retardo,
           bool_and(cubierto OR (coalesce(tiene_entrada, false) AND coalesce(tiene_salida, false))) AS completa
    FROM periodos GROUP BY fecha_jornada
  ), resultados AS (
    SELECT d.fecha, CASE
      WHEN e.fecha_alta IS NULL THEN 'alta_pendiente'
      WHEN d.fecha < e.fecha_alta THEN 'sin_alta'
      WHEN extract(isodow FROM d.fecha) > 5 THEN 'descanso'
      WHEN d.fecha > l.hoy THEN 'pendiente'
      WHEN j.fecha_jornada IS NULL THEN 'sin_horario'
      WHEN j.retardo THEN 'retraso'
      WHEN j.tiene_marca AND j.completa THEN 'asistencia'
      WHEN j.permiso THEN 'permiso'
      WHEN j.fin >= l.ahora THEN 'pendiente'
      WHEN j.tiene_marca THEN 'incompleta'
      ELSE 'falta'
    END AS estado,
    coalesce((
      SELECT jsonb_agg(m.registro ORDER BY (m.registro->>'fecha_hora')::timestamptz, p.numero)
      FROM periodos p CROSS JOIN LATERAL jsonb_array_elements(p.registros) m(registro)
      WHERE p.fecha_jornada = d.fecha
    ), '[]'::jsonb) AS marcaciones
    FROM dias d CROSS JOIN limites l CROSS JOIN empleado e
    LEFT JOIN jornadas j ON j.fecha_jornada = d.fecha
  )
  SELECT jsonb_build_object('mes', to_char(l.desde, 'YYYY-MM'), 'hoy', l.hoy,
           'dias', (SELECT jsonb_agg(r ORDER BY r.fecha) FROM resultados r))
  FROM limites l CROSS JOIN empleado;
$$;

REVOKE ALL ON FUNCTION public.calendario_asistencia_empleado(integer, date, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.calendario_asistencia_empleado(integer, date, text) TO service_role;
GRANT SELECT ON public.justificacion TO service_role;

COMMIT;
