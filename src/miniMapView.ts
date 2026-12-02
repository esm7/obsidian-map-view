import { TFile, type ViewStateResult, WorkspaceLeaf } from 'obsidian';
import { BaseMapView } from 'src/baseMapView';
import MapViewPlugin from 'src/main';
import { type ViewSettings } from 'src/mapContainer';
import { type MapState } from 'src/mapState';
import { type PluginSettings } from 'src/settings';

export class MiniMapView extends BaseMapView {
    constructor(
        leaf: WorkspaceLeaf,
        settings: PluginSettings,
        plugin: MapViewPlugin,
    ) {
        const viewSettings: ViewSettings = {
            showMinimizeButton: false,
            showZoomButtons: true,
            showMapControls: true,
            showFilters: false,
            showView: true,
            viewTabType: 'mini',
            showLinks: false,
            showEmbeddedControls: false,
            showPresets: false,
            showEdit: false,
            showSearch: true,
            showRouting: false,
            showRealTimeButton: true,
            showLockButton: false,
            showOpenButton: true,
            autoZoom: true,
            emptyFitRevertsToDefault: true,
        };
        super(leaf, settings, viewSettings, plugin);
    }

    async onOpen() {
        await super.onOpen();
        this.mapContainer.state.followActiveNote = true;
    }

    async setState(state: MapState, result: ViewStateResult) {
        state.followActiveNote = true;
        await super.setState(state, result);
    }

    getViewType() {
        return 'minimap';
    }

    getDisplayText() {
        return 'Mini Map View';
    }

    getIcon() {
        return 'map-pin';
    }

    async onFileOpen(file: TFile) {
        if (!this.contentEl.isShown) return;
        await super.onFileOpen(file);
        this.mapContainer.display.mapDiv.setCssProps({
            visibility: file ? 'visible' : 'hidden',
        });
    }
}
