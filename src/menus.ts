import { type GeoJSON } from 'geojson';

import * as leaflet from 'leaflet';
import {
    App,
    Editor,
    Menu,
    MenuItem,
    Notice,
    type Pos,
    TAbstractFile,
    TFile,
} from 'obsidian';
import { BaseGeoLayer } from 'src/baseGeoLayer';
import { FileMarker } from 'src/fileMarker';
import { createGeoJsonInFile, GeoJsonLayer } from 'src/geojsonLayer';
import { LocationSearchDialog } from 'src/locationSearchDialog';
import { LocationSuggest } from 'src/locationSuggest';
import MapViewPlugin from 'src/main';
import { MapContainer } from 'src/mapContainer';
import { type MapState } from 'src/mapState';
import { createMarkerInFile, renameMarker } from 'src/markerActions';
import { getMarkerFromUser } from 'src/markerSelectDialog';
import { doRouting } from 'src/routing';
import * as settings from 'src/settings';
import { type PluginSettings } from 'src/settings';
import { SvelteModal } from 'src/svelte';
import { UrlConvertor } from 'src/urlConvertor';
import * as utils from 'src/utils';
import ImportDialog from './components/ImportDialog.svelte';
import TextBoxDialog from './components/TextBoxDialog.svelte';

export function addShowOnMap(
    menu: Menu,
    geolocation: leaflet.LatLng,
    file: TAbstractFile,
    editorLine: number,
    plugin: MapViewPlugin,
    settings: PluginSettings,
    markerIdToHighlight: string = null,
) {
    if (geolocation) {
        menu.addItem((item: MenuItem) => {
            item.setTitle('Show on map');
            item.setSection('mapview');
            item.setIcon('globe');
            const openFunc = async (evt: MouseEvent) =>
                await plugin.openMapWithLocation(
                    geolocation,
                    utils.mouseEventToOpenMode(settings, evt, 'openMap'),
                    file,
                    editorLine,
                    evt.shiftKey,
                    markerIdToHighlight,
                );
            item.onClick(openFunc);
            addPatchyMiddleClickHandler(item, menu, openFunc);
        });
    }
}

const BLOCKED_EXTERNAL_PROTOCOLS = new Set([
    'javascript:',
    'data:',
    'vbscript:',
    'blob:',
    'file:',
    'filesystem:',
    'about:',
    'chrome:',
    'chrome-extension:',
    'devtools:',
    'app:',
]);

export function openSafeExternalUrl(rawUrl: string): boolean {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        new Notice('Blocked invalid external URL.');
        return false;
    }
    if (BLOCKED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
        new Notice(
            `Blocked external URL with unsupported protocol: ${parsed.protocol}`,
        );
        return false;
    }
    window.open(parsed.href, '_blank', 'noopener,noreferrer');
    return true;
}

export function addOpenWith(
    menu: Menu,
    geolocation: leaflet.LatLng,
    name: string,
    settings: settings.PluginSettings,
) {
    if (geolocation) {
        menu.addItem((item: MenuItem) => {
            item.setTitle('Open with default app');
            item.setIcon('map-pin');
            item.setSection('mapview');
            item.onClick((_ev) => {
                if (
                    !Number.isFinite(geolocation.lat) ||
                    !Number.isFinite(geolocation.lng)
                ) {
                    new Notice('Cannot open location: invalid coordinates.');
                    return;
                }
                openSafeExternalUrl(
                    `geo:${encodeURIComponent(geolocation.lat.toString())},${encodeURIComponent(geolocation.lng.toString())}`,
                );
            });
        });
        // Populate menu items from user defined "Open In" strings
        populateOpenInItems(menu, geolocation, name, settings);
    }
}

/**
 * Populate a context menu from the user configurable URLs
 * @param menu The menu to attach
 * @param location The geolocation to use in the menu item
 * @param settings Plugin settings
 */
