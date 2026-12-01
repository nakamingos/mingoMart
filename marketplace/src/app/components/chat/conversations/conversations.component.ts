import { AsyncPipe, NgTemplateOutlet } from '@angular/common';
import { Component, ElementRef, signal, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';

import { Store } from '@ngrx/store';
import { TimeagoModule } from 'ngx-timeago';
import { LazyImageModule } from '@/modules/lazy-image.module';
import { async, combineLatest, filter, map, tap, withLatestFrom } from 'rxjs';

import { GlobalState } from '@/models/global-state';

import { AvatarComponent } from "@/components/avatar/avatar.component";
import { WalletAddressDirective } from '@/directives/wallet-address.directive';

import { selectConversations, selectNewConversationError, selectUnreadConversations } from '@/state/chat/chat.selectors';

import { setChat, setCreateConversationWithAddress, setNewConversationError } from '@/state/chat/chat.actions';
import { ChatService } from '@/services/chat.service';
import { Web3Service } from '@/services/web3.service';

import { environment } from '@environments/environment';
import { selectWalletAddress } from '@/state/app/app-state.selectors';
import { NormalizedConversation } from '@/models/chat';

@Component({
  standalone: true,
  imports: [
    AsyncPipe,
    TimeagoModule,
    LazyImageModule,
    ReactiveFormsModule,
    NgTemplateOutlet,

    WalletAddressDirective,
    AvatarComponent
],
  selector: 'app-conversations',
  templateUrl: './conversations.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './conversations.component.scss'
})
export class ConversationsComponent {

  @ViewChild('newConversationToInput') newConversationToInput!: ElementRef<HTMLInputElement>;

  agentAddress = environment.agent.address.toLowerCase();

  conversations$ = combineLatest([
    this.store.select(selectConversations),
    this.store.select(selectUnreadConversations)
  ]).pipe(
    map(([conversations, unreadConversations]) => {
      if (!conversations) return [];
      return [...conversations].map((conversation) => {
        return { ...conversation, unreadCount: unreadConversations?.[conversation.id] ?? 0 };
      }).sort((a, b) => {
        const agentAddress = environment.agent.address.toLowerCase();
        const aAddress = a.members[0]?.identifier?.toLowerCase();
        const bAddress = b.members[0]?.identifier?.toLowerCase();

        // Agent conversations always come first
        const aIsAgent = aAddress === agentAddress;
        const bIsAgent = bAddress === agentAddress;

        if (aIsAgent && !bIsAgent) return -1;
        if (!aIsAgent && bIsAgent) return 1;

        // If neither or both are agent, sort by timestamp (most recent first)
        return b.timestamp.getTime() - a.timestamp.getTime();
      })
    }),
    // tap((conversations) => console.log({conversations}))
  );

  unreadConversations$ = this.store.select(selectUnreadConversations).pipe(
    withLatestFrom(this.conversations$),
    map(([unreadConversations, conversations]) => {
      return conversations.map((conversation) => {
        return { ...conversation, unreadCount: unreadConversations?.[conversation.id] ?? 0 };
      });
    })
  );

  walletAddress$ = this.store.select(selectWalletAddress);

  newConversationError$ = this.store.select(selectNewConversationError);

  isCreatingNewConversation = signal(false);
  newConversationTo: FormControl<string | null> = new FormControl(null);

  constructor(
    private store: Store<GlobalState>,
    public chatSvc: ChatService,
    private web3Svc: Web3Service
  ) {}

  newConversation() {
    this.clearError();
    this.isCreatingNewConversation.set(true);
    setTimeout(() => this.newConversationToInput.nativeElement.focus(), 100);
  }

  closeNewConversation() {
    this.newConversationTo.reset();
    this.isCreatingNewConversation.set(false);
    this.clearError();
  }

  async createConversation($event: Event) {
    $event.preventDefault();
    const to = this.newConversationTo.value?.trim();
    if (!to) return;

    this.clearError();

    const verifiedAddress = await this.web3Svc.verifyAddressOrEns(to);
    if (!verifiedAddress) {
      const error = to.toLowerCase().includes('.eth')
        ? `Couldn't find an address for that ENS name. Check it and try again.`
        : 'Enter a valid address or ENS name.';
      this.store.dispatch(setNewConversationError({ error }));
      return;
    }

    // The form stays open so the address can be fixed if this fails. If it works, the new
    // conversation replaces this view.
    this.store.dispatch(setCreateConversationWithAddress({ address: verifiedAddress }));
  }

  clearError() {
    this.store.dispatch(setNewConversationError({ error: null }));
  }

  goToConversation(conversationId: string) {
    this.store.dispatch(setChat({
      active: true,
      activeConversationId: conversationId
    }));
  }
}
