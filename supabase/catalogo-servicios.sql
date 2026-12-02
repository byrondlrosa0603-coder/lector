BEGIN;

-- El esquema V3 ya define servicio y la referencia desde servicio_empleado.
ALTER TABLE public.servicio ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.servicio FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.servicio TO service_role;

COMMIT;
