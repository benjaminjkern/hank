// Per-persona JSONL transcript. One line per turn, appended live (via the
// persona loop's onTurn callback) so a crash/halt still leaves a durable
// record. Each line is the TurnRecord with its VisibleTurn, minus the panel's
// page payloads: `panelText` is what the persona read of them.

import { appendFileSync, mkdirSync } from "fs";
import { dirname } from "path";

import type { TurnRecord } from "../agent/personaAgent";

export function appendTurn(path: string, rec: TurnRecord): void {
  mkdirSync(dirname(path), { recursive: true });
  const { panel, ...visibleTurn } = rec.visibleTurn;
  const line = {
    ...rec,
    visibleTurn: { ...visibleTurn, panelMode: panel.mode },
  };
  appendFileSync(path, JSON.stringify(line) + "\n");
}
