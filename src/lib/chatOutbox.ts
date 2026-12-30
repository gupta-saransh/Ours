import { createOutbox } from './outbox';
import type { ChatMessage } from './chatMessage';

/** The one outbox, shared by the chat screen and sign-out (which empties it). */
export const outbox = createOutbox<ChatMessage>();
