import {
  Activity,
  FileCode2,
  FileText,
  Files,
  FolderTree,
  Image as ImageIcon,
  ListChecks,
  ScanText,
  X,
} from 'lucide-react';
import type { AttachmentKind, ContextAttachment } from '@shared/protocol';
import { cn } from '@/lib/utils';

const ICONS: Record<AttachmentKind, typeof FileText> = {
  file: FileText,
  selection: ScanText,
  'active-file': FileCode2,
  'open-tabs': Files,
  folder: FolderTree,
  image: ImageIcon,
  diagnostics: Activity,
};

export const ATTACHMENT_OPTIONS: Array<{
  kind: AttachmentKind;
  label: string;
  description: string;
  icon: typeof FileText;
}> = [
  { kind: 'file', label: 'Files', description: 'Attach one or more text files', icon: FileText },
  { kind: 'selection', label: 'Selection', description: 'Current editor selection', icon: ScanText },
  { kind: 'active-file', label: 'Active file', description: 'The whole active editor file', icon: FileCode2 },
  { kind: 'open-tabs', label: 'Open tabs', description: 'A list of open editor tabs', icon: Files },
  { kind: 'folder', label: 'Folder index', description: 'A file listing for a folder', icon: FolderTree },
  { kind: 'diagnostics', label: 'Diagnostics', description: 'Workspace errors and warnings', icon: ListChecks },
  { kind: 'image', label: 'Image', description: 'Attach an image for vision models', icon: ImageIcon },
];

export function attachmentIcon(kind: AttachmentKind) {
  return ICONS[kind] ?? FileText;
}

export function AttachmentChip({
  attachment,
  onRemove,
  className,
}: {
  attachment: ContextAttachment;
  onRemove?: () => void;
  className?: string;
}) {
  const Icon = attachmentIcon(attachment.kind);
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-[color-mix(in_srgb,var(--vscode-foreground)_4%,transparent)] py-0.5 pl-1.5 pr-1 text-[10.5px] text-muted-foreground',
        className,
      )}
      title={attachment.detail ?? attachment.path ?? attachment.label}
    >
      <Icon className="h-3 w-3 shrink-0" />
      <span className="max-w-[170px] truncate text-foreground/85">{attachment.label}</span>
      {attachment.estimatedTokens ? (
        <span className="orbit-hide-xs shrink-0 font-mono text-[9px] text-muted-foreground/80">
          ~{attachment.estimatedTokens > 999 ? `${Math.round(attachment.estimatedTokens / 100) / 10}k` : attachment.estimatedTokens}t
        </span>
      ) : null}
      {attachment.kind === 'image' && attachment.dataUrl ? (
        <img src={attachment.dataUrl} alt="" className="h-5 w-5 shrink-0 rounded object-cover" />
      ) : null}
      {onRemove ? (
        <button
          type="button"
          onClick={onRemove}
          className="grid h-4 w-4 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label={`Remove ${attachment.label}`}
        >
          <X className="h-2.5 w-2.5" />
        </button>
      ) : null}
    </span>
  );
}
