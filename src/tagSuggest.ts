import {
    App,
    Editor,
    type EditorPosition,
    EditorSuggest,
    type EditorSuggestContext,
    type EditorSuggestTriggerInfo,
    TFile,
} from 'obsidian';

import { matchInlineLocation } from 'src/fileMarker';
import MapViewPlugin from 'src/main';
import { getAllTagNames } from 'src/pluginHelpers';
import * as utils from 'src/utils';

class SuggestInfo {
    tagName: string;
    context: EditorSuggestContext;
}

export class TagSuggest extends EditorSuggest<SuggestInfo> {
    private plugin: MapViewPlugin;

    constructor(app: App, plugin: MapViewPlugin) {
        super(app);
        this.plugin = plugin;
    }

    onTrigger(
        cursor: EditorPosition,
        editor: Editor,
        _file: TFile,
    ): EditorSuggestTriggerInfo | null {
        const line = editor.getLine(cursor.line);
        // Start by verifying that the current line has an inline location.
        // If it doesn't, we don't wanna trigger the completion even if the user
        // starts typing 'tag:'
        const hasLocationMatch = matchInlineLocation(line);
        if (!hasLocationMatch || hasLocationMatch.length == 0) return null;
        const tagMatch = utils.getTagUnderCursor(line, cursor.ch);
        if (tagMatch)
            return {
                start: { line: cursor.line, ch: tagMatch.index },
                end: {
                    line: cursor.line,
                    ch: tagMatch.index + tagMatch[0].length,
                },
                query: tagMatch[1],
            };
        return null;
    }

    getSuggestions(context: EditorSuggestContext): SuggestInfo[] {
        const noPound = (tagName: string) => {
            return tagName.startsWith('#') ? tagName.substring(1) : tagName;
        };
        const tagQuery = context.query ?? '';
        // Find all tags that include the query
        const matchingTags = getAllTagNames(this.app, this.plugin)
            .map((value) => noPound(value))
            .filter((value) =>
                value.toLowerCase().includes(tagQuery.toLowerCase()),
            );
        return matchingTags.map((tagName) => {
            return {
                tagName: tagName,
                context: context,
            };
        });
    }

    renderSuggestion(value: SuggestInfo, el: HTMLElement) {
        el.setText(value.tagName);
    }

    selectSuggestion(value: SuggestInfo, _evt: MouseEvent | KeyboardEvent) {
        const linkResult = `tag:${value.tagName} `;
        value.context.editor.replaceRange(
            linkResult,
            value.context.start,
            value.context.end,
        );
    }
}
