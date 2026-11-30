-- Aplicar después de justificaciones-falta.sql y detalle-justificacion.sql.
BEGIN;

ALTER TABLE public.justificacion ADD COLUMN IF NOT EXISTS foto_ruta text;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('justificaciones-fotos', 'justificaciones-fotos', false, 3145728, ARRAY['image/jpeg', 'image/png'])
ON CONFLICT (id) DO UPDATE SET public = false,
  file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS fotos_justificacion_solo_servidor ON storage.objects;
CREATE POLICY fotos_justificacion_solo_servidor ON storage.objects AS RESTRICTIVE
  FOR ALL TO anon, authenticated
  USING (bucket_id <> 'justificaciones-fotos')
  WITH CHECK (bucket_id <> 'justificaciones-fotos');

CREATE OR REPLACE FUNCTION public.solicitar_justificacion_falta_con_foto(
  p_actor integer, p_fecha date, p_motivo text, p_zona text, p_foto_ruta text
) RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  folio integer;
BEGIN
  IF p_actor IS NULL OR p_foto_ruta IS NULL OR p_foto_ruta !~ ('^' || p_actor || '/[0-9a-f-]{36}\.(jpg|png)$') THEN
    RAISE SQLSTATE 'PT400' USING MESSAGE = 'La foto de la solicitud no es válida.';
  END IF;
  folio := public.solicitar_justificacion_falta(p_actor, p_fecha, p_motivo, p_zona);
  UPDATE public.justificacion SET foto_ruta = p_foto_ruta WHERE id = folio;
  RETURN folio;
END;
$$;

REVOKE ALL ON FUNCTION public.solicitar_justificacion_falta_con_foto(integer,date,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.solicitar_justificacion_falta_con_foto(integer,date,text,text,text) TO service_role;

COMMIT;
