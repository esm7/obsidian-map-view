import { ViewPlugin } from '@codemirror/view';
import * as leaflet from 'leaflet';
import {
    App,
    Editor,
    FileView,
    type MarkdownFileInfo,
    type MarkdownPostProcessorContext,
    MarkdownView,
    Menu,
    Modal,
    Notice,
    type ObsidianProtocolData,
    Platform,
    Plugin,
    Setting,
    TAbstractFile,
    TFile,
    WorkspaceLeaf,
} from 'obsidian';
import type { EmbedContext, EmbedRegistry } from 'obsidian-typings';
import {
    BaseGeoLayer,
    cacheTagsFromLayers,
    verifyLocation,
} from 'src/baseGeoLayer';
import { BasesMapView } from 'src/basesMapView';
import { registerCliHandlers } from 'src/cli';
import * as consts from 'src/consts';
import { DisplayRulesCache } from 'src/displayRulesCache';
import { EmbeddedComponent } from 'src/embeddedComponent';
// import { MiniMapView } from 'src/miniMapView';
import { EmbeddedMap } from 'src/embeddedMap';
import {
    buildAndAppendFileMarkers,
    getFrontMatterLocation,
    matchInlineLocation,
} from 'src/fileMarker';
import {
    buildGeoJsonLayers,
    GEOJSON_EVERYTHING,
    GEOJSON_FILE_FILTER,
} from 'src/geojsonLayer';
import {
    type GeoLinkReplacePlugin,
    getLinkReplaceDomEventHandlers,
    getLinkReplaceEditorPlugin,
    replaceLinksPostProcessor,
} from 'src/geoLinkReplacers';
import { LayerCache } from 'src/layerCache';
import { LocationSearchDialog } from 'src/locationSearchDialog';
import { LocationSuggest } from 'src/locationSuggest';
import { MainMapView } from 'src/mainMapView';
import { MapContainer, type ViewSettings } from 'src/mapContainer';
import { MapPreviewPopup } from 'src/mapPreviewPopup';
import {
    getCodeBlock,
    type MapState,
    mergeStates,
    stateFromParsedUrl,
} from 'src/mapState';
import { IconFactory } from 'src/markerIcons';
import * as menus from 'src/menus';
import { purgeTilesBySettings } from 'src/offlineTiles.svelte';
import { findOpenMapView } from 'src/pluginHelpers';
import {
    askForLocation,
    cleanupRealTimeLocation,
    isLocationPossiblyAvailable,
} from 'src/realTimeLocation';
import {
    convertLegacySettings,
    DEFAULT_SETTINGS,
    type OpenBehavior,
    type PluginSettings,
} from 'src/settings';
import { makeSettingsReactive } from 'src/settingsReactive.svelte';
import { SettingsTab } from 'src/settingsTab';
import { SvelteModal } from 'src/svelte';
import { TagSuggest } from 'src/tagSuggest';
import { UrlConvertor } from 'src/urlConvertor';
import * as utils from 'src/utils';
import TextBoxDialog from './components/TextBoxDialog.svelte';

class ConfirmTrackModal extends Modal {
    private onConfirm: () => void;

    constructor(app: App, onConfirm: () => void) {
        super(app);
        this.onConfirm = onConfirm;
    }

    onOpen() {
        this.setTitle('Start real-time location tracking?');
        const { contentEl } = this;
        contentEl.createEl('p', {
            text: 'An external link requested real-time GPS tracking in Map View. Confirming will pan the map to your live location and request map tiles for that area.',
        });
        new Setting(contentEl)
            .addButton((btn) =>
                btn.setButtonText('Cancel').onClick(() => {
                    this.close();
                }),
            )
            .addButton((btn) =>
                btn
                    .setButtonText('Start tracking')
                    .setCta()
                    .onClick(() => {
                        this.close();
                        this.onConfirm();
                    }),
            );
    }

    onClose() {
        this.contentEl.empty();
    }
}

export default class MapViewPlugin extends Plugin {
    settings: PluginSettings;
    /*
     * This object keeps a single global repository of the layers (markers & paths) that are known to Map View.
     * These layers are mapped to files they belong to, and they have a mapping from a container ID to
     * "physical" leaflet.Layer objects on the various map containers that are currently active, if any.
     * If null, it means that the layer cache was not yet initialized.
     */
    public layerCache: LayerCache | null = null;
    private layerCacheInitStarted: boolean = false;
    public iconFactory: IconFactory;
    public displayRulesCache: DisplayRulesCache;
    private suggestor: LocationSuggest;
    private tagSuggestor: TagSuggest;
    private urlConvertor: UrlConvertor;
    private mapPreviewPopup: MapPreviewPopup;
    public editorLinkReplacePlugin: ViewPlugin<GeoLinkReplacePlugin>;
    // Includes all the known tags that are within layers, both inline (which are not necessarily known to Obsidian)
    // and actual Obsidian tags
    public allTags: Set<string>;
    private allMapContainers: MapContainer[] = [];

