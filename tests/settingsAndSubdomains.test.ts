import { describe, expect, it } from 'vitest';
import { stateFromParsedUrl } from '../src/mapState';
import { sanitizeCssColor } from '../src/markerIcons';
import {
    DEFAULT_SETTINGS,
    getTileAttribution,
    getTileSubdomains,
} from '../src/settings';
import {
    formatRedactedError,
    joinVaultPath,
    resolveJsonPath,
    scrubApiKeys,
} from '../src/utils';

describe('DEFAULT_SETTINGS.mapSources', () => {
    it('preserves the upstream CartoDB Voyager default tile source', () => {
        expect(DEFAULT_SETTINGS.mapSources).toEqual([
            {
                name: 'CartoDB',
                urlLight:
                    'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
                preset: true,
            },
        ]);
    });
});

describe('getTileSubdomains', () => {
    it('returns a/b/c for CartoDB, OpenTopoMap, OSM, and non-Google domains mentioning google.com', () => {
        expect(
            getTileSubdomains(
                'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
            ),
        ).toEqual(['a', 'b', 'c']);
        expect(
            getTileSubdomains(
                'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=USER_KEY',
            ),
        ).toEqual(['a', 'b', 'c']);
        expect(
            getTileSubdomains(
                'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
            ),
        ).toEqual(['a', 'b', 'c']);
        expect(
            getTileSubdomains(
                'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
            ),
        ).toEqual(['a', 'b', 'c']);
        expect(
            getTileSubdomains('https://{s}.notgoogle.com/{z}/{x}/{y}.png'),
        ).toEqual(['a', 'b', 'c']);
        expect(
            getTileSubdomains(
                'https://{s}.example.com/{z}/{x}/{y}.png?ref=google.com',
            ),
        ).toEqual(['a', 'b', 'c']);
    });

    it('returns 0..3 for prefixed Google templates (mt{s}, mts{s}, khms{s}) and mt0..mt3 for bare {s}.google templates', () => {
        expect(
            getTileSubdomains(
                'https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}',
            ),
        ).toEqual(['0', '1', '2', '3']);
        expect(
            getTileSubdomains(
                'https://mts{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}',
            ),
        ).toEqual(['0', '1', '2', '3']);
        expect(
            getTileSubdomains(
                'https://khms{s}.google.com/kh/v=908?x={x}&y={y}&z={z}',
            ),
        ).toEqual(['0', '1', '2', '3']);
        expect(
            getTileSubdomains(
                'https://{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}',
            ),
        ).toEqual(['mt0', 'mt1', 'mt2', 'mt3']);
        expect(
            getTileSubdomains(
                'https://{s}.googleapis.com/vt/lyrs=m&x={x}&y={y}&z={z}',
            ),
        ).toEqual(['mt0', 'mt1', 'mt2', 'mt3']);
        expect(
            getTileSubdomains(
                'https://mt{s}.google.cn/vt/lyrs=m&x={x}&y={y}&z={z}',
            ),
        ).toEqual(['0', '1', '2', '3']);
        expect(
            getTileSubdomains(
                'https://{s}.google.cn/vt/lyrs=m&x={x}&y={y}&z={z}',
            ),
        ).toEqual(['mt0', 'mt1', 'mt2', 'mt3']);
    });

    it('does not apply Google mt{s} subdomain logic to non-Google hosts', () => {
        expect(
            getTileSubdomains('https://mt{s}.example.com/{z}/{x}/{y}.png'),
        ).toEqual(['a', 'b', 'c']);
    });
});

describe('getTileAttribution', () => {
    it('returns hostname-matched attribution for CartoDB, OSM, OpenTopoMap, and Esri', () => {
        expect(
            getTileAttribution(
                'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
            ),
        ).toContain('OpenStreetMap');
        expect(
            getTileAttribution(
                'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
            ),
        ).toContain('CARTO');
        expect(
            getTileAttribution(
                '//a.basemaps.cartocdn.com./dark_all/{z}/{x}/{y}.png',
            ),
        ).toContain('CARTO');
        expect(
            getTileAttribution(
                'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
            ),
        ).toContain('OpenStreetMap');
        expect(
            getTileAttribution(
                'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
            ),
        ).toContain('OpenTopoMap');
        expect(
            getTileAttribution(
                'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
            ),
        ).toContain('Esri');
    });

    it('returns empty string for spoofed, unrelated, or invalid tile URLs', () => {
        expect(
            getTileAttribution(
                'https://tiles.example.com/openstreetmap.org/{z}/{x}/{y}.png',
            ),
        ).toBe('');
        expect(
            getTileAttribution(
                'https://notcartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png',
            ),
        ).toBe('');
        expect(getTileAttribution('not a valid url')).toBe('');
    });
});

