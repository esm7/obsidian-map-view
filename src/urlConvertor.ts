import * as leaflet from 'leaflet';
import { App, Editor, requestUrl, TFile } from 'obsidian';
import { type PluginSettings, type UrlParsingRule } from 'src/settings';
import * as utils from 'src/utils';

function isPrivateOrReservedIpv4(
    a: number,
    b: number,
    c: number,
    d: number,
): boolean {
    if (a > 255 || b > 255 || c > 255 || d > 255) return true;
    return (
        a === 0 || // 0.0.0.0/8
        a === 10 || // 10.0.0.0/8 (RFC1918)
        a === 127 || // 127.0.0.0/8 (loopback)
        (a === 169 && b === 254) || // 169.254.0.0/16 (link-local)
        (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 (RFC1918)
        (a === 192 && b === 0 && c === 0) || // 192.0.0.0/24 (IETF protocol assignments)
        (a === 192 && b === 0 && c === 2) || // 192.0.2.0/24 (TEST-NET-1, RFC 5737)
        (a === 192 && b === 168) || // 192.168.0.0/16 (RFC1918)
        (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 (benchmarking)
        (a === 198 && b === 51 && c === 100) || // 198.51.100.0/24 (TEST-NET-2, RFC 5737)
        (a === 203 && b === 0 && c === 113) || // 203.0.113.0/24 (TEST-NET-3, RFC 5737)
        (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 (shared address space)
        a >= 224 // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved
    );
}

function parseIpv6Groups(address: string): number[] | null {
    const clean = address.split('%')[0].toLowerCase();
    const parts = clean.split('::');
    if (parts.length > 2) return null;

    const expandSide = (side: string): number[] | null => {
        if (!side) return [];
        const tokens = side.split(':');
        const groups: number[] = [];
        for (let i = 0; i < tokens.length; i++) {
            const token = tokens[i];
            if (token.includes('.')) {
                if (i !== tokens.length - 1) return null;
                const ipv4 =
                    /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(token);
                if (!ipv4) return null;
                const octets = ipv4.slice(1).map(Number);
                if (octets.some((o) => o > 255)) return null;
                groups.push((octets[0] << 8) | octets[1]);
                groups.push((octets[2] << 8) | octets[3]);
            } else {
                if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
                groups.push(parseInt(token, 16));
            }
        }
        return groups;
    };

    const left = expandSide(parts[0]);
    if (!left) return null;
    if (parts.length === 1) {
        return left.length === 8 ? left : null;
    }
    const right = expandSide(parts[1]);
    if (!right) return null;
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/**
 * Best-effort client-side guard for user-configured `fetch` URL parsing rules.
 * Enforces HTTPS without embedded credentials and rejects localhost/internal
 * hostnames as well as private, loopback, link-local, site-local, NAT64, 6to4,
 * Teredo, documentation, discard, multicast, and IPv4-embedded reserved IP
 * literals.
 *
 * Security note: Obsidian's `requestUrl` does not expose DNS resolution hooks
 * or a redirect-disable option, so DNS rebinding and server-side HTTP redirects
 * cannot be intercepted here. Users should only configure trusted HTTPS hosts
 * in custom `fetch` rules.
 */
export function parseAndValidateFetchUrl(url: string): URL | null {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return null;
    }
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;

    const rawHost = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    const host =
        rawHost.startsWith('[') && rawHost.endsWith(']')
            ? rawHost.slice(1, -1)
            : rawHost;
    if (!host) return null;

    if (
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host.endsWith('.local') ||
        host.endsWith('.internal') ||
        host.endsWith('.lan') ||
        host.endsWith('.home.arpa') ||
        host.endsWith('.corp') ||
        host.endsWith('.intranet') ||
        host.endsWith('.svc') ||
        host.endsWith('.home') ||
        host.endsWith('.localdomain') ||
        host.endsWith('.private') ||
        host.endsWith('.test') ||
        host.endsWith('.invalid') ||
        host.endsWith('.example') ||
        host.endsWith('.consul') ||
        host.endsWith('.cluster') ||
        host.endsWith('.onion')
    ) {
        return null;
    }

    const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (ipv4Match) {
        const [a, b, c, d] = ipv4Match.slice(1).map(Number);
        return isPrivateOrReservedIpv4(a, b, c, d) ? null : parsed;
    }

    if (host.includes(':')) {
        const groups = parseIpv6Groups(host);
        if (!groups) return null;
        const isUnspecified = groups.every((g) => g === 0); // ::/128
        const isLoopback =
            groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1; // ::1/128
        const isUniqueLocal = (groups[0] & 0xfe00) === 0xfc00; // fc00::/7
        const isLinkLocal = (groups[0] & 0xffc0) === 0xfe80; // fe80::/10
        const isSiteLocal = (groups[0] & 0xffc0) === 0xfec0; // fec0::/10 (deprecated site-local)
        const isMulticast = (groups[0] & 0xff00) === 0xff00; // ff00::/8
        const isNat64WellKnown =
            groups[0] === 0x0064 &&
            groups[1] === 0xff9b &&
            groups[2] === 0 &&
            groups[3] === 0 &&
            groups[4] === 0 &&
            groups[5] === 0; // 64:ff9b::/96 (RFC 6052)
        const isNat64Local =
            groups[0] === 0x0064 &&
            groups[1] === 0xff9b &&
            groups[2] === 0x0001; // 64:ff9b:1::/48 (RFC 8215)
        const is6to4 = groups[0] === 0x2002; // 2002::/16 (RFC 3056)
        const isTeredo = groups[0] === 0x2001 && groups[1] === 0x0000; // 2001:0000::/32 (RFC 4380)
        const isDocumentation = groups[0] === 0x2001 && groups[1] === 0x0db8; // 2001:db8::/32 (RFC 3849)
        const isDiscard =
            groups[0] === 0x0100 &&
            groups[1] === 0 &&
            groups[2] === 0 &&
            groups[3] === 0; // 100::/64 (RFC 6666)
        if (
            isUnspecified ||
            isLoopback ||
            isUniqueLocal ||
            isLinkLocal ||
            isSiteLocal ||
            isMulticast ||
            isNat64WellKnown ||
            isNat64Local ||
            is6to4 ||
            isTeredo ||
            isDocumentation ||
            isDiscard
        ) {
            return null;
        }
        // IPv4-mapped (::ffff:0:0/96), IPv4-compatible (::/96), or IPv4-translated (::ffff:0:0:0/96, RFC 2765)
        const isIpv4Embedded =
            (groups.slice(0, 5).every((g) => g === 0) &&
                (groups[5] === 0xffff || groups[5] === 0)) ||
            (groups.slice(0, 4).every((g) => g === 0) &&
                groups[4] === 0xffff &&
                groups[5] === 0);
        if (isIpv4Embedded) {
            const a = groups[6] >> 8;
            const b = groups[6] & 0xff;
            const c = groups[7] >> 8;
            const d = groups[7] & 0xff;
            if (isPrivateOrReservedIpv4(a, b, c, d)) return null;
        }
        return parsed;
    }

    // Reject single-label hostnames (e.g. "https://nas/...") that can only resolve on local networks
    if (!host.includes('.')) {
        return null;
    }

    return parsed;
}

export type ParsedLocation = {
    location: leaflet.LatLng;
    index: number;
    matchLength: number;
    ruleName: string;
    placeName?: string;
};

/** A class to convert a string (usually a URL) into geolocation format */
export class UrlConvertor {
    private settings: PluginSettings;
    private app: App;

    constructor(app: App, settings: PluginSettings) {
        this.settings = settings;
        this.app = app;
    }

    /**
     * Synchronously check whether the current editor line matches any user-defined URL parsing rule.
     * Never triggers network fetches.
     * @param editor The Obsidian Editor instance to use
     */
    hasMatchInLine(editor: Editor): boolean {
        const cursor = editor.getCursor();
        const line = editor.getLine(cursor.line);
        for (const rule of this.settings.urlParsingRules) {
            try {
                const regexp = new RegExp(rule.regExp, 'g');
                const results = line.matchAll(regexp);
                for (const result of results) {
                    if (rule.ruleType === 'fetch') {
                        const url = result[1];
                        if (url && parseAndValidateFetchUrl(url) !== null) {
                            return true;
                        }
                    } else if (result[1] && result[2]) {
                        const lat =
                            rule.ruleType === 'latLng'
                                ? parseFloat(result[1])
                                : parseFloat(result[2]);
                        const lng =
                            rule.ruleType === 'latLng'
                                ? parseFloat(result[2])
                                : parseFloat(result[1]);
                        if (!Number.isNaN(lat) && !Number.isNaN(lng)) {
                            return true;
                        }
                    }
                }
            } catch {
                // Ignore invalid regex and continue checking remaining rules
            }
        }
        return false;
    }

    /**
     * Get geolocation from an encoded string (a URL, a lat,lng string or a URL to parse).
     * Will try each url parsing rule until one succeeds.
     * The returned value can either be a parsed & ready geolocation, or it can be a promise that still needs
     * to be resolved in the background (in the case of parsing a URL).
     * @param line The string to decode
     */
    parseLocationFromUrl(
        line: string,
    ): ParsedLocation | Promise<ParsedLocation> {
        for (const rule of this.settings.urlParsingRules) {
            try {
                const regexp = new RegExp(rule.regExp, 'g');
                const results = line.matchAll(regexp);
                for (const result of results) {
                    if (rule.ruleType === 'fetch') {
                        const url = result[1];
                        if (!url || url.length <= 0) continue;
                        return this.parseGeolocationWithFetch(
                            url,
                            rule,
                            result.index,
                            result[0].length,
                        );
                    } else {
                        return {
                            location:
                                rule.ruleType === 'latLng'
                                    ? new leaflet.LatLng(
                                          parseFloat(result[1]),
                                          parseFloat(result[2]),
                                      )
                                    : new leaflet.LatLng(
                                          parseFloat(result[2]),
                                          parseFloat(result[1]),
                                      ),
                            index: result.index,
                            matchLength: result[0].length,
                            ruleName: rule.name,
                        };
                    }
                }
            } catch {
                // Ignore invalid regex or match and continue checking remaining rules
            }
        }
        return null;
    }

    async parseGeolocationWithFetch(
        url: string,
        rule: UrlParsingRule,
        userTextMatchIndex: number,
        userTextMatchLength: number,
    ): Promise<ParsedLocation> {
        const parsed = parseAndValidateFetchUrl(url);
        if (!parsed) {
            let reason = 'unsafe or invalid URL';
            try {
                const candidate = new URL(url);
                if (candidate.protocol !== 'https:') {
                    reason = `non-HTTPS protocol (${candidate.protocol})`;
                } else {
                    reason = `disallowed host (${candidate.hostname})`;
                }
            } catch {
                // Keep default reason for malformed URLs
            }
            console.warn(
                `Map View: blocked custom fetch rule "${rule.name}" (${reason}). Custom fetch rules require a public HTTPS URL.`,
            );
            return null;
        }
        const response = await requestUrl({ url: parsed.toString() });
        const urlContent = response.text;
        const contentMatch = urlContent.match(rule.contentParsingRegExp);
        if (!contentMatch) return null;
        let geolocation: leaflet.LatLng = null;
        // TODO: Experimental, possibly unfinished code!
        if (rule.contentType === 'latLng' && contentMatch.length > 2)
            geolocation = new leaflet.LatLng(
                parseFloat(contentMatch[1]),
                parseFloat(contentMatch[2]),
            );
        else if (rule.contentType === 'lngLat' && contentMatch.length > 2)
            geolocation = new leaflet.LatLng(
                parseFloat(contentMatch[2]),
                parseFloat(contentMatch[1]),
            );
        else if (rule.contentType === 'googlePlace') {
            const placeName = contentMatch[1];
            if (this.settings.debug)
                console.debug('Google Place search:', placeName);
            // TODO work in progress
            // const places = await googlePlacesSearch(placeName, this.settings);
            // if (places && places.length > 0) geolocation = places[0].location;
        }
        if (geolocation)
            return {
                location: geolocation,
                index: userTextMatchIndex,
                matchLength: userTextMatchLength,
                ruleName: rule.name,
            };
        return null;
    }

    /**
     * Replace the text at the cursor location with a geo link
     * @param editor The Obsidian Editor instance
     */
    async convertUrlAtCursorToGeolocation(editor: Editor, file: TFile) {
        const cursor = editor.getCursor();
        const result = this.parseLocationFromUrl(editor.getLine(cursor.line));
        let geolocation: ParsedLocation;
        if (result instanceof Promise) geolocation = await result;
        else geolocation = result;
        if (geolocation)
            await utils.insertLocationToEditor(
                this.app,
                geolocation.location,
                editor,
                file,
                this.settings,
                { line: cursor.line, ch: geolocation.index },
                geolocation.matchLength,
            );
    }
}
