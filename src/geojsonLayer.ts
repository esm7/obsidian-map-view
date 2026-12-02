import * as leaflet from 'leaflet';
import { type PathOptions } from 'leaflet';
import 'leaflet-extra-markers';
import 'leaflet-extra-markers/dist/css/leaflet.extra-markers.min.css';
import * as toGeoJson from '@tmcw/togeojson';
import { type GeoJSON } from 'geojson';
import { App, Notice, TFile } from 'obsidian';

import { addTagsToLayer, BaseGeoLayer } from 'src/baseGeoLayer';
import type MapViewPlugin from 'src/main';
import * as regex from 'src/regex';
import { type PluginSettings } from 'src/settings';
import {
    appendToNoteAtHeadingOrEnd,
    djb2Hash,
    getHeadingAndBlockForFilePosition,
    hasFrontMatterLocations,
    makeInlineTagsList,
    verifyOrAddFrontMatterForInline,
} from 'src/utils';

// File extensions supported for paths
export const GEOJSON_FILE_FILTER = ['gpx', 'geojson', 'kml', 'tcx'];
// All file extensions that can have path: adding 'md' because of inline paths
export const GEOJSON_EVERYTHING = GEOJSON_FILE_FILTER.concat(['md']);

/*
 * An object that represents a GeoJSON layer, e.g. a path or a shape.
 * The GeoJSON may contain internal markers, which will be treated as "floating" markers.
 */
export class GeoJsonLayer extends BaseGeoLayer {
    public geoLayers: Map<number, leaflet.Layer> = new Map();
    public location: leaflet.LatLng;
    public geojson: GeoJSON;
    public pathOptions: PathOptions = {};
    public text: string = '';
    public sourceType: 'geojson' | 'gpx';

    /**
     * Construct a new GeoJsonLayer object
     * @param file The file the pin comes from
     * @param location The geolocation
     */
    constructor(file: TFile) {
        super(file);
        this.layerType = 'geojson';
        this.generateId();
    }

    generateId() {
        this.id = generateLayerId(
            this.file.name,
            this.fileLocation,
            this.fileLine,
        );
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
            other instanceof GeoJsonLayer &&
            this.file.name === other.file.name &&
            this.fileLocation === other.fileLocation &&
            this.fileLine === other.fileLine &&
            this.tags === other.tags
        );
    }

    runDisplayRules(plugin: MapViewPlugin) {
        const [_, pathOptions] = plugin.displayRulesCache.runOn(this);
        this.pathOptions = pathOptions;
    }

    populateMetadata() {
        if (!this.geojson) return;
        let properties: Record<string, unknown> | null | undefined;
        if (this.geojson.type === 'Feature') {
            properties = this.geojson.properties;
        } else if (
            this.geojson.type === 'FeatureCollection' &&
            this.geojson.features.length > 0
        ) {
            properties = this.geojson.features[0]?.properties;
        }
        if (properties) {
            this.extraName =
                typeof properties.name === 'string' ? properties.name : '';
            this.text =
                typeof properties.desc === 'string' ? properties.desc : '';
        }
    }
}

export type FileWithGeoJsons = {
    file: TFile;
    layers: GeoJsonLayer[];
};

function generateLayerId(
    fileName: string,
    fileLocation?: number,
    fileLine?: number,
): string {
    return (
        djb2Hash(fileName) +
        'loc-' +
        (fileLocation
            ? fileLocation
            : fileLine
              ? 'nofileloc' + fileLine
              : 'nofileline')
    );
}

const UNESCAPED_XML_AMP_RE =
    /&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/g;

function escapeBareAmpersandsOutsideCdata(xml: string): string {
    return xml
        .split(/(<!\[CDATA\[[\s\S]*?\]\]>)/g)
        .map((part, idx) =>
            idx % 2 === 1 ? part : part.replace(UNESCAPED_XML_AMP_RE, '&amp;'),
        )
        .join('');
}

/*
 * Conver the content of a path file in one of the supported formats into a GeoJSON object
 */
export function convertToGeoJson(content: string, extension: string): GeoJSON {
    let geojson: GeoJSON = null;
    const normalizedContent = content.replace(/^\uFEFF/, '').trimStart();
    try {
        if (extension === 'geojson') {
            geojson = JSON.parse(normalizedContent) as GeoJSON;
        } else if (
            extension === 'gpx' ||
            extension === 'kml' ||
            extension === 'tcx'
        ) {
            const DomParserCtor =
                typeof window !== 'undefined' ? window.DOMParser : DOMParser;
            const domParser = new DomParserCtor();
            let doc = domParser.parseFromString(
                normalizedContent,
                'application/xml',
            );
            let parserErrors = doc.getElementsByTagName('parsererror');
            if (parserErrors.length > 0) {
                const escapedAmpContent =
                    escapeBareAmpersandsOutsideCdata(normalizedContent);
                if (escapedAmpContent !== normalizedContent) {
                    const retryDoc = domParser.parseFromString(
                        escapedAmpContent,
                        'application/xml',
                    );
                    if (
                        retryDoc.getElementsByTagName('parsererror').length ===
                        0
                    ) {
                        doc = retryDoc;
                        parserErrors =
                            retryDoc.getElementsByTagName('parsererror');
                    }
                }
            }
            if (parserErrors.length > 0) {
                console.warn(
                    `Map View: error parsing ${extension.toUpperCase()} XML:`,
                    parserErrors[0].textContent?.trim() || 'Malformed XML',
                );
                return null;
            }
            geojson =
                extension === 'gpx'
                    ? toGeoJson.gpx(doc)
                    : extension === 'kml'
                      ? toGeoJson.kml(doc)
                      : toGeoJson.tcx(doc);
        }
    } catch (e) {
        console.error(`Error parsing path of type ${extension}:`, e);
    }
    return geojson;
}

