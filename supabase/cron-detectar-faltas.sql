-- Habilitar Supabase Cron y pg_net antes de ejecutar.
-- En Vault, guardar la URL HTTPS del proyecto en asistencia_project_url
-- y el mismo secreto de la Edge Function en asistencia_cron_secret.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM vault.decrypted_secrets
      WHERE name = 'asistencia_project_url' AND decrypted_secret LIKE 'https://%'
  ) OR NOT EXISTS (
    SELECT 1 FROM vault.decrypted_secrets
      WHERE name = 'asistencia_cron_secret' AND length(decrypted_secret) >= 32
  ) THEN
    RAISE EXCEPTION 'Configura asistencia_project_url y asistencia_cron_secret en Vault';
  END IF;
END;
$$;

SELECT cron.schedule(
  'detectar-faltas-asistencia',
  '*/5 * * * *',
  $cron$
  SELECT net.http_post(
    url := (
      SELECT rtrim(decrypted_secret, '/') FROM vault.decrypted_secrets WHERE name = 'asistencia_project_url'
    ) || '/functions/v1/detectar-faltas',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (
        SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'asistencia_cron_secret'
      )
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 20000
  ) AS solicitud;
  $cron$
);
