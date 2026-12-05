import { Component, DestroyRef, ElementRef, inject, input, signal, viewChild, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';

import { Store } from '@ngrx/store';
import { LazyImageModule } from '@/modules/lazy-image.module';
import { toObservable } from '@angular/core/rxjs-interop';
import { combineLatest, distinctUntilChanged, from, Observable, of, shareReplay, startWith, switchMap, tap } from 'rxjs';

import { Collection } from '@/models/data.state';
import { SplashImage } from '@/models/image.model';
import { GlobalState } from '@/models/global-state';
import { MarketItem } from '@/models/db';

import { PixelArtService } from '@/services/pixel-art.service';
import { ImageService } from '@/services/image.service';
import { ImageFetchError } from '@/utils/image-retry';

import { selectIsMobile } from '@/state/app/app-state.selectors';
import { CollectionInfoComponent } from '@/components/collection-info/collection-info.component';

@Component({
  selector: 'app-splash',
  standalone: true,
  imports: [
    CommonModule,
    LazyImageModule,
    CollectionInfoComponent
  ],
  templateUrl: './splash.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./splash.component.scss'],
})
export class SplashComponent {

  isMobile$ = this.store.select(selectIsMobile);

  imagesWrapper = viewChild<ElementRef>('imagesWrapper');

  Array = Array;

  readonly IMAGE_LIMIT = 9;
  readonly MAX_PARALLEL_IMAGES = 5;
  readonly MAX_IMAGE_SIZE = 2000;

  /** The width of each image in the row, in pixels (--inscription-size). */
  readonly IMAGE_WIDTH = 320;
  /** Images with less than this much of them on the screen are hidden, but keep their place. */
  readonly MIN_VISIBLE = 0.1;
  /** On narrower screens, rows with an even number of images center one, as in the stylesheet. */
  readonly CENTER_ONE_BELOW = 640;

  readonly defaultImage = { src: '/loadingmingo.gif', type: 'loading' };
  readonly defaultImages: SplashImage[] = Array(this.IMAGE_LIMIT).fill(this.defaultImage);

  private hostElement: HTMLElement = inject(ElementRef).nativeElement;
  private width = signal<number>(document.documentElement.clientWidth);

  centerIndex = signal<number>(Math.floor(this.IMAGE_LIMIT / 2));

  collection = input<Collection | null>();
  collection$ = toObservable(this.collection);

  mintImage = input<string | null>();
  mintImage$ = toObservable(this.mintImage);

  auctionImage = input<string | null>();
  auctionImage$ = toObservable(this.auctionImage);

  /** The auctioned item shown in the center, so double-clicking it opens it */
  auctionHashId = input<string | null>();
  auctionHashId$ = toObservable(this.auctionHashId);

  centerImage = signal<string | null | undefined>(null);

  /** The collection's own images and whose they are, without any mint or auction image. */
  private banner: { slug?: string; images: SplashImage[] } = { images: [] };

  // Separate observable for base images that only reloads when the previews change, not on every
  // collection update. Emits as each image is ready.
  private baseImages$ = this.collection$.pipe(
    distinctUntilChanged((a, b) =>
      a?.slug === b?.slug
      && a?.previews === b?.previews
      && a?.hasTransparentImages === b?.hasTransparentImages
    ),
    switchMap((collection) => {
      // New previews for the same collection replace its images one by one. Another collection
      // starts from placeholders, so it never shows the previous one's images.
      const current = collection?.slug === this.banner.slug ? this.banner.images : [];
      this.banner = { slug: collection?.slug, images: current };

      const previews = collection?.previews?.filter((preview) => !!preview.sha);
      if (!collection || !previews?.length) return of(this.defaultImages);

      return this.loadBanner(collection, previews, current).pipe(
        tap((images) => this.banner.images = images)
      );
    }),
    tap((images) => this.currentImages.set(images)),
    shareReplay({ bufferSize: 1, refCount: true }) // Cache the result so it doesn't recompute unnecessarily
  );