    async onload() {
        await this.loadSettings();
        await convertLegacySettings(this.settings, this);

        // Add a new ribbon entry to the left bar
        this.addRibbonIcon('map-pin', 'Open map view', (ev: MouseEvent) => {
            void this.openMap(
                utils.mouseEventToOpenMode(this.settings, ev, 'openMap'),
            );
        });

        this.registerView(consts.MAP_VIEW_NAME, (leaf: WorkspaceLeaf) => {
            return new MainMapView(leaf, this.settings, this);
        });

        this?.registerBasesView('map-view-plugin', {
            name: 'Map View',
            icon: 'map-pin',
            factory: (controller, containerEl) =>
                new BasesMapView(controller, containerEl, this.settings, this),
            options: () => BasesMapView.getViewOptions(this.settings),
        });

        this.editorLinkReplacePlugin = getLinkReplaceEditorPlugin(this);
        this.registerEditorExtension([
            this.editorLinkReplacePlugin,
            getLinkReplaceDomEventHandlers(this),
        ]);

        this.displayRulesCache = new DisplayRulesCache(this.app);
        this.displayRulesCache.build(this.settings.displayRules);

        // Currently not in use; the feature is frozen until I have the time to work on its various quirks
        // this.registerView(consts.MINI_MAP_VIEW_NAME, (leaf: WorkspaceLeaf) => {
        // 	return new MiniMapView(leaf, this.settings, this);
        // });

        this.registerObsidianProtocolHandler(
            'mapview',
            async (params: ObsidianProtocolData) => {
                if (params.action === 'mapview') {
                    if (params.mvaction === 'showonmap') {
                        const location =
                            params.centerLat && params.centerLng
                                ? new leaflet.LatLng(
                                      parseFloat(params.centerLat),
                                      parseFloat(params.centerLng),
                                  )
                                : null;
                        const newState = {
                            mapCenter: location,
                            mapZoom: this.settings.zoomOnGoFromNote,
                        } as MapState;
                        await this.openMapWithState(
                            newState,
                            'replaceCurrent',
                            false,
                        );
                    } else if (params.mvaction === 'track') {
                        // Require explicit confirmation before starting real-time GPS tracking
                        // from an external URI, as tile requests at the tracked location could
                        // disclose the user's coordinates to the tile provider.
                        new ConfirmTrackModal(this.app, () => {
                            const newState: Partial<MapState> = {
                                followMyLocation: true,
                            };
                            void this.openMapWithState(
                                newState as MapState,
                                'replaceCurrent',
                                false,
                            );
                        }).open();
                    } else {
                        const state = stateFromParsedUrl(params);
                        // If a saved URL is opened in another device on which there aren't the same sources, use
                        // the default source instead
                        if (
                            state.chosenMapSource >=
                            this.settings.mapSources.length
                        )
                            state.chosenMapSource =
                                DEFAULT_SETTINGS.defaultState.chosenMapSource;
                        await this.openMapWithState(
                            state,
                            'replaceCurrent',
                            false,
                        );
                    }
                }
            },
        );

        this.registerMarkdownCodeBlockProcessor(
            'mapview',
            async (
                source: string,
                el: HTMLElement,
                ctx: MarkdownPostProcessorContext,
            ) => {
                let state: MapState | null = null;
                let customViewSettings: Partial<ViewSettings> | null = null;
                try {
                    const parsed = JSON.parse(source) as {
                        customViewSettings?: Partial<ViewSettings>;
                        [key: string]: unknown;
                    };
                    const {
                        customViewSettings: parsedViewSettings,
                        ...rawStateObj
                    } = parsed;
                    customViewSettings = parsedViewSettings ?? null;
                    state = stateFromParsedUrl(rawStateObj);
                } catch (e: unknown) {
                    const message =
                        e instanceof Error
                            ? e.message
                            : typeof e === 'string'
                              ? e
                              : JSON.stringify(e);
                    el.setText(
                        'Map View is unable to parse this saved state: ' +
                            message,
                    );
                }
                if (state) {
                    // Allow templates in the embedded query, e.g. to automatically insert the file name
                    state.query = utils.formatEmbeddedWithTemplates(
                        state.query,
                        utils.escapeDoubleQuotes(ctx.sourcePath),
                    );
                    const map = new EmbeddedMap(
                        el,
                        ctx,
                        this.app,
                        this.settings,
                        this,
                        customViewSettings,
                    );
                    const fullState = mergeStates(
                        this.settings.defaultState,
                        state,
                    );
                    await map.open(fullState);
                }
            },
        );

        if (this.settings.handleGeoJsonCodeBlocks) {
            this.registerMarkdownCodeBlockProcessor(
                'geojson',
                async (
                    _source: string,
                    el: HTMLElement,
                    ctx: MarkdownPostProcessorContext,
                ) => {
                    const sectionInfo = ctx.getSectionInfo(el);
                    if (sectionInfo) {
                        const lineStart = sectionInfo.lineStart;
                        const query = `path:"${ctx.sourcePath}" AND lines:${lineStart}-${lineStart}`;
                        const map = new EmbeddedMap(
                            el,
                            ctx,
                            this.app,
                            this.settings,
                            this,
                            // The 'Save' button is extremely unwelcome in a geojson
                            { showEmbeddedControls: false },
                        );
                        const fullState = mergeStates(
                            this.settings.defaultState,
                            { query, lock: true, autoFit: true },
                        );
                        await map.open(fullState);
                    }
                },
            );
        }

        if (this.settings.handlePathEmbeds) {
            const embedRegistry: EmbedRegistry = this.app.embedRegistry;
            if (embedRegistry) {
                const unregistered = GEOJSON_FILE_FILTER.filter(
                    (ext) => !embedRegistry.isExtensionRegistered(ext),
                );
                if (unregistered.length > 0) {
                    embedRegistry.registerExtensions(
                        unregistered,
                        (context: EmbedContext, file: TFile, _) => {
                            const component = new EmbeddedComponent(
                                context.containerEl,
                                this,
                                this.app,
                                this.settings,
                                file,
                                '',
                            );
                            return component;
                        },
                    );
                }
            } else
                console.error(
                    'Cannot register Map View embeds: embed registry not found.',
                );
        }

        this.registerMarkdownPostProcessor(replaceLinksPostProcessor(this));

        this.suggestor = new LocationSuggest(this.app, this.settings);
        this.tagSuggestor = new TagSuggest(this.app, this);
        this.urlConvertor = new UrlConvertor(this.app, this.settings);

        this.registerEditorSuggest(this.suggestor);
        this.registerEditorSuggest(this.tagSuggestor);

        this.iconFactory = new IconFactory(activeDocument.body);

        this.mapPreviewPopup = null;

        this.allTags = new Set();

        // Register commands to the command palette
        // Command that opens the map view (same as clicking the map icon)
        this.addCommand({
            id: 'open-map-view',
            name: 'Open map',
            icon: 'map-pin',
            callback: () => {
                void this.app.workspace
                    .getLeaf()
                    .setViewState({ type: consts.MAP_VIEW_NAME });
            },
        });

        // Command that looks up the selected text to find the location
        this.addCommand({
            id: 'convert-selection-to-location',
            name: 'Convert Selection to Geolocation',
            icon: 'scan',
            editorCheckCallback: (
                checking,
                editor,
                view: MarkdownView | MarkdownFileInfo,
            ) => {
                if (checking) return editor.getSelection().length > 0;
                const file = view.file;
                if (file) void this.suggestor.selectionToLink(editor, file);
            },
        });

        // Command that adds a blank inline location at the cursor location
        this.addCommand({
            id: 'insert-geolink',
            name: 'Add inline geolocation link',
            icon: 'link-2',
            editorCallback: (editor, _view) => {
                const positionBeforeInsert = editor.getCursor();
                editor.replaceSelection('[](geo:)');
                editor.setCursor({
                    line: positionBeforeInsert.line,
                    ch: positionBeforeInsert.ch + 1,
                });
            },
        });

        // Command that opens the location search dialog and creates a new note from this location
        this.addCommand({
            id: 'new-geolocation-note',
            icon: 'edit',
            name: 'New geolocation note',
            callback: () => {
                const dialog = new LocationSearchDialog(
                    this.app,
                    this,
                    this.settings,
                    'newNote',
                    'New geolocation note',
                );
                dialog.open();
            },
        });

        // Command that opens the location search dialog and adds the location to the current note
        this.addCommand({
            id: 'add-frontmatter-geolocation',
            name: 'Add geolocation (front matter) to current note',
            icon: 'binoculars',
            editorCallback: (editor, view) => {
                const dialog = new LocationSearchDialog(
                    this.app,
                    this,
                    this.settings,
                    'addToNote',
                    'Add geolocation to note',
                    editor,
                    view.file,
                );
                dialog.open();
            },
        });

        this.addCommand({
            id: 'open-map-search',
            name: 'Search active map or open a new one',
            icon: 'map-pin',
            callback: async () => {
                let view = findOpenMapView(this.app);
                if (!view)
                    view = await this.openMap(this.settings.openMapBehavior);
                if (view) {
                    this.app.workspace.setActiveLeaf(view.leaf, {
                        focus: true,
                    });
                    view.mapContainer.openSearch();
                }
            },
        });

        this.addCommand({
            id: 'quick-map-embed',
            name: 'Add an embedded map',
            icon: 'log-in',
            editorCallback: (editor: Editor, _ctx) => {
                this.openQuickEmbed(editor);
            },
        });

        this.addCommand({
            id: 'focus-note-in-map-view',
            name: 'Focus current note in map',
            icon: 'map-pinned',
            editorCallback: (
                _editor: Editor,
                ctx: MarkdownView | MarkdownFileInfo,
            ) => {
                this.focusNoteInMap(ctx.file);
            },
        });

        if (this.settings.supportRealTimeGeolocation) {
            this.addCommand({
                id: 'gps-focus-in-map-view',
                name: 'GPS: find location and focus',
                icon: 'locate',
                callback: async () => {
                    const location = await askForLocation(
                        this.app,
                        this.settings,
                    );
                    if (location) {
                        const newState = {
                            mapCenter: location.center,
                            mapZoom: this.settings.zoomOnGoFromNote,
                        } as MapState;
                        await this.openMapWithState(newState, 'replaceCurrent');
                    }
                },
            });

            this.addCommand({
                id: 'gps-follow-me-with-map-view',
                name: 'GPS: focus and follow me',
                icon: 'locate',
                callback: async () => {
                    const location = await askForLocation(
                        this.app,
                        this.settings,
                    );
                    if (location) {
                        const newState = {
                            mapCenter: location.center,
                            mapZoom: this.settings.zoomOnGoFromNote,
                            followMyLocation: true,
                        } as MapState;

                        await this.openMapWithState(newState, 'replaceCurrent');
                    }
                },
            });

            this.addCommand({
                id: 'gps-copy-inline-location',
                name: 'GPS: copy inline location',
                icon: 'map-pin-check',
                callback: async () => {
                    const location = await askForLocation(
                        this.app,
                        this.settings,
                    );
                    if (location) {
                        const dialog = new SvelteModal(
                            TextBoxDialog,
                            this.app,
                            this,
                            this.settings,
                            {
                                label: 'Select a name for the new marker:',
                                existingText: '',
                                onOk: (text: string) => {
                                    void navigator.clipboard.writeText(
                                        `[${text}](geo:${location.center.lat},${location.center.lng})`,
                                    );
                                },
                            },
                        );
                        dialog.open();
                    }
                },
            });

            this.addCommand({
                id: 'gps-new-note-here',
                name: 'GPS: new geolocation note',
                icon: 'map-pin-plus-inside',
                callback: async () => {
                    const location = await askForLocation(
                        this.app,
                        this.settings,
                    );
                    if (location) {
                        await this.newFrontMatterNote(
                            location.center,
                            null,
                            '',
                            {},
                        );
                    }
                },
            });

            this.addCommand({
                id: 'gps-add-to-current-note-front-matter',
                name: 'GPS: add geolocation (front matter) to current note',
                icon: 'map-pin-plus',
                editorCallback: async (_editor: Editor, ctx) => {
                    const location = await askForLocation(
                        this.app,
                        this.settings,
                    );

                    if (location) {
                        const locationString = `"${location.center.lat},${location.center.lng}"`;
                        await utils.verifyOrAddFrontMatter(
                            this.app,
                            ctx.file,
                            this.settings.frontMatterKey,
                            locationString,
                            false,
                        );
                    }
                },
            });

            this.addCommand({
                id: 'gps-add-to-current-note-inline',
                name: 'GPS: add geolocation (inline) at current position',
                icon: 'map-pin-pen',
                editorCallback: async (editor: Editor, ctx) => {
                    const location = await askForLocation(
                        this.app,
                        this.settings,
                    );
                    if (location) {
                        const dialog = new SvelteModal(
                            TextBoxDialog,
                            this.app,
                            this,
                            this.settings,
                            {
                                label: 'Select a name for the new marker:',
                                existingText: '',
                                onOk: (text: string) => {
                                    void utils.insertLocationToEditor(
                                        this.app,
                                        location.center,
                                        editor,
                                        ctx.file,
                                        this.settings,
                                        null,
                                        null,
                                        text,
                                    );
                                },
                            },
                        );
                        dialog.open();
                    }
                },
            });
        }

        if ('registerCliHandler' in this) {
            registerCliHandlers(this, this.app, this.settings);
        }

        this.addSettingTab(new SettingsTab(this.app, this));

        // Add items to the file context menu (run when the context menu is built)
        // This is the context menu in the File Explorer and clicking "More options" (three dots) from within a file.
        this.registerEvent(
            this.app.workspace.on('file-menu', (menu, file, source, leaf) =>
                this.onFileMenu(menu, file, source, leaf),
            ),
        );

        this.registerEvent(
            this.app.workspace.on('file-open', (file: TFile) => {
                if (this.settings.autoAddLocationIfEmptyProperty)
                    void this.addFrontMatterLocationIfEmpty(file);
            }),
        );

        this.registerEvent(
            this.app.workspace.on('active-leaf-change', (leaf) => {
                if (utils.lastUsedLeaves.contains(leaf)) {
                    utils.lastUsedLeaves.remove(leaf);
                }
                utils.lastUsedLeaves.unshift(leaf);
            }),
        );

        // Currently frozen until I have time to work on this feature's quirks
        // if (this.app.workspace.layoutReady) this.initMiniMap()
        // else this.app.workspace.onLayoutReady(() => this.initMiniMap());

        // Add items to the editor context menu (run when the context menu is built)
        // This is the context menu when right clicking within an editor view.
        this.registerEvent(
            this.app.workspace.on('editor-menu', (menu, editor, view) => {
                const file = view.file;
                if (file) this.onEditorMenu(menu, editor, view as MarkdownView);
            }),
        );

        // Watch for pasted text and add a 'locations:' front matter where applicable if the user pastes
        // an inline geolocation
        this.registerEvent(
            this.app.workspace.on(
                'editor-paste',
                (evt: ClipboardEvent, editor: Editor) => {
                    if (evt.defaultPrevented) return;
                    if (this.settings.fixFrontMatterOnPaste) {
                        const text = evt.clipboardData?.getData('text');
                        if (text) {
                            const inlineMatch = matchInlineLocation(text);
                            if (inlineMatch && inlineMatch.length > 0) {
                                const file = utils.getFile(this.app);
                                if (file) {
                                    // The pasted text contains an inline location, so try to help the user by verifying
                                    // a frontmatter exists without interfering with Obsidian's native paste handling
                                    void utils
                                        .verifyOrAddFrontMatterForInline(
                                            this.app,
                                            editor,
                                            file,
                                            this.settings,
                                        )
                                        .then((updated) => {
                                            if (updated) {
                                                new Notice(
                                                    "The note's front matter was updated to denote locations are present",
                                                );
                                            }
                                        })
                                        .catch((e) => {
                                            console.error(
                                                'Map View: failed to update front matter on paste:',
                                                e,
                                            );
                                        });
                                }
                            }
                        }
                    }
                },
            ),
        );

        if (this.settings.loadLayersAhead)
            this.app.workspace.onLayoutReady(() => {
                void this.buildInitialLayersCache();
                // Register the 'create' event only on layout ready, since we don't want it fired on the initial vault scan
                this.registerEvent(
                    this.app.vault.on('create', (file) => {
                        void this.updateMarkersWithRelationToFile(
                            null,
                            file,
                            false,
                        );
                    }),
                );
            });
        this.registerEvent(
            this.app.vault.on('delete', (file) => {
                void this.updateMarkersWithRelationToFile(
                    file.path,
                    null,
                    true,
                );
            }),
        );
        this.registerEvent(
            this.app.metadataCache.on('changed', (file) => {
                void this.updateMarkersWithRelationToFile(
                    file.path,
                    file,
                    false,
                );
                if (this.settings.autoAddLocationIfEmptyProperty) {
                    // Monitor changes to the active file from the metadata perspective. If a location property was added to it,
                    // we may want to add a geolocation there
                    const activeView =
                        this.app.workspace.getActiveViewOfType(MarkdownView);
                    if (activeView && activeView.file === file) {
                        void this.addFrontMatterLocationIfEmpty(file);
                    }
                }
            }),
        );
        this.registerEvent(
            this.app.vault.on('rename', (file, oldPath) => {
                void this.renameFile(oldPath, file);
            }),
        );
        this.registerEvent(
            // This event handler is meant only for files that are not notes, but we still care about their 'modify' events.
            // For notes we use the metadataCache.on('changed') above.
            // However the above does not work on stand-alone files that Map View reads, e.g. geojson, gpx etc.
            this.app.vault.on('modify', (file: TAbstractFile) => {
                if (file instanceof TFile) {
                    if (file.extension === 'md') return;
                    if (GEOJSON_FILE_FILTER.includes(file.extension))
                        void this.updateMarkersWithRelationToFile(
                            file.path,
                            file,
                            false,
                        );
                }
            }),
        );

        void purgeTilesBySettings(this.settings);
    }

