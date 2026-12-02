import { App, Modal } from 'obsidian';
import MapViewPlugin from 'src/main';
import { type PluginSettings } from 'src/settings';
import { type Component, mount, type SvelteComponent, unmount } from 'svelte';

type ModalComponent =
    | typeof SvelteComponent<Record<string, unknown>>
    | Component<Record<string, unknown>>;

export class SvelteModal extends Modal {
    private plugin: MapViewPlugin;
    private settings: PluginSettings;
    private unmountComponent: () => void;
    private component: ModalComponent;
    private extraProps: Record<string, unknown>;

    constructor(
        component: ModalComponent,
        app: App,
        plugin: MapViewPlugin,
        settings: PluginSettings,
        extraProps: Record<string, unknown> = {},
        extraModalClasses: string[] = [],
        extraContentClasses: string[] = [],
    ) {
        super(app);
        this.plugin = plugin;
        this.settings = settings;
        this.component = component;
        this.extraProps = extraProps;
        this.modalEl.classList.add(...extraModalClasses);
        this.contentEl.classList.add(...extraContentClasses);
    }

    onOpen() {
        const component = mount(this.component, {
            target: this.contentEl,
            props: {
                app: this.app,
                plugin: this.plugin,
                settings: this.settings,
                close: () => this.close(),
                ...this.extraProps,
            },
        });
        this.unmountComponent = () => {
            void unmount(component);
        };
    }

    onClose() {
        this.unmountComponent();
    }
}
