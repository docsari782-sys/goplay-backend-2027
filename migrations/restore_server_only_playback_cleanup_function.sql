CREATE OR REPLACE FUNCTION public.cleanup_old_playback_events()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  DELETE FROM public.channel_playback_events
  WHERE hour_bucket < NOW() - INTERVAL '7 days';
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_old_playback_events() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_old_playback_events() TO service_role;
