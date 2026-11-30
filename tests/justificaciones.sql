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
  folio_posterior integer;
  detalle jsonb;
  ruta_foto text;
  ruta_aprobada text;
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
  folio := public.solicitar_justificacion_falta(autor, date '2024-12-30', 'Fin de año', 'America/Mexico_City');
  PERFORM public.resolver_justificacion_falta(revisor, folio, 'aprobada');
  IF EXISTS (SELECT 1 FROM public.fotos_justificaciones_por_borrar WHERE id_justificacion = folio) THEN
    RAISE EXCEPTION 'Se encoló el borrado de una solicitud sin foto.';
  END IF;
  -- Comprueba que la ficha de una falta anterior incluya resoluciones de los mismos periodos.
  ruta_aprobada := autor || '/' || gen_random_uuid() || '.jpg';
  folio := public.solicitar_justificacion_falta_con_foto(autor, date '2025-01-02', 'Aprobación del mes',
    'America/Mexico_City', ruta_aprobada);
  PERFORM public.resolver_justificacion_falta(revisor, folio, 'aprobada');
  IF NOT EXISTS (SELECT 1 FROM public.justificacion j JOIN public.fotos_justificaciones_por_borrar f
    ON f.id_justificacion = j.id WHERE j.id = folio AND j.estado = 'aprobada'
    AND j.foto_ruta IS NULL AND f.foto_ruta = ruta_aprobada) THEN
    RAISE EXCEPTION 'No se encoló la foto de la solicitud aprobada.';
  END IF;
  ruta_foto := autor || '/' || gen_random_uuid() || '.png';
  BEGIN
    PERFORM public.solicitar_justificacion_falta_con_foto(autor, date '2025-01-03', 'Otro día',
      'America/Mexico_City', revisor || '/' || gen_random_uuid() || '.png');
    RAISE EXCEPTION 'Se admitió una foto de otra cuenta.';
  EXCEPTION WHEN SQLSTATE 'PT400' THEN NULL;
  END;
  folio_posterior := public.solicitar_justificacion_falta_con_foto(autor, date '2025-01-03', 'Otro día',
    'America/Mexico_City', ruta_foto);
  IF (SELECT foto_ruta FROM public.justificacion WHERE id = folio_posterior) IS DISTINCT FROM ruta_foto THEN
    RAISE EXCEPTION 'No se vinculó la foto a la solicitud.';
  END IF;
  BEGIN
    PERFORM public.resolver_justificacion_falta(autor, folio_posterior, 'rechazada');
    RAISE EXCEPTION 'El titular pudo resolver su propia solicitud.';
  EXCEPTION WHEN SQLSTATE 'PT403' THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM public.fotos_justificaciones_por_borrar WHERE id_justificacion = folio_posterior) THEN
    RAISE EXCEPTION 'Se encoló el borrado con la solicitud todavía pendiente.';
  END IF;
  PERFORM public.resolver_justificacion_falta(revisor, folio_posterior, 'rechazada');
  IF NOT EXISTS (SELECT 1 FROM public.justificacion j JOIN public.fotos_justificaciones_por_borrar f
    ON f.id_justificacion = j.id WHERE j.id = folio_posterior AND j.estado = 'rechazada'
    AND j.foto_ruta IS NULL AND f.foto_ruta = ruta_foto) THEN
    RAISE EXCEPTION 'No se encoló la foto de la solicitud rechazada.';
  END IF;
  folio := public.solicitar_justificacion_falta(autor, date '2025-01-01', 'Inicio de año', 'America/Mexico_City');
  IF public.detalle_justificacion_falta(trabajador, folio, 'America/Mexico_City') IS NOT NULL THEN
    RAISE EXCEPTION 'Un empleado pudo consultar el expediente de otra persona.';
  END IF;
  detalle := public.detalle_justificacion_falta(autor, folio, 'America/Mexico_City');
  IF (detalle #>> '{persona,id}')::integer IS DISTINCT FROM autor THEN
    RAISE EXCEPTION 'El titular no recibió su expediente.';
  END IF;
  detalle := public.detalle_justificacion_falta(revisor, folio, 'America/Mexico_City');
  IF jsonb_array_length(detalle->'resumen') IS DISTINCT FROM 3
     OR (detalle #> '{resumen,0}') @> '{"desde":"2024-12-30","hasta":"2025-01-05","faltas":5,"total":4,"pendientes":1,"aprobadas":2,"rechazadas":1}' IS NOT TRUE
     OR (detalle #> '{resumen,1}') @> '{"nombre":"Mes","hasta":"2025-01-31","faltas":23,"total":3,"pendientes":1,"aprobadas":1,"rechazadas":1}' IS NOT TRUE
     OR (detalle #> '{resumen,2}') @> '{"nombre":"Año","hasta":"2025-12-31","faltas":261,"total":3,"pendientes":1,"aprobadas":1,"rechazadas":1}' IS NOT TRUE THEN
    RAISE EXCEPTION 'Resumen incorrecto al cambiar de año: %', detalle->'resumen';
  END IF;
  IF detalle->'resumen' IS DISTINCT FROM
     public.detalle_justificacion_falta(revisor, folio_posterior, 'America/Mexico_City')->'resumen' THEN
    RAISE EXCEPTION 'El resumen cambió entre solicitudes de los mismos periodos.';
  END IF;
END;
$$;
ROLLBACK;
