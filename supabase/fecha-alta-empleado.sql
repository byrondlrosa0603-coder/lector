BEGIN;

-- Las fechas de alta de empleados existentes se asignan cuando se conozcan.
ALTER TABLE public.empleado
  ADD COLUMN IF NOT EXISTS fecha_alta date;

-- Aplica a nuevas altas que omitan la fecha.
ALTER TABLE public.empleado
  ALTER COLUMN fecha_alta SET DEFAULT ((CURRENT_TIMESTAMP AT TIME ZONE 'America/Mexico_City')::date);

COMMENT ON COLUMN public.empleado.fecha_alta IS
  'Primer día a partir del cual cuentan las faltas. NULL indica que falta confirmar la fecha de alta.';

COMMIT;
