-- Ejecutar después de la versión actualizada de registro-asistencia.sql.
BEGIN;

INSERT INTO public.tipo_incidencia (nombre)
  VALUES ('Falta completa'), ('Falta parcial'), ('Marcacion incompleta')
  ON CONFLICT (nombre) DO NOTHING;

ALTER TABLE public.incidencia
  ADD COLUMN IF NOT EXISTS generada_por_revision boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS incidencia_revision_turno_unica
  ON public.incidencia (id_empleado, fecha, (coalesce(periodo_horario, 0)), id_tipo_incidencia)
  WHERE generada_por_revision;

CREATE INDEX IF NOT EXISTS registro_asistencia_revision_turno
  ON public.registro_asistencia (id_empleado, periodo_horario, fecha_hora)
  WHERE estado = 'valida' AND NOT fecha_manual;

CREATE TABLE IF NOT EXISTS public.revision_asistencia_control (
  unica boolean PRIMARY KEY DEFAULT true CHECK (unica),
  revisado_hasta timestamptz NOT NULL
);
ALTER TABLE public.revision_asistencia_control ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.revision_asistencia_control FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.revision_asistencia_control TO service_role;

INSERT INTO public.revision_asistencia_control (unica, revisado_hasta)
  VALUES (true, statement_timestamp()) ON CONFLICT (unica) DO NOTHING;

CREATE OR REPLACE FUNCTION public.detectar_faltas_asistencia(p_zona text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  desde timestamptz;
  hasta timestamptz;
  primera_fecha date;
  ultima_fecha date;
  completas integer;
  parciales integer;
  incompletas integer;
BEGIN
  IF p_zona IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = p_zona) THEN
    RAISE SQLSTATE 'PT400' USING MESSAGE = 'Zona horaria de asistencia inválida';
  END IF;
  SELECT revisado_hasta INTO STRICT desde
    FROM public.revision_asistencia_control WHERE unica FOR UPDATE;

  -- Da tiempo a que termine de guardarse una marcación recibida justo al cierre.
  hasta := least(statement_timestamp() - interval '1 minute', desde + interval '48 hours');
  IF hasta <= desde THEN
    RETURN jsonb_build_object('revisado_hasta', desde, 'faltas_completas', 0,
                              'faltas_parciales', 0, 'marcaciones_incompletas', 0);
  END IF;
  primera_fecha := (desde AT TIME ZONE p_zona)::date - 2;
  ultima_fecha := (hasta AT TIME ZONE p_zona)::date;

  WITH ventanas AS MATERIALIZED (
    SELECT h.id AS id_horario, v.fecha_jornada, v.numero,
           v.inicio AT TIME ZONE p_zona AS inicio,
           v.fin AT TIME ZONE p_zona AS fin,
           v.entrada_desde AT TIME ZONE p_zona AS entrada_desde,
           max(v.fin AT TIME ZONE p_zona) OVER (PARTITION BY h.id, v.fecha_jornada) AS fin_jornada
      FROM public.horario h
      CROSS JOIN LATERAL public.ventanas_horario_asistencia(h, primera_fecha, ultima_fecha, false) v
  ), cierres AS (
    SELECT v.*,
           v.fin > desde AND v.fin <= hasta AS cierra_periodo,
           v.fin_jornada > desde AND v.fin_jornada <= hasta AS cierra_jornada
      FROM ventanas v
      WHERE (v.fin > desde AND v.fin <= hasta) OR (v.fin_jornada > desde AND v.fin_jornada <= hasta)
  ), periodos_revisados AS MATERIALIZED (
    SELECT e.id AS id_empleado, c.fecha_jornada, c.numero, c.cierra_periodo, c.cierra_jornada,
           marcas.entrada_id, marcas.salida_id
      FROM cierres c
      JOIN public.empleado e ON e.id_horario = c.id_horario AND e.estado IS TRUE
      CROSS JOIN LATERAL (
        SELECT min(a.id) FILTER (WHERE a.tipo = 'entrada' AND a.fecha_hora < c.fin) AS entrada_id,
               min(a.id) FILTER (WHERE a.tipo = 'salida' AND a.fecha_hora > c.inicio) AS salida_id
          FROM public.registro_asistencia a
          WHERE a.id_empleado = e.id AND a.periodo_horario = c.numero
            AND a.estado = 'valida' AND NOT a.fecha_manual
            AND a.fecha_hora BETWEEN c.entrada_desde AND c.fin
      ) marcas
  ), jornadas_revisadas AS (
    SELECT p.id_empleado, p.fecha_jornada, count(*) AS periodos,
           count(*) FILTER (WHERE p.entrada_id IS NULL AND p.salida_id IS NULL) AS ausentes
      FROM periodos_revisados p
      WHERE p.cierra_jornada
      GROUP BY p.id_empleado, p.fecha_jornada
  ), resultados AS (
    SELECT j.id_empleado, j.fecha_jornada, NULL::smallint AS numero, NULL::integer AS folio,
           'Falta completa' AS tipo, 'Sin marcaciones válidas durante la jornada.' AS observacion
      FROM jornadas_revisadas j WHERE j.ausentes = j.periodos
    UNION ALL
    SELECT p.id_empleado, p.fecha_jornada, p.numero, NULL::integer,
           'Falta parcial', 'Sin marcaciones válidas durante este periodo.'
      FROM periodos_revisados p
      JOIN jornadas_revisadas j USING (id_empleado, fecha_jornada)
      WHERE j.ausentes < j.periodos AND p.entrada_id IS NULL AND p.salida_id IS NULL
    UNION ALL
    SELECT p.id_empleado, p.fecha_jornada, p.numero, coalesce(p.entrada_id, p.salida_id),
           'Marcacion incompleta', CASE WHEN p.entrada_id IS NULL
             THEN 'Falta la marcación de entrada.' ELSE 'Falta la marcación de salida.' END
      FROM periodos_revisados p
      WHERE p.cierra_periodo AND (p.entrada_id IS NULL) <> (p.salida_id IS NULL)
  ), guardadas AS (
    INSERT INTO public.incidencia
      (id_empleado, id_tipo_incidencia, id_registro_asistencia, periodo_horario, fecha,
       observacion, estado, generada_por_revision)
    SELECT r.id_empleado, t.id, r.folio, r.numero, r.fecha_jornada,
           r.observacion, 'pendiente', true
      FROM resultados r JOIN public.tipo_incidencia t ON t.nombre = r.tipo
      ON CONFLICT (id_empleado, fecha, (coalesce(periodo_horario, 0)), id_tipo_incidencia)
        WHERE generada_por_revision DO NOTHING
      RETURNING id_tipo_incidencia
  )
  SELECT count(*) FILTER (WHERE t.nombre = 'Falta completa'),
         count(*) FILTER (WHERE t.nombre = 'Falta parcial'),
         count(*) FILTER (WHERE t.nombre = 'Marcacion incompleta')
    INTO completas, parciales, incompletas
    FROM guardadas g JOIN public.tipo_incidencia t ON t.id = g.id_tipo_incidencia;

  UPDATE public.revision_asistencia_control SET revisado_hasta = hasta WHERE unica;

  RETURN jsonb_build_object('revisado_hasta', hasta, 'faltas_completas', completas,
                            'faltas_parciales', parciales, 'marcaciones_incompletas', incompletas);
END;
$$;

REVOKE ALL ON FUNCTION public.detectar_faltas_asistencia(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.detectar_faltas_asistencia(text) TO service_role;

COMMIT;
