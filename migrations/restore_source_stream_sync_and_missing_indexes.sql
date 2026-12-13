-- Restore source-defined stream-server/channel compatibility behavior and missing indexes.
-- The source migration is migrations/improve_stream_servers_and_security.sql.
--
-- IMPORTANT COMPATIBILITY NOTE:
-- The source declares stream_servers.id as UUID. This reconstructed database already
-- contains 287 stream_servers rows whose IDs are non-UUID strings. Keep the live
-- column TEXT to preserve every existing ID and foreign reference. Do not cast it
-- to UUID without a verified original backup and a reviewed ID mapping.

CREATE OR REPLACE FUNCTION public.sync_channel_primary_stream()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  primary_server RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT stream_url INTO primary_server
    FROM public.stream_servers
    WHERE channel_id = OLD.channel_id AND active = true
    ORDER BY sort_order ASC, created_at ASC
    LIMIT 1;

    UPDATE public.channels
    SET stream_url = COALESCE(primary_server.stream_url, '')
    WHERE id = OLD.channel_id;

    RETURN OLD;
  ELSE
    SELECT stream_url INTO primary_server
    FROM public.stream_servers
    WHERE channel_id = NEW.channel_id AND active = true
    ORDER BY sort_order ASC, created_at ASC
    LIMIT 1;

    IF primary_server.stream_url IS NOT NULL THEN
      UPDATE public.channels
      SET stream_url = primary_server.stream_url
      WHERE id = NEW.channel_id;
    END IF;

    RETURN NEW;
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_channel_primary_stream ON public.stream_servers;
CREATE TRIGGER trg_sync_channel_primary_stream
AFTER INSERT OR UPDATE OR DELETE ON public.stream_servers
FOR EACH ROW EXECUTE FUNCTION public.sync_channel_primary_stream();

CREATE INDEX IF NOT EXISTS idx_stream_servers_health_active
  ON public.stream_servers (active, health_status, last_checked_at);

CREATE INDEX IF NOT EXISTS idx_channels_trending_sort
  ON public.channels (is_trending, sort_order ASC)
  WHERE is_trending = true;

CREATE INDEX IF NOT EXISTS idx_movies_is_featured
  ON public.movies (is_featured) WHERE is_featured = true;
CREATE INDEX IF NOT EXISTS idx_movies_is_trending
  ON public.movies (is_trending) WHERE is_trending = true;
CREATE INDEX IF NOT EXISTS idx_movies_daily_views
  ON public.movies (daily_views DESC);
CREATE INDEX IF NOT EXISTS idx_movies_created_at
  ON public.movies (created_at DESC);