describe('Security & hardening invariants', () => {
    it('blocks CSS injection in sanitizeCssColor while permitting valid colors', () => {
        expect(sanitizeCssColor('#ff00aa')).toBe('#ff00aa');
        expect(sanitizeCssColor('steelblue')).toBe('steelblue');
        expect(sanitizeCssColor('orange-dark')).toBe('orange-dark');
        expect(sanitizeCssColor('rgb(10, 20, 30)')).toBe('rgb(10, 20, 30)');
        expect(sanitizeCssColor('rgba(10, 20, 30, 1.0)')).toBe(
            'rgba(10, 20, 30, 1.0)',
        );
        expect(sanitizeCssColor('rgb(10 20 30)')).toBe('rgb(10 20 30)');
        expect(sanitizeCssColor('rgb(10 20 30 / 0.5)')).toBe(
            'rgb(10 20 30 / 0.5)',
        );
        expect(sanitizeCssColor('rgb(10 20 30 / 50%)')).toBe(
            'rgb(10 20 30 / 50%)',
        );
        expect(sanitizeCssColor('hsl(120 50% 50% / 1.0)')).toBe(
            'hsl(120 50% 50% / 1.0)',
        );
        expect(sanitizeCssColor('oklch(62.8% 0.258 29.23)')).toBe(
            'oklch(62.8% 0.258 29.23)',
        );
        expect(sanitizeCssColor('hwb(194 0% 0% / 0.5)')).toBe(
            'hwb(194 0% 0% / 0.5)',
        );
        expect(sanitizeCssColor('var(--text-accent)')).toBe(
            'var(--text-accent)',
        );
        expect(sanitizeCssColor('var(--color-blue, #00f)')).toBe(
            'var(--color-blue, #00f)',
        );
        expect(
            sanitizeCssColor(
                'red; background-image: url(https://evil.example/leak)',
            ),
        ).toBe('');
        expect(
            sanitizeCssColor('var(--x, url(https://evil.example/leak))'),
        ).toBe('');
        expect(sanitizeCssColor('expression(alert(1))')).toBe('');
        expect(sanitizeCssColor('red" onclick="alert(1)')).toBe('');
    });

    it('blocks prototype traversal in resolveJsonPath', () => {
        const obj = { nested: { safe: 'ok' } };
        expect(resolveJsonPath(obj, 'nested.safe')).toBe('ok');
        expect(resolveJsonPath(obj, '__proto__.toString')).toBeUndefined();
        expect(resolveJsonPath(obj, 'constructor.prototype')).toBeUndefined();
    });

    it('normalizes nested vault paths safely in joinVaultPath', () => {
        expect(joinVaultPath('Trips/2026', 'note.md')).toBe(
            'Trips/2026/note.md',
        );
        expect(joinVaultPath('', 'note.md')).toBe('note.md');
    });

    it('returns null instead of NaN for malformed numeric URL params', () => {
        const state = stateFromParsedUrl({
            mapZoom: 'abc',
            centerLat: 'not-a-number',
            chosenMapSource: 'xyz',
        });
        expect(state.mapZoom).toBeNull();
        expect(state.mapCenter).toBeNull();
        expect(state.chosenMapSource).toBeNull();
    });

    it('scrubs API keys (raw, URL-encoded, and query params) from error strings', () => {
        const secret = 'SUPER+SECRET/123=';
        const encoded = encodeURIComponent(secret);
        const scrubbed = scrubApiKeys(
            `Request failed: https://graphhopper.com/api/1/route?key=${encoded}&profile=car raw=${secret}`,
            [secret],
        );
        expect(scrubbed).not.toContain(secret);
        expect(scrubbed).not.toContain(encoded);
        expect(scrubbed).toContain('[REDACTED]');

        const errText = formatRedactedError(
            new Error(`Failed with api_key=${secret}`),
            [secret],
        );
        expect(errText).not.toContain(secret);
        expect(errText).toContain('[REDACTED]');
    });
});
