import { App, QueryController } from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { stateRef, setViewStateSpy } = vi.hoisted(() => ({
    stateRef: { current: null as any },
    setViewStateSpy: vi.fn(),
}));

vi.mock('src/main', () => ({ default: class {} }));
vi.mock('src/mapContainer', () => ({
    MapContainer: class MockMapContainer {
        state: any;
        basesQueryResult: any;
        display = {
            viewDiv: document.createElement('div'),
            mapDiv: document.createElement('div'),
            map: {
                invalidateSize: vi.fn(),
                getSize: () => ({ x: 400, y: 300 }),
            },
            controls: { setViewSettings: vi.fn() },
        };
        constructor(_el: any, settings: any) {
            this.state = structuredClone(settings.defaultState);
            stateRef.current = this.state;
        }
        getState() {
            return this.state;
        }
        onOpen = vi.fn();
        onClose = vi.fn();
        highLevelSetViewStateAsync = (state: any, ...args: any[]) => {
            this.state = state;
            stateRef.current = state;
            setViewStateSpy(state, ...args);
            return Promise.resolve(state);
        };
    },
}));

import { BasesMapView } from 'src/basesMapView';
import type MapViewPlugin from 'src/main';
import { DEFAULT_SETTINGS } from 'src/settings';

afterEach(() => {
    vi.clearAllMocks();
});

function makeParentEl(): HTMLElement {
    const el = document.createElement('div') as HTMLElement & {
        hasClass: (cls: string) => boolean;
    };
    el.hasClass = (cls: string) => el.classList.contains(cls);
    return el;
}

describe('BasesMapView followMyLocation handling', () => {
    it('ignores followMyLocation: true from untrusted .base view config', () => {
        const settings = structuredClone(DEFAULT_SETTINGS);
        settings.defaultState.followMyLocation = false;
        const view = new BasesMapView(
            new QueryController(),
            makeParentEl(),
            settings,
            { app: new App() } as unknown as MapViewPlugin,
        );
        view.config = {
            get: (key: string) =>
                key === 'followMyLocation' ? true : undefined,
            set: vi.fn(),
        } as any;

        view.onDataUpdated();

        expect(setViewStateSpy).toHaveBeenCalledTimes(1);
        expect(setViewStateSpy.mock.calls[0][0].followMyLocation).toBe(false);
    });

    it('preserves user defaultState.followMyLocation and active session toggles across onDataUpdated()', () => {
        const settings = structuredClone(DEFAULT_SETTINGS);
        settings.defaultState.followMyLocation = true;
        const view = new BasesMapView(
            new QueryController(),
            makeParentEl(),
            settings,
            { app: new App() } as unknown as MapViewPlugin,
        );
        view.config = {
            get: (): unknown => undefined,
            set: vi.fn(),
        } as any;

        view.onDataUpdated();
        expect(setViewStateSpy.mock.calls[0][0].followMyLocation).toBe(true);

        // User toggles followMyLocation off during the session
        view.mapContainer.state.followMyLocation = false;
        view.onDataUpdated();
        expect(setViewStateSpy.mock.calls[1][0].followMyLocation).toBe(false);

        // User toggles followMyLocation back on during the session
        settings.defaultState.followMyLocation = false;
        view.mapContainer.state.followMyLocation = true;
        view.onDataUpdated();
        expect(setViewStateSpy.mock.calls[2][0].followMyLocation).toBe(true);
    });
});
