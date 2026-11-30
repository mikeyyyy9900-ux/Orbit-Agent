import * as crypto from 'node:crypto';
import type * as vscode from 'vscode';
import { compactMessageForStorage } from '../application/toolViewCompaction';
import type { ChatMessage, Conversation, ConversationSummary, Mode } from '../shared/protocol';

const CONVERSATIONS_KEY = 'orbit.conversations.v1';
const MAX_CONVERSATIONS = 60;
const MAX_MESSAGES = 240;
const MAX_STORED_BYTES = 3_000_000;
const MAX_CONVERSATION_BYTES = 1_500_000;

export class ConversationStore {
  constructor(private readonly state: vscode.Memento) {}

  list(): ConversationSummary[] {
    return this.read()
      .map((conversation) => ({
        id: conversation.id,
        title: conversation.title,
        updatedAt: conversation.updatedAt,
        messageCount: conversation.messages.length,
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string): Conversation | undefined {
    return this.read().find((conversation) => conversation.id === id);
  }

  async create(mode: Mode): Promise<Conversation> {
    const now = Date.now();
    const conversation: Conversation = {
      id: `conv-${crypto.randomBytes(6).toString('hex')}`,
      title: 'New conversation',
      createdAt: now,
      updatedAt: now,
      mode,
      messages: [],
    };
    const conversations = this.read();
    conversations.unshift(conversation);
    await this.write(conversations.slice(0, MAX_CONVERSATIONS));
    return conversation;
  }

  async save(conversation: Conversation): Promise<Conversation> {
    const now = Date.now();
    const messages = conversation.messages.slice(-MAX_MESSAGES).map((message) =>
      compactMessageForStorage({
        ...message,
        streaming: false,
        attachments: message.attachments?.map((attachment) => {
          if (attachment.dataUrl && attachment.dataUrl.length > 1_200_000) {
            return { ...attachment, dataUrl: undefined, detail: 'Image not persisted (too large).' };
          }
          return attachment;
        }),
      }),
    );
    const title = deriveTitle(messages, conversation.title);
    const next = boundConversation({ ...conversation, title, messages, updatedAt: now });
    let conversations = this.read().filter((item) => item.id !== conversation.id);
    conversations.unshift(next);
    conversations = conversations.slice(0, MAX_CONVERSATIONS);
    await this.write(conversations);
    return next;
  }

  /**
   * Rewrites already-stored conversations with compacted tool payloads. Older
   * versions persisted complete file contents in tool arguments, which could
   * make global state several megabytes and stall the extension host.
   */
  async compact(): Promise<void> {
    const conversations = this.read();
    if (conversations.length === 0) return;
    const before = JSON.stringify(conversations).length;
    const compacted = conversations
      .map((conversation) => ({
        ...conversation,
        messages: conversation.messages.map((message) => compactMessageForStorage(message)),
      }))
      .map(boundConversation);
    const after = JSON.stringify(compacted).length;
    if (after < before * 0.9) await this.write(compacted);
  }

  async rename(id: string, title: string): Promise<void> {
    const conversations = this.read();
    const target = conversations.find((conversation) => conversation.id === id);
    if (!target) return;
    target.title = title.trim().slice(0, 120) || 'Untitled conversation';
    target.updatedAt = Date.now();
    await this.write(conversations);
  }

  /** Branch a conversation into an independent copy. History is preserved; ids are new. */
  async branch(id: string): Promise<Conversation | undefined> {
    const source = this.get(id);
    if (!source) return undefined;
    const now = Date.now();
    const conversation: Conversation = {
      ...source,
      id: `conv-${crypto.randomBytes(6).toString('hex')}`,
      title: `${source.title} (branch)`.slice(0, 120),
      createdAt: now,
      updatedAt: now,
      messages: source.messages.map((message) => ({
        ...message,
        id: `msg-${crypto.randomBytes(6).toString('hex')}`,
        streaming: false,
      })),
      plan: source.plan?.map((step, index) => ({ ...step, id: `plan-${now}-${index}` })),
      todos: source.todos?.map((todo, index) => ({ ...todo, id: `todo-${now}-${index}` })),
      changes: source.changes?.map((change) => ({ ...change })),
    };
    const conversations = this.read();
    conversations.unshift(conversation);
    await this.write(conversations.slice(0, MAX_CONVERSATIONS));
    return conversation;
  }

  async delete(id: string): Promise<void> {
    await this.write(this.read().filter((conversation) => conversation.id !== id));
  }

  async clear(): Promise<void> {
    await this.state.update(CONVERSATIONS_KEY, []);
  }

  private read(): Conversation[] {
    const raw = this.state.get<Conversation[]>(CONVERSATIONS_KEY);
    return Array.isArray(raw) ? raw.filter(isConversation) : [];
  }

  private async write(conversations: Conversation[]): Promise<void> {
    let serialized = JSON.stringify(conversations);
    if (serialized.length > MAX_STORED_BYTES) {
      // Drop the oldest conversations until the payload is within a safe size.
      let trimmed = conversations;
      while (trimmed.length > 1 && JSON.stringify(trimmed).length > MAX_STORED_BYTES) {
        trimmed = trimmed.slice(0, Math.max(1, trimmed.length - 1));
      }
      serialized = JSON.stringify(trimmed);
    }
    await this.state.update(CONVERSATIONS_KEY, JSON.parse(serialized) as Conversation[]);
  }
}

function isConversation(value: unknown): value is Conversation {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<Conversation>;  return (
    typeof candidate.id === 'string' &&
    typeof candidate.title === 'string' &&
    Array.isArray(candidate.messages) &&
    (candidate.mode === 'ask' || candidate.mode === 'plan' || candidate.mode === 'agent')
  );
}

/** Keep one conversation from bloating global storage. Drop oldest messages. */
function boundConversation(conversation: Conversation): Conversation {
  let messages = conversation.messages;
  let next = { ...conversation, messages };
  while (messages.length > 1 && JSON.stringify(next).length > MAX_CONVERSATION_BYTES) {
    messages = messages.slice(Math.max(1, Math.floor(messages.length * 0.1)));
    next = { ...next, messages };
  }
  return next;
}

function deriveTitle(messages: ChatMessage[], current: string): string {
  if (current && current !== 'New conversation') return current;
  const firstUser = messages.find((message) => message.role === 'user' && message.text.trim());
  if (!firstUser) return 'New conversation';
  const text = firstUser.text.replace(/\s+/g, ' ').trim();
  return text.length > 68 ? `${text.slice(0, 68).trimEnd()}…` : text;
}
