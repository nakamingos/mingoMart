import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import { GridDisplay } from '@/models/view-types';
import { GRID_DISPLAYS, GridDisplayService } from '@/services/grid-display.service';

/**
 * The market toolbar's layout, details and price buttons (icons: public/buttons, 7×7 BMPs). On
 * phones, two buttons that step through the choices instead.
 */
@Component({
  selector: 'app-grid-display-toggle',
  standalone: true,
  templateUrl: './grid-display-toggle.component.html',
  styleUrls: ['./grid-display-toggle.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GridDisplayToggleComponent {

  readonly options: { display: GridDisplay; label: string; icon: string }[] = [
    { display: 'large-grid', label: 'Large grid', icon: 'grid_7px.bmp' },
    { display: 'grid', label: 'Grid', icon: 'compact_grid_7px.bmp' },
    { display: 'mosaic', label: 'Mosaic', icon: 'mosaic_7px.bmp' },
    { display: 'table', label: 'Table', icon: 'table_7px.bmp' },
    { display: 'compact-table', label: 'Compact table', icon: 'compact_table_7px.bmp' },
  ];

  readonly tableNote = 'Tables always show details and prices';

  readonly currentOption = computed(() => this.optionFor(this.gridDisplay.display()));
  readonly nextOption = computed(() => {
    const index = GRID_DISPLAYS.indexOf(this.gridDisplay.display());
    return this.optionFor(GRID_DISPLAYS[(index + 1) % GRID_DISPLAYS.length]);
  });

  constructor(public gridDisplay: GridDisplayService) {}

  private optionFor(display: GridDisplay) {
    return this.options.find((option) => option.display === display) ?? this.options[1];
  }
}
