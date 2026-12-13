import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { createServiceRoleSupabaseClient, requireAdmin } from '../../../../../utils/server-supabase';

export const runtime = 'nodejs';

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const ALLOWED_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};

export async function POST(request: Request) {
  const denied = requireAdmin(request);
  if (denied) return denied;

  try {
    const form = await request.formData();
    const file = form.get('file');

    if (!(file instanceof File)) {
      return NextResponse.json({ success: false, error: 'Image file is required' }, { status: 400 });
    }
    if (!ALLOWED_TYPES.has(file.type)) {
      return NextResponse.json({ success: false, error: 'Unsupported image format' }, { status: 415 });
    }
    if (file.size <= 0 || file.size > MAX_FILE_SIZE) {
      return NextResponse.json({ success: false, error: 'Image must be between 1 byte and 10 MB' }, { status: 413 });
    }

    const supabase = createServiceRoleSupabaseClient();
    const objectPath = `${randomUUID()}.${EXTENSIONS[file.type]}`;
    const { error } = await supabase.storage
      .from('hero-banners')
      .upload(objectPath, file, {
        cacheControl: '3600',
        contentType: file.type,
        upsert: false,
      });

    if (error) {
      return NextResponse.json({ success: false, error: 'Storage upload failed' }, { status: 502 });
    }

    const { data } = supabase.storage.from('hero-banners').getPublicUrl(objectPath);
    return NextResponse.json({ success: true, publicUrl: data.publicUrl });
  } catch {
    return NextResponse.json({ success: false, error: 'Unable to upload banner image' }, { status: 500 });
  }
}
