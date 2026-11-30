import { memo, useState } from 'react';
import { EditToolDiffCard, type EditToolDiffCardProps } from './agent-elements/tools/edit-tool';

/** Combined diff-lines length above which rendering waits for an explicit expand. */
const LARGE_DIFF_CHARS = 30_000;

/**
 * Wrapper around the vendored {@link EditToolDiffCard} that avoids rendering
 * expensive large diffs until the user asks. The vendored component itself is
 * left untouched.
 */
export const OrbitEditToolDiffCard = memo(function OrbitEditToolDiffCard(props: EditToolDiffCardProps) {
  const size = (props.step.diffLines ?? []).reduce((sum, line) => sum + line.content.length + 1, 0);
  const isLarge = size > LARGE_DIFF_CHARS;
  const [showLarge, setShowLarge] = useState(false);
  if (isLarge && !showLarge) {
    const file = props.step.filePath?.split('/').pop() ?? props.step.toolDetail ?? 'file';
    return (
      <div className="an-edit-tool-card rounded-an-tool-border-radius border border-an-tool-border-color bg-an-tool-background dark:bg-black overflow-hidden">
        <div className="flex items-center justify-between px-2.5 h-7 bg-an-tool-background border-b border-an-tool-border-color">
          <span className="text-xs text-an-tool-color-muted truncate">Edited {file}</span>
          <button
            type="button"
            onClick={() => setShowLarge(true)}
            className="text-[11px] text-an-tool-color-muted hover:underline"
          >
            Show diff ({size.toLocaleString()} chars)
          </button>
        </div>
      </div>
    );
  }
  return <EditToolDiffCard {...props} />;
});
