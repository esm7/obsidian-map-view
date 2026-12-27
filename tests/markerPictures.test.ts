import { describe, it, expect, vi } from 'vitest';
import type { MetadataCache, TFile } from 'obsidian';
import { markerPicture } from 'src/markerPictures';
import * as L from 'leaflet';

const note = { path: 'notes/place.md' } as TFile;
function cacheFor(cover?: unknown) {
    const lookup = vi.fn((path: string) =>
        path === 'missing.png'
            ? null
            : { path, extension: path.split('.').pop() },
    );
    return {
        getFileCache: () => ({
            frontmatter: { cover },
            embeds: [
                { link: 'doc.pdf' },
                { link: 'first.jpg' },
                { link: 'second.png' },
            ],
        }),
        getFirstLinkpathDest: lookup,
    } as unknown as MetadataCache;
}
describe('Picture in Marker', () => {
    it('selects the first local image in document order', () => {
        const cache = cacheFor('other.jpg');
        expect(markerPicture(cache, note, '  ')?.path).toBe('first.jpg');
        expect(cache.getFirstLinkpathDest).toHaveBeenCalledWith(
            'first.jpg',
            note.path,
        );
    });
    it('resolves lists, aliases, wikilinks and Markdown paths', () => {
        expect(
            markerPicture(
                cacheFor(['missing.png', '![[photos/a.PNG|200]]']),
                note,
                ' cover ',
            )?.path,
        ).toBe('photos/a.PNG');
        expect(
            markerPicture(cacheFor('![image](local.jpg)'), note, 'cover')?.path,
        ).toBe('local.jpg');
    });
    it('does not fetch remote pictures or substitute another field', () => {
        const cache = cacheFor('https://example.org/a.jpg');
        expect(markerPicture(cache, note, 'cover')).toBeNull();
        expect(markerPicture(cache, note, 'missing')).toBeNull();
        expect(cache.getFirstLinkpathDest).not.toHaveBeenCalled();
    });
    it('persists the field name', () => {
        const state = {
            mapCenter: L.latLng(1, 2),
            pictureProperty: 'cover',
            pictureInMarker: true,
        } as MapState;
        expect(
            stateFromParsedUrl(stateToRawObject(state)).pictureProperty,
        ).toBe('cover');
    });
});
import {
    areStatesEqual,
    stateFromParsedUrl,
    stateToRawObject,
    type MapState,
} from 'src/mapState';
it('round trips the view option and distinguishes false from a truthy string', () => {
    const state = {
        mapCenter: L.latLng(1, 2),
        pictureInMarker: true,
    } as MapState;
    expect(stateFromParsedUrl(stateToRawObject(state)).pictureInMarker).toBe(
        true,
    );
    expect(areStatesEqual(state, { ...state, pictureInMarker: false })).toBe(
        false,
    );
    expect(
        stateFromParsedUrl({ pictureInMarker: 'false' }).pictureInMarker,
    ).toBe(false);
});
