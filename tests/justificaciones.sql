-- Prueba de integración para una base de desarrollo con las migraciones aplicadas.
BEGIN;
DO $$
DECLARE
  area_id integer;
  horario_id integer;
  autor integer;
  revisor integer;
  trabajador integer;
  folio integer;
  dia date := date '2024-01-08';
BEGIN
  INSERT INTO public.areas(nombre) VALUES ('Prueba ' || gen_random_uuid()) RETURNING id INTO area_id;
  INSERT INTO public.horario(nombre, hora1_e, hora1_s) VALUES ('Prueba', '08:00', '16:00') RETURNING id INTO horario_id;
  INSERT INTO public.empleado(nombre, apellido, rol, contrasena_hash, id_area, id_horario, fecha_alta)
    VALUES ('Admin', 'Solicitante', 'administrativo', 'prueba', area_id, horario_id, dia) RETURNING id INTO autor;
  INSERT INTO public.empleado(nombre, apellido, rol, contrasena_hash, id_area, id_horario, fecha_alta)
    VALUES ('Admin', 'Revisor', 'administrativo', 'prueba', area_id, horario_id, dia) RETURNING id INTO revisor;
  INSERT INTO public.empleado(nombre, apellido, rol, contrasena_hash, id_area, id_horario, fecha_alta)
    VALUES ('Empleado', 'Prueba', 'empleado', 'prueba', area_id, horario_id, dia) RETURNING id INTO trabajador;
  folio := public.solicitar_justificacion_falta(autor, dia, 'Motivo de prueba', 'America/Mexico_City');
  BEGIN
    PERFORM public.solicitar_justificacion_falta(autor, dia, 'Reintento', 'America/Mexico_City');
    RAISE EXCEPTION 'Se admitió un duplicado.';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL;
  END;
  BEGIN
    PERFORM public.resolver_justificacion_falta(autor, folio, 'aprobada');
    RAISE EXCEPTION 'El autor aprobó su propia solicitud.';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL;
  END;
  BEGIN
    PERFORM public.resolver_justificacion_falta(trabajador, folio, 'rechazada');
    RAISE EXCEPTION 'Una cuenta sin rol administrativo resolvió la solicitud.';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL;
  END;
  PERFORM public.resolver_justificacion_falta(revisor, folio, 'aprobada');
  IF NOT EXISTS (SELECT 1 FROM public.justificacion j JOIN public.incidencia i ON i.id = j.id_incidencia
    WHERE j.id = folio AND j.estado = 'aprobada' AND j.id_administrativo = revisor
      AND j.fecha_resolucion IS NOT NULL AND i.estado = 'justificada') THEN
    RAISE EXCEPTION 'Resolución incompleta.';
  END IF;
  BEGIN
    PERFORM public.resolver_justificacion_falta(revisor, folio, 'rechazada');
    RAISE EXCEPTION 'Una segunda resolución sobrescribió la primera.';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL;
  END;
  folio := public.solicitar_justificacion_falta(trabajador, dia, 'Otro motivo', 'America/Mexico_City');
  PERFORM public.resolver_justificacion_falta(revisor, folio, 'rechazada');
  IF NOT EXISTS (SELECT 1 FROM public.justificacion j JOIN public.incidencia i ON i.id = j.id_incidencia
    WHERE j.id = folio AND j.estado = 'rechazada' AND i.estado = 'no_justificada') THEN
    RAISE EXCEPTION 'No se guardó el rechazo.';
  END IF;
  BEGIN
    PERFORM public.solicitar_justificacion_falta(trabajador, dia - 1, 'Antes del alta', 'America/Mexico_City');
    RAISE EXCEPTION 'Se admitió una solicitud para un día sin falta.';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL;
  END;
END;
$$;
ROLLBACK;
