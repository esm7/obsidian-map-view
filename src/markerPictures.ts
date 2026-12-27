import type { MetadataCache, TFile, App } from 'obsidian';
import type { Marker } from 'leaflet';
import './markerPictures.css';

/** Only resolve local files. A named field never falls back to an unrelated embed. */
export function markerPicture(
    cache: MetadataCache,
    note: TFile,
    property = '',
): TFile | null {
    const metadata = cache.getFileCache(note);
    const key = typeof property === 'string' ? property.trim() : '';
    const value: unknown = key
        ? metadata?.frontmatter?.[key]
        : metadata?.embeds?.map((embed) => embed.link);
    for (const raw of Array.isArray(value) ? value : [value]) {
        if (typeof raw !== 'string') continue;
        const link = raw
            .trim()
            .replace(/^!?\[\[(.*)\]\]$/, '$1')
            .replace(/^!?\[[^\]]*\]\((.*)\)$/, '$1')
            .split(/[|#]/)[0]
            .trim();
        if (!link || /^(?:[a-z]+:|\/\/)/i.test(link)) continue;
        const file = cache.getFirstLinkpathDest(link, note.path);
        if (file && /^(png|jpe?g|webp|gif|avif|bmp)$/i.test(file.extension))
            return file;
    }
    return null;
}

export class MarkerPictures {
    private readonly thumbnails = new Map<string, Promise<HTMLCanvasElement>>();
    private thumbnail(doc: Document, app: App, file: TFile) {
        const key = file.path + ':' + file.stat.mtime;
        const cached = this.thumbnails.get(key);
        if (cached) return cached;
        const image = doc.createElement('img');
        image.decoding = 'async';
        image.src = app.vault.getResourcePath(file);
        const pending = image
            .decode()
            .then(() => {
                const thumb = doc.createElement('canvas');
                thumb.width = thumb.height = 256;
                const side = Math.min(image.naturalWidth, image.naturalHeight);
                const ctx = thumb.getContext('2d');
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(
                    image,
                    (image.naturalWidth - side) / 2,
                    (image.naturalHeight - side) / 2,
                    side,
                    side,
                    0,
                    0,
                    256,
                    256,
                );
                return thumb;
            })
            .catch((): HTMLCanvasElement | null => {
                this.thumbnails.delete(key);
                return null;
            });
        this.thumbnails.set(key, pending);
        if (this.thumbnails.size > 24)
            this.thumbnails.delete(this.thumbnails.keys().next().value);
        return pending;
    }
    attach(layer: Marker, app: App, note: TFile, property: string) {
        const bind = (pin: HTMLElement, enter: string, leave: string) => {
            if (!markerPicture(app.metadataCache, note, property)) return;
            if (
                !pin?.classList.contains('extra-marker') ||
                pin.classList.contains('mv-picture-target')
            )
                return;
            pin.classList.add('mv-picture-target');
            // Scale a copy of the marker face without touching Leaflet's positioning transform.
            let face = pin;
            if (enter === 'mouseenter') {
                face = pin.cloneNode(false) as HTMLElement;
                face.removeAttribute('id');
                face.removeAttribute('tabindex');
                face.removeAttribute('role');
                face.removeAttribute('aria-label');
                face.className = pin.className
                    .split(' ')
                    .filter((name) => name.startsWith('extra-marker'))
                    .join(' ');
                face.classList.add('mv-picture-face');
                face.style.cssText = '';
                for (const node of Array.from(pin.childNodes)) {
                    if (
                        node instanceof Element &&
                        node.classList.contains('mv-pin-name')
                    )
                        continue;
                    face.appendChild(node);
                }
                pin.appendChild(face);
            }
            let release: ReturnType<typeof setTimeout>;
            let generation = 0;
            pin.addEventListener(enter, async () => {
                const token = ++generation;
                const picture = markerPicture(
                    app.metadataCache,
                    note,
                    property,
                );
                if (!picture) return;
                clearTimeout(release);
                pin.classList.add('mv-picture-active');
                const thumb = await this.thumbnail(
                    pin.ownerDocument,
                    app,
                    picture,
                );
                if (token !== generation || !pin.isConnected) return;
                if (!thumb) {
                    pin.classList.remove('mv-picture-active');
                    return;
                }
                let canvas =
                    face.querySelector<HTMLCanvasElement>('.mv-pin-cover');
                if (!canvas) {
                    canvas = pin.ownerDocument.createElement('canvas');
                    canvas.width = canvas.height = 256;
                    canvas.className = 'mv-pin-cover';
                    face.appendChild(canvas);
                }
                canvas.getContext('2d').drawImage(thumb, 0, 0);
            });
            pin.addEventListener(leave, () => {
                generation++;
                pin.classList.remove('mv-picture-active');
                release = setTimeout(
                    () => face.querySelector('.mv-pin-cover')?.remove(),
                    220,
                );
            });
        };
        layer.on('add', () =>
            bind(layer.getElement(), 'mouseenter', 'mouseleave'),
        );
        layer.on('mapview:preview', (event) =>
            bind(
                (event as unknown as { element: HTMLElement }).element,
                'mv-preview',
                'mv-blur',
            ),
        );
    }
}
