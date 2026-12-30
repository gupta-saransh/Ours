import { describe, expect, it } from 'vitest';
import { describeDevice, placeOf } from './device';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

describe('describeDevice', () => {
  it('tells the home-screen app from Safari on the same phone', () => {
    expect(describeDevice(IPHONE, 'browser')).toBe('iPhone, Safari');
    expect(describeDevice(IPHONE, 'home-screen')).toBe('iPhone, home screen app');
  });
  it('names browsers that all claim to be Safari', () => {
    expect(describeDevice(WINDOWS)).toBe('Windows, Chrome');
    expect(describeDevice(`${WINDOWS} Edg/140.0`)).toBe('Windows, Edge');
  });
  it('knows the native app, whose user agent says nothing', () => {
    expect(describeDevice('okhttp/4.12.0', 'android-app')).toBe('Android, Ribbon app');
  });
  it('admits when it does not know', () => {
    expect(describeDevice('curl/8')).toBe('Unknown device');
  });
});

describe('placeOf', () => {
  const at = (headers: object) => placeOf({ headers } as any);
  it('decodes the city', () => {
    expect(at({ 'x-vercel-ip-city': 'S%C3%A3o%20Paulo', 'x-vercel-ip-country': 'BR' })).toBe('São Paulo, BR');
  });
  it('is nothing when the network says nothing', () => {
    expect(at({})).toBeNull();
  });
});
