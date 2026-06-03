import type { ClientMessage, ServerMessage } from "@quadradius/shared";

// Thin WebSocket wrapper. Always connects to same-origin "/ws" (Vite proxies it
// to the game server in dev; the server serves both on one port in prod).
export class Connection {
  private ws: WebSocket | null = null;
  onMessage: (m: ServerMessage) => void = () => {};
  onOpen: () => void = () => {};
  onClose: () => void = () => {};

  connect(): void {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => this.onOpen();
    ws.onmessage = (e) => {
      try {
        this.onMessage(JSON.parse(e.data) as ServerMessage);
      } catch {
        /* ignore malformed frames */
      }
    };
    ws.onclose = () => this.onClose();
    ws.onerror = () => ws.close();
  }

  send(m: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  get connected(): boolean {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }
}
