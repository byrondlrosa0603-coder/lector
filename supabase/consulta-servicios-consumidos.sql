BEGIN;

ALTER TABLE public.servicio_empleado ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.servicio_empleado FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.servicio_empleado TO service_role;

CREATE INDEX IF NOT EXISTS servicio_empleado_fecha_id
  ON public.servicio_empleado (fecha DESC, id DESC);
CREATE INDEX IF NOT EXISTS servicio_empleado_empleado_fecha_id
  ON public.servicio_empleado (id_empleado, fecha DESC, id DESC);
CREATE INDEX IF NOT EXISTS servicio_empleado_servicio_fecha_id
  ON public.servicio_empleado (id_servicio, fecha DESC, id DESC);

CREATE OR REPLACE FUNCTION public.listar_servicios_consumidos_admin(
  p_id_empleado integer, p_id_servicio integer, p_fecha_desde date, p_fecha_hasta date,
  p_antes_de_fecha date, p_antes_de_id integer
) RETURNS TABLE (
  id integer, id_empleado integer, nombre_empleado text, id_servicio integer,
  nombre_servicio text, fecha date, hora time, precio_aplicado numeric
) LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT c.id, c.id_empleado, concat_ws(' ', e.nombre, e.apellido), c.id_servicio,
         s.nombre::text, c.fecha, c.hora, c.precio_aplicado
  FROM public.servicio_empleado c
  JOIN public.empleado e ON e.id = c.id_empleado
  JOIN public.servicio s ON s.id = c.id_servicio
  WHERE (p_id_empleado IS NULL OR c.id_empleado = p_id_empleado)
    AND (p_id_servicio IS NULL OR c.id_servicio = p_id_servicio)
    AND (p_fecha_desde IS NULL OR c.fecha >= p_fecha_desde)
    AND (p_fecha_hasta IS NULL OR c.fecha <= p_fecha_hasta)
    AND (p_antes_de_fecha IS NULL OR (c.fecha, c.id) < (p_antes_de_fecha, p_antes_de_id))
  ORDER BY c.fecha DESC, c.id DESC
  LIMIT 26;
$$;

REVOKE ALL ON FUNCTION public.listar_servicios_consumidos_admin(integer, integer, date, date, date, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.listar_servicios_consumidos_admin(integer, integer, date, date, date, integer)
  TO service_role;

COMMIT;