    public findOpenMainView(): WorkspaceLeaf {
        const maps = this.app.workspace.getLeavesOfType(consts.MAP_VIEW_NAME);
        if (maps && maps.length > 0) return maps[0];
        else return null;
    }

    /*
     * The plugin needs to keep track of which map containers are active.
     * This is tricky, and even more when it comes to EmbeddedMap objects, as Obsidian doesn't give any tools to do that
     * reliably.
     */
    public registerMapContainer(mapContainer: MapContainer) {
        this.allMapContainers.push(mapContainer);
    }

    public async openMap(
        openBehavior: OpenBehavior,
        state?: MapState,
    ): Promise<MainMapView> {
        // Find the best candidate for a leaf to open the map view on according to the required
        // behavior.
        let chosenLeaf: WorkspaceLeaf = null;
        // Prepare a few options for a candidate leaf
        const openMapView = this.findOpenMainView();
        const existingLeafToReplace = this.app.workspace.getLeaf(false);
        const emptyLeaf = this.app.workspace.getLeavesOfType('empty');
        let createPane = false;
        let createTab = false;
        switch (openBehavior) {
            case 'replaceCurrent':
                chosenLeaf = existingLeafToReplace;
                if (!chosenLeaf && emptyLeaf) chosenLeaf = emptyLeaf[0];
                break;
            case 'dedicatedPane':
                chosenLeaf = openMapView;
                if (!chosenLeaf) createPane = true;
                break;
            case 'dedicatedTab':
                chosenLeaf = openMapView;
                if (!chosenLeaf) createTab = true;
                break;
            case 'alwaysNewPane':
                createPane = true;
                break;
            case 'alwaysNewTab':
                createTab = true;
                break;
            case 'lastUsed':
                throw Error('This option is not supported here');
        }
        if (createTab) chosenLeaf = this.app.workspace.getLeaf('tab');
        if (createPane)
            chosenLeaf = this.app.workspace.getLeaf(
                'split',
                this.settings.newPaneSplitDirection,
            );
        if (!chosenLeaf) {
            chosenLeaf = this.app.workspace.getLeaf(true);
        }
        this.app.workspace.setActiveLeaf(chosenLeaf);
        // The chosen leaf may or may not already be a Map View leaf.
        // If it's a Map View leaf, and we were not asked to set a specific state, we don't change anything,
        // because the user won't appreciate the state reset.
        // If it's not a Map View leaf, or if we were asked to use a specific state, we set it.
        if (state || chosenLeaf.getViewState()?.type !== consts.MAP_VIEW_NAME)
            await chosenLeaf.setViewState({
                type: consts.MAP_VIEW_NAME,
                state: state ?? this.settings.defaultState,
            });
        if (chosenLeaf.view instanceof MainMapView) return chosenLeaf.view;
        return null;
    }

