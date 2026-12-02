import { createPopper, type Instance as PopperInstance } from '@popperjs/core';
import * as leaflet from 'leaflet';
import { App } from 'obsidian';
import { EmbeddedMap } from 'src/embeddedMap';
import { type MapState, mergeStates } from 'src/mapState';
import { type PluginSettings } from 'src/settings';
import MapViewPlugin from './main';

/***
 * Ideally I would have loved to have a single MapPreviewPopup object and recycle it throughout the app's
 * lifetime. But I was unable to get this to work smoothly due to annoying flashes of the old map when moving
 * between links. Everything I tried, e.g. showing the popup only when the map's 'moveend' event was fired,
 * led to more problems.
 * So the way it works for now, is that a MapPreviewPopup shows a single map, and the map is recreated
 * every time the user hovers a link, requiring loading all the markers etc.
 */
export class MapPreviewPopup {
    private popupDiv: HTMLDivElement = null;
    private mapDiv: HTMLDivElement = null;
    private map: EmbeddedMap = null;
    private targetElement: HTMLElement = null;
    private popupObserver: MutationObserver = null;
    private settings: PluginSettings;
    private plugin: MapViewPlugin;
    private app: App;
    private popperInstance: PopperInstance;
    private isClosed: boolean = false;

    constructor(settings: PluginSettings, plugin: MapViewPlugin, app: App) {
        this.settings = settings;
        this.plugin = plugin;
        this.app = app;

        this.popupDiv = activeDocument.body.createDiv('map-preview-popup');
        this.mapDiv = this.popupDiv.createDiv('map-preview-popup-map');
        this.popupDiv.addClasses(['popover', 'hover-popup']);
        this.map = new EmbeddedMap(
            this.mapDiv,
            null,
            this.app,
            this.settings,
            this.plugin,
            {
                showMinimizeButton: false,
                showZoomButtons: false,
                showMapControls: false,
                showEmbeddedControls: false,
                showOpenButton: false,
                skipAnimations: true,
            },
        );
    }

    async open(
        event: PointerEvent,
        _documentLocation: number,
        markerId: string,
        lat: string,
        lng: string,
    ) {
        if (this.isClosed) return;
        // We don't know how to place the element
        const target = event.targetNode;
        if (!target?.instanceOf(HTMLElement)) return;
        this.targetElement = target;

        // This causes some recalculation of the DOM which for some reason is required to make the animations
        // work as expected
        void this.popupDiv.offsetWidth;
        // This makes sure that we know to close the popup not only when the mouse leaves it, but also when
        // the target element (i.e. the link that caused the popup) is removed from the document, e.g. when
        // the user opens another file or something else happens to the view
        const targetDoc = this.targetElement.doc;
        this.popupObserver = new MutationObserver((_mutations) => {
            if (
                !this.targetElement ||
                !targetDoc.body.contains(this.targetElement) ||
                this.isElementHidden(this.targetElement)
            ) {
                this.close(null);
            }
        });
        this.popupObserver.observe(targetDoc.body, {
            childList: true,
            subtree: true,
        });

        this.popperInstance = createPopper(target, this.popupDiv, {
            placement: 'bottom-start',
        });
        await this.popperInstance.update();
        if (this.isClosed) {
            this.popperInstance?.destroy();
            this.popperInstance = null;
            return;
        }
        this.popupDiv.addClass('show');

        const state: Partial<MapState> = {
            mapCenter: new leaflet.LatLng(parseFloat(lat), parseFloat(lng)),
            mapZoom: this.settings.zoomOnGeolinkPreview,
            embeddedHeight: 0,
        };
        await this.map.open(mergeStates(this.settings.defaultState, state));
        if (this.isClosed) return;
        const marker = markerId
            ? this.map.mapContainer?.findMarkerById(markerId)
            : null;
        if (marker) this.map.mapContainer.setHighlight(marker);
    }

    close(_event: PointerEvent) {
        if (this.isClosed) return;
        this.isClosed = true;
        this.popupDiv?.removeClass('show');
        this.popupObserver?.disconnect();
        this.popupObserver = null;
        this.popperInstance?.destroy();
        this.popperInstance = null;
        this.map?.close();
        // The animation makes it difficult to find the right time to clean up the popup div, so
        // we're just doing it a second after the popup closes
        window.setTimeout(() => {
            if (this.popupDiv)
                this.popupDiv.parentNode?.removeChild(this.popupDiv);
        }, 1000);
    }

    isElementHidden(el: HTMLElement) {
        if (!el) {
            return true;
        }

        // Check if element is hidden by styles
        const style = window.getComputedStyle(el);
        return (
            style.display === 'none' ||
            style.visibility === 'hidden' ||
            style.opacity === '0'
        );
    }
}
