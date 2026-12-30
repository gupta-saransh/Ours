import type { VercelRequest } from '@vercel/node';

/** Where the app says it is running (the X-Client header, see src/lib/api.ts). */
const APP_KINDS: Record<string, string> = {
  'home-screen': 'home screen app',
  'android-app': 'Ribbon app',
  'ios-app': 'Ribbon app',
};

function header(req: VercelRequest, name: string): string {
  const raw = req.headers?.[name];
  return (Array.isArray(raw) ? raw[0] : raw) ?? '';
}

/** "iPhone, home screen app" / "Windows, Chrome". Something a person recognises. */
export function describeDevice(userAgent: string, client = ''): string {
  const ua = userAgent;
  const hardware =
    client === 'android-app' || /Android/i.test(ua)
      ? 'Android'
      : /iPad/.test(ua)
        ? 'iPad'
        : client === 'ios-app' || /iPhone|iPod/.test(ua)
          ? 'iPhone'
          : /Windows/.test(ua)
            ? 'Windows'
            : /Macintosh|Mac OS X/.test(ua)
              ? 'Mac'
              : /CrOS/.test(ua)
                ? 'Chromebook'
                : /Linux/.test(ua)
                  ? 'Linux'
                  : 'Unknown device';
  // Order matters: Edge, Samsung and Chrome all also claim to be Safari.
  const browser = /EdgA?\/|EdgiOS/.test(ua)
    ? 'Edge'
    : /SamsungBrowser/.test(ua)
      ? 'Samsung Internet'
      : /Firefox|FxiOS/.test(ua)
        ? 'Firefox'
        : /Chrome|CriOS/.test(ua)
          ? 'Chrome'
          : /Safari/.test(ua)
            ? 'Safari'
            : '';
  const app = APP_KINDS[client] ?? browser;
  return app ? `${hardware}, ${app}` : hardware;
}

export function deviceOf(req: VercelRequest): string {
  return describeDevice(header(req, 'user-agent'), header(req, 'x-client'));
}

/** Rough "City, CC" from Vercel's own geolocation headers. Null when unknown (or local). */
export function placeOf(req: VercelRequest): string | null {
  let city = header(req, 'x-vercel-ip-city');
  try {
    city = decodeURIComponent(city);
  } catch {
    // Not percent-encoded after all: use it as it came.
  }
  const place = [city, header(req, 'x-vercel-ip-country')].filter(Boolean).join(', ');
  return place ? place.slice(0, 80) : null;
}
