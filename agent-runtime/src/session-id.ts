/** Native sessions can open long before the first stream part reaches the host. */
export class SessionIdEvents {
  private readonly listeners = new Set<(id: string) => void>()

  readonly subscribe = (listener: (id: string) => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  emit(id: string): void {
    for (const listener of this.listeners) listener(id)
  }
}
