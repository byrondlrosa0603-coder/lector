-- Instala el comportamiento del botón Borrar. La instalación no borra empleados.
BEGIN;

ALTER TABLE public.justificacion
  ADD COLUMN IF NOT EXISTS id_administrativo_eliminado integer,
  ADD COLUMN IF NOT EXISTS fecha_falta date;
ALTER TABLE public.justificacion DROP CONSTRAINT IF EXISTS justificacion_falta_revision_ajena;
ALTER TABLE public.justificacion ADD CONSTRAINT justificacion_falta_revision_ajena CHECK (
  fecha_falta IS NULL OR (estado IS NOT NULL AND (
    (estado = 'pendiente' AND id_administrativo IS NULL AND id_administrativo_eliminado IS NULL AND fecha_resolucion IS NULL)
    OR (estado IN ('aprobada', 'rechazada') AND fecha_resolucion IS NOT NULL
        AND num_nonnulls(id_administrativo, id_administrativo_eliminado) = 1
        AND coalesce(id_administrativo, id_administrativo_eliminado) <> id_empleado)
  ))
);

ALTER TABLE IF EXISTS public.solicitud_huella
  ALTER COLUMN id_administrativo DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS id_administrativo_eliminado integer;

CREATE OR REPLACE FUNCTION public.limpiar_datos_empleado_al_borrar()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.justificacion WHERE id_empleado = OLD.id;
  UPDATE public.justificacion
    SET id_administrativo_eliminado = OLD.id, id_administrativo = NULL
    WHERE id_administrativo = OLD.id;

  -- Conserva registros ajenos aunque se hayan enlazado a una incidencia o marca de esta cuenta.
  UPDATE public.justificacion j SET id_incidencia = NULL FROM public.incidencia i
    WHERE i.id_empleado = OLD.id AND j.id_incidencia = i.id;
  DELETE FROM public.incidencia WHERE id_empleado = OLD.id;
  DELETE FROM public.registro_puerta WHERE id_empleado = OLD.id;
  UPDATE public.justificacion j SET id_registro_asistencia = NULL FROM public.registro_asistencia a
    WHERE a.id_empleado = OLD.id AND j.id_registro_asistencia = a.id;
  UPDATE public.incidencia i SET id_registro_asistencia = NULL FROM public.registro_asistencia a
    WHERE a.id_empleado = OLD.id AND i.id_registro_asistencia = a.id;
  UPDATE public.registro_puerta p SET id_registro_asistencia = NULL FROM public.registro_asistencia a
    WHERE a.id_empleado = OLD.id AND p.id_registro_asistencia = a.id;
  DELETE FROM public.registro_asistencia WHERE id_empleado = OLD.id;

  IF to_regclass('public.solicitud_huella') IS NOT NULL THEN
    DELETE FROM public.solicitud_huella WHERE id_empleado = OLD.id;
    UPDATE public.solicitud_huella
      SET id_administrativo_eliminado = OLD.id, id_administrativo = NULL,
          estado = CASE WHEN estado IN ('pendiente', 'capturando') THEN 'vencida' ELSE estado END
      WHERE id_administrativo = OLD.id;
  END IF;
  DELETE FROM public.credencial_huella WHERE id_empleado = OLD.id;
  DELETE FROM public.servicio_empleado WHERE id_empleado = OLD.id;
  -- sesion_empleado se elimina por su clave foránea ON DELETE CASCADE.
  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.limpiar_datos_empleado_al_borrar() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS limpiar_datos_empleado ON public.empleado;
CREATE TRIGGER limpiar_datos_empleado BEFORE DELETE ON public.empleado
FOR EACH ROW EXECUTE FUNCTION public.limpiar_datos_empleado_al_borrar();

COMMIT;