  private currentImages = signal<SplashImage[]>([...this.defaultImages]);
  imageArray$ = combineLatest([
    this.collection$,
    this.baseImages$,
    this.mintImage$,
    this.auctionImage$,
    this.auctionHashId$,
  ]).pipe(
    switchMap(([collection, baseImages, mintImage, auctionImage, auctionHashId]) => {
      return this.isMobile$.pipe(
        switchMap((isMobile) => {

          this.centerIndex.set(this.centerIndexFor(baseImages.length, isMobile));
          const showMint = !!mintImage && !!collection?.isMinting;
          this.centerImage.set(showMint ? mintImage : auctionImage);

          if (this.centerImage()) {
            return from(this.handleCenterImage(
              this.centerImage()!,
              this.currentImages(),
              collection?.slug,
              this.centerIndex(),
              showMint ? undefined : (auctionHashId ?? undefined),
            )).pipe(
              tap((updatedImages) => this.currentImages.set(updatedImages))
            );
          }
          return of(baseImages);
        })
      )
    }),
    startWith(this.defaultImages)
  );

  constructor(
    private store: Store<GlobalState>,
    private pixelArtSvc: PixelArtService,
    private imageSvc: ImageService,
    private router: Router
  ) {
    const observer = new ResizeObserver(() => this.width.set(this.hostElement.clientWidth));
    observer.observe(this.hostElement);
    inject(DestroyRef).onDestroy(() => observer.disconnect());
  }

  /**
   * Which images to show: those with enough of them on the screen. If the whole row fits, that's
   * all of them.
   *
   * @param count - The number of images in the row
   */
  getShownImages(count: number): boolean[] {
    const width = this.width();
    if (count * this.IMAGE_WIDTH <= width) return Array(count).fill(true);

    const centersOne = count % 2 === 0 && width < this.CENTER_ONE_BELOW;
    const rowLeft = (width - count * this.IMAGE_WIDTH - (centersOne ? this.IMAGE_WIDTH : 0)) / 2;

    return Array.from({ length: count }, (_, index) => {
      const left = rowLeft + index * this.IMAGE_WIDTH;
      const visible = Math.min(left + this.IMAGE_WIDTH, width) - Math.max(left, 0);
      return visible >= this.IMAGE_WIDTH * this.MIN_VISIBLE;
    });
  }

  /**
   * Handles the center image for the splash component
   *
   * @param image - The image to place at the center
   * @param images - The current images array
   * @param slug - The slug of the collection
   * @param centerIndex - The index of the center image
   * @param hashId - The item the image shows, if any (an auction), so double-clicking opens it
   * @returns The updated images array
   */
  async handleCenterImage(
    image: string,
    images: SplashImage[],
    slug: string | undefined,
    centerIndex: number,
    hashId?: string,
  ): Promise<SplashImage[]> {
    if (!slug) return [...images];

    const imagesWrapper = this.imagesWrapper()?.nativeElement;
    if (!imagesWrapper) return [...images];

    let newImages = [...images];
    // Place new image at center
    newImages[centerIndex] = {
      src: image,
      type: 'mint' as const,
      hashId,
    };

    // Process any blob images that might need conversion
    await this.processArrayBlobImages(newImages, slug, centerIndex);
    return newImages;
  }

  /**
   * Loads the banner's images, emitting the whole row each time one is ready. Unsubscribing
   * cancels the remaining requests and retries.
   *
   * @param collection - The collection the previews belong to
   * @param previews - Preview items to choose from. If one fails, the next unused one is tried.
   * @param current - Images to keep showing until their replacements are ready
   */
  private loadBanner(
    collection: Collection,
    previews: MarketItem[],
    current: SplashImage[]
  ): Observable<SplashImage[]> {
    return new Observable((subscriber) => {
      const controller = new AbortController();
      const { signal } = controller;

      // A collection with fewer previews than the limit gets a shorter row, centered by the wrapper
      const slotCount = Math.min(this.IMAGE_LIMIT, previews.length);
      let images = Array.from({ length: slotCount }, (_, slot) => current[slot] ?? this.defaultImage as SplashImage);
      subscriber.next(images);

      let nextSlot = 0;
      let nextPreview = 0;

      const fillSlots = async (): Promise<void> => {
        while (nextSlot < slotCount) {
          const slot = nextSlot++;

          while (nextPreview < previews.length) {
            const image = await this.loadPreview(previews[nextPreview++], collection, signal);
            if (signal.aborted) return;
            if (!image) continue;

            images = images.map((existing, index) => index === slot ? image : existing);
            subscriber.next(images);
            break;
          }
        }
      };

      Promise.all(Array.from({ length: this.MAX_PARALLEL_IMAGES }, () => fillSlots())).then(() => {
        if (signal.aborted) return;
        subscriber.next(this.removePlaceholders(images));
        subscriber.complete();
      });

      return () => controller.abort();
    });
  }

