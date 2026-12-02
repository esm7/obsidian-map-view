import dayjs from 'dayjs';

import * as leaflet from 'leaflet';
import {
    App,
    type BlockCache,
    type CachedMetadata,
    Editor,
    type EditorPosition,
    type FrontMatterCache,
    getAllTags,
    getFrontMatterInfo,
    type HeadingCache,
    MarkdownView,
    Notice,
    Platform,
    TFile,
    WorkspaceLeaf,
} from 'obsidian';
import wildcard from 'wildcard';
import * as regex from './regex';
import * as settings from './settings';

/**
 * Pure TypeScript vault path join/normalizer (desktop & mobile safe, no Node.js `path`).
 */
export function joinVaultPath(...parts: string[]): string {
    const segments: string[] = [];
    for (const part of parts) {
        if (!part) continue;
        for (const segment of part.replace(/\\/g, '/').split('/')) {
            if (!segment || segment === '.') continue;
            if (segment === '..') {
                if (segments.length > 0) segments.pop();
            } else {
                segments.push(segment);
            }
        }
    }
    return segments.join('/');
}

/**
 * An ordered stack (latest first) of the latest used leaves.
 * Maintained by the main plugin object.
 */
export const lastUsedLeaves: WorkspaceLeaf[] = [];

export function getLastUsedValidMarkdownLeaf() {
    for (const leaf of lastUsedLeaves) {
        if (
            leaf.parent &&
            leaf.view instanceof MarkdownView &&
            !leaf.getViewState()?.pinned
        ) {
            return leaf;
        }
    }
    return null;
}

const FORBIDDEN_JSON_PATH_PARTS = new Set([
    '__proto__',
    'constructor',
    'prototype',
]);

export function resolveJsonPath(
    json: unknown,
    path: string,
): string | undefined {
    // Convert a string path like "some.path.to.data.0" to the value at that path in JSON
    // Remove leading/trailing curly braces and split the path into parts
    const pathParts = path.replace(/[{}]/g, '').split('.');
    // Use reduce with safe own-property record lookups to traverse the path
    const value = pathParts.reduce<unknown>((current, part) => {
        if (FORBIDDEN_JSON_PATH_PARTS.has(part)) {
            return undefined;
        }
        if (
            current !== null &&
            typeof current === 'object' &&
            Object.keys(current).includes(part)
        ) {
            return (current as Record<string, unknown>)[part];
        }
        return undefined;
    }, json);
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean')
        return String(value);
    return undefined;
}

export type GooglePlacesApiPlace = {
    location?: {
        latitude?: number;
        longitude?: number;
    };
    displayName?: {
        text?: string;
    };
    formattedAddress?: string;
    [key: string]: unknown;
};

export type ExtraLocationData = {
    googleMapsPlaceData?: google.maps.places.PlaceResult | GooglePlacesApiPlace;
};

function replaceJsonPaths(content: string, json: ExtraLocationData) {
    // Use regex to find all patterns like {{some.path.to.data.0}}

    // Find patterns to replace that start with an attribute of json
    for (const [key, data] of Object.entries(json)) {
        const regex = new RegExp(`{{${key}\\.(.*?)}}`, 'g');
        return content.replace(regex, (_, path: string) => {
            const result = resolveJsonPath(data, path);
            return result ? result : '';
        });
    }
    return content;
}

export function formatWithTemplates(
    s: string,
    query = '',
    extraLocationData: ExtraLocationData = {},
) {
    const datePattern = /{{date:([a-zA-Z\-/.:]*)}}/g;
    const queryPattern = /{{query}}/g;
    let replaced = s
        .replace(datePattern, (_, pattern: string) => {
            return dayjs().format(pattern);
        })
        .replace(queryPattern, query);

    replaced = replaceJsonPaths(replaced, extraLocationData);

    return replaced;
}

export function formatEmbeddedWithTemplates(s: string, fileName: string) {
    const fileNamePattern = /\$filename\$/g;
    const replaced = s.replace(fileNamePattern, fileName);
    return replaced;
}

export function escapeDoubleQuotes(s: string) {
    const escapePattern = /"/g;
    const replaced = s.replace(escapePattern, '\\$&');
    return replaced;
}

type NewNoteType = 'singleLocation' | 'multiLocation';

const CURSOR = '$CURSOR$';

