import { useState } from 'react';
import { Check, GitBranch, MessageSquare, Pencil, Plus, Trash2, X } from 'lucide-react';
import type { ConversationSummary } from '@shared/protocol';
import { formatRelativeTime } from '@/lib/utils';
import { Button } from './ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import { Input } from './ui/input';

export function HistoryDialog({
  open,
  onOpenChange,
  conversations,
  currentId,
  onNew,
  onLoad,
  onDelete,
  onRename,
  onBranch,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversations: ConversationSummary[];
  currentId?: string;
  onNew: () => void;
  onLoad: (id: string) => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onBranch?: (id: string) => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const startRename = (conversation: ConversationSummary) => {
    setEditingId(conversation.id);
    setTitle(conversation.title);
  };

  const commitRename = () => {
    if (editingId && title.trim()) onRename(editingId, title.trim());
    setEditingId(null);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(94vw,520px)]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MessageSquare className="h-4 w-4 text-[var(--orbit-accent)]" />
            Conversations
          </DialogTitle>
          <DialogDescription>
            History is stored locally in VS Code. Nothing is synced or sent anywhere.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-1.5">
          <Button
            variant="outline"
            className="mb-1 w-full justify-start border-dashed"
            onClick={() => {
              onNew();
              onOpenChange(false);
            }}
          >
            <Plus className="h-3.5 w-3.5" />
            New conversation
          </Button>

          {conversations.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border px-4 py-8 text-center">
              <MessageSquare className="mx-auto h-5 w-5 text-muted-foreground/60" />
              <p className="mt-2 text-[11.5px] text-muted-foreground">No conversations yet.</p>
            </div>
          ) : null}

          {conversations.map((conversation) => {
            const active = conversation.id === currentId;
            const deleting = confirmDelete === conversation.id;
            return (
              <div
                key={conversation.id}
                className={`group flex items-center gap-2 rounded-xl border px-2.5 py-2 transition-colors ${
                  active
                    ? 'border-[color-mix(in_srgb,var(--orbit-accent)_35%,transparent)] bg-[color-mix(in_srgb,var(--orbit-accent)_6%,transparent)]'
                    : 'border-border bg-card hover:bg-accent'
                }`}
              >
                <div
                  role="button"
                  tabIndex={editingId === conversation.id ? -1 : 0}
                  onClick={() => {
                    if (editingId === conversation.id) return;
                    onLoad(conversation.id);
                    onOpenChange(false);
                  }}
                  onKeyDown={(event) => {
                    if (editingId === conversation.id) return;
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onLoad(conversation.id);
                      onOpenChange(false);
                    }
                  }}
                  className="min-w-0 flex-1 cursor-pointer rounded text-left outline-hidden focus-visible:ring-1 focus-visible:ring-ring"
                >
                  {editingId === conversation.id ? (
                    <div className="flex items-center gap-1" onClick={(event) => event.stopPropagation()}>
                      <Input
                        autoFocus
                        value={title}
                        onChange={(event) => setTitle(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') commitRename();
                          if (event.key === 'Escape') setEditingId(null);
                        }}
                        className="h-6 text-[11.5px]"
                      />
                      <Button variant="ghost" size="iconXs" onClick={commitRename} aria-label="Save title">
                        <Check className="h-3 w-3" />
                      </Button>
                    </div>
                  ) : (
                    <>
                      <div className="truncate text-[12px] font-medium text-foreground">{conversation.title}</div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[9.5px] text-muted-foreground">
                        <span>{formatRelativeTime(conversation.updatedAt)}</span>
                        <span>·</span>
                        <span>
                          {conversation.messageCount} message{conversation.messageCount === 1 ? '' : 's'}
                        </span>
                        {active ? <span className="text-[var(--orbit-accent)]">· current</span> : null}
                      </div>
                    </>
                  )}
                </div>
                {deleting ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <span className="text-[9.5px] text-muted-foreground">Delete?</span>
                    <Button
                      variant="destructive"
                      size="iconXs"
                      onClick={() => {
                        onDelete(conversation.id);
                        setConfirmDelete(null);
                      }}
                      aria-label="Confirm delete"
                    >
                      <Check className="h-3 w-3" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="iconXs"
                      onClick={() => setConfirmDelete(null)}
                      aria-label="Cancel delete"
                    >
                      <X className="h-3 w-3" />
                    </Button>
                  </div>
                ) : (
                  <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                    <Button
                      variant="ghost"
                      size="iconXs"
                      onClick={() => startRename(conversation)}
                      aria-label="Rename conversation"
                    >
                      <Pencil className="h-3 w-3" />
                    </Button>
                    {onBranch ? (
                      <Button
                        variant="ghost"
                        size="iconXs"
                        onClick={() => onBranch(conversation.id)}
                        aria-label="Branch conversation"
                      >
                        <GitBranch className="h-3 w-3" />
                      </Button>
                    ) : null}
                    <Button
                      variant="ghost"
                      size="iconXs"
                      onClick={() => setConfirmDelete(conversation.id)}
                      aria-label="Delete conversation"
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
