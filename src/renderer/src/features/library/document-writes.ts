import type { ReaderState } from '../../../../shared/contracts'

export type SaveReadingProgress = (snapshot: ReaderState) => Promise<void>

// 普通关标签仍需落库。仅在删除请求进行中暂停该文献，失败后按最新在库记录恢复写入。
export class DocumentWrites {
  private readonly pending = new Map<string, Set<Promise<void>>>()

  constructor(
    private readonly exists: (id: string) => boolean,
    private readonly persist: SaveReadingProgress,
    private readonly forgetIndex: (id: string) => void
  ) {}

  canIndex(id: string): boolean {
    return !this.pending.has(id) && this.exists(id)
  }

  readonly saveProgress: SaveReadingProgress = async snapshot => {
    const id = snapshot.documentId
    for (let requests = this.pending.get(id); requests; requests = this.pending.get(id)) {
      await Promise.all(requests)
    }
    if (this.exists(id)) await this.persist(snapshot)
  }

  /** 在发送 IPC 前同步调用，更新文献列表引用后在 finally 结束。 */
  beginRemoval(ids: Iterable<string>): () => void {
    const documents = new Set(ids)
    let release!: () => void
    const done = new Promise<void>(resolve => { release = resolve })
    for (const id of documents) {
      const requests = this.pending.get(id) ?? new Set<Promise<void>>()
      requests.add(done)
      this.pending.set(id, requests)
      this.forgetIndex(id)
    }
    return () => {
      for (const id of documents) {
        const requests = this.pending.get(id)
        requests?.delete(done)
        if (requests?.size === 0) this.pending.delete(id)
      }
      release()
    }
  }
}
