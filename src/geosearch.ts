import * as leaflet from 'leaflet';
import * as geosearch from 'leaflet-geosearch';
import { App, Notice, request, requestUrl } from 'obsidian';
import * as consts from 'src/consts';
import { FileMarker } from 'src/fileMarker';
import { type PluginSettings } from 'src/settings';
import { UrlConvertor } from 'src/urlConvertor';
import * as utils from 'src/utils';

interface GooglePlacesApiResponse {
    places?: utils.GooglePlacesApiPlace[];
}

interface GoogleGeocodingApiResponse {
    status?: string;
    error_message?: string;
    results?: Array<{
        formatted_address?: string;
        geometry?: {
            location?: {
                lat?: number;
                lng?: number;
            };
        };
    }>;
}

/**
 * A generic result of a geosearch
 */
export class GeoSearchResult {
    // The name to display
    name: string;
    location: leaflet.LatLng;
    resultType: 'searchResult' | 'url' | 'existingMarker';
    existingMarker?: FileMarker;
    extraLocationData?: utils.ExtraLocationData;
}

const URL_OR_GEO_PREFIX_PATTERN = /^(?:https?:\/\/|geo:)/i;
const RAW_COORDINATES_PATTERN =
    /^([+-]?(?:\d+\.?\d*|\.\d+))\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+))$/;
const MARKDOWN_GEOLINK_PATTERN = /^\[[^[\]]*\]\(geo:[^)]*\)$/i;

function parseRawCoordinates(query: string): leaflet.LatLng | null {
    const match = RAW_COORDINATES_PATTERN.exec(query);
    if (!match) return null;
    const lat = parseFloat(match[1]);
    const lng = parseFloat(match[2]);
    if (
        Number.isFinite(lat) &&
        Number.isFinite(lng) &&
        Math.abs(lat) <= 90 &&
        Math.abs(lng) <= 180
    ) {
        return new leaflet.LatLng(lat, lng);
    }
    return null;
}

export class GeoSearcher {
    private searchProvider: geosearch.OpenStreetMapProvider | null = null;
    private settings: PluginSettings;
    private urlConvertor: UrlConvertor;

    constructor(app: App, settings: PluginSettings) {
        this.settings = settings;
        this.urlConvertor = new UrlConvertor(app, settings);
        if (settings.searchProvider == 'osm') {
            if (!settings.osmUser) {
                new Notice(
                    'Map View: the OpenStreetMap geosearch requires a user email address. Set one in the settings to be able to use this feature.',
                    5000,
                );
                return;
            }
            this.searchProvider = new geosearch.OpenStreetMapProvider({
                params: {
                    email: settings.osmUser,
                },
            });
        }
    }

    async search(
        query: string,
        searchArea: leaflet.LatLngBounds | null = null,
    ): Promise<GeoSearchResult[]> {
        let results: GeoSearchResult[] = [];
        const trimmedQuery = query.trim();
        const rawCoordinates = parseRawCoordinates(trimmedQuery);
        const isUrlOrRawCoordinates =
            URL_OR_GEO_PREFIX_PATTERN.test(trimmedQuery) ||
            rawCoordinates !== null ||
            MARKDOWN_GEOLINK_PATTERN.test(trimmedQuery);

        // Parsed URL / coordinate rule result
        const parsedResultOrPromise =
            this.urlConvertor.parseLocationFromUrl(query);
        if (parsedResultOrPromise) {
            const parsedResult =
                parsedResultOrPromise instanceof Promise
                    ? await parsedResultOrPromise
                    : parsedResultOrPromise;
            if (parsedResult) {
                results.push({
                    name: `Parsed from ${parsedResult.ruleName}: ${parsedResult.location.lat}, ${parsedResult.location.lng}`,
                    location: parsedResult.location,
                    resultType: 'url',
                });
            }
        }

        // Never send URLs, existing geolinks, or raw coordinates to external geocoders
        if (isUrlOrRawCoordinates) {
            if (results.length === 0 && rawCoordinates) {
                results.push({
                    name: `Parsed coordinates: ${rawCoordinates.lat}, ${rawCoordinates.lng}`,
                    location: rawCoordinates,
                    resultType: 'url',
                });
            }
            return results;
        }

        // Google REST APIs (never use leaflet-geosearch GoogleProvider, which injects remote scripts)
        if (this.settings.searchProvider === 'google') {
            if (!this.settings.geocodingApiKey) {
                return results;
            }
            try {
                const googleResults = this.settings.useGooglePlacesNew2025
                    ? await googlePlacesSearch(
                          query,
                          this.settings,
                          searchArea?.getCenter() ?? null,
                      )
                    : await googleGeocodingSearch(
                          query,
                          this.settings,
                          searchArea,
                      );
                for (const result of googleResults) {
                    results.push({
                        name: result.name,
                        location: result.location,
                        resultType: 'searchResult',
                        extraLocationData: result.extraLocationData,
                    });
                }
            } catch (e) {
                console.error(
                    'Map View: Google search failed:',
                    utils.formatRedactedError(e, [
                        this.settings.geocodingApiKey,
                    ]),
                );
            }
        } else if (this.searchProvider) {
            let searchResults = await this.searchProvider.search({
                query: query,
            });
            searchResults = searchResults.slice(
                0,
                consts.MAX_EXTERNAL_SEARCH_SUGGESTIONS,
            );
            results = results.concat(
                searchResults.map((result) => ({
                    name: result.label,
                    location: new leaflet.LatLng(result.y, result.x),
                    resultType: 'searchResult',
                })),
            );
        }

        return results;
    }
}