export function populateOpenInItems(
    menu: Menu,
    location: leaflet.LatLng,
    name: string,
    settings: settings.PluginSettings,
) {
    if (!Number.isFinite(location.lat) || !Number.isFinite(location.lng))
        return;
    const encodedLat = encodeURIComponent(location.lat.toString());
    const encodedLng = encodeURIComponent(location.lng.toString());
    const encodedName = encodeURIComponent(name || '');
    for (const setting of settings.openIn) {
        if (!setting.name || !setting.urlPattern) continue;
        const fullUrl = setting.urlPattern
            .replace(/{x}/g, encodedLat)
            .replace(/{y}/g, encodedLng)
            .replace(/{name}/g, encodedName);
        menu.addItem((item: MenuItem) => {
            item.setTitle(`Open in ${setting.name}`);
            item.setIcon('map-pin');
            item.setSection('mapview');
            item.onClick((_ev) => {
                openSafeExternalUrl(fullUrl);
            });
        });
    }
}

export function addGeolocationToNote(
    menu: Menu,
    app: App,
    plugin: MapViewPlugin,
    editor: Editor,
    file: TFile,
    settings: settings.PluginSettings,
) {
    menu.addItem((item: MenuItem) => {
        item.setTitle('Add geolocation (front matter)');
        item.setSection('mapview');
        item.setIcon('map-pin-plus');
        item.onClick(async (_evt: MouseEvent) => {
            const dialog = new LocationSearchDialog(
                app,
                plugin,
                settings,
                'addToNote',
                'Add geolocation to note',
                editor,
                file,
            );
            dialog.open();
        });
    });
}

export function addFocusNoteInMapView(
    menu: Menu,
    file: TFile,
    settings: settings.PluginSettings,
    plugin: MapViewPlugin,
) {
    menu.addItem((item: MenuItem) => {
        const fileName = utils.trimmedFileName(file);
        item.setTitle(`Focus '${fileName}' in Map View`);
        item.setIcon('map-pinned');
        item.setSection('mapview');
        const openFunc = async (evt: MouseEvent) =>
            await plugin.openMapWithState(
                {
                    query: utils.replaceFollowActiveNoteQuery(file, settings),
                } as MapState,
                utils.mouseEventToOpenMode(settings, evt, 'openMap'),
                true,
            );
        item.onClick(openFunc);
        addPatchyMiddleClickHandler(item, menu, openFunc);
    });
}

export function addUrlConversionItems(
    app: App,
    menu: Menu,
    editor: Editor,
    file: TFile,
    suggestor: LocationSuggest,
    urlConvertor: UrlConvertor,
    settings: PluginSettings,
) {
    if (editor.getSelection()) {
        // If there is text selected, add a menu item to convert it to coordinates using geosearch
        menu.addItem((item: MenuItem) => {
            item.setTitle('Convert to geolocation (geosearch)');
            item.setIcon('search');
            item.setSection('mapview');
            item.onClick(
                async () => await suggestor.selectionToLink(editor, file),
            );
        });
    }

    if (urlConvertor.hasMatchInLine(editor))
        // If the line contains a recognized geolocation that can be converted from a URL parsing rule
        menu.addItem((item: MenuItem) => {
            item.setTitle('Convert to geolocation');
            item.setIcon('search');
            item.setSection('mapview');
            item.onClick(async () => {
                await urlConvertor.convertUrlAtCursorToGeolocation(
                    editor,
                    file,
                );
            });
        });

    menu.addItem((item: MenuItem) => {
        item.setTitle('Paste as geolocation');
        item.setSection('mapview');
        item.setIcon('clipboard-x');
        item.onClick(async () => {
            const clipboard = await navigator.clipboard.readText();
            let clipboardLocation =
                urlConvertor.parseLocationFromUrl(clipboard);
            if (clipboardLocation instanceof Promise)
                clipboardLocation = await clipboardLocation;
            if (clipboardLocation)
                await utils.insertLocationToEditor(
                    app,
                    clipboardLocation.location,
                    editor,
                    file,
                    settings,
                );
        });
    });
}

export function addEmbed(menu: Menu, plugin: MapViewPlugin, editor: Editor) {
    menu.addItem((item: MenuItem) => {
        item.setTitle('Embed a Map View');
        item.setSection('mapview');
        item.setIcon('log-in');
        item.onClick(() => {
            plugin.openQuickEmbed(editor);
        });
    });
}

