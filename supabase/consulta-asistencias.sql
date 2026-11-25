BEGIN;

CREATE INDEX IF NOT EXISTS registro_asistencia_fecha_id
  ON public.registro_asistencia (fecha_hora DESC, id DESC);
CREATE INDEX IF NOT EXISTS registro_asistencia_empleado_fecha_id
  ON public.registro_asistencia (id_empleado, fecha_hora DESC, id DESC);

CREATE OR REPLACE FUNCTION public.listar_asistencias_admin(
  p_nombre text, p_id_empleado integer, p_fecha date, p_zona text,
  p_antes_de_fecha timestamptz, p_antes_de_id integer
) RETURNS TABLE (
  id integer, id_empleado integer, nombre_empleado text, fecha_hora timestamptz,
  tipo text, periodo_horario smallint, origen text, estado text
) LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT a.id, a.id_empleado, concat_ws(' ', e.nombre, e.apellido),
         a.fecha_hora, a.tipo::text, a.periodo_horario, a.origen::text, a.estado::text
  FROM public.registro_asistencia a
  JOIN public.empleado e ON e.id = a.id_empleado
  WHERE (p_id_empleado IS NULL OR a.id_empleado = p_id_empleado)
    AND (p_fecha IS NULL OR (
      a.fecha_hora >= (p_fecha::timestamp AT TIME ZONE p_zona)
      AND a.fecha_hora < ((p_fecha + 1)::timestamp AT TIME ZONE p_zona)
    ))
    AND (p_antes_de_fecha IS NULL OR (a.fecha_hora, a.id) < (p_antes_de_fecha, p_antes_de_id))
    AND NOT EXISTS (
      SELECT 1 FROM regexp_split_to_table(lower(coalesce(p_nombre, '')), '\s+') AS palabra(texto)
      WHERE strpos(lower(concat_ws(' ', e.nombre, e.apellido)), palabra.texto) = 0
    )
  ORDER BY a.fecha_hora DESC, a.id DESC
  LIMIT 26;
$$;

REVOKE ALL ON FUNCTION public.listar_asistencias_admin(text, integer, date, text, timestamptz, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.listar_asistencias_admin(text, integer, date, text, timestamptz, integer)
  TO service_role;
COMMIT;
