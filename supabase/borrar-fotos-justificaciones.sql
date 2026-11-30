-- Aplicar después de foto-justificacion.sql.
BEGIN;

CREATE TABLE IF NOT EXISTS public.fotos_justificaciones_por_borrar (
  id_justificacion integer PRIMARY KEY,
  foto_ruta text NOT NULL
);

ALTER TABLE public.fotos_justificaciones_por_borrar ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fotos_justificaciones_por_borrar FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.fotos_justificaciones_por_borrar TO service_role;

CREATE OR REPLACE FUNCTION public.encolar_borrado_foto_justificacion()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.fotos_justificaciones_por_borrar (id_justificacion, foto_ruta)
  VALUES (OLD.id, OLD.foto_ruta)
  ON CONFLICT (id_justificacion) DO NOTHING;
  NEW.foto_ruta := NULL;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.encolar_borrado_foto_justificacion() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.encolar_borrado_foto_justificacion() TO service_role;

DROP TRIGGER IF EXISTS justificacion_encolar_borrado_foto ON public.justificacion;
CREATE TRIGGER justificacion_encolar_borrado_foto
  BEFORE UPDATE OF estado ON public.justificacion
  FOR EACH ROW
  WHEN (OLD.estado = 'pendiente' AND NEW.estado IN ('aprobada', 'rechazada') AND OLD.foto_ruta IS NOT NULL)
  EXECUTE FUNCTION public.encolar_borrado_foto_justificacion();

COMMIT;
