import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('src/mapContainer', () => ({ MapContainer: class {} }));
vi.mock('src/main', () => ({ default: class {} }));
vi.mock('src/locationSearchDialog', () => ({ LocationSearchDialog: class {} }));
vi.mock('src/markerSelectDialog', () => ({ getMarkerFromUser: vi.fn() }));
vi.mock('src/svelte', () => ({ SvelteModal: class {} }));
vi.mock('src/components/ImportDialog.svelte', () => ({ default: {} }));
vi.mock('src/components/TextBoxDialog.svelte', () => ({ default: {} }));

import { openSafeExternalUrl } from 'src/menus';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('openSafeExternalUrl', () => {
    const allowedUrls: Array<[string, string]> = [
        ['HTTPS', 'https://maps.google.com/?q=52.52,13.405'],
        ['HTTP', 'http://maps.example.com/?q=52.52,13.405'],
        ['geo URI', 'geo:52.52,13.405'],
        ['Google Maps iOS scheme', 'comgooglemaps://?q=52.52,13.405'],
        ['Waze scheme', 'waze://?ll=52.52,13.405&navigate=yes'],
        ['Organic Maps scheme', 'om://map?v=1&ll=52.52,13.405&n=Berlin'],
        ['Apple Maps scheme', 'maps://?q=52.52,13.405'],
        ['OsmAnd scheme', 'osmand.api://show_map?lat=52.52&lon=13.405'],
    ];

    it.each(allowedUrls)('allows %s (%s)', (_label, url) => {
        const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
        expect(openSafeExternalUrl(url)).toBe(true);
        expect(openSpy).toHaveBeenCalledWith(
            new URL(url).href,
            '_blank',
            'noopener,noreferrer',
        );
    });

    const blockedUrls: Array<[string, string]> = [
        ['javascript scheme', 'javascript:alert(1)'],
        ['uppercase JAVASCRIPT scheme', 'JAVASCRIPT:alert(1)'],
        ['data scheme', 'data:text/html,<script>alert(1)</script>'],
        ['vbscript scheme', 'vbscript:msgbox(1)'],
        ['blob scheme', 'blob:https://example.com/1234'],
        ['file scheme', 'file:///etc/passwd'],
        ['chrome scheme', 'chrome://settings'],
        ['about scheme', 'about:blank'],
        ['malformed URL', 'not a valid url'],
    ];

    it.each(blockedUrls)('blocks %s (%s)', (_label, url) => {
        const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
        expect(openSafeExternalUrl(url)).toBe(false);
        expect(openSpy).not.toHaveBeenCalled();
    });
});
