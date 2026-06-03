// Server-authoritative turn clock. The room schedules an expiry at the current
// turn's deadline; when it fires, the room auto-ends the turn.

export class TurnClock {
  private timer: ReturnType<typeof setTimeout> | null = null;

  schedule(deadline: number | null, onExpire: () => void): void {
    this.clear();
    if (deadline == null) return;
    const ms = Math.max(0, deadline - Date.now());
    this.timer = setTimeout(onExpire, ms);
  }

  clear(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
