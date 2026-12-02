import {
    ItemView,
    MarkdownView,
    Menu,
    MenuItem,
    TFile,
    Vault,
    type ViewStateResult,
    WorkspaceLeaf,
} from 'obsidian';
// Ugly hack for obsidian-leaflet compatability, see https://github.com/esm7/obsidian-map-view/issues/6
import 'leaflet-fullscreen';
import 'leaflet/dist/leaflet.css';
import 'leaflet-geosearch/dist/geosearch.css';
import 'leaflet.markercluster/dist/MarkerCluster.css';
import 'leaflet.markercluster/dist/MarkerCluster.Default.css';
import 'leaflet.markercluster';

import * as consts from 'src/consts';
import MapViewPlugin from 'src/main';
import { MapContainer, type ViewSettings } from 'src/mapContainer';
import { copyState, type MapState, mergeStates } from 'src/mapState';
import { openManagerDialog } from 'src/offlineTiles.svelte';
import { type PluginSettings } from 'src/settings';
import * as utils from 'src/utils';

/*
 * The base class for all of the Map View views.
 * This is confusing with BasesMapView and should probably be renamed...
 */
export abstract class BaseMapView extends ItemView {
    public mapContainer: MapContainer;
    /** The state that was last saved to Obsidian's history stack */
    private lastSavedState: MapState;
    private plugin: MapViewPlugin;
    private settings: PluginSettings;

    /**
     * Construct a new map instance
     * @param leaf The leaf the map should be put in
     * @param settings The plugin settings
     * @param plugin The plugin instance
     */
    constructor(
        leaf: WorkspaceLeaf,
        settings: PluginSettings,
        viewSettings: ViewSettings,
        plugin: MapViewPlugin,
    ) {
        super(leaf);
        this.settings = settings;
        this.plugin = plugin;
        this.navigation = true;
        this.icon = 'map-pin';
        this.mapContainer = new MapContainer(
            this.contentEl,
            settings,
            viewSettings,
            plugin,
            plugin.app,
        );

        this.mapContainer.highLevelSetViewState = (
            partialState: Partial<MapState>,
        ): MapState => {
            if (!this.leaf || this.leaf.view == null) return;
            const viewState = this.leaf?.getViewState();
            if (viewState?.state) {
                const newState = mergeStates(
                    viewState.state as MapState,
                    partialState,
                );
                void this.leaf.setViewState({ ...viewState, state: newState });
                return newState;
            }
            return null;
        };

        this.registerEvent(
            this.app.workspace.on('file-open', (file: TFile) => {
                void this.onFileOpen(file);
            }),
        );
        this.registerEvent(
            this.app.workspace.on(
                'active-leaf-change',
                (leaf: WorkspaceLeaf) => {
                    if (leaf?.view instanceof MarkdownView) {
                        const file = leaf.view.file;
                        void this.onFileOpen(file);
                    }
                },
            ),
        );
    }

    onPaneMenu(menu: Menu, source: string) {
        menu.addItem((item: MenuItem) => {
            item.setTitle('Copy Map View URL').onClick(() => {
                this.mapContainer.copyStateUrl();
            });
            item.setIcon('curly-braces');
        });
        menu.addItem((item: MenuItem) => {
            item.setTitle('Copy Map View code block').onClick(() => {
                this.mapContainer.copyCodeBlock();
            });
            item.setIcon('curly-braces');
        });
        menu.addItem((item: MenuItem) => {
            item.setTitle('Offline maps...').onClick(() => {
                openManagerDialog(
                    this.plugin,
                    this.settings,
                    this.mapContainer,
                );
            });
            item.setIcon('download');
        });
        menu.addItem((item: MenuItem) => {
            item.setTitle('Highlight offline tiles').onClick(() => {
                this.containerEl.doc.body.classList.toggle(
                    'mv-highlight-offline',
                );
            });
            item.setIcon('scan');
            item.setChecked(
                this.containerEl.doc.body.classList.contains(
                    'mv-highlight-offline',
                ),
            );
        });
        super.onPaneMenu(menu, source);
    }

    /**
     * This is the native Obsidian setState method.
     * You should *not* call it directly, but rather through this.leaf.setViewState(state), which will
     * take care of preserving the Obsidian history if required.
     */
    async setState(state: MapState, result: ViewStateResult) {
        if (this.shouldSaveToHistory(state)) {
            result.history = true;
            this.lastSavedState = copyState(state);
        }
        await this.mapContainer.internalSetViewState(
            state,
            true,
            false,
            this.mapContainer.freezeMap,
        );
    }

    /**
     * Native Obsidian getState method.
     */
    getState() {
        return this.mapContainer.state;
    }

    /** Decides and returns true if the given state change, compared to the last saved state, is substantial
     * enough to be saved as an Obsidian history state */
    shouldSaveToHistory(newState: MapState) {
        if (!this.mapContainer.settings.saveHistory) return false;
        if (!this.lastSavedState) return true;
        if (newState.forceHistorySave) {
            newState.forceHistorySave = false;
            return true;
        }
        // If the zoom changed by HISTORY_SAVE_ZOOM_DIFF -- save the history
        if (
            Math.abs(newState.mapZoom - this.lastSavedState.mapZoom) >=
            consts.HISTORY_SAVE_ZOOM_DIFF
        )
            return true;
        // If the previous center is no longer visible -- save the history
        // (this is partially cheating because we use the actual map and not the state object)
        if (
            this.lastSavedState.mapCenter &&
            !this.mapContainer.display.map
                .getBounds()
                .contains(this.lastSavedState.mapCenter)
        )
            return true;
        if (
            newState.query != this.lastSavedState.query ||
            newState.chosenMapSource != this.lastSavedState.chosenMapSource
        )
            return true;
        return false;
    }

    isDarkMode(settings: PluginSettings): boolean {
        if (settings.chosenMapMode === 'dark') return true;
        if (settings.chosenMapMode === 'light') return false;

        // Auto mode - check if the theme is dark
        const theme = (
            this.app.vault as Vault & { getConfig?: (key: string) => unknown }
        ).getConfig?.('theme');
        if (theme === 'obsidian') return true;
        else if (theme === 'moonstone') return false;
        else if (theme === 'system')
            return !this.containerEl.doc.body.classList.contains('theme-light');

        return false;
    }

    async onOpen() {
        await this.mapContainer.onOpen();
        return super.onOpen();
    }

    onClose() {
        this.mapContainer.onClose();
        return super.onClose();
    }

    onResize() {
        this.mapContainer.display.map.invalidateSize();
    }

    async onFileOpen(file: TFile) {
        if (this.getState().followActiveNote) {
            if (file) {
                if (!this.leaf || this.leaf.view == null) return;
                const viewState = this.leaf?.getViewState();
                if (viewState) {
                    const mapState = viewState.state as MapState;
                    const newQuery = utils.replaceFollowActiveNoteQuery(
                        file,
                        this.mapContainer.settings,
                    );
                    // Change the map state only if the file has actually changed. If the user just went back
                    // and forth and the map is still focused on the same file, don't ruin the user's possible
                    // zoom and pan.
                    // However, if the view is an auto-zoom view (unlike an auto-zoom global setting), we re-zoom
                    // on every switch
                    if (
                        mapState.query != newQuery ||
                        this.mapContainer.viewSettings.autoZoom
                    ) {
                        mapState.query = newQuery;
                        await this.mapContainer.internalSetViewState(
                            mapState,
                            true,
                            true,
                        );
                    }
                }
            }
        }
    }
}