export function addNewNoteItems(
    menu: Menu,
    geolocation: leaflet.LatLng,
    mapContainer: MapContainer,
    settings: settings.PluginSettings,
    app: App,
) {
    const locationString = `${geolocation.lat},${geolocation.lng}`;
    menu.addItem((item: MenuItem) => {
        item.setTitle('New note here (inline)');
        item.setIcon('edit');
        item.setSection('new');
        const openFunc = async (ev: MouseEvent) => {
            const newFileName = utils.formatWithTemplates(
                settings.newNoteNameFormat,
            );
            const [file, cursorPos] = await utils.newNote(
                app,
                'multiLocation',
                settings.newNotePath,
                newFileName,
                locationString,
                settings.frontMatterKey,
                settings.newNoteTemplate,
            );
            await mapContainer.goToFile(
                file,
                utils.mouseEventToOpenMode(settings, ev, 'openNote'),
                async (editor) =>
                    utils.goToEditorLocation(editor, cursorPos, false),
            );
        };
        item.onClick(openFunc);
        addPatchyMiddleClickHandler(item, menu, openFunc);
    });
    menu.addItem((item: MenuItem) => {
        item.setTitle('New note here (front matter)');
        item.setIcon('edit');
        item.setSection('new');
        const openFunc = async (ev: MouseEvent) => {
            const newFileName = utils.formatWithTemplates(
                settings.newNoteNameFormat,
            );
            const [file, cursorPos] = await utils.newNote(
                app,
                'singleLocation',
                settings.newNotePath,
                newFileName,
                locationString,
                settings.frontMatterKey,
                settings.newNoteTemplate,
            );
            await mapContainer.goToFile(
                file,
                utils.mouseEventToOpenMode(settings, ev, 'openNote'),
                async (editor) =>
                    utils.goToEditorLocation(editor, cursorPos, false),
            );
        };
        item.onClick(openFunc);
        addPatchyMiddleClickHandler(item, menu, openFunc);
    });
}

export function addCopyGeolocationItems(
    menu: Menu,
    geolocation: leaflet.LatLng,
    app: App,
    plugin: MapViewPlugin,
    settings: PluginSettings,
) {
    const locationString = `${geolocation.lat},${geolocation.lng}`;
    menu.addItem((item: MenuItem) => {
        item.setTitle(`Copy geolocation`);
        item.setIcon('copy');
        item.setSection('copy');
        item.onClick((_ev) => {
            const dialog = new SvelteModal(
                TextBoxDialog,
                app,
                plugin,
                settings,
                {
                    label: 'Select a name for the new marker:',
                    existingText: '',
                    onOk: (text: string) => {
                        void navigator.clipboard.writeText(
                            `[${text}](geo:${locationString})`,
                        );
                    },
                },
            );
            dialog.open();
        });
    });
    menu.addItem((item: MenuItem) => {
        item.setTitle(`Copy geolocation as front matter`);
        item.setIcon('copy');
        item.setSection('copy');
        item.onClick((_ev) => {
            void navigator.clipboard.writeText(
                `---\nlocation: "${locationString}"\n---\n\n`,
            );
        });
    });
}

export function addFocusLinesInMapView(
    menu: Menu,
    file: TFile,
    fromLine: number,
    toLine: number,
    numLocations: number,
    plugin: MapViewPlugin,
    settings: settings.PluginSettings,
) {
    menu.addItem((item: MenuItem) => {
        item.setTitle(
            `Focus ${numLocations} ${
                numLocations > 1 ? 'geolocations' : 'geolocation'
            } in Map View`,
        );
        item.setIcon('map-pinned');
        item.setSection('mapview');
        const openFunc = async (evt: MouseEvent) =>
            await plugin.openMapWithState(
                {
                    query: `path:"${file.path}" AND lines:${fromLine}-${toLine}`,
                } as MapState,
                utils.mouseEventToOpenMode(settings, evt, 'openMap'),
                true,
            );
        item.onClick(openFunc);
        addPatchyMiddleClickHandler(item, menu, openFunc);
    });
}

export function addImport(
    menu: Menu,
    editor: Editor,
    file: TFile,
    app: App,
    plugin: MapViewPlugin,
    settings: settings.PluginSettings,
) {
    menu.addItem((item: MenuItem) => {
        item.setTitle('Import geolocations from file...');
        item.setIcon('map-pin-plus-inside');
        item.setSection('mapview');
        item.onClick(async (_evt: MouseEvent) => {
            const dialog = new SvelteModal(
                ImportDialog,
                app,
                plugin,
                settings,
                { editor, file },
            );
            dialog.open();
        });
    });
}