export async function buildGeoJsonLayers(
    files: TFile[],
    settings: PluginSettings,
    app: App,
    plugin: MapViewPlugin,
): Promise<BaseGeoLayer[]> {
    const layers: BaseGeoLayer[] = [];
    const startTime = settings.debug ? performance.now() : 0;
    for (const file of files) {
        if (file.extension === 'md') {
            const metadata = app.metadataCache.getFileCache(file);
            const frontMatter = metadata?.frontmatter;
            if (hasFrontMatterLocations(frontMatter, metadata, settings)) {
                // Search for an inline GeoJSON
                const content = await app.vault.read(file);
                const matches = content.matchAll(regex.INLINE_GEOJSON);
                for (const match of matches) {
                    try {
                        const geoJsonString = match.groups?.content;
                        if (geoJsonString) {
                            const geoJson = JSON.parse(
                                geoJsonString,
                            ) as GeoJSON;
                            if (
                                geoJson &&
                                typeof geoJson === 'object' &&
                                Object.keys(geoJson).length > 0
                            ) {
                                const layer = new GeoJsonLayer(file);
                                layer.geojson = geoJson;
                                layer.fileLocation = match.index;
                                layer.fileLine =
                                    content
                                        .substring(0, layer.fileLocation)
                                        .split('\n').length - 1;
                                const [heading, block] =
                                    getHeadingAndBlockForFilePosition(
                                        metadata,
                                        layer.fileLocation,
                                    );
                                layer.fileHeading = heading;
                                layer.fileBlock = block;
                                layer.populateMetadata();
                                layer.generateId();
                                if (match.groups.tags)
                                    addTagsToLayer(layer, match.groups.tags);
                                layer.sourceType = 'geojson';
                                layers.push(layer);
                            }
                        }
                    } catch (e) {
                        console.error(
                            `Error converting inline GeoJSON in file ${file.name}:`,
                            e,
                        );
                    }
                }
            }
        } else if (file.extension === 'geojson') {
            try {
                const content = await app.vault.read(file);
                const layer = new GeoJsonLayer(file);
                layer.geojson = convertToGeoJson(content, 'geojson');
                layer.sourceType = 'geojson';
                layer.populateMetadata();
                layers.push(layer);
            } catch (e) {
                console.error(`Error parsing geojson in ${file.name}`, e);
            }
        } else if (
            file.extension === 'gpx' ||
            file.extension === 'kml' ||
            file.extension === 'tcx'
        ) {
            const content = await app.vault.read(file);
            try {
                const geojson = convertToGeoJson(content, file.extension);
                const layer = new GeoJsonLayer(file);
                layer.geojson = geojson;
                layer.populateMetadata();
                layer.generateId();
                layer.sourceType = 'gpx';
                layers.push(layer);
            } catch (e) {
                console.error(`Error reading path from ${file.name}:`, e);
            }
        }
    }
    // Calculate display rules
    for (const layer of layers) {
        layer.runDisplayRules(plugin);
    }
    if (settings.debug) {
        console.debug(
            `buildGeoJsonLayers: ${(performance.now() - startTime).toFixed(1)}ms`,
        );
    }
    return layers;
}

function geoJsonString(geojson: GeoJSON, tags: string[]) {
    let geoJsonString = `\`\`\`geojson
${JSON.stringify(geojson)}
\`\`\`\n`;
    if (tags.length > 0) {
        geoJsonString += makeInlineTagsList(tags) + '\n';
    }
    return geoJsonString;
}

export async function createGeoJsonInFile(
    geojson: GeoJSON,
    file: TFile,
    heading: string | null,
    tags: string[],
    app: App,
    settings: PluginSettings,
) {
    await appendToNoteAtHeadingOrEnd(
        file,
        heading,
        '\n' + geoJsonString(geojson, tags),
        app,
    );
    await verifyOrAddFrontMatterForInline(app, null, file, settings);
}

export async function editGeoJson(
    layer: GeoJsonLayer,
    geojson: GeoJSON,
    _settings: PluginSettings,
    app: App,
) {
    if (layer.sourceType !== 'geojson') {
        new Notice(
            'The edit tool currently supports only inline GeoJSON paths. Your changes will not be saved.',
        );
        return;
    }
    if (layer.fileLocation) {
        // Step 1: delete the GeoJson from the file
        const fileContent = await app.vault.read(layer.file);
        const contentBeforeGeoJson = fileContent.substring(
            0,
            layer.fileLocation,
        );
        const contentAfterGeoJson = fileContent.substring(layer.fileLocation);
        // Find the GeoJSON to remove
        const match = contentAfterGeoJson.match(regex.INLINE_GEOJSON);
        if (!match) {
            console.warn(
                `No GeoJSON block found at the specified location in ${layer.file.name}`,
            );
            return;
        }
        const matchEnd = match[0].length;
        const newContent =
            contentBeforeGeoJson +
            geoJsonString(geojson, layer.tags) +
            contentAfterGeoJson.substring(matchEnd);
        await app.vault.modify(layer.file, newContent);
    } else {
        await app.vault.modify(layer.file, JSON.stringify(geojson));
    }
}
