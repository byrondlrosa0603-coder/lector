-- Aplicar sobre el esquema escolar V3 existente.
BEGIN;
ALTER TABLE public.registro_asistencia ADD COLUMN IF NOT EXISTS id_solicitud uuid;
ALTER TABLE public.registro_asistencia ADD COLUMN IF NOT EXISTS fecha_manual boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS asistencia_solicitud_lector
  ON public.registro_asistencia (id_dispositivo, id_solicitud) WHERE id_solicitud IS NOT NULL;

CREATE OR REPLACE FUNCTION public.ventanas_horario_asistencia(
  p_horario public.horario, p_desde date, p_hasta date, p_estricto boolean
) RETURNS TABLE (fecha_jornada date, numero smallint, inicio timestamp, fin timestamp, entrada_desde timestamp)
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  inicio1 interval;
  fin1 interval;
  inicio2 interval;
  fin2 interval;
BEGIN
  -- 24:00 como primera entrada indica un turno que comienza a medianoche.
  inicio1 := CASE WHEN p_horario.hora1_e = time '24:00' THEN interval '0'
                  ELSE p_horario.hora1_e - time '00:00' END;
  fin1 := p_horario.hora1_s - time '00:00';
  IF fin1 < inicio1 THEN fin1 := fin1 + interval '1 day'; END IF;

  IF p_horario.hora2_e IS NOT NULL THEN
    inicio2 := p_horario.hora2_e - time '00:00';
    fin2 := p_horario.hora2_s - time '00:00';
    IF inicio2 < inicio1 THEN inicio2 := inicio2 + interval '1 day'; END IF;
    IF fin2 < inicio2 THEN fin2 := fin2 + interval '1 day'; END IF;
  END IF;
  IF inicio1 = fin1 OR p_horario.hora1_e = p_horario.hora1_s
      OR (p_horario.hora2_e IS NULL) <> (p_horario.hora2_s IS NULL)
      OR inicio2 < fin1 OR fin2 <= inicio2 OR fin2 > inicio1 + interval '1 day' THEN
    IF p_estricto THEN RAISE SQLSTATE 'PT409' USING MESSAGE = 'Horario inválido'; END IF;
    RETURN;
  END IF;

  RETURN QUERY
    WITH periodos AS (
      SELECT jornada.fecha, turno.numero,
             jornada.fecha + turno.inicio AS inicio, jornada.fecha + turno.fin AS fin
        FROM generate_series(0, p_hasta - p_desde) AS dia(desplazamiento)
        CROSS JOIN LATERAL (SELECT p_desde + dia.desplazamiento AS fecha) AS jornada
        CROSS JOIN (VALUES (1::smallint, inicio1, fin1), (2::smallint, inicio2, fin2))
          AS turno(numero, inicio, fin)
        WHERE turno.inicio IS NOT NULL AND extract(isodow FROM jornada.fecha) <= 5
    )
    SELECT p.fecha, p.numero, p.inicio, p.fin,
           greatest(p.inicio - interval '30 minutes', lag(p.fin) OVER (ORDER BY p.inicio))
      FROM periodos p;
END;
$$;