    public focusNoteInMap(file: TFile) {
        void this.openMapWithState(
            {
                query: utils.replaceFollowActiveNoteQuery(file, this.settings),
            } as MapState,
            this.settings.openMapBehavior,
            true,
        );
    }

    public async openMapWithState(
        state: MapState,
        openBehavior: OpenBehavior,
        forceAutoFit?: boolean,
        highlightFile: TAbstractFile = null,
        highlightFileLine: number = null,
        highlightMarkerId: string = null,
    ) {
        const mapView = await this.openMap(openBehavior, state);
        if (mapView?.mapContainer) {
            const map = mapView.mapContainer;
            if (forceAutoFit || state.autoFit) await map.autoFitMapToMarkers();
            if (highlightFile) {
                const markerToHighlight = map.findMarkerByFileLine(
                    highlightFile,
                    highlightFileLine,
                );
                map.setHighlight(markerToHighlight);
            } else if (highlightMarkerId) {
                const markerToHighlight = map.findMarkerById(highlightMarkerId);
                map.setHighlight(markerToHighlight);
            }
        }
    }

    /**
     * Open an instance of the map at the given geolocation.
     * The active query is cleared so we'll be sure that the location is actually displayed.
     * @param location The geolocation to open the map at
     * @param openBehavior the behavior to use
     * @param file the file this location belongs to (for highlighting)
     * @param fileLine the line in the file (if it's an inline link)
     * @param keepZoom don't zoom the map
     */
    async openMapWithLocation(
        location: leaflet.LatLng,
        openBehavior: OpenBehavior,
        file: TAbstractFile | null = null,
        fileLine: number = null,
        keepZoom: boolean = false,
        markerIdToHighlight: string = null,
    ) {
        let newState = {
            mapCenter: location,
            query: '',
        } as MapState;
        if (!keepZoom)
            newState = mergeStates(newState, {
                mapZoom: this.settings.zoomOnGoFromNote,
            });
        await this.openMapWithState(
            newState,
            openBehavior,
            false,
            file,
            fileLine,
            markerIdToHighlight,
        );
    }

