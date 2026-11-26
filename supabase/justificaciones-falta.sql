-- Aplicar después de calendario-asistencia-empleado.sql.
BEGIN;

ALTER TABLE public.justificacion ADD COLUMN IF NOT EXISTS fecha_falta date;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.justificacion'::regclass
                 AND conname = 'justificacion_falta_revision_ajena') THEN
    ALTER TABLE public.justificacion ADD CONSTRAINT justificacion_falta_revision_ajena CHECK (
      fecha_falta IS NULL OR (estado IS NOT NULL AND (
        (estado = 'pendiente' AND id_administrativo IS NULL AND fecha_resolucion IS NULL)
        OR (estado IN ('aprobada', 'rechazada') AND id_administrativo IS NOT NULL
            AND id_administrativo <> id_empleado AND fecha_resolucion IS NOT NULL)
      ))
    );
  END IF;
END;
$$;
CREATE UNIQUE INDEX IF NOT EXISTS justificacion_empleado_fecha_falta
  ON public.justificacion (id_empleado, fecha_falta) WHERE fecha_falta IS NOT NULL;
INSERT INTO public.tipo_incidencia (nombre) VALUES ('Falta completa') ON CONFLICT (nombre) DO NOTHING;

CREATE OR REPLACE FUNCTION public.solicitar_justificacion_falta(
  p_actor integer, p_fecha date, p_motivo text, p_zona text
) RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  solicitud integer;
  incidencia integer;
  tipo integer;
  calendario jsonb;
BEGIN
  IF p_fecha IS NULL OR nullif(btrim(p_motivo), '') IS NULL OR length(btrim(p_motivo)) > 500 THEN
    RAISE SQLSTATE 'PT400' USING MESSAGE = 'Indica la fecha y un motivo de hasta 500 caracteres.';
  END IF;
  -- Serializa envíos simultáneos de la misma cuenta y protege su horario durante la consulta.
  PERFORM 1 FROM public.empleado WHERE id = p_actor AND estado IS TRUE FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE SQLSTATE 'PT403' USING MESSAGE = 'Cuenta inactiva.'; END IF;
  SELECT id INTO solicitud FROM public.justificacion WHERE id_empleado = p_actor AND fecha_falta = p_fecha;
  IF FOUND THEN RAISE SQLSTATE 'PT409' USING MESSAGE = 'Ya existe una solicitud para esta falta.'; END IF;
  calendario := public.calendario_asistencia_empleado(p_actor, p_fecha, p_zona);
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(calendario->'dias') d
                 WHERE d->>'fecha' = to_char(p_fecha, 'YYYY-MM-DD') AND d->>'estado' = 'falta') THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'Ese día ya no figura como falta en tu calendario.';
  END IF;
  SELECT id INTO STRICT tipo FROM public.tipo_incidencia WHERE nombre = 'Falta completa';
  SELECT id INTO incidencia FROM public.incidencia WHERE id_empleado = p_actor AND fecha = p_fecha
    AND id_tipo_incidencia = tipo AND periodo_horario IS NULL ORDER BY id LIMIT 1;
  IF incidencia IS NULL THEN
    INSERT INTO public.incidencia (id_empleado, fecha, id_tipo_incidencia)
    VALUES (p_actor, p_fecha, tipo) RETURNING id INTO incidencia;
  END IF;
  INSERT INTO public.justificacion (id_empleado, id_incidencia, tipo_solicitud, modalidad_periodo,
    fecha_falta, fecha_inicio, fecha_fin, descripcion, estado)
  VALUES (p_actor, incidencia, 'justificacion', 'dia_completo', p_fecha,
    p_fecha::timestamp AT TIME ZONE p_zona, (p_fecha + 1)::timestamp AT TIME ZONE p_zona,
    btrim(p_motivo), 'pendiente') RETURNING id INTO solicitud;
  RETURN solicitud;
END;
$$;

CREATE OR REPLACE FUNCTION public.resolver_justificacion_falta(p_actor integer, p_id integer, p_estado text)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  solicitud public.justificacion%ROWTYPE;
BEGIN
  IF p_estado IS NULL OR p_estado NOT IN ('aprobada', 'rechazada') THEN
    RAISE SQLSTATE 'PT400' USING MESSAGE = 'Resolución inválida.';
  END IF;
  PERFORM 1 FROM public.empleado WHERE id = p_actor AND estado IS TRUE AND rol = 'administrativo' FOR SHARE;
  IF NOT FOUND THEN RAISE SQLSTATE 'PT403' USING MESSAGE = 'Se requiere una cuenta administrativa activa.'; END IF;
  SELECT * INTO solicitud FROM public.justificacion WHERE id = p_id AND fecha_falta IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE SQLSTATE 'PT404' USING MESSAGE = 'Solicitud no encontrada.'; END IF;
  IF solicitud.id_empleado = p_actor THEN
    RAISE SQLSTATE 'PT403' USING MESSAGE = 'Tu solicitud debe revisarla otro administrador.';
  END IF;
  IF solicitud.estado IS DISTINCT FROM 'pendiente' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'Esta solicitud ya fue resuelta.';
  END IF;
  UPDATE public.justificacion SET estado = p_estado, id_administrativo = p_actor, fecha_resolucion = now()
    WHERE id = solicitud.id;
  UPDATE public.incidencia SET estado = CASE p_estado WHEN 'aprobada' THEN 'justificada' ELSE 'no_justificada' END
    WHERE id = solicitud.id_incidencia AND id_empleado = solicitud.id_empleado;
  RETURN solicitud.id;
END;
$$;

REVOKE ALL ON FUNCTION public.solicitar_justificacion_falta(integer,date,text,text),
  public.resolver_justificacion_falta(integer,integer,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.solicitar_justificacion_falta(integer,date,text,text),
  public.resolver_justificacion_falta(integer,integer,text) TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.justificacion, public.incidencia TO service_role;
COMMIT;
