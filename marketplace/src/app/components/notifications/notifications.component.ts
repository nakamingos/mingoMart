import { Component, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { Store } from '@ngrx/store';

import { GlobalState, Notification } from '@/models/global-state';

import { NotificationComponent } from './notification/notification.component';

import * as notificationSelectors from '@/state/notification/notification.selectors';

import { map } from 'rxjs';

export type TxFunction = 'sendToEscrow' | 'hashNoLongerForSale' | 'offerHashForSale' | 'withdrawBidForHash' | 'acceptBidForHash' | 'buyHash' | 'enterBidForHash' | 'transferHash' | 'withdrawHash';

@Component({
  selector: 'app-notifications',
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,

    NotificationComponent,
  ],
  templateUrl: './notifications.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./notifications.component.scss']
})
export class NotificationsComponent {

  transactions$ = this.store.select(notificationSelectors.selectNotifications).pipe(
    // tap((res) => console.log({res})),
    map((txns: Notification[]) => [...txns].sort((a, b) => b.timestamp - a.timestamp))
  );

  constructor(
    private store: Store<GlobalState>
  ) {}

  trackByFn(index: number, item: Notification) {
    return item.id;
  }
}
