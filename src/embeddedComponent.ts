import { App, Component, TFile } from 'obsidian';
import { EmbeddedMap } from 'src/embeddedMap';
import MapViewPlugin from 'src/main';
import { mergeStates } from 'src/mapState';
import { type PluginSettings } from 'src/settings';

export class EmbeddedComponent extends Component {
    private plugin: MapViewPlugin;
    private contentEl: HTMLElement;
    private app: App;
    private file: TFile;
    private settings: PluginSettings;
    private map: EmbeddedMap | null = null;

    public constructor(
        contentEl: HTMLElement,
        plugin: MapViewPlugin,
        app: App,
        settings: PluginSettings,
        file: TFile,
        _linkText: string | null,
    ) {
        super();
        this.contentEl = contentEl;
        this.plugin = plugin;
        this.app = app;
        this.file = file;
        this.settings = settings;
    }

    loadFile() {}

    onload() {
        const query = `path:"${this.file.path}"`;
        this.map = new EmbeddedMap(
            this.contentEl,
            null,
            this.app,
            this.settings,
            this.plugin,
            // The 'Save' button is extremely unwelcome here
            { showEmbeddedControls: false },
        );
        const fullState = mergeStates(this.settings.defaultState, {
            query,
            lock: true,
            autoFit: true,
        });
        void this.map.open(fullState);
    }

    onunload() {
        this.map?.close();
        this.map = null;
    }
}
