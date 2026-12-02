import * as leaflet from 'leaflet';
import { App, type CliData, Plugin, requireApiVersion, TFile } from 'obsidian';
import { FileMarker } from 'src/fileMarker';
import { GeoSearcher } from 'src/geosearch';
import type { LayerCache } from 'src/layerCache';
import { Query } from 'src/query';
import { calcRoute } from 'src/routing';
import type { PluginSettings } from 'src/settings';
import { type ExtraLocationData, scrubApiKeys } from 'src/utils';

type MapViewPlugin = Plugin & {
    focusNoteInMap: (file: TFile) => void;
    waitForInitialization: () => Promise<void>;
    layerCache: LayerCache | null;
};

export { scrubApiKeys };

export function registerCliHandlers(
    plugin: MapViewPlugin,
    app: App,
    settings: PluginSettings,
) {
    if (!requireApiVersion('1.12.2')) return;
    const formatCliError = (e: unknown): string => {
        const message =
            e instanceof Error
                ? e.message
                : typeof e === 'string'
                  ? e
                  : JSON.stringify(e);
        return scrubApiKeys(message, [
            settings.routingGraphHopperApiKey,
            settings.geocodingApiKey,
        ]);
    };

    const nameAndExtraDataFlags = {
        name: {
            value: '<query>',
            description: 'Location name or address to search for',
            required: true,
        },
        'extra-data': {
            description:
                'Include all extra data returned by the geocoding provider (e.g. opening hours, rating, website from Google Places). Requires Google Places API with data fields configured in Map View settings.',
            required: false,
        },
    };

    const hasExtraDataFlag = (params: CliData): boolean =>
        params['--extra-data'] === 'true' || params['extra-data'] === 'true';

    plugin.registerCliHandler(
        'mv-geosearch',
        'Search for a location by name and return up to 10 results',
        nameAndExtraDataFlags,
        async (params: CliData) => {
            try {
                const results = await new GeoSearcher(app, settings).search(
                    params.name,
                );
                if (!results.length) return 'No results found.';
                const wantExtra = hasExtraDataFlag(params);
                return results
                    .slice(0, 10)
                    .map((r, i) => {
                        const line = `${i + 1}. ${r.name} [${r.location.lat}, ${r.location.lng}]`;
                        return wantExtra
                            ? line + '\n' + formatExtraData(r.extraLocationData)
                            : line;
                    })
                    .join('\n');
            } catch (e: unknown) {
                return `Geosearch error: ${formatCliError(e)}`;
            }
        },
    );

    plugin.registerCliHandler(
        'mv-geosearch-as-front-matter',
        'Search for a location and return it as a front matter property',
        nameAndExtraDataFlags,
        async (params: CliData) => {
            try {
                const results = await new GeoSearcher(app, settings).search(
                    params.name,
                );
                if (!results.length) return 'No results found.';
                const { lat, lng } = results[0].location;
                const main = `${settings.frontMatterKey}: "${lat},${lng}"`;
                if (hasExtraDataFlag(params))
                    return (
                        main +
                        '\n' +
                        formatExtraData(results[0].extraLocationData)
                    );
                return main;
            } catch (e: unknown) {
                return `Geosearch error: ${formatCliError(e)}`;
            }
        },
    );

    plugin.registerCliHandler(
        'mv-geosearch-as-inline',
        'Search for a location and return it as an inline geolink',
        nameAndExtraDataFlags,
        async (params: CliData) => {
            try {
                const results = await new GeoSearcher(app, settings).search(
                    params.name,
                );
                if (!results.length) return 'No results found.';
                const { lat, lng } = results[0].location;
                const main = `[${params.name}](geo:${lat},${lng})`;
                if (hasExtraDataFlag(params))
                    return (
                        main +
                        '\n' +
                        formatExtraData(results[0].extraLocationData)
                    );
                return main;
            } catch (e: unknown) {
                return `Geosearch error: ${formatCliError(e)}`;
            }
        },
    );

    plugin.registerCliHandler(
        'mv-calc-distance',
        'Calculate the direct (aerial/straight-line) distance in meters between two coordinates',
        {
            from: {
                value: '<lat,lng>',
                description:
                    'Starting coordinates as lat,lng or [lat,lng], e.g. 40.7128,-74.0060',
                required: true,
            },
            to: {
                value: '<lat,lng>',
                description:
                    'Destination coordinates as lat,lng or [lat,lng], e.g. 48.8584,2.2945',
                required: true,
            },
        },
        (params: { from: string; to: string }) => {
            const from = parseLatLng(params.from);
            const to = parseLatLng(params.to);
            if (!from)
                return `Invalid 'from' coordinates: ${params.from}. Expected format: [lat,lng]`;
            if (!to)
                return `Invalid 'to' coordinates: ${params.to}. Expected format: [lat,lng]`;
            const meters = from.distanceTo(to);
            const km = meters / 1000;
            return [
                `Distance: ${Math.round(meters)} m (${km.toFixed(2)} km)`,
                `Note: this is the straight-line (aerial) distance, not a routed distance.`,
            ].join('\n');
        },
    );

    plugin.registerCliHandler(
        'mv-calc-route',
        'Calculate a routed distance and travel time between two coordinates using the configured routing engine (requires a GraphHopper API key in Map View settings)',
        {
            from: {
                value: '<lat,lng>',
                description:
                    'Starting coordinates as lat,lng or [lat,lng], e.g. 40.7128,-74.0060',
                required: true,
            },
            to: {
                value: '<lat,lng>',
                description:
                    'Destination coordinates as lat,lng or [lat,lng], e.g. 48.8584,2.2945',
                required: true,
            },
            profile: {
                value: '<profile>',
                description:
                    'Routing profile: foot, bike, car, hike, motorcycle, racingbike, mtb',
                required: true,
            },
        },
        async (params: { from: string; to: string; profile: string }) => {
            const from = parseLatLng(params.from);
            const to = parseLatLng(params.to);
            if (!from)
                return `Invalid 'from' coordinates: ${params.from}. Expected format: [lat,lng]`;
            if (!to)
                return `Invalid 'to' coordinates: ${params.to}. Expected format: [lat,lng]`;
            try {
                const result = await calcRoute(
                    from,
                    to,
                    'graphhopper',
                    { profile: params.profile },
                    settings,
                );
                return [
                    `Profile: ${result.profileUsed}`,
                    `Distance: ${Math.round(result.distanceMeters)} m (${(result.distanceMeters / 1000).toFixed(2)} km)`,
                    `Time: ${result.timeMinutes.toFixed(1)} min`,
                    `Ascent: ${Math.round(result.totalAscentMeters)} m`,
                    `Descent: ${Math.round(result.totalDescentMeters)} m`,
                ].join('\n');
            } catch (e: unknown) {
                return `Routing error: ${formatCliError(e)}`;
            }
        },
    );

    plugin.registerCliHandler(
        'mv-query',
        'Return all map markers matching a Map View query (full query language supported). An empty query returns all markers. Waits up to 10 seconds for the layer cache to initialize if needed.',
        {
            query: {
                value: '<query>',
                description:
                    'Map View query expression, e.g. tag:#hiking, path:trips, tag:#cafe AND path:Paris. Leave empty to return all markers.',
                required: false,
            },
        },
        async (params: { query?: string }) => {
            // Support positional arg: `mv-query tag:#foo` arrives as {"tag:#foo": "true"}
            const queryStr =
                params.query ??
                Object.keys(params).find((k) => k !== 'query') ??
                '';
            await plugin.waitForInitialization();
            const query = new Query(app, queryStr);
            const results: string[] = [];
            let index = 1;
            for (const layer of plugin.layerCache.layers) {
                if (!(layer instanceof FileMarker)) continue;
                if (!query.testLayer(layer)) continue;
                const coords = `[${layer.location.lat.toFixed(5)}, ${layer.location.lng.toFixed(5)}]`;
                results.push(
                    `${index}. ${layer.name} ${coords} (${layer.file.path})`,
                );
                index++;
            }
            if (!results.length)
                return queryStr
                    ? `No markers matched: ${queryStr}`
                    : 'No markers found in the vault.';
            return results.join('\n');
        },
    );

    function formatExtraData(extra?: ExtraLocationData): string {
        const place = extra?.googleMapsPlaceData
            ? (extra.googleMapsPlaceData as unknown as Record<string, unknown>)
            : undefined;
        if (!place) {
            return (
                '[No extra data returned. Requires Google Places (New) API ' +
                'with data fields configured in Map View settings, e.g. ' +
                'regularOpeningHours,rating,websiteUri]'
            );
        }
        // Strip fields already shown in the main output line
        const {
            location: _location,
            displayName: _displayName,
            formattedAddress: _formattedAddress,
            ...rest
        } = place;
        if (Object.keys(rest).length === 0) {
            return (
                '[No additional fields. Add field names such as ' +
                'regularOpeningHours,rating,websiteUri to "Google Places Data Fields" ' +
                'in Map View settings.]'
            );
        }
        return JSON.stringify(rest, null, 2);
    }

    function parseLatLng(str: string): leaflet.LatLng | null {
        const cleaned = str.replace(/[[\]\s]/g, '');
        const m = cleaned.match(/^(-?\d+\.?\d*),(-?\d+\.?\d*)$/);
        if (!m) return null;
        return leaflet.latLng(parseFloat(m[1]), parseFloat(m[2]));
    }

    plugin.registerCliHandler(
        'mv-focus-note',
        'Focus a note in Map View, filtering the map to show only its locations',
        {
            file: {
                value: '<note>',
                description: 'Note name to focus (resolved like a wikilink)',
                required: true,
            },
        },
        (params: { file: string }) => {
            const file = app.metadataCache.getFirstLinkpathDest(
                params.file,
                '',
            );
            if (!file) return `Note not found: ${params.file}`;
            plugin.focusNoteInMap(file);
            return `Focused ${file.path} in Map View.`;
        },
    );
}
