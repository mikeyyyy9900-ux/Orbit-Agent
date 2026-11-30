export interface DependencyEdge { from: string; to: string; kind: 'import' | 'reference' | 'test'; }
export interface IndexedEntity { file: string; symbol: string; dependencies: string[]; references: string[]; relevantTests: string[]; lastModified: number; language?: string; project?: string; }

export class DependencyGraph {
  private readonly edges = new Map<string, DependencyEdge[]>();
  private readonly entities = new Map<string, IndexedEntity>();

  addDependency(from: string, to: string, kind: DependencyEdge['kind'] = 'import'): void {
    const key = `${from}->${to}`;
    const list = this.edges.get(from) ?? [];
    if (!list.some((edge) => `${edge.from}->${edge.to}` === key && edge.kind === kind)) list.push({ from, to, kind });
    this.edges.set(from, list);
  }

  removeOutgoing(file: string): void {
    // Clear previously recorded outgoing edges for re-indexing.
    this.edges.delete(file);
  }

  removeFile(file: string): void {
    this.entities.delete(file);
    for (const [key, list] of [...this.edges.entries()]) {
      const filtered = list.filter((edge) => edge.from !== file && edge.to !== file);
      if (filtered.length === 0) this.edges.delete(key);
      else this.edges.set(key, filtered);
    }
  }

  rename(oldFile: string, newFile: string): void {
    const entity = this.entities.get(oldFile);
    this.removeFile(oldFile);
    if (entity) this.entities.set(newFile, { ...entity, file: newFile });
  }

  addEntity(entity: IndexedEntity): void { this.entities.set(entity.file, entity); }

  get entityCount(): number { return this.entities.size; }
  get edgeCount(): number { return [...this.edges.values()].reduce((sum, list) => sum + list.length, 0); }

  dependencies(file: string): string[] { return (this.edges.get(file) ?? []).map((edge) => edge.to); }
  references(file: string): string[] { return [...this.edges.values()].flat().filter((edge) => edge.to === file).map((edge) => edge.from); }
  entity(file: string): IndexedEntity | undefined { return this.entities.get(file); }

  analyzeImpact(file: string, maxDepth = 3): { directDependents: string[]; transitiveDependents: string[]; relevantTests: string[] } {
    const direct = this.references(file);
    const transitive = new Set<string>();
    const walk = (current: string, depth: number) => {
      if (depth <= 0) return;
      for (const parent of this.references(current)) {
        if (parent === file) continue;
        transitive.add(parent);
        walk(parent, depth - 1);
      }
    };
    walk(file, maxDepth);
    return { directDependents: direct, transitiveDependents: [...transitive], relevantTests: this.relevantTests(file) };
  }

  relevantTests(file: string): string[] {
    const tests = new Set<string>(this.entity(file)?.relevantTests ?? []);
    for (const parent of this.references(file)) if (isTestFile(parent)) tests.add(parent);
    return [...tests];
  }
}

export function isTestFile(file: string): boolean { return /(test|spec)\.(ts|tsx|js|jsx|py|go|rs)$/i.test(file) || /(^|[/\\])tests?[/\\]/i.test(file); }
