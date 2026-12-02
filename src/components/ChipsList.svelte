<script lang="ts">
    import { setIcon } from 'obsidian';

    let { chips = $bindable() } = $props<{
        chips: string[];
    }>();

    function lucideIcon(node: HTMLElement, name: string) {
        setIcon(node, name);
        return {
            update(next: string) {
                node.empty();
                setIcon(node, next);
            },
        };
    }

    function remove(chipName: string) {
        chips = (chips as string[]).filter((chip) => chip !== chipName);
    }
</script>

<!-- To make the chips behave in one group, wrap this element in a setting-command-hotkeys div -->
{#each chips as chipName}
    <span class="setting-hotkey mv-edit-tag-name">
        {chipName}
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
        <span
            class="setting-hotkey-icon"
            onclick={() => {
                remove(chipName);
            }}
            use:lucideIcon={'x'}
        ></span>
    </span>
{/each}

<style>
    .mv-edit-tag-name {
        font-family: inherit;
    }
</style>