export async function googleGeocodingSearch(
    query: string,
    settings: PluginSettings,
    searchArea: leaflet.LatLngBounds | null = null,
): Promise<GeoSearchResult[]> {
    if (settings.searchProvider !== 'google' || !settings.geocodingApiKey)
        return [];
    const googleApiKey = settings.geocodingApiKey;

    const params = new URLSearchParams({
        address: query,
        key: googleApiKey,
    });
    if (searchArea) {
        const sw = searchArea.getSouthWest();
        const ne = searchArea.getNorthEast();
        params.set('bounds', `${sw.lat},${sw.lng}|${ne.lat},${ne.lng}`);
    }
    const googleUrl = `https://maps.googleapis.com/maps/api/geocode/json?${params.toString()}`;

    try {
        const response = await requestUrl({ url: googleUrl });
        const jsonContent = JSON.parse(
            response.text,
        ) as GoogleGeocodingApiResponse;

        if (
            jsonContent.status &&
            jsonContent.status !== 'OK' &&
            jsonContent.status !== 'ZERO_RESULTS'
        ) {
            console.error(
                'Map View: Google Geocoding API error:',
                utils.scrubApiKeys(
                    jsonContent.error_message || jsonContent.status,
                    [googleApiKey],
                ),
            );
            return [];
        }

        const results: GeoSearchResult[] = [];
        for (const item of (jsonContent.results ?? []).slice(
            0,
            consts.MAX_EXTERNAL_SEARCH_SUGGESTIONS,
        )) {
            const lat = item.geometry?.location?.lat;
            const lng = item.geometry?.location?.lng;
            if (typeof lat === 'number' && typeof lng === 'number') {
                results.push({
                    name: item.formatted_address || query,
                    location: new leaflet.LatLng(lat, lng),
                    resultType: 'searchResult',
                });
            }
        }
        return results;
    } catch (e) {
        console.error(
            'Map View: Google Geocoding API error:',
            utils.formatRedactedError(e, [googleApiKey]),
        );
        return [];
    }
}

export async function googlePlacesSearch(
    query: string,
    settings: PluginSettings,
    centerOfSearch: leaflet.LatLng | null,
): Promise<GeoSearchResult[]> {
    if (
        settings.searchProvider !== 'google' ||
        !settings.useGooglePlacesNew2025 ||
        !settings.geocodingApiKey
    )
        return [];
    const googleApiKey = settings.geocodingApiKey;

    // Request body for the new Places API
    const requestBody = {
        textQuery: query,
        // Include locationBias if we have a center of search
        ...(centerOfSearch && {
            locationBias: {
                circle: {
                    center: {
                        latitude: centerOfSearch.lat,
                        longitude: centerOfSearch.lng,
                    },
                    radius: 5000.0, // 5km radius
                },
            },
        }),
    };

    // Places API ("New" - 2025)
    const googleUrl = 'https://places.googleapis.com/v1/places:searchText';

    try {
        const ALWAYS_FIELDS = ['displayName', 'formattedAddress', 'location'];
        // For the query, prepare the fields in the format of places.displayName, places.formattedAddress etc.
        // Add the user fields to the ones we always need.
        const userFields = settings.googlePlacesDataFields
            .split(',')
            .map((field) => field.trim())
            .filter((field) => field !== '');
        const queryFields = ALWAYS_FIELDS.concat(userFields).map(
            (fieldName) => `places.${fieldName}`,
        );
        const googleContent = await request({
            url: googleUrl,
            method: 'POST',
            body: JSON.stringify(requestBody),
            headers: {
                'Content-Type': 'application/json',
                'X-Goog-Api-Key': googleApiKey,
                'X-Goog-FieldMask': queryFields.join(','),
            },
        });

        const jsonContent = JSON.parse(
            googleContent,
        ) as GooglePlacesApiResponse;

        const results: GeoSearchResult[] = [];
        if (
            jsonContent &&
            'places' in jsonContent &&
            jsonContent.places &&
            jsonContent.places.length > 0
        ) {
            for (const place of jsonContent.places) {
                if (
                    place.location &&
                    typeof place.location.latitude === 'number' &&
                    typeof place.location.longitude === 'number'
                ) {
                    const geolocation = new leaflet.LatLng(
                        place.location.latitude,
                        place.location.longitude,
                    );

                    const displayName =
                        place.displayName?.text || 'Unknown Place';
                    const address = place.formattedAddress || '';

                    results.push({
                        name: `${displayName} (${address})`,
                        location: geolocation,
                        resultType: 'searchResult',
                        extraLocationData: { googleMapsPlaceData: place },
                    });
                }
            }
        }
        return results;
    } catch (e) {
        console.error(
            'Map View: Google Places API error:',
            utils.formatRedactedError(e, [googleApiKey]),
        );
        return [];
    }
}

export function searchDelayMs(settings: PluginSettings) {
    const MIN_OSM_DELAY_MS = 1000;
    if (
        settings.searchProvider === 'osm' &&
        settings.searchDelayMs < MIN_OSM_DELAY_MS
    )
        return MIN_OSM_DELAY_MS;
    else return settings.searchDelayMs;
}
