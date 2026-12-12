import { Injectable, computed, signal } from '@angular/core';

import { GridDisplay } from '@/models/view-types';

const DISPLAY_KEY = 'MingoMart_gridDisplay';
const PRICES_KEY = 'MingoMart_gridPrices';
const DETAILS_KEY = 'MingoMart_gridDetails';
const PRICES_BY_DETAILS_KEY = 'MingoMart_gridPricesHiddenByDetails';
const DETAILS_BY_MOSAIC_KEY = 'MingoMart_gridDetailsHiddenByMosaic';
export const GRID_DISPLAYS: GridDisplay[] = ['large-grid', 'grid', 'mosaic', 'table', 'compact-table'];
const TABLES: GridDisplay[] = ['table', 'compact-table'];

/**
 * The market grids' layout and what shows under each item, remembered per browser. Details are
 * everything under an item (number, venue logo, price); prices are one of them, so hiding details
 * hides prices too (and showing details again brings back prices it hid), and showing prices shows
 * details again. Mosaic hides details when chosen, and choosing another layout brings back details
 * it hid. Tables always show both (the choice is kept for the other layouts).
 */
@Injectable({ providedIn: 'root' })
export class GridDisplayService {

  readonly display = signal<GridDisplay>(readDisplay());
  readonly showDetails = signal<boolean>(read(DETAILS_KEY) !== 'hidden');
  readonly showPrices = signal<boolean>(read(PRICES_KEY) !== 'hidden' && this.showDetails());

  /** Tables have no details or price buttons: they always show both */
  readonly isTable = computed(() => TABLES.includes(this.display()));
  readonly detailsVisible = computed(() => this.isTable() || this.showDetails());
  readonly pricesVisible = computed(() => this.isTable() || this.showPrices());

  /** The phone toolbar's layout button: the next layout, back to the first after the last */
  cycleDisplay(): void {
    const index = GRID_DISPLAYS.indexOf(this.display());
    this.setDisplay(GRID_DISPLAYS[(index + 1) % GRID_DISPLAYS.length]);
  }

  /** The phone toolbar's details button: details and prices, then details only, then neither */
  cycleDetails(): void {
    if (this.showPrices()) this.togglePrices();
    else if (this.showDetails()) this.toggleDetails();
    else this.togglePrices();
  }

  setDisplay(display: GridDisplay): void {
    const previous = this.display();
    if (display === previous) return;
    this.display.set(display);
    write(DISPLAY_KEY, display);

    if (display === 'mosaic') {
      this.setDetailsHiddenByMosaic(this.showDetails());
      if (this.showDetails()) this.changeDetails(false);
    } else if (previous === 'mosaic') {
      if (this.detailsHiddenByMosaic && !this.showDetails()) this.changeDetails(true);
      this.setDetailsHiddenByMosaic(false);
    }
  }

  /** Whether choosing mosaic is what hid details, so leaving it brings them back */
  private detailsHiddenByMosaic = read(DETAILS_BY_MOSAIC_KEY) === 'yes';

  private setDetailsHiddenByMosaic(hidden: boolean): void {
    this.detailsHiddenByMosaic = hidden;
    write(DETAILS_BY_MOSAIC_KEY, hidden ? 'yes' : 'no');
  }

  /** Whether hiding details is what turned prices off (prices were on), so showing them restores prices */
  private pricesHiddenByDetails = read(PRICES_BY_DETAILS_KEY) === 'yes';

  /** The details button: the choice is the user's now, so leaving mosaic keeps it */
  toggleDetails(): void {
    this.setDetailsHiddenByMosaic(false);
    this.changeDetails(!this.showDetails());
  }

  private changeDetails(show: boolean): void {
    this.setDetails(show);
    if (show) {
      if (this.pricesHiddenByDetails) this.setPrices(true);
      this.setPricesHiddenByDetails(false);
    } else {
      this.setPricesHiddenByDetails(this.showPrices());
      this.setPrices(false);
    }
  }

  togglePrices(): void {
    const show = !this.showPrices();
    this.setPrices(show);
    this.setPricesHiddenByDetails(false);
    if (show) this.setDetails(true);
  }

  private setPricesHiddenByDetails(hidden: boolean): void {
    this.pricesHiddenByDetails = hidden;
    write(PRICES_BY_DETAILS_KEY, hidden ? 'yes' : 'no');
  }

  private setDetails(show: boolean): void {
    this.showDetails.set(show);
    write(DETAILS_KEY, show ? 'shown' : 'hidden');
  }

  private setPrices(show: boolean): void {
    this.showPrices.set(show);
    write(PRICES_KEY, show ? 'shown' : 'hidden');
  }
}

function readDisplay(): GridDisplay {
  const stored = read(DISPLAY_KEY) as GridDisplay | null;
  return stored && GRID_DISPLAYS.includes(stored) ? stored : 'grid';
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {}
}
