import { App } from 'obsidian';
import { DEFAULT_SETTINGS } from 'src/settings';
import { parseAndValidateFetchUrl, UrlConvertor } from 'src/urlConvertor';
import { describe, expect, it, vi } from 'vitest';

describe('parseAndValidateFetchUrl', () => {
    const blockedCases: Array<[string, string]> = [
        // Malformed and non-HTTPS schemes
        ['malformed URL', 'not-a-url'],
        ['empty string', ''],
        ['HTTP scheme', 'http://example.com'],
        ['file scheme', 'file:///etc/passwd'],
        ['javascript scheme', 'javascript:alert(1)'],

        // Embedded credentials
        ['username and password', 'https://user:pass@example.com/'],
        ['username only', 'https://user@example.com/'],
        ['password only', 'https://:pass@example.com/'],

        // Private, loopback, and reserved IPv4 literals
        ['IPv4 loopback', 'https://127.0.0.1/'],
        ['IPv4 RFC1918 10/8', 'https://10.0.0.1/'],
        ['IPv4 RFC1918 172.16/12', 'https://172.16.0.1/'],
        ['IPv4 RFC1918 192.168/16', 'https://192.168.1.1/'],
        ['IPv4 link-local metadata', 'https://169.254.169.254/'],
        ['IPv4 CGNAT shared space', 'https://100.64.0.1/'],
        ['IPv4 IETF protocol assignments', 'https://192.0.0.1/'],
        ['IPv4 TEST-NET-1 documentation (RFC 5737)', 'https://192.0.2.1/'],
        ['IPv4 benchmarking', 'https://198.18.0.1/'],
        ['IPv4 TEST-NET-2 documentation (RFC 5737)', 'https://198.51.100.1/'],
        ['IPv4 TEST-NET-3 documentation (RFC 5737)', 'https://203.0.113.1/'],
        ['IPv4 multicast', 'https://224.0.0.1/'],
        ['IPv4 broadcast', 'https://255.255.255.255/'],
        ['IPv4 unspecified', 'https://0.0.0.0/'],

        // Alternative IPv4 encodings (normalized by WHATWG URL parser)
        ['decimal IPv4 loopback', 'https://2130706433/'],
        ['hex IPv4 loopback', 'https://0x7f000001/'],
        ['octal IPv4 loopback', 'https://0177.0.0.1/'],

        // Reserved, local, and transitional IPv6 literals
        ['IPv6 loopback', 'https://[::1]/'],
        ['IPv6 unspecified', 'https://[::]/'],
        ['IPv6 link-local', 'https://[fe80::1]/'],
        ['IPv6 unique local fc00::/7', 'https://[fc00::1]/'],
        ['IPv6 unique local fd00::/8', 'https://[fd00::1]/'],
        ['IPv6 deprecated site-local fec0::/10', 'https://[fec0::1]/'],
        ['IPv6 deprecated site-local upper edge', 'https://[feff::1]/'],
        ['IPv6 multicast', 'https://[ff02::1]/'],
        ['IPv6 IPv4-compatible loopback', 'https://[::127.0.0.1]/'],
        ['IPv6 IPv4-mapped loopback', 'https://[::ffff:127.0.0.1]/'],
        ['IPv6 IPv4-mapped RFC1918', 'https://[::ffff:10.0.0.1]/'],
        ['IPv6 IPv4-mapped TEST-NET-1', 'https://[::ffff:192.0.2.1]/'],
        ['IPv6 IPv4-translated loopback', 'https://[::ffff:0:127.0.0.1]/'],
        ['IPv6 IPv4-translated RFC1918', 'https://[::ffff:0:10.0.0.1]/'],
        ['IPv6 NAT64 well-known prefix', 'https://[64:ff9b::127.0.0.1]/'],
        ['IPv6 NAT64 local-use prefix', 'https://[64:ff9b:1::1]/'],
        ['IPv6 6to4 prefix', 'https://[2002:7f00:0001::]/'],
        ['IPv6 Teredo prefix', 'https://[2001:0::1]/'],
        ['IPv6 documentation prefix', 'https://[2001:db8::1]/'],
        ['IPv6 discard-only prefix', 'https://[100::1]/'],

        // Single-label, localhost, and internal/reserved suffixes
        ['single-label hostname', 'https://nas/'],
        ['single-label hostname with trailing dot', 'https://nas./'],
        ['localhost with trailing dot', 'https://localhost./'],
        ['localhost subdomain', 'https://foo.localhost/'],
        ['.local suffix', 'https://foo.local/'],
        ['.internal suffix', 'https://metadata.google.internal/'],
        ['.lan suffix', 'https://router.lan/'],
        ['.home.arpa suffix', 'https://box.home.arpa/'],
        ['.corp suffix', 'https://int.corp/'],
        ['.intranet suffix', 'https://app.intranet/'],
        ['.svc suffix', 'https://kubernetes.default.svc/'],
        ['.home suffix', 'https://router.home/'],
        ['.localdomain suffix', 'https://foo.localdomain/'],
        ['.private suffix', 'https://printer.private/'],
        ['.test suffix', 'https://x.test/'],
        ['.invalid suffix', 'https://x.invalid/'],
        ['.example suffix', 'https://x.example/'],
        ['.example suffix with trailing dot', 'https://x.example./'],
        ['.consul suffix', 'https://service.consul/'],
        ['.cluster suffix', 'https://node.cluster/'],
        ['.onion suffix', 'https://hidden.onion/'],
    ];

    it.each(blockedCases)('blocks %s (%s)', (_label, url) => {
        expect(parseAndValidateFetchUrl(url)).toBeNull();
    });

    const allowedCases: Array<[string, string]> = [
        ['Google Maps HTTPS URL', 'https://maps.google.com/maps?q=1,2'],
        ['example.com (not .example TLD)', 'https://example.com/path'],
        ['public IPv4 literal', 'https://8.8.8.8/test'],
        ['IPv4 just below 172.16/12', 'https://172.15.0.1/test'],
        ['IPv4 just above 172.31/12', 'https://172.32.0.1/test'],
        ['public IPv6 literal', 'https://[2606:4700::1111]/test'],
        ['IPv4-mapped public IPv4', 'https://[::ffff:8.8.8.8]/test'],
        ['IPv4-translated public IPv4', 'https://[::ffff:0:8.8.8.8]/test'],
    ];

    it.each(allowedCases)('allows %s (%s)', (_label, url) => {
        const result = parseAndValidateFetchUrl(url);
        expect(result).toBeInstanceOf(URL);
        expect(result?.href).toBe(new URL(url).href);
    });
});

describe('UrlConvertor.parseGeolocationWithFetch', () => {
    it('logs a clear warning when an http:// custom fetch rule is blocked', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const convertor = new UrlConvertor(new App(), DEFAULT_SETTINGS);
            const result = await convertor.parseGeolocationWithFetch(
                'http://example.com/place?secret=123',
                {
                    name: 'My Custom Rule',
                    regExp: '(http://\\S+)',
                    ruleType: 'fetch',
                    contentParsingRegExp: '([0-9.-]+),([0-9.-]+)',
                    contentType: 'latLng',
                    preset: false,
                },
                0,
                35,
            );
            expect(result).toBeNull();
            expect(warnSpy).toHaveBeenCalledWith(
                expect.stringContaining('non-HTTPS protocol (http:)'),
            );
            expect(warnSpy).not.toHaveBeenCalledWith(
                expect.stringContaining('secret=123'),
            );
        } finally {
            warnSpy.mockRestore();
        }
    });
});
