import * as leaflet from 'leaflet';
import { type BasesAllOptions, BasesView, QueryController } from 'obsidian';
import MapViewPlugin from 'src/main';

import { MapContainer, type ViewSettings } from 'src/mapContainer';
import { type MapState, mergeStates } from 'src/mapState';
import { type PluginSettings } from 'src/settings';

/*
 * A view for Obsidian Bases.
 */
export class BasesMapView extends BasesView {
    type = 'map-view-plugin';

    public mapContainer: MapContainer;
    // private resizeObserver: ResizeObserver;
    private settings: PluginSettings;
    private parentEl: HTMLElement;

    constructor(
        controller: QueryController,
        parentEl: HTMLElement,
        settings: PluginSettings,
        plugin: MapViewPlugin,
    ) {
        super(controller);
        this.settings = settings;
        this.parentEl = parentEl;

        const viewSettings: ViewSettings = {
            showMinimizeButton: true,
            showZoomButtons: true,
            showMapControls: true,
            showFilters: false,
            showView: false,
            showLinks: false,
            viewTabType: 'regular',
            showEmbeddedControls: false,
            showPresets: false,
            showEdit: true,
            showSearch: true,
            showRouting: true,
            showRealTimeButton: true,
            showLockButton: false,
            showOpenButton: false,
            autoZoom: true,
            emptyFitRevertsToDefault: true,
        };

        this.mapContainer = new MapContainer(
            parentEl,
            settings,
            viewSettings,
            plugin,
            plugin.app,
        );
    }

    onload(): void {
        void this.mapContainer.onOpen();
        this.setHeight(this.mapContainer.state.embeddedHeight);
        this.mapContainer.onStateChangedByUserCallback = (
            newState: MapState,
        ) => {
            this.config.set(
                'mapCenter',
                `${newState.mapCenter.lat},${newState.mapCenter.lng}`,
            );
            this.config.set('mapZoom', newState.mapZoom);
        };
    }

    onunload() {
        this.mapContainer?.onClose();
    }

    setHeight(height: number) {
        if (this.isEmbedded()) {
            const currentHeight = parseInt(
                this.mapContainer.display.viewDiv.style.height,
            );
            if (
                height &&
                height > 0 &&
                (!currentHeight || currentHeight !== height)
            ) {
                this.mapContainer.display.viewDiv.style.height = `${height}px`;
            }
        }
    }

    isEmbedded(): boolean {
        let element = this.parentEl;
        while (element) {
            if (
                element.hasClass('bases-embed') ||
                element.hasClass('block-language-base')
            ) {
                return true;
            }
            element = element.parentElement;
        }
        return false;
    }

    onResize(): void {
        if (this.mapContainer.display.mapDiv) {
            this.mapContainer.display.map.invalidateSize();
            const mapSize = this.mapContainer.display.map.getSize();
            if (mapSize.x > 0 && mapSize.y > 0) {
                // On a size invalidation, if the state requires us to auto-fit, we must run it again
                if (this.mapContainer.getState().autoFit)
                    void this.mapContainer.autoFitMapToMarkers();
            }
        }
    }

    public onDataUpdated(): void {
        const [partialState, partialViewSettings] =
            this.viewConfigToMapStructures();
        const currentFollowMyLocation =
            this.mapContainer.getState()?.followMyLocation;
        const fullState = mergeStates(this.settings.defaultState, {
            ...partialState,
            ...(typeof currentFollowMyLocation === 'boolean'
                ? { followMyLocation: currentFollowMyLocation }
                : {}),
        });
        this.mapContainer.basesQueryResult = this.data;
        void this.mapContainer.highLevelSetViewStateAsync(fullState, true);
        this.mapContainer.display.controls.setViewSettings(partialViewSettings);
        this.setHeight(fullState.embeddedHeight);
    }

    async setState(state: Partial<MapState>): Promise<MapState> {
        return this.mapContainer.highLevelSetViewState(state);
    }

