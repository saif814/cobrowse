import { describe, expect, it } from 'vitest';
import {
  NavigationBlockedError, isAllowedAddress, normalizeUserInput, validateUrl, validateUserNavigation,
  type NetPolicy, type Resolver,
} from '../src/security/netguard.js';

const strict: NetPolicy = { allowedAddresses: [], allowedPorts: [80, 443, 8080, 8443] };
const dnsMap = (m: Record<string, string[]>): Resolver => async (h) => {
  const a = m[h];
  if (!a) throw new Error('NXDOMAIN');
  return a.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
};
const blocked = (p: Promise<unknown>) => expect(p).rejects.toThrow(NavigationBlockedError);

describe('address classification', () => {
  const bad4 = ['127.0.0.1', '127.255.255.254', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '0.0.0.0', '100.64.0.1', '224.0.0.1', '240.0.0.1', '255.255.255.255', '192.0.2.1', '198.18.0.1'];
  for (const ip of bad4) it(`blocks IPv4 ${ip}`, () => expect(isAllowedAddress(ip, strict)).toBe(false));

  const bad6 = ['::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '2001:db8::1', '2002:7f00:1::', '64:ff9b::7f00:1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:a9fe:a9fe', '0:0:0:0:0:ffff:192.168.0.1', '2001::1'];
  for (const ip of bad6) it(`blocks IPv6 ${ip}`, () => expect(isAllowedAddress(ip, strict)).toBe(false));

  for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1', '2606:4700:4700::1111', '2a00:1450:4001::200e', '::ffff:8.8.8.8'])
    it(`allows public ${ip}`, () => expect(isAllowedAddress(ip, strict)).toBe(true));

  it('rejects garbage', () => {
    expect(isAllowedAddress('not-an-ip', strict)).toBe(false);
    expect(isAllowedAddress('1.2.3', strict)).toBe(false);
  });
  it('honours the explicit dev exemption for exact addresses only', () => {
    const p: NetPolicy = { allowedAddresses: ['127.0.0.1'], allowedPorts: null };
    expect(isAllowedAddress('127.0.0.1', p)).toBe(true);
    expect(isAllowedAddress('::ffff:127.0.0.1', p)).toBe(true);
    expect(isAllowedAddress('127.0.0.2', p)).toBe(false);
    expect(isAllowedAddress('10.0.0.1', p)).toBe(false);
  });
});

describe('URL validation', () => {
  const dns = dnsMap({ 'example.com': ['93.184.216.34'], 'v6.example': ['2606:4700:4700::1111'] });

  it('accepts ordinary http and https URLs', async () => {
    const t = await validateUrl('https://example.com/a?b=1', strict, dns);
    expect(t.hostname).toBe('example.com');
    expect(t.port).toBe(443);
    await validateUrl('http://example.com:8080/', strict, dns);
    await validateUrl('https://v6.example/', strict, dns);
    await validateUrl('http://8.8.8.8/', strict, dns);
  });

  for (const u of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,<h1>x</h1>', 'chrome://settings', 'about:blank',
    'ftp://example.com/', 'ws://example.com/', 'blob:https://example.com/x', 'view-source:https://example.com'])
    it(`rejects scheme: ${u}`, () => blocked(validateUrl(u, strict, dns)));

  for (const u of ['http://localhost/', 'http://LOCALHOST:8080/', 'http://localhost./', 'http://foo.localhost/', 'http://127.0.0.1/',
    'http://127.1/', 'http://2130706433/', 'http://0x7f.0.0.1/', 'http://0177.0.0.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:7f00:1]/', 'http://169.254.169.254/latest/meta-data/', 'http://metadata.google.internal/', 'http://metadata/',
    'http://10.1.2.3/', 'http://192.168.0.1/', 'http://[fe80::1]/', 'http://printer.local/', 'http://0.0.0.0/', 'http://[::]/'])
    it(`rejects internal target: ${u}`, () => blocked(validateUrl(u, strict, dns)));

  it('rejects embedded credentials, odd ports, overlong and malformed URLs', async () => {
    await blocked(validateUrl('https://user:pw@example.com/', strict, dns));
    await blocked(validateUrl('http://example.com:22/', strict, dns));
    await blocked(validateUrl('http://example.com:6379/', strict, dns));
    await blocked(validateUrl('https://example.com/' + 'a'.repeat(3000), strict, dns));
    await blocked(validateUrl('https://', strict, dns));
    await blocked(validateUrl('', strict, dns));
  });

  it('validates RESOLVED addresses, not just the hostname string (DNS pointing inward)', async () => {
    const evil = dnsMap({ 'evil.example': ['10.0.0.5'], 'meta.example': ['169.254.169.254'], 'lo6.example': ['::1'], 'mapped.example': ['::ffff:127.0.0.1'] });
    for (const h of ['evil.example', 'meta.example', 'lo6.example', 'mapped.example']) await blocked(validateUrl(`https://${h}/`, strict, evil));
  });

  it('rejects when ANY record is private (mixed answers cannot smuggle an internal IP)', async () => {
    const mixed = dnsMap({ 'mixed.example': ['93.184.216.34', '127.0.0.1'] });
    await blocked(validateUrl('https://mixed.example/', strict, mixed));
  });

  it('fails closed on resolver errors and empty answers', async () => {
    await blocked(validateUrl('https://nxdomain.example/', strict, dns));
    await blocked(validateUrl('https://empty.example/', strict, async () => []));
  });

  it('never leaks resolved IPs in the user-facing message', async () => {
    try { await validateUrl('https://evil.example/', strict, dnsMap({ 'evil.example': ['10.9.8.7'] })); } catch (e) {
      expect((e as NavigationBlockedError).reason.includes('10.9.8.7')).toBe(false);
    }
  });

  it('normalises address-bar input', async () => {
    expect(normalizeUserInput('example.com')).toBe('https://example.com');
    expect(normalizeUserInput('  example.com:8080/x ')).toBe('https://example.com:8080/x');
    expect(normalizeUserInput('http://example.com')).toBe('http://example.com');
    expect(normalizeUserInput('javascript:alert(1)')).toBe('javascript:alert(1)');
    expect((await validateUserNavigation('example.com', strict, dns)).url.href).toBe('https://example.com/');
    await blocked(validateUserNavigation('javascript:alert(1)', strict, dns));
    await blocked(validateUserNavigation('localhost:3000', strict, dns));
    await blocked(validateUserNavigation('data:text/html,hi', strict, dns));
  });
});
