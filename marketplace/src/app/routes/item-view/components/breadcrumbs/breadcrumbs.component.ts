import { Location } from '@angular/common';
import { Component, ElementRef, ViewChild, effect, input, signal, untracked, ChangeDetectionStrategy } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';

import { DataService } from '@/services/data.service';
import { EthscriptionService } from '@/services/ethscription.service';

import { MarketItem } from '@/models/db';

import { filter, tap } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

@Component({
  standalone: true,
  imports: [
    ReactiveFormsModule,
    RouterModule
],
  selector: 'app-breadcrumbs',
  templateUrl: './breadcrumbs.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./breadcrumbs.component.scss']
})
export class BreadcrumbsComponent {

  item = input<MarketItem | null>();

  @ViewChild('pfp') pfp!: ElementRef;

  ctx!: CanvasRenderingContext2D | null;
  width: number = 480;
  height: number = 480;
  scale: number = 2;
  transparentCheck = new FormControl(false);

  pfpOptionsActive = signal(false);
  downloadEnabled = signal(false);
  customizeEnabled = signal(true);

  /**
   * The painted PFP as a PNG, made as soon as it's painted. Phones only allow the share sheet
   * straight from a tap, so it has to be ready before Save is pressed.
   */
  private pfpFile: File | null = null;
  /** Ignores a slower earlier paint that finishes after a newer one */
  private paintId = 0;

  constructor(
    private ethscriptionSvc: EthscriptionService,
    public location: Location,
    public dataSvc: DataService
  ) {
    effect(() => {
      if (!this.item()) return;
      const item = this.item()!;

      untracked(() => {
        this.paintCanvas(item);
      });
    });

    this.transparentCheck.valueChanges.pipe(
      filter(() => !!this.item()),
      tap(() => this.paintCanvas(this.item()!)),
      takeUntilDestroyed()
    ).subscribe();
  }

  async paintCanvas(
    item: MarketItem,
  ): Promise<void> {
    if (!item) return;

    // Disable download while painting
    this.downloadEnabled.set(false);
    this.pfpFile = null;
    const paintId = ++this.paintId;

    try {
      const transparent = this.transparentCheck.value;
      const canvas = this.pfp.nativeElement as HTMLCanvasElement;

      // Set physical canvas dimensions
      canvas.width = this.width;
      canvas.height = this.height;

      // Set display dimensions
      canvas.style.width = this.width / this.scale + 'px';
      canvas.style.height = this.height / this.scale + 'px';

      // Get fresh context
      this.ctx = canvas.getContext('2d');
      if (!this.ctx) return;

      // Clear canvas and set rendering options
      this.ctx.clearRect(0, 0, this.width, this.height);
      this.ctx.imageSmoothingEnabled = false;

      // Apply scaling
      this.ctx.scale(this.scale, this.scale);

      // If not transparent, fill with background color first
      if (!transparent && item.isSupported) {
        this.ctx.fillStyle = '#FF008C';
        this.ctx.fillRect(0, 0, this.width / this.scale, this.height / this.scale);
      }

      const hasBackgrounds = item?.collection?.hasBackgrounds;

      // Draw the item image
      const dataUrl = await this.getItemImage(item, !!(transparent && hasBackgrounds));
      const image = await this.createImage(dataUrl);

      // A newer paint (the transparent toggle, or another item) has started
      if (!image || paintId !== this.paintId) return;

      this.ctx.drawImage(
        image,
        0,
        0,
        this.width / this.scale,
        this.height / this.scale
      );

      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob || paintId !== this.paintId) return;
      this.pfpFile = new File([blob], this.fileName(item), { type: 'image/png' });

      // Enable download after painting is complete
      this.downloadEnabled.set(true);
    } catch (error) {
      console.error('Error painting canvas:', error);
      // Keep download disabled on error
      this.downloadEnabled.set(false);
    }
  }

  async getItemImage(item: MarketItem, transparentVersion: boolean): Promise<string | undefined> {
    const decodedData = await this.ethscriptionSvc.fetchImage(item, transparentVersion);
    if (decodedData?.mimeType === 'image/gif') {
      this.customizeEnabled.set(false);
    }
    return decodedData?.data;
  }

  async createImage(dataUrl: string | undefined): Promise<HTMLImageElement | undefined> {
    if (!dataUrl) return;
    return new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        resolve(img);
      };
      img.onerror = err => {
        reject(err);
      };
      img.src = dataUrl;
    });
  }

  private fileName(item: MarketItem): string {
    const name = (item.collection?.singleName || item.collection?.name || 'item').trim().replace(/\s+/g, '-');
    return `${name}#${item.tokenId}${this.transparentCheck.value ? '_transparent' : ''}.png`;
  }

  /**
   * Saves the PFP. Phones get the share sheet (Save Image / Save to Photos): they won't open or
   * download the image's data: URL. Everything else downloads the file.
   */
  downloadCanvas(): void {
    const file = this.pfpFile;
    if (!file) return;

    // Called straight from the tap, with nothing awaited first, or phones refuse the share sheet
    const isTouch = window.matchMedia('(pointer: coarse)').matches;
    if (isTouch && navigator.canShare?.({ files: [file] })) {
      navigator.share({ files: [file] })
        .catch((error) => {
          // Closing the share sheet isn't an error
          if (error?.name !== 'AbortError') this.downloadFile(file);
        });
    } else {
      this.downloadFile(file);
    }

    this.pfpOptionsActive.set(false);
  }

  private downloadFile(file: File): void {
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Give the browser time to start the download before the file goes away
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  togglePfpOptions(): void {
    this.pfpOptionsActive.update(active => !active);
  }

  clearCanvas(): void {
    this.ctx?.clearRect(0, 0, this.width, this.height);
  }
}