    private viewConfigToMapStructures(): [
        Partial<MapState>,
        Partial<ViewSettings>,
    ] {
        const rawConfig: Record<string, unknown> = {};
        const mapState: Partial<MapState> = {};
        const viewSettings: Partial<ViewSettings> = {};
        const viewOptions = BasesMapView.getViewOptions(this.settings);

        // Helper function to process view options and extract keys
        const processViewOptions = (options: BasesAllOptions[]) => {
            for (const option of options) {
                if (option.type === 'group') {
                    // Recursively process group items
                    processViewOptions(option.items);
                } else {
                    const value = this.config.get(option.key);
                    if (value !== undefined) rawConfig[option.key] = value;
                }
            }
        };

        processViewOptions(viewOptions);

        // Extract and coerce known fields safely
        if (typeof rawConfig.query === 'string') {
            mapState.query = rawConfig.query;
        }
        if (typeof rawConfig.chosenMapSource === 'number') {
            mapState.chosenMapSource = rawConfig.chosenMapSource;
        } else if (
            typeof rawConfig.chosenMapSource === 'string' &&
            rawConfig.chosenMapSource.length > 0
        ) {
            mapState.chosenMapSource = parseInt(rawConfig.chosenMapSource, 10);
        }
        if (typeof rawConfig.embeddedHeight === 'number') {
            mapState.embeddedHeight = rawConfig.embeddedHeight;
        }
        // Intentionally ignore `followMyLocation` from `.base` view config so
        // shared/synced `.base` files cannot auto-enable live GPS tracking on load,
        // while still preserving the user's own defaultState and active session toggles.
        if (
            rawConfig.markerLabels === 'off' ||
            rawConfig.markerLabels === 'left' ||
            rawConfig.markerLabels === 'right'
        ) {
            mapState.markerLabels = rawConfig.markerLabels;
        }
        if (typeof rawConfig.showLinks === 'boolean') {
            mapState.showLinks = rawConfig.showLinks;
        }
        if (typeof rawConfig.linkColor === 'string') {
            mapState.linkColor = rawConfig.linkColor;
        }
        if (typeof rawConfig.mapZoom === 'number') {
            mapState.mapZoom = rawConfig.mapZoom;
        }
        if (
            typeof rawConfig.mapCenter === 'string' &&
            rawConfig.mapCenter.length > 0
        ) {
            const mapCenter = rawConfig.mapCenter
                .split(',')
                .map((part) => parseFloat(part.trim()));
            if (
                mapCenter.length === 2 &&
                !Number.isNaN(mapCenter[0]) &&
                !Number.isNaN(mapCenter[1])
            ) {
                mapState.mapCenter = new leaflet.LatLng(
                    mapCenter[0],
                    mapCenter[1],
                );
            }
        }
        if (typeof rawConfig.showEdit === 'boolean') {
            // This belongs to the view settings, not the state
            viewSettings.showEdit = rawConfig.showEdit;
        }

        return [mapState, viewSettings];
    }

    static getViewOptions(settings: PluginSettings): BasesAllOptions[] {
        const mapCenter = settings.defaultState.mapCenter;
        return [
            {
                displayName: 'Additional Filters',
                key: 'query',
                type: 'text',
                default: '',
                placeholder: 'Map View query',
            },
            {
                displayName: 'View',
                type: 'group',
                items: [
                    {
                        displayName: 'Map Source',
                        key: 'chosenMapSource',
                        type: 'dropdown',
                        options: Object.fromEntries(
                            settings.mapSources.map((tileSource, index) => [
                                index.toString(),
                                tileSource.name,
                            ]),
                        ),
                        default:
                            settings.defaultState.chosenMapSource.toString(),
                    },
                    {
                        displayName: 'Embedded Height',
                        key: 'embeddedHeight',
                        type: 'slider',
                        min: 50,
                        max: 800,
                        step: 25,
                        default: settings.defaultState.embeddedHeight,
                    },
                    // Intentionally omit `followMyLocation` from `.base` view options so
                    // shared/synced `.base` files cannot auto-enable live GPS tracking on load.
                    {
                        displayName: 'Labels',
                        key: 'markerLabels',
                        type: 'dropdown',
                        options: {
                            off: 'No labels',
                            left: 'Left labels',
                            right: 'Right labels',
                        },
                        default: settings.defaultState.markerLabels,
                    },
                    // {
                    // 	displayName: 'Show Edit Controls',
                    // 	key: 'showEdit',
                    // 	type: 'toggle',
                    // 	default: true
                    // }
                ],
            },
            {
                displayName: 'Links',
                type: 'group',
                items: [
                    {
                        displayName: 'Links',
                        key: 'showLinks',
                        type: 'toggle',
                        default: settings.defaultState.showLinks,
                    },
                    {
                        displayName: 'Link Color',
                        key: 'linkColor',
                        type: 'text',
                        default: settings.defaultState.linkColor,
                    },
                ],
            },
            {
                displayName: 'Positioning',
                type: 'group',
                items: [
                    {
                        displayName: 'Map Center',
                        key: 'mapCenter',
                        type: 'text',
                        default: `${mapCenter.lat},${mapCenter.lng}`,
                    },
                    {
                        displayName: 'Map Zoom',
                        key: 'mapZoom',
                        type: 'slider',
                        min: 1,
                        max: 18,
                        step: 1,
                        default: settings.defaultState.mapZoom,
                    },
                ],
            },
        ];
    }

    // onResize() {
    //     if (this.mapContainer.display.mapDiv) {
    //         this.mapContainer.display.map.invalidateSize();
    //         const mapSize = this.mapContainer.display.map.getSize();
    //         if (mapSize.x > 0 && mapSize.y > 0) {
    //             // On a size invalidation, if the state requires us to auto-fit, we must run it again
    //             if (this.mapContainer.getState().autoFit)
    //                 this.mapContainer.autoFitMapToMarkers();
    //         }
    //     }
    // }
}
