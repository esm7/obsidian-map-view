import { describe, expect, it } from 'vitest';
import {
    DEFAULT_SETTINGS,
    getTileAttribution,
    getTileSubdomains,
} from '../src/settings';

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
