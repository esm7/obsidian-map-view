import { type GeoJSON } from 'geojson';
import * as leaflet from 'leaflet';
import { Notice, request } from 'obsidian';
import type { MapContainer } from 'src/mapContainer';
import { type PluginSettings } from 'src/settings';
import { formatRedactedError, scrubApiKeys } from 'src/utils';

type RoutingProvider = 'graphhopper';

interface GraphHopperPath {
    distance: number;
    time: number;
    ascend: number;
    descend: number;
    points: GeoJSON;
}

interface GraphHopperResponse {
    paths?: GraphHopperPath[];
    message?: unknown;
}

export type RoutingParams = {
    profile: string;
};

export type RoutingResult = {
    profileUsed: string;
    distanceMeters: number;
    timeMinutes: number;
    totalAscentMeters: number;
    totalDescentMeters: number;
    path: GeoJSON;
};

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeExtraParams(
    extra: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
    const clean: Record<string, unknown> = {};
    if (!extra || typeof extra !== 'object') return clean;
    for (const [key, value] of Object.entries(extra)) {
        if (!FORBIDDEN_KEYS.has(key)) {
            clean[key] = value;
        }
    }
    return clean;
}

export async function calcRoute(
    from: leaflet.LatLng,
    to: leaflet.LatLng,
    _provider: RoutingProvider,
    params: RoutingParams,
    settings: PluginSettings,
): Promise<RoutingResult> {
    if (!settings.routingGraphHopperApiKey) {
        throw new Error(
            'No GraphHopper API key configured in Map View settings.',
        );
    }
    const requestBody = {
        profile: params.profile,
        points: [
            [from.lng, from.lat],
            [to.lng, to.lat],
        ],
        instructions: false,
        points_encoded: false,
        elevation: true,
        ...sanitizeExtraParams(settings.routingGraphHopperExtra),
    };
    let resultContent: string;
    try {
        resultContent = await request({
            url: `https://graphhopper.com/api/1/route?key=${encodeURIComponent(settings.routingGraphHopperApiKey)}`,
            method: 'POST',
            body: JSON.stringify(requestBody),
            headers: {
                'Content-Type': 'application/json',
            },
        });
    } catch (e) {
        const redactedMessage = formatRedactedError(e, [
            settings.routingGraphHopperApiKey,
        ]);
        if (e instanceof Error) {
            e.message = redactedMessage;
            if (e.stack) {
                e.stack = scrubApiKeys(e.stack, [
                    settings.routingGraphHopperApiKey,
                ]);
            }
            throw e;
        }
        const error = new Error(redactedMessage);
        throw error;
    }
    const result = JSON.parse(resultContent) as GraphHopperResponse;
    if (
        !result?.paths ||
        result.paths.length === 0 ||
        !result.paths[0]?.points
    ) {
        console.error(
            'Routing error:',
            scrubApiKeys(
                typeof result?.message === 'string'
                    ? result.message
                    : 'Unknown routing provider error',
                [settings.routingGraphHopperApiKey],
            ),
        );
        throw new Error('Empty or invalid routing result from provider.');
    }
    const path = result.paths[0];
    return {
        profileUsed: params.profile,
        distanceMeters: path.distance,
        timeMinutes: path.time / 1000 / 60,
        totalAscentMeters: path.ascend,
        totalDescentMeters: path.descend,
        path: path.points,
    };
}

export async function doRouting(
    from: leaflet.LatLng,
    to: leaflet.LatLng,
    provider: RoutingProvider,
    params: RoutingParams,
    map: MapContainer,
    settings: PluginSettings,
) {
    if (!settings.routingGraphHopperApiKey) {
        new Notice(
            'You must first provide a GraphHopper API key in the settings.',
        );
        return;
    }
    try {
        const routingResult = await calcRoute(
            from,
            to,
            provider,
            params,
            settings,
        );
        map.addFloatingRoute(routingResult);
    } catch (e) {
        new Notice('Routing error, see log for more details.');
        console.error(
            'Routing error:',
            formatRedactedError(e, [settings.routingGraphHopperApiKey]),
        );
    }
}