export function populateOpenNote(
    mapContainer: MapContainer,
    fileMarker: FileMarker,
    menu: Menu,
    settings: PluginSettings,
) {
    menu.addItem((item: MenuItem) => {
        item.setTitle('Open note');
        item.setIcon('file');
        item.setSection('open-note');
        item.onClick(async (evt: MouseEvent) => {
            await mapContainer.goToMarker(
                fileMarker,
                utils.mouseEventToOpenMode(settings, evt, 'openNote'),
                true,
            );
        });
        addPatchyMiddleClickHandler(item, menu, async (evt: MouseEvent) => {
            await mapContainer.goToMarker(
                fileMarker,
                utils.mouseEventToOpenMode(settings, evt, 'openNote'),
                true,
            );
        });
    });
}

export function populateRename(
    _mapContainer: MapContainer,
    fileMarker: FileMarker,
    menu: Menu,
    settings: PluginSettings,
    app: App,
    plugin: MapViewPlugin,
) {
    menu.addItem((item: MenuItem) => {
        item.setTitle('Rename...');
        item.setIcon('folder-pen');
        item.setSection('open-note');
        item.onClick(async (_evt: MouseEvent) => {
            await renameMarker(fileMarker, settings, app, plugin);
        });
    });
}

export function addStartEditMode(
    mapContainer: MapContainer,
    fileMarker: FileMarker,
    menu: Menu,
    _settings: PluginSettings,
    _app: App,
    _plugin: MapViewPlugin,
) {
    if (!fileMarker.file) return;
    if (!mapContainer.viewSettings.showEdit) return;
    menu.addItem((item: MenuItem) => {
        item.setTitle('Start Edit Mode');
        item.setIcon('pencil');
        item.setSection('open-note');
        item.onClick(async (_evt: MouseEvent) => {
            mapContainer.highLevelSetViewState({ editMode: true });
            mapContainer.display.controls.openEditSection(fileMarker.file);
        });
    });
}

// The MenuItem object in the Obsidian API doesn't let us listen to a middle-click, so we patch around it
function addPatchyMiddleClickHandler(
    item: MenuItem,
    menu: Menu,
    handler: (ev: MouseEvent) => void | Promise<void>,
) {
    const itemDom = item.dom;
    if (itemDom) {
        itemDom.addEventListener('mousedown', (ev: MouseEvent) => {
            if (ev.button === 1) {
                menu.hide();
                void handler(ev);
            }
        });
    }
}

export function populateRouting(
    mapContainer: MapContainer,
    geolocation: leaflet.LatLng,
    menu: Menu,
    settings: settings.PluginSettings,
    app: App,
    plugin: MapViewPlugin,
    originalEvent: MouseEvent,
    existingLayer?: BaseGeoLayer,
) {
    if (geolocation) {
        menu.addItem((item: MenuItem) => {
            item.setTitle('Mark as routing source');
            item.setSection('mapview');
            item.setIcon('flag');
            item.onClick(() => {
                mapContainer.setRoutingSource(geolocation, existingLayer?.name);
            });
        });

        // We allow "route to point" either from the real-time location or an explicitly selected source
        if (
            mapContainer.display.routingSource ||
            mapContainer.lastRealTimeLocation !== null
        ) {
            menu.addItem((item: MenuItem) => {
                item.setTitle('Route to point');
                item.setSection('mapview');
                item.setIcon('milestone');
                const submenu = item.setSubmenu();
                populateRouteToPoint(
                    mapContainer,
                    geolocation,
                    submenu,
                    settings,
                );
            });
        }
        // If there is no explicitly-selected source, we may have added "route to point" from the GPS location, but still
        // show "route from"
        if (!mapContainer.display.routingSource) {
            menu.addItem((item: MenuItem) => {
                item.setTitle('Route from...');
                item.setSection('mapview');
                item.setIcon('milestone');
                item.onClick(async () => {
                    const result = await getMarkerFromUser(
                        mapContainer.getState().mapCenter,
                        'Select a marker for routing',
                        app,
                        plugin,
                        settings,
                    );
                    if (result) {
                        const [newSource, _] = result;
                        if (newSource && newSource instanceof FileMarker) {
                            mapContainer.setRoutingSource(
                                newSource.location,
                                newSource.name,
                            );
                            const menu = new Menu();
                            populateRouteToPoint(
                                mapContainer,
                                geolocation,
                                menu,
                                settings,
                            );
                            menu.showAtMouseEvent(originalEvent);
                        }
                    }
                });
            });
        }
    }
}

