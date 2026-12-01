import { ConnectedPosition, FlexibleConnectedPositionStrategy } from '@angular/cdk/overlay';
import { Directive, effect, ElementRef, inject, NgZone, untracked } from '@angular/core';

import { NgSelectComponent } from '@ng-select/ng-select';

/** Space to leave between the menu and the edge of the visible area, in pixels. */
const SCREEN_MARGIN = 8;

/** About three options, for when there's very little room, in pixels. */
const MIN_LIST_HEIGHT = 100;

/**
 * Makes an ng-select's menu as tall as it can be without being cut off, but never taller than it
 * would be with the page scrolled to the top. It opens below the select if every option fits there,
 * then above if they fit there. Otherwise it uses the larger space and scrolls.
 */
@Directive({
  standalone: true,
  selector: 'ng-select[fitDropdown]'
})
export class FitDropdownDirective {

  private select = inject(NgSelectComponent);
  private element: HTMLElement = inject(ElementRef).nativeElement;
  private zone = inject(NgZone);

  constructor() {
    effect((onCleanup) => {
      // Only set while the menu is open
      const panel = this.select.dropdownPanel();
      if (!panel) return;

      const overlayRef = untracked(() => panel.overlayRef());
      const menu = overlayRef?.overlayElement.querySelector('.ng-dropdown-panel') as HTMLElement | null;
      const list = menu?.querySelector('.ng-dropdown-panel-items') as HTMLElement | null;
      if (!menu || !list) return;

      const { positionStrategy } = overlayRef.getConfig();
      if (!(positionStrategy instanceof FlexibleConnectedPositionStrategy)) return;
      const positions: ConnectedPosition[] = positionStrategy.positions;

      // Always use this position, so the menu keeps its height and side when the page is scrolled
      const openedAt = this.element.getBoundingClientRect();

      // Where the select is when the page is scrolled to the top
      const atPageTop = new DOMRect(openedAt.x, openedAt.y + window.scrollY, openedAt.width, openedAt.height);

      const fit = () => {
        // Scrolling down makes more room, but the menu shouldn't be taller than at the top of the page
        const maxHeight = Math.max(...Object.values(this.getRoom(atPageTop)));
        const room = this.getRoom(openedAt);
        const above = Math.min(room.above, maxHeight);
        const below = Math.min(room.below, maxHeight);

        const borders = menu.offsetHeight - list.offsetHeight;
        const fullHeight = list.scrollHeight + borders;

        // Below if the whole menu fits there, then above if it fits there, then the larger side
        const opensDown = fullHeight <= below || (fullHeight > above && below >= above);
        list.style.maxHeight = `${Math.max(MIN_LIST_HEIGHT, (opensDown ? below : above) - borders)}px`;

        // With only one position, the overlay can't switch sides
        positionStrategy.withPositions(positions.filter(({ originY }) => (originY === 'bottom') === opensDown));
        overlayRef.updatePosition();
      };

      this.zone.runOutsideAngular(() => {
        fit();

        // The visual viewport also changes when a phone's keyboard opens or closes
        const viewport: EventTarget = window.visualViewport ?? window;
        viewport.addEventListener('resize', fit);
        onCleanup(() => viewport.removeEventListener('resize', fit));
      });
    });
  }

  /**
   * The space above and below the select where its menu can be seen: between the header and the
   * status bar (if it's over the select's column), and above a phone's keyboard. If the select is
   * outside that area, the space is never more than the whole area.
   *
   * @param select - The select's position
   */
  private getRoom(select: DOMRect): { above: number; below: number } {
    const viewport = window.visualViewport;
    const viewportTop = viewport?.offsetTop ?? 0;
    const viewportBottom = viewportTop + (viewport?.height ?? window.innerHeight);

    const header = document.querySelector('.header-backdrop')?.getBoundingClientRect();
    const statusBar = document.querySelector('app-status-bar')?.getBoundingClientRect();
    const isUnderStatusBar = !!statusBar && select.right > statusBar.left && select.left < statusBar.right;

    const top = Math.max(viewportTop, header?.bottom ?? 0);
    const bottom = Math.min(viewportBottom, isUnderStatusBar ? statusBar.top : viewportBottom);

    return {
      above: Math.min(select.top, bottom) - top - SCREEN_MARGIN,
      below: bottom - Math.max(select.bottom, top) - SCREEN_MARGIN,
    };
  }
}
