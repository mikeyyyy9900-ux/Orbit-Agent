import type { RepairAction, RepairResult } from './types';
import { PathRepair } from './PathRepair';

export class RollbackManager {
  constructor(private readonly pathRepair = new PathRepair()) {}

  /** Build rollback from captured before-state. */
  async rollback(action: RepairAction, before: unknown): Promise<boolean> {
    try {
      if (action.type === 'set-user-path-entry') {
        if (typeof before === 'string') {
          const result = await this.pathRepair.restoreUserPath(before);
          return result.ok;
        }
        const result = await this.pathRepair.setUserPathEntry(action.mode === 'add' ? 'remove' : 'add', action.entry);
        return result.ok;
      }
      if (action.type === 'restore-user-path' && typeof before === 'string') {
        const result = await this.pathRepair.restoreUserPath(before);
        return result.ok;
      }
      return false;
    } catch { return false; }
  }

  attach(result: RepairResult): RepairResult { return result; }
}
