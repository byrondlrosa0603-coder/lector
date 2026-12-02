BEGIN;

ALTER TABLE public.servicio_empleado
  ADD COLUMN IF NOT EXISTS id_dispositivo integer REFERENCES public.dispositivo(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS id_solicitud uuid;

CREATE UNIQUE INDEX IF NOT EXISTS servicio_empleado_solicitud_lector
  ON public.servicio_empleado (id_dispositivo, id_solicitud) WHERE id_solicitud IS NOT NULL;

GRANT SELECT, INSERT ON TABLE public.servicio_empleado TO service_role;

CREATE OR REPLACE FUNCTION public.registrar_consumo_servicio_huella(
  p_dispositivo integer, p_solicitud uuid, p_id_servicio integer, p_posicion integer, p_hash text, p_zona text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  consumo public.servicio_empleado%ROWTYPE;
  empleado_id integer;
  precio_servicio numeric;
  momento timestamp := date_trunc('second', statement_timestamp() AT TIME ZONE p_zona);
BEGIN
  IF p_solicitud IS NULL OR p_id_servicio IS NULL OR p_id_servicio < 1
      OR p_posicion IS NULL OR p_posicion NOT BETWEEN 0 AND 65535
      OR p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' OR momento IS NULL THEN
    RAISE SQLSTATE 'PT400' USING MESSAGE = 'Consumo inválido';
  END IF;

  -- Serializa los reintentos del lector y usa el mismo orden de bloqueo que la gestión de huellas.
  PERFORM 1 FROM public.dispositivo WHERE id = p_dispositivo AND estado IS TRUE FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE SQLSTATE 'PT403' USING MESSAGE = 'Lector inactivo'; END IF;

  SELECT e.id INTO empleado_id
    FROM public.credencial_huella c
    JOIN public.empleado e ON e.id = c.id_empleado
    WHERE c.id_dispositivo = p_dispositivo AND c.id_plantilla = p_posicion
      AND c.estado IS TRUE AND e.estado IS TRUE AND sha256(c.plantilla) = decode(p_hash, 'hex')
    FOR NO KEY UPDATE OF e FOR SHARE OF c;
  IF NOT FOUND THEN
    RAISE SQLSTATE 'PT403' USING MESSAGE = 'Huella sin credencial activa para este lector';
  END IF;

  SELECT * INTO consumo FROM public.servicio_empleado
    WHERE id_dispositivo = p_dispositivo AND id_solicitud = p_solicitud;
  IF FOUND THEN
    IF consumo.id_servicio <> p_id_servicio OR consumo.id_empleado <> empleado_id THEN
      RAISE SQLSTATE 'PT409' USING MESSAGE = 'Solicitud ya utilizada';
    END IF;
  ELSE
    SELECT s.precio INTO precio_servicio FROM public.servicio s
      WHERE s.id = p_id_servicio AND s.estado IS TRUE FOR SHARE;
    IF NOT FOUND THEN
      RAISE SQLSTATE 'PT404' USING MESSAGE = 'Servicio inexistente o inactivo';
    END IF;

    INSERT INTO public.servicio_empleado
      (id_dispositivo, id_solicitud, id_empleado, id_servicio, fecha, hora, precio_aplicado)
    VALUES (p_dispositivo, p_solicitud, empleado_id, p_id_servicio, momento::date, momento::time, precio_servicio)
    RETURNING * INTO consumo;
  END IF;

  RETURN jsonb_build_object(
    'id', consumo.id, 'id_solicitud', consumo.id_solicitud, 'id_servicio', consumo.id_servicio,
    'fecha', consumo.fecha, 'hora', consumo.hora, 'precio_aplicado', consumo.precio_aplicado
  );
END;
$$;

REVOKE ALL ON FUNCTION public.registrar_consumo_servicio_huella(integer, uuid, integer, integer, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_consumo_servicio_huella(integer, uuid, integer, integer, text, text)
  TO service_role;

COMMIT;
