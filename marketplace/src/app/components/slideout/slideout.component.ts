import { Component, ElementRef, Input, OnChanges, SimpleChanges, ChangeDetectionStrategy } from '@angular/core';


import { createTimeline, cubicBezier } from 'animejs';

@Component({
  selector: 'app-slideout',
  standalone: true,
  imports: [],
  templateUrl: './slideout.component.html',
  styleUrl: './slideout.component.scss',
  changeDetection: ChangeDetectionStrategy.Eager,
  host: {
    '[class.active]': 'active',
    'style': 'transform: translateX(100%);',
  }
})
export class SlideoutComponent implements OnChanges {

  @Input() active: boolean = false;

  constructor(
    private el: ElementRef,
  ) {}

  ngOnChanges(changes: SimpleChanges): void {
    createTimeline({
      defaults: { ease: cubicBezier(0.785, 0.135, 0.15, 0.86), duration: 400 },
    }).add(this.el?.nativeElement ?? [], {
      translateX: this.active ? '0%' : '100%',
    });
  }
}
