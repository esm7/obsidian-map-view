import * as leaflet from 'leaflet';
import * as obsidian from 'obsidian';
import { calcRoute } from 'src/routing';
import { DEFAULT_SETTINGS, type PluginSettings } from 'src/settings';
import { afterEach, describe, expect, it, vi } from 'vitest';

function makeSettings(overrides: Partial<PluginSettings> = {}): PluginSettings {
    return {
        ...DEFAULT_SETTINGS,
        routingGraphHopperApiKey: 'GH_SECRET_KEY_123456',
        routingGraphHopperExtra: {},
        ...overrides,
    };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('calcRoute', () => {
    it('lets routingGraphHopperExtra override default request fields while stripping prototype pollution keys', async () => {
        const requestSpy = vi.spyOn(obsidian, 'request').mockResolvedValue(
            JSON.stringify({
                paths: [
                    {
                        distance: 1000,
                        time: 600000,
                        ascend: 20,
                        descend: 10,
                        points: {
                            type: 'LineString',
                            coordinates: [
                                [13.4, 52.5],
                                [13.5, 52.6],
                            ],
                        },
                    },
                ],
            }),
        );

        const extra = JSON.parse(
            '{"elevation": false, "custom_model": {"speed": []}, "__proto__": {"polluted": true}, "constructor": "bad"}',
        ) as Record<string, unknown>;

        await calcRoute(
            leaflet.latLng(52.5, 13.4),
            leaflet.latLng(52.6, 13.5),
            'graphhopper',
            { profile: 'bike' },
            makeSettings({ routingGraphHopperExtra: extra }),
        );

        expect(requestSpy).toHaveBeenCalledTimes(1);
        const body = JSON.parse(
            (requestSpy.mock.calls[0][0] as { body: string }).body,
        ) as Record<string, unknown>;
        expect(body.elevation).toBe(false);
        expect(body.custom_model).toEqual({ speed: [] });
        expect(body.profile).toBe('bike');
        expect(Object.keys(body)).not.toContain('__proto__');
        expect(Object.keys(body)).not.toContain('constructor');
    });

    it('redacts the GraphHopper API key from thrown request errors', async () => {
        const secretKey = 'GH_SUPER+SECRET/KEY=';
        const encoded = encodeURIComponent(secretKey);
        vi.spyOn(obsidian, 'request').mockRejectedValue(
            new Error(
                `500 https://graphhopper.com/api/1/route?key=${encoded} (${secretKey})`,
            ),
        );

        await expect(
            calcRoute(
                leaflet.latLng(52.5, 13.4),
                leaflet.latLng(52.6, 13.5),
                'graphhopper',
                { profile: 'foot' },
                makeSettings({ routingGraphHopperApiKey: secretKey }),
            ),
        ).rejects.toThrow(/\[REDACTED\]/);

        try {
            await calcRoute(
                leaflet.latLng(52.5, 13.4),
                leaflet.latLng(52.6, 13.5),
                'graphhopper',
                { profile: 'foot' },
                makeSettings({ routingGraphHopperApiKey: secretKey }),
            );
        } catch (err) {
            const error = err as Error;
            expect(error.message).not.toContain(secretKey);
            expect(error.message).not.toContain(encoded);
        }
    });
});
