import * as leaflet from 'leaflet';
import type { ViewSettings } from './mapContainer';

/** Represents a logical state of the map, in separation from the map display */
export type MapState = {
    name: string;
    mapZoom: number;
    mapCenter: leaflet.LatLng;
    /** The query that the user entered */
    query: string;
    /** If true, the query was found to be erroneous */
    queryError: boolean;
    chosenMapSource: number;
    forceHistorySave: boolean;
    followActiveNote: boolean;
    followMyLocation: boolean;
    /** Used for embedded maps when >0 */
    embeddedHeight: number;
    /** Ignore the zoom level and force auto-fit */
    autoFit: boolean;
    /** Do not allow panning & zooming the map */
    lock: boolean;
    /** Whether to show links as edges on the map */
    showLinks: boolean;
    /** Color to use for edges */
    linkColor: string;
    /** Marker labels */
    markerLabels: 'off' | 'left' | 'right';
    editMode: boolean;
};

/** Fields that are deprecated */
export type LegacyMapState = MapState & { tags: string[] };

export function copyState(state: MapState): MapState {
    return Object.assign({}, state);
}

export function mergeStates(
    state1: MapState,
    state2: Partial<MapState>,
): MapState {
    // Overwrite an existing state with a new one, that may have null or partial values which need to be ignored
    // and taken from the existing state
    const clearedState = Object.fromEntries(
        Object.entries(state2).filter(([_, value]) => value != null),
    );
    return structuredClone({ ...state1, ...clearedState });
}

const xor = (a: unknown, b: unknown): boolean => Boolean(a) !== Boolean(b);

/*
 * Returns whether the two points represent different states *with regard to the given map*.
 * The map is used to project LatLng points to pixels, so the current zoom is used to decide on the distance of points.
 */
export function areStatesEqual(
    state1: MapState,
    state2: MapState,
    map?: leaflet.Map,
) {
    if (!state1 || !state2) return false;
    if (xor(state1.mapCenter, state2.mapCenter)) return false;
    if (state1.mapCenter && map) {
        // To compare locations we need to construct an actual LatLng object because state1 may just
        // be a simple dict and not an actual LatLng.
        // Then, we want to compare their distance in *layer points* and not in meters, because what
        // we care about is how different the two centers look like at the current zoom level.
        const mapCenter1 = new leaflet.LatLng(
            state1.mapCenter.lat,
            state1.mapCenter.lng,
        );
        const mapCenter2 = new leaflet.LatLng(
            state2.mapCenter.lat,
            state2.mapCenter.lng,
        );
        const p1 = map.latLngToLayerPoint(mapCenter1);
        const p2 = map.latLngToLayerPoint(mapCenter2);
        if (p1.distanceTo(p2) > 5) return false;
    }
    return (
        state1.query === state2.query &&
        state1.mapZoom === state2.mapZoom &&
        state1.chosenMapSource === state2.chosenMapSource &&
        state1.embeddedHeight === state2.embeddedHeight &&
        state1.autoFit === state2.autoFit &&
        state1.lock === state2.lock &&
        state1.linkColor == state2.linkColor &&
        state1.showLinks == state2.showLinks &&
        state1.followActiveNote == state2.followActiveNote &&
        state1.followMyLocation == state2.followMyLocation &&
        (state1.markerLabels || 'off') == (state2.markerLabels || 'off') &&
        state1.editMode == state2.editMode
    );
}

export function stateToRawObject(state: MapState) {
    return {
        name: state.name,
        mapZoom: state.mapZoom,
        centerLat: state.mapCenter.lat,
        centerLng: state.mapCenter.lng,
        query: state.query,
        chosenMapSource: state.chosenMapSource,
        autoFit: state.autoFit,
        lock: state.lock,
        showLinks: state.showLinks,
        linkColor: state.linkColor,
        markerLabels: state.markerLabels,
        ...(state.embeddedHeight && { embeddedHeight: state.embeddedHeight }),
    };
}

export function stateToUrl(state: MapState) {
    const params = new URLSearchParams();
    const raw = stateToRawObject(state);
    for (const key of Object.keys(raw).sort()) {
        const value = raw[key as keyof typeof raw];
        if (value !== undefined && value !== null) {
            params.set(key, String(value));
        }
    }
    return params.toString().replace(/\+/g, '%20');
}

function parseOptionalInt(value: unknown): number | null {
    if (typeof value === 'number')
        return Number.isNaN(value) ? null : Math.trunc(value);
    if (typeof value === 'string' && value.length > 0) {
        const parsed = parseInt(value, 10);
        return Number.isNaN(parsed) ? null : parsed;
    }
    return null;
}

function parseOptionalFloat(value: unknown): number | null {
    if (typeof value === 'number') return Number.isNaN(value) ? null : value;
    if (typeof value === 'string' && value.length > 0) {
        const parsed = parseFloat(value);
        return Number.isNaN(parsed) ? null : parsed;
    }
    return null;
}

function parseOptionalBoolean(value: unknown): boolean | undefined {
    if (typeof value === 'boolean') return value;
    if (value === 'true') return true;
    if (value === 'false') return false;
    return undefined;
}

export function stateFromParsedUrl(obj: Record<string, unknown>): MapState {
    const lat = parseOptionalFloat(obj?.centerLat);
    const lng = parseOptionalFloat(obj?.centerLng);
    const embeddedHeight = parseOptionalInt(obj?.embeddedHeight);
    const markerLabels =
        obj?.markerLabels === 'off' ||
        obj?.markerLabels === 'left' ||
        obj?.markerLabels === 'right'
            ? obj.markerLabels
            : undefined;
    return {
        name: typeof obj?.name === 'string' ? obj.name : undefined,
        mapZoom: obj?.mapZoom ? parseOptionalInt(obj.mapZoom) : null,
        mapCenter:
            lat !== null &&
            lng !== null &&
            !Number.isNaN(lat) &&
            !Number.isNaN(lng)
                ? new leaflet.LatLng(lat, lng)
                : null,
        query: typeof obj?.query === 'string' ? obj.query : undefined,
        chosenMapSource:
            obj?.chosenMapSource != null
                ? parseOptionalInt(obj.chosenMapSource)
                : null,
        autoFit: parseOptionalBoolean(obj?.autoFit),
        lock: parseOptionalBoolean(obj?.lock),
        showLinks:
            obj?.showLinks != null
                ? obj.showLinks === 'true' || obj.showLinks === true
                : false,
        linkColor:
            typeof obj?.linkColor === 'string' ? obj.linkColor : undefined,
        markerLabels,
        ...(embeddedHeight ? { embeddedHeight } : {}),
    } as MapState;
}

export function getCodeBlock(
    state: MapState,
    customViewSettings?: Partial<ViewSettings>,
) {
    const params = JSON.stringify({
        ...stateToRawObject(state),
        ...(customViewSettings ? { customViewSettings } : {}),
    });
    const block = `\`\`\`mapview
${params}
\`\`\``;
    return block;
}
