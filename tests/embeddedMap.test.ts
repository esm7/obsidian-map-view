import { App } from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { mapContainerFns } = vi.hoisted(() => ({
    mapContainerFns: {
        onOpen: vi.fn(),
        onClose: vi.fn(),
        highLevelSetViewStateAsync: vi.fn(),
    },
}));

vi.mock('src/main', () => ({ default: class {} }));
vi.mock('src/pluginHelpers', () => ({ findOpenMapView: vi.fn() }));
vi.mock('src/mapContainer', () => ({
    MapContainer: class MockMapContainer {
        defaultState: any;
        display = {
            mapDiv: document.createElement('div'),
            map: {
                invalidateSize: vi.fn(),
                getSize: vi.fn(() => ({ x: 400, y: 300 })),
            },
        };
        updateCodeBlockCallback: any;
        updateCodeBlockFromMapViewCallback: any;
        onOpen = mapContainerFns.onOpen;
        onClose = mapContainerFns.onClose;
        highLevelSetViewStateAsync = mapContainerFns.highLevelSetViewStateAsync;
        getState() {
            return this.defaultState;
        }
        autoFitMapToMarkers = vi.fn();
    },
}));

import { EmbeddedMap } from 'src/embeddedMap';
import type MapViewPlugin from 'src/main';
import { DEFAULT_SETTINGS } from 'src/settings';

const originalResizeObserver = globalThis.ResizeObserver;

afterEach(() => {
    globalThis.ResizeObserver = originalResizeObserver;
    vi.clearAllMocks();
});

describe('EmbeddedMap open/close lifecycle', () => {
    it('does not attach a ResizeObserver or re-open if close() runs during async onOpen()', async () => {
        const observeSpy = vi.fn();
        const disconnectSpy = vi.fn();
        globalThis.ResizeObserver = class MockResizeObserver {
            observe = observeSpy;
            unobserve = vi.fn();
            disconnect = disconnectSpy;
        } as unknown as typeof ResizeObserver;

        let resolveOnOpen: (() => void) | undefined;
        mapContainerFns.onOpen.mockReturnValue(
            new Promise<void>((resolve) => {
                resolveOnOpen = resolve;
            }),
        );
        mapContainerFns.highLevelSetViewStateAsync.mockResolvedValue(
            DEFAULT_SETTINGS.defaultState,
        );

        const parentEl = document.createElement('div');
        const app = new App();
        const plugin = { app } as unknown as MapViewPlugin;

        const embedded = new EmbeddedMap(
            parentEl,
            null as any,
            app,
            structuredClone(DEFAULT_SETTINGS),
            plugin,
        );

        const openPromise = embedded.open(DEFAULT_SETTINGS.defaultState);
        embedded.close();
        resolveOnOpen?.();
        await openPromise;

        expect(observeSpy).not.toHaveBeenCalled();
        expect(
            mapContainerFns.highLevelSetViewStateAsync,
        ).not.toHaveBeenCalled();
        expect(mapContainerFns.onClose).toHaveBeenCalled();
    });

    it('disconnects ResizeObserver and closes if close() runs during highLevelSetViewStateAsync()', async () => {
        const observeSpy = vi.fn();
        const disconnectSpy = vi.fn();
        globalThis.ResizeObserver = class MockResizeObserver {
            observe = observeSpy;
            unobserve = vi.fn();
            disconnect = disconnectSpy;
        } as unknown as typeof ResizeObserver;

        let resolveSetState: (() => void) | undefined;
        mapContainerFns.onOpen.mockResolvedValue(undefined);
        mapContainerFns.highLevelSetViewStateAsync.mockReturnValue(
            new Promise<void>((resolve) => {
                resolveSetState = resolve;
            }),
        );

        const parentEl = document.createElement('div');
        const app = new App();
        const plugin = { app } as unknown as MapViewPlugin;

        const embedded = new EmbeddedMap(
            parentEl,
            null as any,
            app,
            structuredClone(DEFAULT_SETTINGS),
            plugin,
        );

        const openPromise = embedded.open(DEFAULT_SETTINGS.defaultState);
        // Wait a microtask so onOpen resolves and ResizeObserver attaches
        await Promise.resolve();
        expect(observeSpy).toHaveBeenCalledTimes(1);

        embedded.close();
        resolveSetState?.();
        await openPromise;

        expect(disconnectSpy).toHaveBeenCalled();
        expect(parentEl.style.height).toBe('');
    });
});
