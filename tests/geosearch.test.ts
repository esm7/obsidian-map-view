import * as leaflet from 'leaflet';
import * as obsidian from 'obsidian';
import {
    GeoSearcher,
    googleGeocodingSearch,
    googlePlacesSearch,
} from 'src/geosearch';
import { DEFAULT_SETTINGS, type PluginSettings } from 'src/settings';
import { afterEach, describe, expect, it, vi } from 'vitest';

function makeSettings(overrides: Partial<PluginSettings> = {}): PluginSettings {
    return {
        ...DEFAULT_SETTINGS,
        searchProvider: 'google',
        geocodingApiKey: 'TEST_GOOGLE_KEY_123456',
        useGooglePlacesNew2025: false,
        ...overrides,
    };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('GeoSearcher.search', () => {
    it('does not short-circuit address queries containing "number, number"', async () => {
        const requestUrlSpy = vi
            .spyOn(obsidian, 'requestUrl')
            .mockResolvedValue({
                status: 200,
                text: JSON.stringify({
                    status: 'OK',
                    results: [
                        {
                            formatted_address:
                                'Hauptstraße 5, 10115 Berlin, Germany',
                            geometry: {
                                location: { lat: 52.5326, lng: 13.3849 },
                            },
                        },
                    ],
                }),
            } as any);

        const searcher = new GeoSearcher(new obsidian.App(), makeSettings());
        const results = await searcher.search('Hauptstraße 5, 10115 Berlin');

        expect(requestUrlSpy).toHaveBeenCalledTimes(1);
        expect(results.some((r) => r.resultType === 'url')).toBe(true);
        const searchResult = results.find(
            (r) => r.resultType === 'searchResult',
        );
        expect(searchResult).toBeDefined();
        expect(searchResult?.name).toBe('Hauptstraße 5, 10115 Berlin, Germany');
        expect(searchResult?.location.lat).toBeCloseTo(52.5326);
        expect(searchResult?.location.lng).toBeCloseTo(13.3849);
    });

    it('does not treat out-of-range numeric pairs like "12, 1000" as raw coordinates', async () => {
        const requestUrlSpy = vi
            .spyOn(obsidian, 'requestUrl')
            .mockResolvedValue({
                status: 200,
                text: JSON.stringify({
                    status: 'OK',
                    results: [
                        {
                            formatted_address: '12, 1000 Brussels, Belgium',
                            geometry: {
                                location: { lat: 50.8503, lng: 4.3517 },
                            },
                        },
                    ],
                }),
            } as any);

        const searcher = new GeoSearcher(new obsidian.App(), makeSettings());
        const results = await searcher.search('12, 1000');

        expect(requestUrlSpy).toHaveBeenCalledTimes(1);
        expect(
            results.some(
                (r) =>
                    r.resultType === 'searchResult' &&
                    r.name === '12, 1000 Brussels, Belgium',
            ),
        ).toBe(true);
    });

    it('short-circuits raw coordinates, URLs, geo: URIs, and markdown geolinks without calling external geocoders', async () => {
        const requestUrlSpy = vi.spyOn(obsidian, 'requestUrl');
        const requestSpy = vi.spyOn(obsidian, 'request');

        const searcher = new GeoSearcher(
            new obsidian.App(),
            makeSettings({ useGooglePlacesNew2025: false }),
        );

        const rawCoords = await searcher.search('52.52, 13.405');
        expect(rawCoords).toHaveLength(1);
        expect(rawCoords[0].resultType).toBe('url');
        expect(rawCoords[0].location.lat).toBeCloseTo(52.52);
        expect(rawCoords[0].location.lng).toBeCloseTo(13.405);

        const geoUri = await searcher.search('geo:52.52,13.405');
        expect(geoUri).toHaveLength(1);
        expect(geoUri[0].resultType).toBe('url');

        const httpUrl = await searcher.search(
            'https://example.com/unknown-map-url',
        );
        expect(httpUrl).toHaveLength(0);

        const markdownLink = await searcher.search(
            '[Berlin](geo:52.52,13.405)',
        );
        expect(markdownLink).toHaveLength(1);
        expect(markdownLink[0].resultType).toBe('url');

        const searcherNoRules = new GeoSearcher(
            new obsidian.App(),
            makeSettings({ urlParsingRules: [] }),
        );
        const fallbackCoords = await searcherNoRules.search('52.52, 13.405');
        expect(fallbackCoords).toHaveLength(1);
        expect(fallbackCoords[0].location.lat).toBeCloseTo(52.52);
        expect(fallbackCoords[0].location.lng).toBeCloseTo(13.405);

        expect(requestUrlSpy).not.toHaveBeenCalled();
        expect(requestSpy).not.toHaveBeenCalled();
    });

    it('uses Google Geocoding REST API when useGooglePlacesNew2025 is false', async () => {
        const requestUrlSpy = vi
            .spyOn(obsidian, 'requestUrl')
            .mockResolvedValue({
                status: 200,
                text: JSON.stringify({
                    status: 'OK',
                    results: [
                        {
                            formatted_address: 'Eiffel Tower, Paris, France',
                            geometry: {
                                location: { lat: 48.8584, lng: 2.2945 },
                            },
                        },
                    ],
                }),
            } as any);
        const requestSpy = vi.spyOn(obsidian, 'request');

        const bounds = leaflet.latLngBounds(
            leaflet.latLng(48.8, 2.2),
            leaflet.latLng(48.9, 2.4),
        );
        const searcher = new GeoSearcher(
            new obsidian.App(),
            makeSettings({ useGooglePlacesNew2025: false }),
        );
        const results = await searcher.search('Eiffel Tower', bounds);

        expect(requestUrlSpy).toHaveBeenCalledTimes(1);
        expect(requestSpy).not.toHaveBeenCalled();
        const calledUrl = (requestUrlSpy.mock.calls[0][0] as { url: string })
            .url;
        expect(calledUrl).toContain(
            'https://maps.googleapis.com/maps/api/geocode/json?',
        );
        expect(calledUrl).toContain('address=Eiffel+Tower');
        expect(calledUrl).toContain('bounds=48.8%2C2.2%7C48.9%2C2.4');
        expect(results).toHaveLength(1);
        expect(results[0].name).toBe('Eiffel Tower, Paris, France');
    });

    it('uses Google Places API (New) when useGooglePlacesNew2025 is true', async () => {
        const requestSpy = vi.spyOn(obsidian, 'request').mockResolvedValue(
            JSON.stringify({
                places: [
                    {
                        displayName: { text: 'Brandenburg Gate' },
                        formattedAddress: 'Pariser Platz, 10117 Berlin',
                        location: { latitude: 52.5163, longitude: 13.3777 },
                    },
                ],
            }),
        );
        const requestUrlSpy = vi.spyOn(obsidian, 'requestUrl');

        const searcher = new GeoSearcher(
            new obsidian.App(),
            makeSettings({ useGooglePlacesNew2025: true }),
        );
        const results = await searcher.search('Brandenburg Gate');

        expect(requestSpy).toHaveBeenCalledTimes(1);
        expect(requestUrlSpy).not.toHaveBeenCalled();
        expect(results).toHaveLength(1);
        expect(results[0].name).toBe(
            'Brandenburg Gate (Pariser Platz, 10117 Berlin)',
        );
        expect(results[0].location.lat).toBeCloseTo(52.5163);
    });

    it('redacts API keys when Google Geocoding or Places API fails', async () => {
        const secretKey = 'SECRET_GOOGLE_API_KEY_999';
        const errorSpy = vi
            .spyOn(console, 'error')
            .mockImplementation(() => {});
        vi.spyOn(obsidian, 'requestUrl').mockRejectedValue(
            new Error(
                `Request failed: https://maps.googleapis.com/maps/api/geocode/json?key=${secretKey}`,
            ),
        );
        vi.spyOn(obsidian, 'request').mockRejectedValue(
            new Error(`Places error with ${secretKey}`),
        );

        const geocodeResults = await googleGeocodingSearch(
            'Berlin',
            makeSettings({ geocodingApiKey: secretKey }),
        );
        expect(geocodeResults).toEqual([]);

        const placesResults = await googlePlacesSearch(
            'Berlin',
            makeSettings({
                geocodingApiKey: secretKey,
                useGooglePlacesNew2025: true,
            }),
            null,
        );
        expect(placesResults).toEqual([]);

        expect(errorSpy).toHaveBeenCalledTimes(2);
        for (const call of errorSpy.mock.calls) {
            expect(call.join(' ')).not.toContain(secretKey);
            expect(call.join(' ')).toContain('[REDACTED]');
        }
    });
});
