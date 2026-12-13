INSERT INTO storage.buckets (id, name, public)
VALUES ('hero-banners', 'hero-banners', true)
ON CONFLICT (id) DO UPDATE SET public = true;

DROP POLICY IF EXISTS "Public read hero-banners storage" ON storage.objects;
CREATE POLICY "Public read hero-banners storage"
ON storage.objects FOR SELECT
TO anon, authenticated
USING (bucket_id = 'hero-banners');

-- Writes remain server-side via service_role; do not recreate the source's
-- anonymous INSERT/UPDATE/DELETE policies.
