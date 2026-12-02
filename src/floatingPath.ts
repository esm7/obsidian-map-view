import * as leaflet from 'leaflet';
import 'leaflet-extra-markers';
import 'leaflet-extra-markers/dist/css/leaflet.extra-markers.min.css';
import { type GeoJSON } from 'geojson';
import { TFile } from 'obsidian';
import { BaseGeoLayer } from 'src/baseGeoLayer';
import { type RoutingResult } from 'src/routing';

/*
 * An object that represents a path that is not stored in a note in the regular Map View manner,
 * like a calculated route
 */
export class FloatingPath extends BaseGeoLayer {
    // A floating path corresponds to a specific GeoJSON object, and therefore does not use this map.
    public geoLayers: Map<number, leaflet.Layer> = null;
    public geoLayer: leaflet.Layer;
    public geojson: GeoJSON;
    public header: string;
    public description: string;
    public routingResult: RoutingResult;

    constructor(file: TFile, geojson: GeoJSON, existingLayer?: leaflet.Layer) {
        super(file);
        this.layerType = 'floatingPath';
        this.geoLayer = existingLayer;
        this.geojson = geojson;
        this.generateId();
    }

    generateId() {
        // Not really used
        this.id = '';
    }

    getBounds(): leaflet.LatLng[] {
        if (this.geoLayers && this.geoLayers.size > 0) {
            for (const firstLayer of this.geoLayers.values()) {
                if (
                    firstLayer &&
                    'getBounds' in firstLayer &&
                    typeof firstLayer.getBounds === 'function'
                ) {
                    const bounds = (
                        firstLayer as leaflet.FeatureGroup
                    ).getBounds();
                    if (bounds?.isValid()) {
                        return [bounds.getSouthWest(), bounds.getNorthEast()];
                    }
                }
                break;
            }
        }
        return [];
    }

    isSame(other: BaseGeoLayer): boolean {
        return (
            other instanceof FloatingPath &&
            other.geojson === this.geojson &&
            other.geoLayer === this.geoLayer
        );
    }
}
