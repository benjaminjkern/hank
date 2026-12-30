import styled from "styled-components";

import { Button } from "@/client/components/ui/Button";
import { spinnerRing } from "@/client/components/ui/spinnerRing";
import type { BackgroundRunView } from "@/shared/views/backgroundRunStrip";

// What's running in the background, one line each, at the top of the composer:
// what it is, what it's doing now, and Stop. It sits above the input inside the
// composer's own box, so when it comes and goes the messages give up the space
// and the input stays under the cursor.
//
// Not RunNotice, which is about the conversation being busy. While only this
// shows, Hank is free and so is the message box.
const Strip = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${({ theme }) => theme.space.xs};
  padding: ${({ theme }) => `${theme.space.xs} ${theme.space.lg}`};
`;

const Line = styled.div`
  display: flex;
  align-items: center;
  gap: ${({ theme }) => theme.space.sm};
  min-width: 0;
  padding: ${({ theme }) =>
    `${theme.space.xs} ${theme.space.xs} ${theme.space.xs} ${theme.space.md}`};
  border: 1px solid ${({ theme }) => theme.colors.border};
  border-radius: 999px;
  background: ${({ theme }) => theme.colors.bgPanel};
  font-size: 12px;
  line-height: 1.45;

  &::before {
    content: "";
    flex-shrink: 0;
    width: 10px;
    height: 10px;
    ${spinnerRing}
  }
`;

// Two texts sharing one line. What it's doing changes and is what they're
// watching for, so the name gives way first.
const Label = styled.span`
  flex: 0 1 auto;
  min-width: 4em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
  color: ${({ theme }) => theme.colors.text};
`;

const Progress = styled.span`
  flex: 1 1 0;
  min-width: 55%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: ${({ theme }) => theme.colors.textMuted};
`;

export function BackgroundRunStrip({
  backgroundRuns,
  stopBackgroundRun,
  readOnly,
}: {
  backgroundRuns: BackgroundRunView[];
  stopBackgroundRun: (id: string) => Promise<void>;
  readOnly: boolean;
}) {
  if (backgroundRuns.length === 0) return null;
  return (
    <Strip>
      {backgroundRuns.map((run) => (
        <Line key={run.id}>
          <Label title={run.label}>{run.label}</Label>
          <Progress title={run.progress ?? undefined} role="status">
            {run.progress}
          </Progress>
          {!readOnly && (
            <Button
              type="button"
              $variant="ghost"
              $size="xs"
              aria-label={`Stop: ${run.label}`}
              onClick={() => void stopBackgroundRun(run.id)}
            >
              Stop
            </Button>
          )}
        </Line>
      ))}
    </Strip>
  );
}