export function populateRouteToPoint(
    mapContainer: MapContainer,
    geolocation: leaflet.LatLng,
    menu: Menu,
    settings: settings.PluginSettings,
) {
    // The first priority is to choose the user-selected routing source.
    // If there isn't any, we try the real-time (GPS) location.
    const routingSource = mapContainer.display.routingSource
        ? mapContainer.display.routingSource.getLatLng()
        : mapContainer.lastRealTimeLocation?.center;
    if (!routingSource)
        throw Error('Called populateRouteToPoint with no routing source');
    menu.addItem((item: MenuItem) => {
        item.setTitle('With external service');
        item.onClick(() => {
            if (
                !Number.isFinite(routingSource.lat) ||
                !Number.isFinite(routingSource.lng) ||
                !Number.isFinite(geolocation.lat) ||
                !Number.isFinite(geolocation.lng)
            ) {
                new Notice('Cannot open route: invalid coordinates.');
                return;
            }
            const routingTemplate = settings.routingUrl;
            const url = routingTemplate
                .replace(
                    /{x0}/g,
                    encodeURIComponent(routingSource.lat.toString()),
                )
                .replace(
                    /{y0}/g,
                    encodeURIComponent(routingSource.lng.toString()),
                )
                .replace(
                    /{x1}/g,
                    encodeURIComponent(geolocation.lat.toString()),
                )
                .replace(
                    /{y1}/g,
                    encodeURIComponent(geolocation.lng.toString()),
                );
            openSafeExternalUrl(url);
        });
    });
    const profiles = settings.routingGraphHopperProfiles.split(',');
    for (const profile of profiles) {
        const cleanedProfile = profile.trim();
        menu.addItem((item: MenuItem) => {
            item.setTitle(`GraphHopper: ${cleanedProfile}`);
            item.onClick(() => {
                void doRouting(
                    routingSource,
                    geolocation,
                    'graphhopper',
                    { profile: cleanedProfile },
                    mapContainer,
                    settings,
                );
            });
        });
    }
}

/*
 * The function's confusing name is because it adds an "add to edited note" menu item when Edit Mode, or "add to note" when not.
 */
export function addMarkerAddToNote(
    menu: Menu,
    geolocation: leaflet.LatLng,
    mapContainer: MapContainer,
    settings: settings.PluginSettings,
    app: App,
    plugin: MapViewPlugin,
) {
    const enabled =
        mapContainer.getState().editMode &&
        mapContainer.display.controls.editModeTools.noteToEdit;
    menu.addItem((item: MenuItem) => {
        item.setTitle('Add to Edit Mode note');
        item.setIcon('edit');
        item.setSection('new');
        item.setDisabled(!enabled);
        item.onClick(() => {
            const file = mapContainer.display.controls.editModeTools.noteToEdit;
            const heading =
                mapContainer.display.controls.editModeTools.noteHeading;
            const tags = mapContainer.display.controls.editModeTools.tags;
            void createMarkerInFile(
                geolocation,
                file,
                heading,
                tags,
                app,
                settings,
                plugin,
            );
        });
    });
}

export function addPathAddToNote(
    menu: Menu,
    geojson: GeoJSON,
    mapContainer: MapContainer,
    settings: settings.PluginSettings,
    app: App,
    _plugin: MapViewPlugin,
    doAfterAdd: () => void,
) {
    const enabled =
        mapContainer.getState().editMode &&
        mapContainer.display.controls.editModeTools.noteToEdit;
    menu.addItem((item: MenuItem) => {
        item.setTitle('Add to Edit Mode note');
        item.setIcon('edit');
        item.setDisabled(!enabled);
        item.onClick(() => {
            const file = mapContainer.display.controls.editModeTools.noteToEdit;
            const heading =
                mapContainer.display.controls.editModeTools.noteHeading;
            const tags = mapContainer.display.controls.editModeTools.tags;
            void createGeoJsonInFile(
                geojson,
                file,
                heading,
                tags,
                app,
                settings,
            );
            if (doAfterAdd) doAfterAdd();
        });
    });
}

/*
 * The context menu on an area of the map where there is no existing marker or a search result, showing mostly options to add
 * a new marker or open this geolocation elsewhere.
 */