function sanitizeFileName(s: string) {
    // Note that the slash character '/' is deliberately not here. It must be considered as a legal part of a file
    // name so users can specify directories
    const illegalChars = /[?<>:*|"]/g;
    return s.replace(illegalChars, '-');
}

export function sanitizePlaceNameForNoteName(s: string) {
    const initiallySanitized = sanitizeFileName(s);
    // In addition to the sanitization used for file names, we do additional sanitization that is meant for
    // *place names*, which are not supposed to include a slash
    const moreIllegalCars = /\//g;
    return initiallySanitized.replace(moreIllegalCars, '-');
}

/**
 * Create a new markdown note and populate with the location
 * @param app The Obsidian App instance
 * @param newNoteType The location format to encode as
 * @param directory The directory path to put the file in
 * @param fileName The name of the file
 * @param location The geolocation
 * @param templatePath Optional path to a template to use for constructing the new file
 */
export async function newNote(
    app: App,
    newNoteType: NewNoteType,
    directory: string,
    fileName: string,
    location: string,
    frontMatterKey: string,
    templatePath: string,
    extraLocationData?: ExtraLocationData,
): Promise<[TFile, number]> {
    let templateContent = '';
    if (templatePath && templatePath.length > 0)
        templateContent = await app.vault.adapter.read(templatePath);

    templateContent = formatWithTemplates(
        templateContent,
        '',
        extraLocationData,
    );

    const templateFrontMatterInfo = getFrontMatterInfo(templateContent);

    let newFrontMatterContents: string;
    let contentsBody: string;
    // `$CURSOR$` is used to set the cursor
    if (newNoteType === 'singleLocation') {
        newFrontMatterContents = `${frontMatterKey}: "${location}"`;
        contentsBody = CURSOR;
    } else {
        newFrontMatterContents = 'locations:';
        contentsBody = `[${CURSOR}](geo:${location})\n`;
    }
    let content = `---\n${newFrontMatterContents}\n${
        templateFrontMatterInfo.frontmatter
    }---\n\n${contentsBody}${templateContent.substring(
        templateFrontMatterInfo.contentStart,
    )}`;

    if (!directory) directory = '';
    if (!fileName) fileName = '';
    const filePath = joinVaultPath(directory, fileName);
    let fullName = sanitizeFileName(filePath);
    if (await app.vault.adapter.exists(fullName + '.md'))
        fullName += Math.random() * 1000;
    const cursorLocation = content.indexOf(CURSOR);
    content = content.replace(CURSOR, '');
    try {
        const file = await app.vault.create(fullName + '.md', content);
        return [file, cursorLocation];
    } catch (e: unknown) {
        console.error('Map View: cannot create file', fullName, e);
        const detail =
            e instanceof Error
                ? e.message
                : typeof e === 'string'
                  ? e
                  : 'unknown error';
        const error: Error & { cause?: unknown } = new Error(
            `Cannot create file named ${fullName}: ${detail}`,
        );
        error.cause = e;
        throw error;
    }
}

/**
 * Go to a character index in the note
 * @param editor The Obsidian Editor instance
 * @param fileLocation The character index in the file to go to
 * @param highlight If true will select the whole line
 */
export async function goToEditorLocation(
    editor: Editor,
    fileLocation: number,
    highlight: boolean,
) {
    if (fileLocation) {
        const pos = editor.offsetToPos(fileLocation);
        if (highlight) {
            const lineContent = editor.getLine(pos.line);
            editor.setSelection(
                { ch: 0, line: pos.line },
                { ch: lineContent.length, line: pos.line },
            );
        } else {
            editor.setCursor(pos);
            editor.refresh();
        }
    }
    editor.focus();
}

// Creates or modifies a front matter that has the field `fieldName: fieldValue`.
// Returns true if a change to the note was made.
export async function verifyOrAddFrontMatter(
    app: App,
    file: TFile,
    fieldName: string,
    fieldValue: string,
    skipIfExists: boolean = true,
): Promise<boolean> {
    let locationAdded = false;
    await app.fileManager.processFrontMatter(
        file,
        (frontmatter: Record<string, unknown>) => {
            if (
                fieldName in frontmatter &&
                frontmatter[fieldName] !== null &&
                skipIfExists
            ) {
                locationAdded = false;
                return;
            }
            frontmatter[fieldName] = fieldValue;
            locationAdded = true;
        },
    );
    return locationAdded;
}

export async function verifyOrAddFrontMatterForInline(
    app: App,
    // If no editor, the content of the file is used instead
    editor: Editor | null,
    file: TFile,
    settings: settings.PluginSettings,
): Promise<boolean> {
    // If the user has a custom tag to denote a location, and this tag exists in the note, there's no need to add
    // a front-matter
    const tagNameToSearch = settings.tagForGeolocationNotes?.trim();
    if (tagNameToSearch?.length > 0) {
        if (editor) {
            // If the user supplied an editor, use it to search for the tag name
            if (editor.getValue()?.contains(tagNameToSearch)) return false;
        } else {
            // Otherwise we need to open the file
            const content = await app.vault.read(file);
            if (content.includes(tagNameToSearch)) return false;
        }
    }
    // Otherwise, verify this note has a front matter with an empty 'locations' tag
    return await verifyOrAddFrontMatter(app, file, 'locations', '');
}

/**
 * Update the inline geolocation
 * @param app The Obsidian Editor instance
 * @param file The TFile containing the location to update
 * @param geolocationMatch Regex match info related to the inline geolocation
 * @param newLocation - a new location to use
 * @param newName - a new name to use or null if unchanged
 */
export async function updateInlineGeolocation(
    app: App,
    file: TFile,
    fileLocation: number,
    geolocationMatch: RegExpMatchArray,
    newLocation: leaflet.LatLng,
    newName: string | null,
): Promise<void> {
    const content = await app.vault.read(file);
    const groups = geolocationMatch?.groups;
    if (groups) {
        const newGeoLocationText = `[${newName ?? groups.name}](geo:${newLocation.lat},${newLocation.lng})`;
        // We want to replace just the part containing the coordinates, not optional tags that follow and are
        // included in geolocationMatch. So we do a re-match without any tags, to know the length of the part
        // we want to replace.
        // The "old" inline syntax isn't supported here, but it's so antique I think it's fine.
        const matchWithoutTags = geolocationMatch[0].match(
            regex.INLINE_LOCATION_WITHOUT_TAGS,
        );
        if (!matchWithoutTags) {
            console.error(
                'Cannot update inline geolocation:',
                geolocationMatch[0],
            );
            return;
        }
        const oldGeolocationText = matchWithoutTags[0];
        const before = content.slice(0, fileLocation);
        const after = content.slice(fileLocation + oldGeolocationText.length);
        await app.vault.modify(file, `${before}${newGeoLocationText}${after}`);
    }
}

export function replaceFollowActiveNoteQuery(
    file: TFile,
    settings: settings.PluginSettings,
) {
    return settings.queryForFollowActiveNote.replace(/\$PATH\$/g, file.path);
}

export function getView(app: App, leafToUse?: WorkspaceLeaf): MarkdownView {
    const view =
        leafToUse && leafToUse.view instanceof MarkdownView
            ? leafToUse.view
            : app.workspace.getActiveViewOfType(MarkdownView);
    return view;
}

export function getEditor(app: App, leafToUse?: WorkspaceLeaf): Editor {
    const view = getView(app, leafToUse);
    if (view) return view.editor;
    return null;
}

export function getFile(app: App, leafToUse?: WorkspaceLeaf): TFile {
    const view = getView(app, leafToUse);
    if (view) return view.file;
    return null;
}

/**
 * Insert a geo link into the editor at the cursor position
 * @param location The geolocation to convert to text and insert
 * @param editor The Obsidian Editor instance
 * @param replaceStart The EditorPosition to start the replacement at. If null will replace any text selected
 * @param replaceLength The EditorPosition to stop the replacement at. If null will replace any text selected
 */
export async function insertLocationToEditor(
    app: App,
    location: leaflet.LatLng,
    editor: Editor,
    file: TFile,
    settings: settings.PluginSettings,
    replaceStart?: EditorPosition,
    replaceLength?: number,
    label?: string,
) {
    const locationString = `[${label ?? ''}](geo:${location.lat},${
        location.lng
    })`;
    const cursor = editor.getCursor();
    if (replaceStart && replaceLength) {
        editor.replaceRange(locationString, replaceStart, {
            line: replaceStart.line,
            ch: replaceStart.ch + replaceLength,
        });
    } else editor.replaceSelection(locationString);
    // We want to put the cursor right after the beginning of the newly-inserted link
    const newCursorPos = replaceStart ? replaceStart.ch + 1 : cursor.ch + 1;
    editor.setCursor({ line: cursor.line, ch: newCursorPos });
    await verifyOrAddFrontMatterForInline(app, editor, file, settings);
}

/**
 * Matches a string with a regex according to a position (typically of a cursor).
 * Will return a result only if a match exists and the given position is part of it.
 */
export function matchByPosition(
    s: string,
    r: RegExp,
    position: number,
): RegExpMatchArray {
    const matches = s.matchAll(r);
    for (const match of matches) {
        if (
            match.index <= position &&
            position <= match.index + match[0].length
        )
            return match;
    }
    return null;
}

export function isMobile(_app: App): boolean {
    return Platform.isMobile;
}

export function trimmedFileName(file: TFile) {
    const MAX_LENGTH = 12;
    const name = file.basename;
    if (name.length > MAX_LENGTH)
        return (
            name.slice(0, MAX_LENGTH / 2) +
            '...' +
            name.slice(name.length - MAX_LENGTH / 2)
        );
    else return name;
}

export function mouseEventToOpenMode(
    settings: settings.PluginSettings,
    ev: MouseEvent,
    settingType: 'openMap' | 'openNote',
) {
    // There are events that don't include middle-click information (some 'click' handlers), so in such cases
    // we invoke this function from keyDown, and don't want to invoke it twice in case it wasn't actually
    // a middle click
    if (settingType === 'openNote') {
        if (ev.button === 1) return settings.markerMiddleClickBehavior;
        else if (ev.ctrlKey) return settings.markerCtrlClickBehavior;
        else return settings.markerClickBehavior;
    } else {
        if (ev.button === 1) return settings.openMapMiddleClickBehavior;
        else if (ev.ctrlKey) return settings.openMapCtrlClickBehavior;
        else return settings.openMapBehavior;
    }
}

export function djb2Hash(s: string) {
    let hash = 5381;
    for (let i = 0; i < s.length; i++) {
        hash = (hash << 5) + hash + s.charCodeAt(i); /* hash * 33 + c */
    }
    return hash.toString();
}

export function getHeadingAndBlockForFilePosition(
    fileMetadata: CachedMetadata,
    fileOffset: number,
): [HeadingCache?, BlockCache?] {
    const headings = fileMetadata.headings;
    const blocks = fileMetadata.blocks;
    let foundHeading: HeadingCache = null;
    let foundBlock: BlockCache = null;
    if (headings) {
        // Find the last heading that was before the file offset, if any (this counts as the location's heading)
        for (
            let arrayIndex = headings.length - 1;
            arrayIndex >= 0 && !foundHeading;
            arrayIndex--
        ) {
            if (headings[arrayIndex].position.start.offset <= fileOffset) {
                foundHeading = headings[arrayIndex];
            }
        }
    }
    if (blocks) {
        foundBlock = Object.values(blocks).find((block: BlockCache) => {
            return (
                block.position.start.offset <= fileOffset &&
                fileOffset <= block.position.end.offset
            );
        });
    }
    return [foundHeading, foundBlock];
}

/**
 * Momentarily receive the mouse position without the need to continuously track it.
 */
export async function getMousePosition(): Promise<{ x: number; y: number }> {
    return new Promise((resolve) => {
        activeDocument.addEventListener(
            'mousemove',
            function handler(ev: MouseEvent) {
                activeDocument.removeEventListener('mousemove', handler);
                resolve({ x: ev.clientX, y: ev.clientY });
            },
        );
    });
}

/**
 * Returns a match object if the given cursor position has the beginning
 * of a `tag:...` expression
 */
export function getTagUnderCursor(
    line: string,
    cursorPosition: number,
): RegExpMatchArray {
    return matchByPosition(line, regex.TAG_NAME_WITH_HEADER, cursorPosition);
}

// This takes multiple iterables (that can be of different types, e.g. an iterator of a map and an iterator of an array)
// and returns an iterator that will iterate over all the structures without copying them.
// Note that like iterators in general, the result of this function can be used only once, and the iterator will need to be
// re-created if another pass on the combined structure is needed.
export function* combineIterables<T>(...iterables: Iterable<T>[]): Iterable<T> {
    for (const iterable of iterables) {
        yield* iterable;
    }
}

export function hasFrontMatterLocations(
    frontMatter: FrontMatterCache,
    fileCache: CachedMetadata,
    settings: settings.PluginSettings,
): boolean {
    const tagNameToSearch = settings.tagForGeolocationNotes?.trim();
    const wildcardMatch = wildcard as (
        pattern: string,
        tags: string[] | null,
    ) => string[] | boolean;
    return Boolean(
        (frontMatter && 'locations' in frontMatter) ||
        (tagNameToSearch?.length > 0 &&
            wildcardMatch(tagNameToSearch, getAllTags(fileCache))),
    );
}

export async function appendGeolocationToNote(
    file: TFile,
    heading: string | null,
    label: string,
    location: leaflet.LatLng,
    tags: string[],
    app: App,
    settings: settings.PluginSettings,
) {
    const tagsString = tags.length > 0 ? ' ' + makeInlineTagsList(tags) : '';
    const locationString = `\n[${label}](geo:${location.lat},${location.lng})${tagsString}\n`;
    await appendToNoteAtHeadingOrEnd(file, heading, locationString, app);
    await verifyOrAddFrontMatterForInline(app, null, file, settings);
}

export async function appendToNoteAtHeadingOrEnd(
    file: TFile,
    heading: string | null, // When null, appending to the end of the file
    text: string,
    app: App,
) {
    let nextHeading: HeadingCache | null = null;
    // If a heading is given, try to locate it.
    // If we managed to, our goal is to find the *next* heading in the file, and append right before it.
    if (heading) {
        const fileHeadings = app.metadataCache.getFileCache(file)?.headings;
        const headingObject =
            fileHeadings?.findIndex((h) => h.heading === heading) ?? null;
        if (headingObject > -1) nextHeading = fileHeadings[headingObject + 1];
        else {
            new Notice(
                `Can't find heading ${heading}, file may have changed after you selected it.`,
            );
            return;
        }
    }
    // If we found a next heading, we append right before it.
    // If we haven't, or if heading was not given in the first place, append at the end of the file.
    if (nextHeading) {
        const fileContent = await app.vault.read(file);
        const posToAppend = nextHeading.position.start.offset - 1;
        const newContent =
            fileContent.slice(0, posToAppend) +
            text +
            fileContent.slice(posToAppend);
        await app.vault.modify(file, newContent);
    } else {
        // Append at the end of file
        await app.vault.append(file, text);
    }
}

/*
 * Given a list of tags ['#abc', '#def'], returns a string `tag:abc tag:def` (without the '#' sign)
 */
export function makeInlineTagsList(tags: string[]) {
    // Remove the '#' symbols
    const rawTags = tags.map((tag) => tag.replace('#', ''));
    return rawTags
        .map((tag) => {
            return `tag:${tag}`;
        })
        .join(' ');
}

/*
 * Output a string that is either in the form of "45 minutes" or "1:12 hours".
 */
export function formatTime(minutes: number) {
    if (minutes < 60) {
        return `${Math.floor(minutes)} minutes`;
    } else {
        const hours = Math.floor(minutes / 60);
        const remainingMinutes = Math.floor(minutes % 60);
        return `${hours}:${remainingMinutes.toString().padStart(2, '0')} hours`;
    }
}

export function scrubApiKeys(
    text: string,
    secrets: Array<string | undefined> = [],
): string {
    let scrubbed = text.replace(
        /((?:api_?)?key=)[^&\s'"`)]+/gi,
        '$1[REDACTED]',
    );
    for (const secret of secrets) {
        if (secret && secret.length >= 6) {
            scrubbed = scrubbed.split(secret).join('[REDACTED]');
            const encoded = encodeURIComponent(secret);
            if (encoded !== secret) {
                scrubbed = scrubbed.split(encoded).join('[REDACTED]');
            }
        }
    }
    return scrubbed;
}

export function formatRedactedError(
    value: unknown,
    secrets: Array<string | undefined> = [],
): string {
    const text =
        value instanceof Error
            ? value.message
            : typeof value === 'string'
              ? value
              : typeof value === 'number' || typeof value === 'boolean'
                ? String(value)
                : 'Unknown error';
    return scrubApiKeys(text, secrets);
}