REVOKE ALL ON FUNCTION public.ventanas_horario_asistencia(public.horario,date,date,boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ventanas_horario_asistencia(public.horario,date,date,boolean)
  TO service_role;

CREATE OR REPLACE FUNCTION public.registrar_asistencia_huella_con_fecha(
  p_dispositivo integer, p_solicitud uuid, p_tipo text, p_posicion integer, p_hash text, p_zona text,
  p_fecha_hora_manual timestamp without time zone
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  marca public.registro_asistencia%ROWTYPE;
  horario public.horario%ROWTYPE;
  empleado_id integer;
  es_manual boolean := p_fecha_hora_manual IS NOT NULL;
  instante timestamptz := coalesce(p_fecha_hora_manual AT TIME ZONE p_zona, statement_timestamp());
  momento timestamp := instante AT TIME ZONE p_zona;
  dia date := momento::date;
  periodo smallint;
  entrada timestamp;
  salida timestamp;
  entrada_desde timestamp;
  estado_marca text := 'valida';
  motivo text;
  incidencia_id integer;
BEGIN
  IF p_tipo IS NULL OR p_tipo NOT IN ('entrada','salida') OR p_solicitud IS NULL
      OR p_posicion IS NULL OR p_posicion NOT BETWEEN 0 AND 65535
      OR p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' OR momento IS NULL THEN
    RAISE SQLSTATE 'PT400' USING MESSAGE = 'Marcación inválida';
  END IF;
  IF es_manual AND (extract(year FROM p_fecha_hora_manual) <> 2026
      OR momento IS DISTINCT FROM p_fecha_hora_manual) THEN
    RAISE SQLSTATE 'PT400' USING MESSAGE = 'Fecha manual inválida para 2026 en la zona horaria del lector';
  END IF;
  -- Mismo orden de bloqueo que el cambio de credencial: dispositivo y empleado.
  PERFORM 1 FROM public.dispositivo WHERE id = p_dispositivo AND estado IS TRUE FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE SQLSTATE 'PT403' USING MESSAGE = 'Lector inactivo'; END IF;

  SELECT * INTO marca FROM public.registro_asistencia
    WHERE id_dispositivo = p_dispositivo AND id_solicitud = p_solicitud;
  IF FOUND THEN
    IF marca.tipo <> p_tipo OR marca.fecha_manual <> es_manual
        OR (es_manual AND marca.fecha_hora <> instante) THEN
      RAISE SQLSTATE 'PT409' USING MESSAGE = 'Solicitud ya utilizada';
    END IF;
    IF marca.estado = 'valida' THEN
      SELECT t.nombre INTO motivo
        FROM public.incidencia i
        JOIN public.tipo_incidencia t ON t.id = i.id_tipo_incidencia
        WHERE i.id_registro_asistencia = marca.id
          AND t.nombre = CASE marca.tipo WHEN 'entrada' THEN 'Retardo' ELSE 'Salida anticipada' END
        LIMIT 1;
    END IF;
  ELSE
    SELECT e.id, h.id INTO empleado_id, horario.id
      FROM public.credencial_huella c JOIN public.empleado e ON e.id = c.id_empleado
      JOIN public.horario h ON h.id = e.id_horario
      WHERE c.id_dispositivo = p_dispositivo AND c.id_plantilla = p_posicion
        AND c.estado IS TRUE AND e.estado IS TRUE AND sha256(c.plantilla) = decode(p_hash,'hex')
      FOR NO KEY UPDATE OF e FOR SHARE OF c;
    IF NOT FOUND THEN
      RAISE SQLSTATE 'PT403' USING MESSAGE = 'Huella sin credencial activa para este lector';
    END IF;
    SELECT h.* INTO STRICT horario FROM public.horario h WHERE h.id = horario.id;
    -- Incluye jornadas vecinas para las marcaciones de ambos lados de medianoche.
    SELECT ventana.numero, ventana.inicio, ventana.fin, ventana.entrada_desde
      INTO periodo, entrada, salida, entrada_desde
      FROM public.ventanas_horario_asistencia(horario, dia - 2, dia + 1, true) AS ventana
      WHERE CASE p_tipo
        WHEN 'entrada' THEN momento >= ventana.entrada_desde AND momento < ventana.fin
        ELSE momento > ventana.inicio AND momento <= ventana.fin
      END
      LIMIT 1;

    IF NOT FOUND THEN
      estado_marca := 'fuera_horario';
      motivo := 'Marcacion fuera de horario';
    ELSIF EXISTS (SELECT 1 FROM public.registro_asistencia a WHERE a.id_empleado = empleado_id
        AND a.periodo_horario = periodo AND a.tipo = p_tipo AND a.estado = 'valida' AND a.fecha_manual = es_manual
        AND a.fecha_hora BETWEEN
          ((CASE p_tipo WHEN 'entrada' THEN entrada_desde ELSE entrada END) AT TIME ZONE p_zona)
          AND (salida AT TIME ZONE p_zona)
        AND a.fecha_hora <> ((CASE p_tipo WHEN 'entrada' THEN salida ELSE entrada END) AT TIME ZONE p_zona)) THEN
      estado_marca := 'duplicada';
      motivo := CASE p_tipo WHEN 'entrada' THEN 'Entrada duplicada' ELSE 'Salida duplicada' END;
    ELSIF p_tipo = 'entrada' AND momento > entrada + interval '10 minutes' THEN
      motivo := 'Retardo';
    ELSIF p_tipo = 'salida' AND momento < salida THEN
      motivo := 'Salida anticipada';
    END IF;

    INSERT INTO public.registro_asistencia
      (id_dispositivo, id_empleado, id_solicitud, tipo, fecha_hora, periodo_horario, origen, estado, fecha_manual)
      VALUES (p_dispositivo, empleado_id, p_solicitud, p_tipo, instante, periodo, 'huella', estado_marca, es_manual)
      RETURNING * INTO marca;
    IF motivo IS NOT NULL THEN
      SELECT id INTO STRICT incidencia_id FROM public.tipo_incidencia WHERE nombre = motivo;
      INSERT INTO public.incidencia
        (id_empleado, id_tipo_incidencia, id_registro_asistencia, periodo_horario, fecha)
        VALUES (empleado_id, incidencia_id, marca.id, periodo, dia);
    END IF;
  END IF;
  RETURN jsonb_build_object(
    'id', marca.id, 'id_solicitud', marca.id_solicitud, 'estado', marca.estado,
    'periodo_horario', marca.periodo_horario, 'fecha_manual', marca.fecha_manual,
    'resultado', CASE motivo
      WHEN 'Retardo' THEN 'retardo'
      WHEN 'Salida anticipada' THEN 'salida_anticipada'
      ELSE marca.estado
    END
  );
END;
$$;

-- Conserva el contrato de las versiones que marcan con la hora del servidor.
CREATE OR REPLACE FUNCTION public.registrar_asistencia_huella(
  p_dispositivo integer, p_solicitud uuid, p_tipo text, p_posicion integer, p_hash text, p_zona text
) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT public.registrar_asistencia_huella_con_fecha(
    p_dispositivo, p_solicitud, p_tipo, p_posicion, p_hash, p_zona, NULL::timestamp
  );
$$;

REVOKE ALL ON FUNCTION public.registrar_asistencia_huella(integer,uuid,text,integer,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_asistencia_huella(integer,uuid,text,integer,text,text)
  TO service_role;
REVOKE ALL ON FUNCTION public.registrar_asistencia_huella_con_fecha(integer,uuid,text,integer,text,text,timestamp)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_asistencia_huella_con_fecha(integer,uuid,text,integer,text,text,timestamp)
  TO service_role;
COMMIT;