export function addMapContextMenuItems(
    mapPopup: Menu,
    geolocation: leaflet.LatLng,
    mapContainer: MapContainer,
    settings: settings.PluginSettings,
    app: App,
    plugin: MapViewPlugin,
    originalEvent: MouseEvent,
) {
    addNewNoteItems(mapPopup, geolocation, mapContainer, settings, app);
    addMarkerAddToNote(
        mapPopup,
        geolocation,
        mapContainer,
        settings,
        app,
        plugin,
    );
    addCopyGeolocationItems(mapPopup, geolocation, app, plugin, settings);
    populateRouting(
        mapContainer,
        geolocation,
        mapPopup,
        settings,
        app,
        plugin,
        originalEvent,
    );
    addOpenWith(mapPopup, geolocation, null, settings);
}

export function addPathContextMenuItems(
    menu: Menu,
    layer: GeoJsonLayer,
    _leafletLayer: leaflet.Layer,
    mouseEvent: MouseEvent,
    mapContainer: MapContainer,
    settings: settings.PluginSettings,
    app: App,
    _plugin: MapViewPlugin,
) {
    // In the case of an embedded JSON...
    if (layer.sourceType === 'geojson' && layer.fileLocation > 0) {
        menu.addItem((item: MenuItem) => {
            item.setTitle('Go to path definition');
            item.onClick(() => {
                void mapContainer.goToMarker(
                    layer,
                    utils.mouseEventToOpenMode(
                        settings,
                        mouseEvent,
                        'openNote',
                    ),
                    false,
                    // Move the cursor right before the GeoJSON in the file, so it will show the map preview and not the source code
                    -1,
                );
            });
        });
    }

    // In the case of a stand-alone file, try to list references to it
    if (layer.file && !layer.fileLocation) {
        const target = layer.file;
        type FoundFile = {
            file: TFile;
            position: Pos | null;
        };
        const results: FoundFile[] = [];
        for (const file of app.vault.getFiles()) {
            const linksFrom = app.metadataCache.getFileCache(file);
            const linksWithPosition = [
                ...(linksFrom?.links ?? []),
                ...(linksFrom?.embeds ?? []),
            ];
            for (const link of linksWithPosition) {
                if (link.link === target.name) {
                    results.push({ file: file, position: link.position });
                }
            }
            for (const link of [...(linksFrom?.frontmatterLinks ?? [])]) {
                if (link.link === target.name) {
                    results.push({ file: file, position: null });
                }
            }
        }
        if (results.length > 0) {
            const addRefernece = (
                menu: Menu,
                reference: FoundFile,
                isSingle: boolean,
            ) => {
                menu.addItem((item: MenuItem) => {
                    item.setTitle(
                        isSingle
                            ? `Open '${reference.file.basename}'`
                            : reference.file.basename,
                    );
                    item.onClick((evt) => {
                        const openMode = utils.mouseEventToOpenMode(
                            settings,
                            evt as MouseEvent,
                            'openNote',
                        );
                        void mapContainer.goToFile(
                            reference.file,
                            openMode,
                            async (editor) => {
                                await utils.goToEditorLocation(
                                    editor,
                                    reference.position
                                        ? reference.position.start.offset
                                        : null,
                                    false,
                                );
                            },
                        );
                    });
                });
            };
            // If there's just one reference to the file -- list it.
            // If there are more, show a submenu.
            if (results.length === 1) {
                addRefernece(menu, results[0], true);
            } else {
                menu.addItem((item: MenuItem) => {
                    item.setTitle('Go to reference...');
                    const submenu = item.setSubmenu();
                    for (const reference of results)
                        addRefernece(submenu, reference, false);
                });
            }
        }
    }

    // Finally, add an option to reveal non-notes in the file explorer
    if (layer.file && layer.file.extension !== 'md') {
        menu.addItem((item: MenuItem) => {
            item.setTitle('Reveal in file explorer');
            item.onClick(() => {
                if (!app.vault.config?.showUnsupportedFiles)
                    new Notice(
                        'Some file types can only be displayed if you turn on "detect all file extensions" in the Obsidian "Files and links" settings.',
                        60 * 1000,
                    );
                const fileExplorer =
                    app.internalPlugins?.getEnabledPluginById('file-explorer');
                fileExplorer?.revealInFolder(layer.file);
            });
        });
    }
}
