import { App, SuggestModal, TFile } from 'obsidian';

import MapViewPlugin from 'src/main';
import { type PluginSettings } from 'src/settings';

interface SuggestModalWithChooser<T> {
    chooser?: {
        selectedItem: number;
        values: T[] | null;
    };
}

export class SuggestInfo {
    file: TFile;
}

export class NoteSelectDialog extends SuggestModal<SuggestInfo> {
    // If dialogAction is 'custom', this will launch upon selection
    public customOnSelect: (
        selection: SuggestInfo,
        evt: MouseEvent | KeyboardEvent,
    ) => void;

    constructor(
        app: App,
        _plugin: MapViewPlugin,
        _settings: PluginSettings,
        action: (
            selection: SuggestInfo,
            evt: MouseEvent | KeyboardEvent,
        ) => void,
        title: string,
    ) {
        super(app);
        this.customOnSelect = action;

        this.setPlaceholder(title);
        const instructions = [{ command: 'enter', purpose: 'to use' }];
        this.setInstructions(instructions);
        this.inputEl.addEventListener('keypress', (ev: KeyboardEvent) => {
            // In the case of a custom select function, trigger it also for Shift+Enter.
            // Obsidian doesn't have an API for that, so we find the selected item in a rather patchy way,
            // and manually close the dialog
            if (
                ev.key == 'Enter' &&
                ev.shiftKey &&
                this.customOnSelect != null
            ) {
                const chooser = (
                    this as unknown as SuggestModalWithChooser<SuggestInfo>
                ).chooser;
                const selectedItem = chooser?.selectedItem;
                const values = chooser?.values;
                if (
                    chooser &&
                    values &&
                    selectedItem !== undefined &&
                    values[selectedItem]
                ) {
                    this.onChooseSuggestion(values[selectedItem], ev);
                    this.close();
                }
            }
        });
    }

    getSuggestions(query: string) {
        const results: SuggestInfo[] = [];
        for (const file of this.app.vault.getMarkdownFiles()) {
            if (file.basename.toLowerCase().includes(query.toLowerCase())) {
                results.push({ file });
            }
        }
        results.sort((a, b) => b.file.stat.mtime - a.file.stat.mtime);
        return results;
    }

    renderSuggestion(value: SuggestInfo, el: HTMLElement) {
        el.addClass('map-search-suggestion');
        el.appendText(value.file.basename);
    }

    onChooseSuggestion(value: SuggestInfo, evt: MouseEvent | KeyboardEvent) {
        this.customOnSelect(value, evt);
    }
}