  /**
   * Fetches a preview's image and strips its colors.
   *
   * @returns The image, or null if it couldn't be loaded or loading was cancelled
   */
  private async loadPreview(
    preview: MarketItem,
    collection: Collection,
    signal: AbortSignal
  ): Promise<SplashImage | null> {
    try {
      const image = await this.fetchPreviewImage(preview.sha, collection, signal);

      let src: string;
      if (image.byteLength > this.MAX_IMAGE_SIZE) {
        src = this.pixelArtSvc.stripColorsToPngDataUri(image, collection.slug);
      } else {
        const pixels = await this.pixelArtSvc.processPixelArtImage(image);
        const svg = this.pixelArtSvc.convertToSvg(pixels);
        const stripped = this.pixelArtSvc.stripColors(svg, collection.slug);
        src = this.pixelArtSvc.convertToBase64(stripped);
      }

      return { src, type: 'gray', hashId: preview.hashId };
    } catch (error) {
      if (!signal.aborted) console.error(`Error processing image ${preview.sha}:`, error);
      return null;
    }
  }

  /**
   * Removes the placeholders of images that couldn't be loaded. If none could, a full row of
   * placeholders stays.
   */
  private removePlaceholders(images: SplashImage[]): SplashImage[] {
    const validImages = images.filter((image) => image.type !== 'loading');
    return validImages.length ? validImages : this.defaultImages;
  }

  /** The slot the mint or auction image takes: the middle of a short row. */
  private centerIndexFor(imageCount: number, isMobile: boolean): number {
    if (imageCount < this.IMAGE_LIMIT) return Math.floor(imageCount / 2);
    return isMobile ? Math.floor(this.IMAGE_LIMIT / 2) : Math.floor(this.IMAGE_LIMIT / 2) - 1;
  }

  private async fetchPreviewImage(
    sha: string,
    collection: Collection,
    signal: AbortSignal
  ): Promise<ArrayBuffer> {
    if (collection.hasTransparentImages === false) {
      return this.imageSvc.fetchSupportedImageBySha(sha, signal);
    }

    try {
      return await this.imageSvc.fetchSupportedImageBySha(`${sha}_transparent`, signal);
    } catch (error) {
      // Only a missing transparent version falls back. If storage is overloaded or the connection
      // failed, it probably exists, and the regular image's background would show in the banner.
      if (signal.aborted || (error instanceof ImageFetchError && error.isTemporary)) throw error;
      return this.imageSvc.fetchSupportedImageBySha(sha, signal);
    }
  }

  /**
   * Processes any blob images in the array
   *
   * @param images - The current images array
   * @param slug - The slug of the collection
   * @param centerIndex - The index of the center image
   * @returns The updated images array
   */
  private async processArrayBlobImages(
    images: SplashImage[],
    slug: string | undefined,
    centerIndex: number
  ): Promise<void> {
    if (!slug) return;

    // Process any blob images in the array
    for (let i = 0; i < images.length; i++) {
      if (images[i].src.startsWith('blob:') && i !== centerIndex) {
        try {
          const buffer = await fetch(images[i].src).then((res) => res.arrayBuffer());
          const pixelArtImage = await this.pixelArtSvc.processPixelArtImage(buffer);
          const svg = this.pixelArtSvc.convertToSvg(pixelArtImage);
          const newImage = this.pixelArtSvc.stripColors(svg, slug);
          images[i] = {
            src: this.pixelArtSvc.convertToBase64(newImage),
            type: 'gray' as const
          };
        } catch (error) {
          console.error(`Error processing blob image at index ${i}:`, error);
        }
      }
    }
  }

  openImage(image: SplashImage): void {
    if (!image.hashId) return;
    if (!window.matchMedia('(pointer: fine)').matches) return;

    this.router.navigate(['/', 'details', image.hashId]);
  }
}
