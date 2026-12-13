REVOKE ALL ON FUNCTION public.sync_channel_primary_stream() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_channel_primary_stream() TO service_role;
