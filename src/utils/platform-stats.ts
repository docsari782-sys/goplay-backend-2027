export type DevicePlatform = 'android_tv' | 'android' | 'ios' | 'web' | 'other';

export interface PlatformStat {
  name: string;
  key: DevicePlatform;
  count: number;
  pct: number;
  color: string;
  barColor: string;
}

export function classifyDevicePlatform(osVersion?: string | null): DevicePlatform {
  const os = (osVersion || '').toLowerCase();
  if (os.includes('android tv')) return 'android_tv';
  if (os.includes('android')) return 'android';
  if (os.includes('ios') || os.includes('iphone') || os.includes('ipad')) return 'ios';
  if (os.includes('web') || os.includes('chrome') || os.includes('safari') || os.includes('firefox')) return 'web';
  return 'other';
}

export function computePlatformStats(
  users: ReadonlyArray<{ os_version?: string | null }>,
): PlatformStat[] {
  let androidTv = 0;
  let android = 0;
  let ios = 0;
  let web = 0;
  let other = 0;

  users.forEach((u) => {
    switch (classifyDevicePlatform(u.os_version)) {
      case 'android_tv':
        androidTv++;
        break;
      case 'android':
        android++;
        break;
      case 'ios':
        ios++;
        break;
      case 'web':
        web++;
        break;
      default:
        other++;
        break;
    }
  });

  const total = users.length || 1;
  return [
    { name: 'Android TV', key: 'android_tv', count: androidTv, pct: Math.round((androidTv / total) * 100), color: 'bg-amber-500', barColor: '#f59e0b' },
    { name: 'Android', key: 'android', count: android, pct: Math.round((android / total) * 100), color: 'bg-emerald-500', barColor: '#10b981' },
    { name: 'iOS', key: 'ios', count: ios, pct: Math.round((ios / total) * 100), color: 'bg-sky-500', barColor: '#0ea5e9' },
    { name: 'Web Client', key: 'web', count: web, pct: Math.round((web / total) * 100), color: 'bg-purple-500', barColor: '#a855f7' },
    { name: 'Others', key: 'other', count: other, pct: Math.round((other / total) * 100), color: 'bg-zinc-500', barColor: '#71717a' },
  ];
}
