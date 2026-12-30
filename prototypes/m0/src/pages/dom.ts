import type { Json } from "../shared/protocol.ts";

export const byId = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

export function log(event: string, data: Json | undefined): void {
  const item = document.createElement("li");
  item.dataset.event = event;
  item.textContent = JSON.stringify(data);
  byId("log").append(item);
}