    /**
     * Get the geolocation on the current editor line and its name
     * @param editor obsidian Editor instance
     * @param view obsidian FileView instance
     * @private
     */
    private getLocationOnEditorLine(
        editor: Editor,
        lineNumber: number,
        view: FileView,
        alsoFrontMatter: boolean,
    ): [leaflet.LatLng, string] {
        const line = editor.getLine(lineNumber);
        const match = matchInlineLocation(line)[0];
        let selectedLocation = null;
        let name = null;
        if (match) {
            selectedLocation = new leaflet.LatLng(
                parseFloat(match.groups.lat),
                parseFloat(match.groups.lng),
            );
            name = match.groups.name;
        } else if (alsoFrontMatter) {
            const fmLocation = getFrontMatterLocation(
                view.file,
                this.app,
                this.settings,
            );
            if (line.indexOf('location') > -1 && fmLocation) {
                selectedLocation = fmLocation;
                name = view.file.name;
            }
        }
        if (selectedLocation) {
            verifyLocation(selectedLocation);
            return [selectedLocation, name];
        }
        return null;
    }

    public openGeoLink(
        event: MouseEvent | TouchEvent,
        _documentLocation: number | null,
        markerId: string | null,
        lat: string,
        lng: string,
    ) {
        const parsedLat = parseFloat(lat);
        const parsedLng = parseFloat(lng);
        if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLng)) return;
        event.preventDefault();
        // Special iOS behavior (https://github.com/esm7/obsidian-map-view/issues/301)
        if (!Platform.isIosApp) event.stopImmediatePropagation();
        const location = new leaflet.LatLng(parsedLat, parsedLng);
        const openMode =
            'button' in event
                ? utils.mouseEventToOpenMode(this.settings, event, 'openMap')
                : this.settings.openMapBehavior;
        void this.openMapWithLocation(
            location,
            openMode,
            null,
            null,
            false,
            markerId,
        );
        this.closeGeoLinkPreview();
    }

    public openGeoLinkContextMenu(
        event: MouseEvent,
        _documentLocation: number | null,
        markerId: string | null,
        lat: string,
        lng: string,
        name: string,
    ): boolean {
        // Special iOS behavior (https://github.com/esm7/obsidian-map-view/issues/301)
        if (!this.settings.handleGeolinkContextMenu || Platform.isIosApp)
            return false;
        const parsedLat = parseFloat(lat);
        const parsedLng = parseFloat(lng);
        if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLng))
            return false;
        event.preventDefault();
        event.stopImmediatePropagation();
        const location = new leaflet.LatLng(parsedLat, parsedLng);
        this.closeGeoLinkPreview();
        const menu = new Menu();
        menus.addShowOnMap(
            menu,
            location,
            null,
            null,
            this,
            this.settings,
            markerId,
        );
        menus.addOpenWith(menu, location, name, this.settings);
        menu.showAtPosition(event);
        return true;
    }

    public handleGeoLinkPointerUp(event: PointerEvent): boolean {
        // Special iOS behavior (https://github.com/esm7/obsidian-map-view/issues/301)
        if (!Platform.isIosApp) {
            event.preventDefault();
            event.stopImmediatePropagation();
            return true;
        }
        return false;
    }

    public handleGeoLinkPointerDown(event: PointerEvent): boolean {
        // Special iOS behavior (https://github.com/esm7/obsidian-map-view/issues/301)
        this.closeGeoLinkPreview();
        if (!Platform.isIosApp) {
            event.preventDefault();
            event.stopImmediatePropagation();
            return true;
        }
        return false;
    }

    public handleGeoLinkTouchStart(
        event: TouchEvent,
        documentLocation: number | null,
        markerId: string | null,
        lat: string,
        lng: string,
    ): boolean {
        // Special iOS behavior (https://github.com/esm7/obsidian-map-view/issues/301)
        // Unfortunately this means that a single tap launches the link in iOS, even if the user intended to drag.
        if (Platform.isIosApp) {
            this.openGeoLink(event, documentLocation, markerId, lat, lng);
            return true;
        }
        return false;
    }

    public openGeoLinkPreview(
        event: MouseEvent,
        documentLocation: number | null,
        markerId: string | null,
        lat: string,
        lng: string,
    ) {
        if (!this.settings.showGeolinkPreview) return;
        const parsedLat = parseFloat(lat);
        const parsedLng = parseFloat(lng);
        if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLng)) return;
        if (this.mapPreviewPopup) {
            this.mapPreviewPopup.close(null);
            this.mapPreviewPopup = null;
        }
        // See the class comment in MapPreviewPopup.
        // This is inefficient: the map is loaded every time a user hovers a link, which can be time-consuming
        // for huge vaults.
        this.mapPreviewPopup = new MapPreviewPopup(
            this.settings,
            this,
            this.app,
        );
        void this.mapPreviewPopup.open(
            event as PointerEvent,
            documentLocation,
            markerId,
            lat,
            lng,
        );
    }

    public closeGeoLinkPreview() {
        this.mapPreviewPopup?.close(null);
        this.mapPreviewPopup = null;
    }

    onunload() {
        this.closeGeoLinkPreview();
        for (const container of [...this.allMapContainers]) {
            container.onClose();
        }
        this.allMapContainers = [];
        cleanupRealTimeLocation();
        if (this.settings.handlePathEmbeds) {
            const embedRegistry: EmbedRegistry = this.app.embedRegistry;
            if (embedRegistry) {
                embedRegistry.unregisterExtensions(GEOJSON_FILE_FILTER);
            }
        }
    }

    /** Initialise the plugin settings from Obsidian's cache */
    async loadSettings() {
        this.settings = Object.assign({}, structuredClone(DEFAULT_SETTINGS));
        Object.assign(this.settings, await this.loadData());
        this.settings = makeSettingsReactive(this.settings);
    }

    /** Save the plugin settings to Obsidian's cache so it can be reused later. */
    async saveSettings() {
        await this.saveData(this.settings);
    }

    initMiniMap() {
        if (
            this.app.workspace.getLeavesOfType(consts.MINI_MAP_VIEW_NAME).length
        )
            return;
        void this.app.workspace
            .getRightLeaf(false)
            .setViewState({ type: consts.MINI_MAP_VIEW_NAME });
    }

    onFileMenu(
        menu: Menu,
        file: TAbstractFile,
        _source: string,
        leaf?: WorkspaceLeaf,
    ) {
        const editor =
            leaf && leaf.view instanceof MarkdownView ? leaf.view.editor : null;
        if (file instanceof TFile) {
            const location = getFrontMatterLocation(
                file,
                this.app,
                this.settings,
            );
            if (location) {
                // If there is a geolocation in the front matter of the file
                // Add an option to open it in the map
                menus.addShowOnMap(
                    menu,
                    location,
                    file,
                    null,
                    this,
                    this.settings,
                );
                // Add an option to open it in the default app
                menus.addOpenWith(menu, location, file.name, this.settings);
            } else {
                if (editor) {
                    // If there is no valid geolocation in the front matter, add a menu item to populate it.
                    menus.addGeolocationToNote(
                        menu,
                        this.app,
                        this,
                        editor,
                        file,
                        this.settings,
                    );
                }
            }
            if (utils.isMobile(this.app)) {
                // On mobile there's no editor context menu, so add it here instead
                this.onEditorMenu(menu, editor, leaf.view as MarkdownView);
            }
            menus.addFocusNoteInMapView(menu, file, this.settings, this);
            menus.addImport(menu, editor, file, this.app, this, this.settings);
        }
    }

    onEditorMenu(menu: Menu, editor: Editor, view: MarkdownView) {
        if (!editor) return;
        if (view instanceof FileView) {
            let multiLineMode = false;
            const [fromLine, toLine, geolocations] =
                this.geolocationsWithinSelection(editor, view);
            if (geolocations.length > 0) {
                multiLineMode = true;
                menus.addFocusLinesInMapView(
                    menu,
                    view.file,
                    fromLine,
                    toLine,
                    geolocations.length,
                    this,
                    this.settings,
                );
            }
            if (!multiLineMode) {
                const editorLine = editor.getCursor().line;
                const [location, name] =
                    this.getLocationOnEditorLine(
                        editor,
                        editorLine,
                        view,
                        true,
                    ) ?? [];
                if (location) {
                    const editorLine = editor.getCursor().line;
                    menus.addShowOnMap(
                        menu,
                        location,
                        view.file,
                        editorLine,
                        this,
                        this.settings,
                    );
                    menus.addOpenWith(menu, location, name, this.settings);
                }
            }
            menus.addUrlConversionItems(
                this.app,
                menu,
                editor,
                view.file,
                this.suggestor,
                this.urlConvertor,
                this.settings,
            );
            menus.addEmbed(menu, this, editor);
        }
    }

    geolocationsWithinSelection(
        editor: Editor,
        view: MarkdownView,
    ): [number, number, leaflet.LatLng[]] {
        const editorSelections = editor.listSelections();
        if (editorSelections && editorSelections.length > 0) {
            const anchorLine = editorSelections[0].anchor.line;
            const headLine = editorSelections[0].head.line;
            if (anchorLine != headLine) {
                const fromLine = Math.min(anchorLine, headLine);
                const toLine = Math.max(anchorLine, headLine);
                const geolocations: leaflet.LatLng[] = [];
                for (let line = fromLine; line <= toLine; line++) {
                    const [geolocationOnLine, _] =
                        this.getLocationOnEditorLine(
                            editor,
                            line,
                            view,
                            false,
                        ) ?? [];
                    if (geolocationOnLine) geolocations.push(geolocationOnLine);
                }
                return [fromLine, toLine, geolocations];
            }
        }
        return [null, null, []];
    }

    openQuickEmbed(editor: Editor) {
        const searchDialog = new LocationSearchDialog(
            this.app,
            this,
            this.settings,
            'custom',
            'Quick Map Embed',
            editor,
        );
        searchDialog.customOnSelect = (selection, _evt) => {
            const state = mergeStates(this.settings.defaultState, {
                mapCenter: selection.location,
            });
            if (state.mapZoom < consts.MIN_QUICK_EMBED_ZOOM)
                state.mapZoom = consts.MIN_QUICK_EMBED_ZOOM;
            const codeBlock = getCodeBlock(state);
            const cursor = editor.getCursor();
            editor.transaction({
                changes: [{ from: cursor, text: codeBlock }],
            });
            editor.setCursor({
                line: cursor.line + codeBlock.split('\n').length,
                ch: 0,
            });
        };
        searchDialog.setPlaceholder(
            'Quick map embed: search for an address, landmark or business name to center the map on.',
        );
        searchDialog.open();
    }

    async newFrontMatterNote(
        location: leaflet.LatLng,
        ev: MouseEvent | KeyboardEvent | null,
        query: string,
        extraLocationData: utils.ExtraLocationData,
    ) {
        const locationString = `${location.lat},${location.lng}`;
        const newFileName = utils.formatWithTemplates(
            this.settings.newNoteNameFormat,
            query,
        );
        const [file, cursorPos] = await utils.newNote(
            this.app,
            'singleLocation',
            this.settings.newNotePath,
            newFileName,
            locationString,
            this.settings.frontMatterKey,
            this.settings.newNoteTemplate,
            extraLocationData,
        );
        // If there is an open map view, use it to decide how and where to open the file.
        // Otherwise, open the file from the active leaf
        const mapView = findOpenMapView(this.app);
        if (mapView) {
            await mapView.mapContainer.goToFile(
                file,
                ev?.ctrlKey ? 'dedicatedPane' : 'replaceCurrent',
                async (editor) =>
                    utils.goToEditorLocation(editor, cursorPos, false),
            );
        } else {
            const leaf = this.app.workspace.getLeaf(false);
            await leaf.openFile(file, { active: true });
            const editor = utils.getEditor(this.app);
            if (editor)
                await utils.goToEditorLocation(editor, cursorPos, false);
        }
    }

    private async buildInitialLayersCache() {
        // This initialization can happen from two places:
        // 1. From the layout-ready event, if the settings allow it.
        // 2. From a mapContainer, if it needs to open Map View before the layout-ready event (this happens if Obsidian opens with a
        //    Map View already).
        if (this.layerCacheInitStarted) return;
        const startTime = this.settings.debug ? performance.now() : 0;
        this.layerCacheInitStarted = true;
        const files = this.app.vault.getMarkdownFiles();
        const geoJsonFiles = this.app.vault
            .getFiles()
            .filter((file) => GEOJSON_EVERYTHING.includes(file.extension));
        const newMarkers = await buildAndAppendFileMarkers(
            files,
            this.settings,
            this.app,
            this,
        );
        const geoJsonLayers = await buildGeoJsonLayers(
            geoJsonFiles,
            this.settings,
            this.app,
            this,
        );
        const allLayers = Array.combine([newMarkers, geoJsonLayers]);
        cacheTagsFromLayers(allLayers, this.allTags);
        const layerCache = new LayerCache();
        // We do this on a variable rather than directly on the member so Map Views will be able to easily know when the initialization
        // was done
        for (const layer of allLayers) layerCache.add(layer);
        this.layerCache = layerCache;
        if (this.settings.debug) {
            console.debug(
                'buildInitialLayersCache:',
                `${(performance.now() - startTime).toFixed(1)}ms`,
            );
            console.debug(
                'Map View initialized with',
                this.layerCache.size,
                'markers & paths.',
            );
        }
    }

    /**
     * Run when a file is deleted, renamed or *changed*.
     * When a file is changed, the same is populated in fileRemoved and fileAddedOrChanged, so its layers are removed and then re-added.
     * WARNING: THIS METHOD RUNS A LOT. When a Map View is open and a note is edited anywhere in Obsidian,
     * this method can be called repeatedly during typing, and thus must be very efficient to not cause
     * delays for the user.
     * @param fileRemoved The old file path
     * @param fileAddedOrChanged The new file data
     */
    public async updateMarkersWithRelationToFile(
        fileRemoved: string,
        fileAddedOrChanged: TAbstractFile,
        _skipMetadata: boolean,
    ): Promise<BaseGeoLayer[]> {
        if (!this.layerCache) return;
        if (fileRemoved) {
            this.layerCache.deleteAllFromFile(fileRemoved);
        }
        let newLayers: BaseGeoLayer[] = [];
        if (fileAddedOrChanged && fileAddedOrChanged instanceof TFile) {
            // Add file layers from the added/modified file. These layers may be (and usually are) identical
            // to the ones already on the map
            newLayers = await buildAndAppendFileMarkers(
                [fileAddedOrChanged],
                this.settings,
                this.app,
                this,
            );

            if (GEOJSON_EVERYTHING.includes(fileAddedOrChanged.extension)) {
                const geoJsonLayers = await buildGeoJsonLayers(
                    [fileAddedOrChanged],
                    this.settings,
                    this.app,
                    this,
                );
                newLayers.push(...geoJsonLayers);
            }
            cacheTagsFromLayers(newLayers, this.allTags);
        }
        for (const layer of newLayers) {
            if (this.layerCache.get(layer.id))
                console.error(`Layer ID ${layer.id} already in map!`);
            this.layerCache.add(layer);
        }
        this.maintainMapContainersList();
        for (const mapContainer of this.allMapContainers) {
            // We want to update each map container about the updated list of layers.
            // To do this, we take all its layers, remove the ones that belong to fileRemoved if any, and add
            // those from newLayers.
            // The mapContainer then compares this list to what it has internally and updates the map layers.
            // As an optimization, if we don't remove any layers, we'll use the mapContainer.display.layers object as-is.
            // If we do, we'll copy it aside, because we don't want to modify the mapContainer's internal structure here.
            const existingLayers =
                fileRemoved &&
                mapContainer.display.layers.hasLayersFromFile(fileRemoved)
                    ? new LayerCache(mapContainer.display.layers)
                    : mapContainer.display.layers;
            if (fileRemoved) existingLayers.deleteAllFromFile(fileRemoved);
            const newMarkers = mapContainer.filterAndPrepareMarkers(
                newLayers,
                mapContainer.state,
            );
            const combinedLayersIterator = utils.combineIterables(
                existingLayers.layers,
                newMarkers,
            );
            try {
                mapContainer.updateMapLayers(combinedLayersIterator);
            } catch (e) {
                console.error('Error updating layers on file modification:', e);
                console.error(
                    'This happened on container:',
                    mapContainer,
                    'which:',
                    Boolean(mapContainer.display.mapDiv?.isConnected),
                );
            }
        }
        return newLayers;
    }

    /*
     * What I would have liked to do in the case a file is renamed, is to handle it with the updateMarkersWithRelationToFile
     * method above.
     * In theory, we could remove the old path and re-add the layers from 'file'.
     * However, Obsidian puts us in an awkward position: the 'file' object does not yet have metadata built for it, and
     * there is no way to register for a metadata change event in the case of a rename (as of 2025-07). Seems like the API
     * was built under the assumption that handling rename is straight-forward.
     * So, we are left with no choice but to create a special flow for rename, which is basically simple: we need to iterate
     * over all the layer cache structures (both the main one and the mapContainer internal ones) and update them.
     */
    public async renameFile(oldPath: string, file: TAbstractFile) {
        if (file instanceof TFile) {
            this.layerCache.renameFile(oldPath, file.path);
            this.maintainMapContainersList();
            for (const mapContainer of this.allMapContainers) {
                mapContainer.display.layers.renameFile(oldPath, file.path);
            }
            const fileLayers = this.layerCache.getLayersByFile(file.path);
            for (const layer of fileLayers) layer.renameContainingFile(file);
        }
    }

    public async waitForInitialization() {
        if (!this.layerCacheInitStarted) await this.buildInitialLayersCache();
        while (true) {
            if (this.layerCache) break;
            await new Promise((resolve) => window.setTimeout(resolve, 100));
        }
    }

    public refreshDisplayRules() {
        this.displayRulesCache.build(this.settings.displayRules);
        for (const layer of this.layerCache.layers) {
            layer.runDisplayRules(this);
        }
    }

    public refreshAllMapViews() {
        for (const mapContainer of this.allMapContainers) {
            void mapContainer.refreshMap();
        }
    }

    /*
     * Try to find map containers that are no longer used (i.e. not displayed or loaded anywhere) and clean their references
     * from the layer maps.
     * Since map containers can exist in many forms (full Map View instances, embedded maps, map previews...), there is no
     * reliable way that Obsidian provides to track them, so we make a best effort here.
     * This method needs to be pretty fast (as it's called from editor updates).
     */
    private maintainMapContainersList() {
        const cleanedContainers = this.allMapContainers.filter(
            (mapContainer) => {
                return Boolean(mapContainer.display.mapDiv?.isConnected);
            },
        );

        // If containers were removed, remove their references from all geoLayers
        if (cleanedContainers.length < this.allMapContainers.length) {
            const remainingIds = new Set(
                cleanedContainers.map(
                    (container: MapContainer) => container.containerId,
                ),
            );
            const removedContainerIds = this.allMapContainers
                .filter((container) => !remainingIds.has(container.containerId))
                .map((container) => container.containerId);

            if (removedContainerIds.length > 0) {
                for (const layer of this.layerCache.layers) {
                    for (const containerId of removedContainerIds) {
                        if (layer.geoLayers.has(containerId)) {
                            layer.geoLayers.delete(containerId);
                        }
                    }
                }
            }
        }
        this.allMapContainers = cleanedContainers;
    }

    private async addFrontMatterLocationIfEmpty(file: TFile) {
        // Warning: this needs to be very efficient, as it runs many times on file changes!
        if (!file) return;
        if (!utils.isMobile(this.app)) return;
        const exclude = this.settings.autoAddLocationExclude;
        if (exclude && exclude.length > 0 && file.path.contains(exclude))
            return;
        const fileCache = this.app.metadataCache.getFileCache(file);
        const keyName = this.settings.frontMatterKey;
        if (
            fileCache.frontmatter &&
            fileCache.frontmatter[keyName] === null &&
            isLocationPossiblyAvailable(this.settings)
        ) {
            const location = await askForLocation(this.app, this.settings);
            if (location) {
                const locationString = `${location.center.lat},${location.center.lng}`;
                await this.app.fileManager.processFrontMatter(
                    file,
                    (frontmatter: Record<string, unknown>) => {
                        frontmatter[keyName] = locationString;
                    },
                );
            }
        }
    }
}
